/**
 * Workflow YAML compiler: validates workflow definitions, enforces absolute paths,
 * detects graph cycles, and computes `consumerCount` + `$('NodeName')` back-references
 * for zero-retention memory forwarding.
 *
 * @module @notch/workflow/compiler
 */

import { realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { didYouMean, NotchDiagnosticError } from "../diagnostics/index.ts";
import {
  extractBackReferences,
  validateExpressionSyntax,
} from "../expressions/index.ts";
import type {
  IActionSchema,
  ICompiledEdge,
  ICompiledNode,
  ICompiledWorkflow,
  IWorkflowConnectionDefinition,
  IWorkflowDefinition,
  IWorkflowNodeDefinition,
  JsonObject,
  NodeErrorBehavior,
} from "../types/index.ts";
import {
  isPlainObject,
  parseYamlFile,
  validateNodeParams,
} from "../validation/index.ts";

const defaultLogMaxMB = 25;
const defaultMaxBinaryBytes = 10 * 1024 * 1024;
const defaultMaxNodeExecutions = 1000;

/** Lookup callback resolving an `IActionSchema` by node type name. */
export type SchemaResolver = (nodeType: string) => IActionSchema | undefined;

/**
 * Loads, parses, and compiles a workflow YAML file into an `ICompiledWorkflow`.
 *
 * @param workflowPath - Absolute path to the workflow `.yaml` file.
 * @param resolveSchema - Resolver returning `IActionSchema` for a node type.
 * @returns Validated `ICompiledWorkflow`.
 */
export async function compileWorkflowFromFile(
  workflowPath: string,
  resolveSchema: SchemaResolver,
): Promise<ICompiledWorkflow> {
  const raw = await parseYamlFile(workflowPath);
  const definition = parseWorkflowDefinition(raw, workflowPath);
  const compiled = compileWorkflowDefinition(definition, resolveSchema);
  compiled.sourcePath = await realpath(workflowPath);
  return compiled;
}

/**
 * Validates raw parsed YAML into an `IWorkflowDefinition`.
 *
 * @param raw - Raw parsed YAML value.
 * @param sourceLabel - File path or label for error context.
 * @returns Validated `IWorkflowDefinition`.
 */
export function parseWorkflowDefinition(
  raw: unknown,
  sourceLabel = "workflow.yaml",
): IWorkflowDefinition {
  if (!isPlainObject(raw)) {
    throw new Error(`${sourceLabel}: root must be a YAML mapping`);
  }

  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    throw new Error(`${sourceLabel}: "name" must be a non-empty string`);
  }

  if (raw.log !== undefined) {
    if (typeof raw.log !== "string" || !isAbsolute(raw.log)) {
      throw new Error(`${sourceLabel}: "log" must be an absolute path`);
    }
  }

  if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
    throw new Error(`${sourceLabel}: "nodes" must be a non-empty array`);
  }

  const nodes: IWorkflowNodeDefinition[] = raw.nodes.map((entry, idx) =>
    parseNodeDefinition(entry, `${sourceLabel}.nodes[${idx}]`),
  );

  const connections: IWorkflowConnectionDefinition[] = [];
  if (raw.connections !== undefined) {
    if (!Array.isArray(raw.connections)) {
      throw new Error(`${sourceLabel}: "connections" must be an array`);
    }
    for (let i = 0; i < raw.connections.length; i++) {
      connections.push(
        parseConnectionDefinition(
          raw.connections[i],
          `${sourceLabel}.connections[${i}]`,
        ),
      );
    }
  }

  const def: IWorkflowDefinition = {
    name: raw.name.trim(),
    nodes,
    connections,
  };

  if (typeof raw.log === "string") {
    def.log = raw.log;
  }
  if (typeof raw.logMaxMB === "number") {
    def.logMaxMB = raw.logMaxMB;
  }
  if (typeof raw.maxBinaryBytes === "number") {
    def.maxBinaryBytes = raw.maxBinaryBytes;
  }
  if (typeof raw.maxNodeExecutions === "number") {
    def.maxNodeExecutions = raw.maxNodeExecutions;
  }

  return def;
}

/**
 * Compiles a validated `IWorkflowDefinition` into an `ICompiledWorkflow` graph,
 * checking for cycles and computing `consumerCount` and `backReferencedBy`.
 *
 * @param definition - Parsed workflow definition.
 * @param resolveSchema - Resolver returning `IActionSchema` for a node type.
 * @returns Compiled in-memory workflow graph.
 */
export function compileWorkflowDefinition(
  definition: IWorkflowDefinition,
  resolveSchema: SchemaResolver,
): ICompiledWorkflow {
  if (definition.log !== undefined && !isAbsolute(definition.log)) {
    throw new NotchDiagnosticError({
      message: `Workflow "${definition.name}": "log" path must be absolute`,
      location: `${definition.name}.log`,
      hint: "Set log to an absolute file path (e.g. /tmp/notch-flow.log).",
    });
  }

  const compiledNodes = new Map<string, ICompiledNode>();

  for (const nodeDef of definition.nodes) {
    if (compiledNodes.has(nodeDef.name)) {
      throw new NotchDiagnosticError({
        message: `Duplicate node name "${nodeDef.name}" in workflow "${definition.name}"`,
        location: `nodes.${nodeDef.name}`,
        hint: "Every node in a workflow must have a unique name.",
      });
    }

    const schema = resolveSchema(nodeDef.type);
    if (!schema) {
      throw new NotchDiagnosticError({
        message: `Unknown node type "${nodeDef.type}" on node "${nodeDef.name}"`,
        location: `nodes.${nodeDef.name}.type`,
        hint: "Run `notch nodes list` to see available node types.",
      });
    }

    const normalizedParams = validateNodeParams(
      schema,
      nodeDef.params,
      nodeDef.name,
    );
    validateParamExpressions(nodeDef.name, normalizedParams);

    const normalizedDef: IWorkflowNodeDefinition = {
      ...nodeDef,
      params: normalizedParams,
      onError: nodeDef.onError ?? "stopWorkflow",
    };

    const outputs: ICompiledEdge[][] = schema.outputs.map(() => []);
    if (normalizedDef.onError === "continueErrorOutput" && outputs.length < 2) {
      outputs.push([]);
    }

    compiledNodes.set(nodeDef.name, {
      definition: normalizedDef,
      schema,
      inputCount: 0,
      outputs,
      consumerCount: 0,
      backReferencedBy: [],
    });
  }

  const incomingCount = new Map<string, number>();
  for (const name of compiledNodes.keys()) {
    incomingCount.set(name, 0);
  }

  for (const conn of definition.connections) {
    const allNodeNames = [...compiledNodes.keys()];
    const sourceNode = compiledNodes.get(conn.from);
    if (!sourceNode) {
      const suggestion = didYouMean(conn.from, allNodeNames);
      throw new NotchDiagnosticError({
        message: `Connection references unknown source node "${conn.from}"`,
        location: `connections.${conn.from}->${conn.to}`,
        hint: suggestion
          ? `Did you mean "${suggestion}"?`
          : `Declared nodes: ${allNodeNames.join(", ")}`,
      });
    }
    const targetNode = compiledNodes.get(conn.to);
    if (!targetNode) {
      const suggestion = didYouMean(conn.to, allNodeNames);
      throw new NotchDiagnosticError({
        message: `Connection references unknown target node "${conn.to}"`,
        location: `connections.${conn.from}->${conn.to}`,
        hint: suggestion
          ? `Did you mean "${suggestion}"?`
          : `Declared nodes: ${allNodeNames.join(", ")}`,
      });
    }

    const sourceOutputIndex = resolveOutputPortIndex(
      sourceNode,
      conn.fromOutput ?? 0,
    );
    const targetInputIndex = conn.toInput ?? 0;
    if (targetInputIndex < 0 || !Number.isInteger(targetInputIndex)) {
      throw new Error(
        `Workflow "${definition.name}": invalid toInput ${String(conn.toInput)} on "${conn.to}"`,
      );
    }

    sourceNode.outputs[sourceOutputIndex]!.push({
      targetNode: conn.to,
      sourceOutputIndex,
      targetInputIndex,
    });
    sourceNode.consumerCount++;
    targetNode.inputCount = Math.max(
      targetNode.inputCount,
      targetInputIndex + 1,
    );
    incomingCount.set(conn.to, (incomingCount.get(conn.to) ?? 0) + 1);
  }

  // Detect cycles using Kahn's topological sort
  assertAcyclic(definition.name, compiledNodes, incomingCount);

  // Detect static resource collisions (duplicate webhook paths or shared write targets)
  assertNoResourceCollisions(definition.name, compiledNodes);

  // Scan all node parameters for $('NodeName') back-references
  const allNodeNames = [...compiledNodes.keys()];
  for (const [nodeName, compiled] of compiledNodes.entries()) {
    const params = compiled.definition.params;
    if (!params) {
      continue;
    }
    const refs = extractBackReferences(params);
    for (const refNode of refs) {
      const target = compiledNodes.get(refNode);
      if (!target) {
        const suggestion = didYouMean(refNode, allNodeNames);
        throw new NotchDiagnosticError({
          message: `Node "${nodeName}" references unknown node "$('${refNode}')"`,
          location: `nodes.${nodeName}.params`,
          hint: suggestion
            ? `Did you mean "$('${suggestion}')"?`
            : `Declared nodes: ${allNodeNames.join(", ")}`,
        });
      }
      if (!target.backReferencedBy.includes(nodeName)) {
        target.backReferencedBy.push(nodeName);
      }
    }
  }

  const startNodes: string[] = [];
  for (const [name, compiled] of compiledNodes.entries()) {
    const isTrigger =
      compiled.schema.kind === "trigger" || compiled.schema.kind === "webhook";
    if (isTrigger || (incomingCount.get(name) ?? 0) === 0) {
      startNodes.push(name);
    }
  }

  const workflow: ICompiledWorkflow = {
    name: definition.name,
    logMaxMB: definition.logMaxMB ?? defaultLogMaxMB,
    maxBinaryBytes: definition.maxBinaryBytes ?? defaultMaxBinaryBytes,
    maxNodeExecutions: definition.maxNodeExecutions ?? defaultMaxNodeExecutions,
    nodes: compiledNodes,
    startNodes,
  };

  if (definition.log !== undefined) {
    workflow.log = definition.log;
  }

  return workflow;
}

function assertAcyclic(
  workflowName: string,
  nodes: Map<string, ICompiledNode>,
  incomingCount: Map<string, number>,
): void {
  const inDegree = new Map(incomingCount);
  const queue: string[] = [];

  for (const [name, degree] of inDegree.entries()) {
    if (degree === 0) {
      queue.push(name);
    }
  }

  let visited = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited++;
    const compiled = nodes.get(current)!;
    for (const portEdges of compiled.outputs) {
      for (const edge of portEdges) {
        const nextDegree = (inDegree.get(edge.targetNode) ?? 0) - 1;
        inDegree.set(edge.targetNode, nextDegree);
        if (nextDegree === 0) {
          queue.push(edge.targetNode);
        }
      }
    }
  }

  if (visited !== nodes.size) {
    const cycleNodes = [...inDegree.entries()]
      .filter(([, deg]) => deg > 0)
      .map(([name]) => name);
    throw new NotchDiagnosticError({
      message: `Workflow "${workflowName}": graph contains a cycle, which is not permitted`,
      location: `nodes.[${cycleNodes.join(", ")}]`,
      hint: "Remove the back-edge between these nodes so execution forms a DAG.",
    });
  }
}

function validateParamExpressions(
  nodeName: string,
  value: unknown,
  pathSuffix = "",
): void {
  if (typeof value === "string") {
    try {
      validateExpressionSyntax(value);
    } catch (err) {
      throw new NotchDiagnosticError({
        message: `Invalid expression in node "${nodeName}"${pathSuffix}: ${err instanceof Error ? err.message : String(err)}`,
        location: `nodes.${nodeName}.params${pathSuffix}`,
        hint: "Check ={{ ... }} syntax and avoid blocked properties (__proto__, constructor, prototype).",
      });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) =>
      validateParamExpressions(nodeName, item, `${pathSuffix}[${i}]`),
    );
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      validateParamExpressions(nodeName, v, `${pathSuffix}.${k}`);
    }
  }
}

function assertNoResourceCollisions(
  workflowName: string,
  nodes: Map<string, ICompiledNode>,
): void {
  const webhookPaths = new Map<string, string>();
  const writePaths = new Map<string, string>();

  for (const [nodeName, compiled] of nodes.entries()) {
    const params = compiled.definition.params ?? {};

    if (compiled.schema.kind === "webhook" && typeof params.path === "string") {
      const normalized = params.path.startsWith("/")
        ? params.path
        : `/${params.path}`;
      const existing = webhookPaths.get(normalized);
      if (existing) {
        throw new NotchDiagnosticError({
          message: `Duplicate webhook route "${normalized}" in workflow "${workflowName}"`,
          location: `nodes.${nodeName}.params.path`,
          hint: `Route "${normalized}" is already bound by node "${existing}". Use a distinct webhook path.`,
        });
      }
      webhookPaths.set(normalized, nodeName);
    }

    if (
      compiled.definition.type === "files" &&
      params.operation === "write" &&
      typeof params.filePath === "string" &&
      isAbsolute(params.filePath)
    ) {
      const target = resolve(params.filePath);
      const existing = writePaths.get(target);
      if (existing) {
        throw new NotchDiagnosticError({
          message: `Concurrent write collision on "${target}" in workflow "${workflowName}"`,
          location: `nodes.${nodeName}.params.filePath`,
          hint: `Node "${existing}" also writes to "${target}". Use separate file paths to avoid race conditions.`,
        });
      }
      writePaths.set(target, nodeName);
    }

    if (
      compiled.definition.type === "removeDuplicates" &&
      typeof params.stateFile === "string" &&
      isAbsolute(params.stateFile)
    ) {
      const target = resolve(params.stateFile);
      const existing = writePaths.get(target);
      if (existing) {
        throw new NotchDiagnosticError({
          message: `State file collision on "${target}" in workflow "${workflowName}"`,
          location: `nodes.${nodeName}.params.stateFile`,
          hint: `Node "${existing}" already uses "${target}". Give each removeDuplicates node its own stateFile.`,
        });
      }
      writePaths.set(target, nodeName);
    }
  }
}

function resolveOutputPortIndex(
  node: ICompiledNode,
  fromOutput: string | number,
): number {
  if (typeof fromOutput === "number") {
    if (
      !Number.isInteger(fromOutput) ||
      fromOutput < 0 ||
      fromOutput >= node.outputs.length
    ) {
      throw new Error(
        `Node "${node.definition.name}": output index ${fromOutput} out of range`,
      );
    }
    return fromOutput;
  }

  const idx = node.schema.outputs.indexOf(fromOutput);
  if (idx === -1) {
    const suggestion = didYouMean(fromOutput, node.schema.outputs);
    throw new NotchDiagnosticError({
      message: `Node "${node.definition.name}": unknown output port "${fromOutput}"`,
      location: `nodes.${node.definition.name}`,
      hint: suggestion
        ? `Did you mean "${suggestion}"? Available outputs: ${node.schema.outputs.join(", ")}`
        : `Available outputs: ${node.schema.outputs.join(", ")}`,
    });
  }
  return idx;
}

function parseNodeDefinition(
  raw: unknown,
  label: string,
): IWorkflowNodeDefinition {
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be a mapping`);
  }
  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    throw new Error(`${label}.name must be a non-empty string`);
  }
  if (typeof raw.type !== "string" || raw.type.trim() === "") {
    throw new Error(`${label}.type must be a non-empty string`);
  }

  const def: IWorkflowNodeDefinition = {
    name: raw.name.trim(),
    type: raw.type.trim(),
  };

  if (raw.params !== undefined) {
    if (!isPlainObject(raw.params)) {
      throw new Error(`${label}.params must be a mapping`);
    }
    def.params = raw.params as JsonObject;
  }

  if (raw.onError !== undefined) {
    if (
      raw.onError !== "stopWorkflow" &&
      raw.onError !== "continueRegularOutput" &&
      raw.onError !== "continueErrorOutput"
    ) {
      throw new Error(`${label}.onError is invalid`);
    }
    def.onError = raw.onError as NodeErrorBehavior;
  }

  if (isPlainObject(raw.retry)) {
    def.retry = {
      retryOnFail: Boolean(raw.retry.retryOnFail),
      ...(typeof raw.retry.maxTries === "number"
        ? { maxTries: raw.retry.maxTries }
        : {}),
      ...(typeof raw.retry.waitBetweenTries === "number"
        ? { waitBetweenTries: raw.retry.waitBetweenTries }
        : {}),
    };
  }

  if (typeof raw.alwaysOutputData === "boolean") {
    def.alwaysOutputData = raw.alwaysOutputData;
  }
  if (typeof raw.disabled === "boolean") {
    def.disabled = raw.disabled;
  }

  return def;
}

function parseConnectionDefinition(
  raw: unknown,
  label: string,
): IWorkflowConnectionDefinition {
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be a mapping`);
  }
  if (typeof raw.from !== "string" || raw.from.trim() === "") {
    throw new Error(`${label}.from must be a non-empty string`);
  }
  if (typeof raw.to !== "string" || raw.to.trim() === "") {
    throw new Error(`${label}.to must be a non-empty string`);
  }

  const conn: IWorkflowConnectionDefinition = {
    from: raw.from.trim(),
    to: raw.to.trim(),
  };

  if (
    typeof raw.fromOutput === "string" ||
    typeof raw.fromOutput === "number"
  ) {
    conn.fromOutput = raw.fromOutput;
  }
  if (typeof raw.toInput === "number") {
    conn.toInput = raw.toInput;
  }

  return conn;
}
