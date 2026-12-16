/**
 * Workflow YAML v1 compiler: validates workflow definitions (`notch: 1`),
 * resolves static/dynamic ports, detects cycles with full cycle paths,
 * verifies trigger reachability and ancestor back-references, and computes
 * deterministic topological `order` and `release` schedules per entry node.
 *
 * @module @notch/workflow/compiler
 */

import { realpath } from "node:fs/promises";
import {
  didYouMean,
  type IDiagnosticOptions,
  NotchDiagnosticError,
} from "../diagnostics/index.ts";
import {
  compileExpression,
  extractBackReferences,
  assertStaticExpression,
} from "../expressions/index.ts";
import type {
  IActionSchema,
  ICompiledEdge,
  ICompiledEntryPlan,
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
  isValidNotchPath,
  parseYamlFile,
  resolveNodePorts,
  validateNodeParams,
  validateObjectTable,
  workflowSchemaTable,
} from "../validation/index.ts";

const defaultLogMaxMB = 25;
const defaultMaxBinaryBytes = 10 * 1024 * 1024;
const defaultMaxRunBinaryBytes = 256 * 1024 * 1024;
const defaultMaxItemsPerPort = 100_000;
const defaultTimeoutMs = 3_600_000;
const defaultMaxConcurrency = 1;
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
 * Validates raw parsed YAML into an `IWorkflowDefinition` (`notch: 1`).
 *
 * @param raw - Raw parsed YAML value.
 * @param sourceLabel - File path or label for error context.
 * @returns Validated `IWorkflowDefinition`.
 */
export function parseWorkflowDefinition(
  raw: unknown,
  sourceLabel = "workflow.yaml",
): IWorkflowDefinition {
  const errors: IDiagnosticOptions[] = [];
  validateObjectTable(raw, workflowSchemaTable, "", errors, "WF");

  if (!isPlainObject(raw)) {
    throw new NotchDiagnosticError(errors[0]!, errors);
  }

  if (typeof raw.log === "string" && !isValidNotchPath(raw.log)) {
    errors.push({
      code: "WF_INVALID_PATH",
      message: `"log" must be an absolute path, @workflow/..., or @data/...`,
      location: `${sourceLabel}.log`,
      hint: "Use an absolute path or @data/logs/<name>.jsonl.",
    });
  }

  if (
    typeof raw.errorWorkflow === "string" &&
    !isValidNotchPath(raw.errorWorkflow)
  ) {
    errors.push({
      code: "WF_INVALID_PATH",
      message: `"errorWorkflow" must be an absolute path, @workflow/..., or @data/...`,
      location: `${sourceLabel}.errorWorkflow`,
      hint: "Use @workflow/<file>.yaml or an absolute path.",
    });
  }

  if (Array.isArray(raw.nodes) && raw.nodes.length === 0) {
    errors.push({
      code: "WF_EMPTY_NODES",
      message: `Workflow must declare at least one node`,
      location: `${sourceLabel}.nodes`,
      hint: "Add a trigger or webhook node to nodes.",
    });
  }

  if (errors.length > 0) {
    throw new NotchDiagnosticError(errors[0]!, errors);
  }

  const nodes: IWorkflowNodeDefinition[] = (raw.nodes as unknown[]).map(
    (entry) => {
      const n = entry as Record<string, unknown>;
      const def: IWorkflowNodeDefinition = {
        name: String(n.name).trim(),
        type: String(n.type).trim(),
      };
      if (isPlainObject(n.params)) {
        def.params = n.params as JsonObject;
      }
      if (typeof n.onError === "string") {
        def.onError = n.onError as NodeErrorBehavior;
      }
      if (isPlainObject(n.retry)) {
        def.retry = {
          ...(typeof n.retry.maxTries === "number"
            ? { maxTries: n.retry.maxTries }
            : {}),
          ...(typeof n.retry.delayMs === "number"
            ? { delayMs: n.retry.delayMs }
            : {}),
        };
      }
      if (typeof n.timeoutMs === "number") {
        def.timeoutMs = n.timeoutMs;
      }
      if (typeof n.alwaysOutputData === "boolean") {
        def.alwaysOutputData = n.alwaysOutputData;
      }
      if (typeof n.disabled === "boolean") {
        def.disabled = n.disabled;
      }
      return def;
    },
  );

  const connections: IWorkflowConnectionDefinition[] = (
    raw.connections as unknown[]
  ).map((entry) => {
    const c = entry as Record<string, unknown>;
    const conn: IWorkflowConnectionDefinition = {
      from: String(c.from).trim(),
      to: String(c.to).trim(),
    };
    if (typeof c.fromOutput === "string" || typeof c.fromOutput === "number") {
      conn.fromOutput = c.fromOutput;
    }
    if (typeof c.toInput === "string" || typeof c.toInput === "number") {
      conn.toInput = c.toInput;
    }
    return conn;
  });

  const def: IWorkflowDefinition = {
    notch: 1,
    name: String(raw.name).trim(),
    nodes,
    connections,
  };

  if (Array.isArray(raw.env)) def.env = raw.env as string[];
  if (typeof raw.timeoutMs === "number") def.timeoutMs = raw.timeoutMs;
  if (typeof raw.maxConcurrency === "number")
    def.maxConcurrency = raw.maxConcurrency;
  if (typeof raw.errorWorkflow === "string")
    def.errorWorkflow = raw.errorWorkflow;
  if (typeof raw.output === "string") def.output = raw.output;
  if (typeof raw.log === "string") def.log = raw.log;
  if (typeof raw.logMaxMB === "number") def.logMaxMB = raw.logMaxMB;
  if (typeof raw.maxBinaryBytes === "number")
    def.maxBinaryBytes = raw.maxBinaryBytes;
  if (typeof raw.maxRunBinaryBytes === "number")
    def.maxRunBinaryBytes = raw.maxRunBinaryBytes;
  if (typeof raw.maxItemsPerPort === "number")
    def.maxItemsPerPort = raw.maxItemsPerPort;

  return def;
}

/**
 * Compiles a validated `IWorkflowDefinition` into an `ICompiledWorkflow` graph,
 * validating ports, cycles, entry reachability, ancestor back-references, and
 * precomputing topological `order` + `release` plans and expression ASTs.
 *
 * @param definition - Parsed workflow definition.
 * @param resolveSchema - Resolver returning `IActionSchema` for a node type.
 * @returns Compiled in-memory workflow graph.
 */
export function compileWorkflowDefinition(
  definition: IWorkflowDefinition,
  resolveSchema: SchemaResolver,
): ICompiledWorkflow {
  const errors: IDiagnosticOptions[] = [];

  if (definition.log !== undefined && !isValidNotchPath(definition.log)) {
    errors.push({
      code: "WF_INVALID_PATH",
      message: `Workflow "${definition.name}": "log" path must be absolute, @workflow/..., or @data/...`,
      location: `${definition.name}.log`,
      hint: "Set log to an absolute path or @data/logs/<name>.jsonl.",
    });
  }

  const compiledNodes = new Map<string, ICompiledNode>();
  const parsedExpressions = new Map<string, unknown>();

  for (const nodeDef of definition.nodes) {
    if (compiledNodes.has(nodeDef.name)) {
      errors.push({
        code: "WF_DUPLICATE_NODE",
        message: `Duplicate node name "${nodeDef.name}" in workflow "${definition.name}"`,
        location: `nodes.${nodeDef.name}`,
        hint: "Every node in a workflow must have a unique name.",
      });
      continue;
    }

    const schema = resolveSchema(nodeDef.type);
    if (!schema) {
      errors.push({
        code: "WF_UNKNOWN_NODE_TYPE",
        message: `Unknown node type "${nodeDef.type}" on node "${nodeDef.name}"`,
        location: `nodes.${nodeDef.name}.type`,
        hint: "Run `notch nodes list` to see available node types.",
      });
      continue;
    }

    const normalizedParams = validateNodeParams(
      schema,
      nodeDef.params,
      nodeDef.name,
      errors,
    );

    compileAndValidateParams(
      nodeDef.name,
      schema,
      normalizedParams,
      parsedExpressions,
      errors,
    );

    const resolvedInputs = resolveNodePorts(schema.inputs, normalizedParams);
    const resolvedOutputs = resolveNodePorts(schema.outputs, normalizedParams);
    const onError: NodeErrorBehavior = nodeDef.onError ?? "stop";
    if (onError === "error" && !resolvedOutputs.includes("error")) {
      resolvedOutputs.push("error");
    }

    const normalizedDef: IWorkflowNodeDefinition = {
      ...nodeDef,
      params: normalizedParams,
      onError,
    };

    const outputs: ICompiledEdge[][] = resolvedOutputs.map(() => []);

    compiledNodes.set(nodeDef.name, {
      definition: normalizedDef,
      schema,
      resolvedInputs,
      resolvedOutputs,
      inputCount: 0,
      outputs,
      consumerCount: 0,
      backReferencedBy: [],
    });
  }

  if (errors.length > 0) {
    throw new NotchDiagnosticError(errors[0]!, errors);
  }

  const incomingCount = new Map<string, number>();
  for (const name of compiledNodes.keys()) {
    incomingCount.set(name, 0);
  }

  const allNodeNames = [...compiledNodes.keys()];
  for (const conn of definition.connections) {
    const sourceNode = compiledNodes.get(conn.from);
    if (!sourceNode) {
      const suggestion = didYouMean(conn.from, allNodeNames);
      throw new NotchDiagnosticError({
        code: "WF_UNKNOWN_NODE_REF",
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
        code: "WF_UNKNOWN_NODE_REF",
        message: `Connection references unknown target node "${conn.to}"`,
        location: `connections.${conn.from}->${conn.to}`,
        hint: suggestion
          ? `Did you mean "${suggestion}"?`
          : `Declared nodes: ${allNodeNames.join(", ")}`,
      });
    }

    const sourceOutputIndex = resolvePortIndex(
      sourceNode.definition.name,
      sourceNode.resolvedOutputs ?? [],
      conn.fromOutput ?? 0,
      "output",
    );
    const targetInputIndex = resolvePortIndex(
      targetNode.definition.name,
      targetNode.resolvedInputs ?? [],
      conn.toInput ?? 0,
      "input",
    );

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

  // Detect cycles and report exact cycle path
  assertAcyclicWithPath(definition.name, compiledNodes);

  // Detect duplicate webhook paths within the same workflow
  assertNoDuplicateWebhooks(definition.name, compiledNodes);

  // Identify trigger / webhook entry nodes
  const startNodes: string[] = [];
  for (const [name, compiled] of compiledNodes.entries()) {
    if (
      compiled.schema.kind === "trigger" ||
      compiled.schema.kind === "webhook"
    ) {
      startNodes.push(name);
    }
  }

  if (startNodes.length === 0) {
    throw new NotchDiagnosticError({
      code: "WF_NO_ENTRY_NODE",
      message: `Workflow "${definition.name}" must contain at least one trigger or webhook node`,
      location: `${definition.name}.nodes`,
      hint: "Add a trigger or webhook node as an entry point.",
    });
  }

  // Compute per-entry topological order, release schedule, and back-reference ancestors
  const reachableAcrossAllEntries = new Set<string>();
  const entryPlans = new Map<string, ICompiledEntryPlan>();
  const nodeBackRefs = new Map<string, string[]>();

  for (const [nodeName, compiled] of compiledNodes.entries()) {
    const refs = compiled.definition.params
      ? extractBackReferences(compiled.definition.params)
      : [];
    for (const refNode of refs) {
      const target = compiledNodes.get(refNode);
      if (!target) {
        const suggestion = didYouMean(refNode, allNodeNames);
        throw new NotchDiagnosticError({
          code: "WF_UNKNOWN_BACKREF",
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
    nodeBackRefs.set(nodeName, refs);
  }

  for (const entryName of startNodes) {
    const plan = buildEntryPlan(entryName, compiledNodes, nodeBackRefs);
    entryPlans.set(entryName, plan);
    for (const n of plan.order) {
      reachableAcrossAllEntries.add(n);
    }
  }

  for (const nodeName of compiledNodes.keys()) {
    if (!reachableAcrossAllEntries.has(nodeName)) {
      throw new NotchDiagnosticError({
        code: "WF_UNREACHABLE_NODE",
        message: `Node "${nodeName}" is not reachable from any trigger or webhook`,
        location: `nodes.${nodeName}`,
        hint: "Connect this node downstream of a trigger/webhook or remove it.",
      });
    }
  }

  const workflow: ICompiledWorkflow = {
    name: definition.name,
    timeoutMs: definition.timeoutMs ?? defaultTimeoutMs,
    maxConcurrency: definition.maxConcurrency ?? defaultMaxConcurrency,
    logMaxMB: definition.logMaxMB ?? defaultLogMaxMB,
    maxBinaryBytes: definition.maxBinaryBytes ?? defaultMaxBinaryBytes,
    maxRunBinaryBytes: definition.maxRunBinaryBytes ?? defaultMaxRunBinaryBytes,
    maxItemsPerPort: definition.maxItemsPerPort ?? defaultMaxItemsPerPort,
    maxNodeExecutions: defaultMaxNodeExecutions,
    nodes: compiledNodes,
    startNodes,
    entryPlans,
    parsedExpressions,
  };

  if (definition.env !== undefined) workflow.env = definition.env;
  if (definition.errorWorkflow !== undefined)
    workflow.errorWorkflow = definition.errorWorkflow;
  if (definition.output !== undefined) workflow.output = definition.output;
  if (definition.log !== undefined) workflow.log = definition.log;

  return workflow;
}

function buildEntryPlan(
  entryName: string,
  nodes: Map<string, ICompiledNode>,
  nodeBackRefs: Map<string, string[]>,
): ICompiledEntryPlan {
  // 1. Collect reachable subgraph from entryName
  const reach = new Set<string>();
  const dfsQueue = [entryName];
  while (dfsQueue.length > 0) {
    const curr = dfsQueue.pop()!;
    if (reach.has(curr)) continue;
    reach.add(curr);
    const compiled = nodes.get(curr)!;
    for (const portEdges of compiled.outputs) {
      for (const edge of portEdges) {
        if (!reach.has(edge.targetNode)) {
          dfsQueue.push(edge.targetNode);
        }
      }
    }
  }

  // 2. Compute in-degree and forward adjacency within reach
  const inDegree = new Map<string, number>();
  const forwardChildren = new Map<string, string[]>();
  for (const name of reach) {
    inDegree.set(name, 0);
    forwardChildren.set(name, []);
  }
  for (const name of reach) {
    const compiled = nodes.get(name)!;
    for (const portEdges of compiled.outputs) {
      for (const edge of portEdges) {
        if (reach.has(edge.targetNode)) {
          forwardChildren.get(name)!.push(edge.targetNode);
          inDegree.set(
            edge.targetNode,
            (inDegree.get(edge.targetNode) ?? 0) + 1,
          );
        }
      }
    }
  }

  // 3. Depth-first topological order (LIFO ready list, children pushed in reverse connection order)
  const ready: string[] = [entryName];
  const order: string[] = [];
  while (ready.length > 0) {
    const current = ready.pop()!;
    order.push(current);
    const children = forwardChildren.get(current)!;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      const deg = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, deg);
      if (deg === 0) {
        ready.push(child);
      }
    }
  }

  // 4. Compute ancestor sets within reach and verify $('X') back-references are strict ancestors
  const ancestors = new Map<string, Set<string>>();
  for (const name of order) {
    ancestors.set(name, new Set());
  }
  for (const name of order) {
    const myAncestors = ancestors.get(name)!;
    for (const child of forwardChildren.get(name)!) {
      const childAnc = ancestors.get(child)!;
      childAnc.add(name);
      for (const a of myAncestors) {
        childAnc.add(a);
      }
    }
  }

  for (const name of order) {
    const refs = nodeBackRefs.get(name) ?? [];
    const myAnc = ancestors.get(name)!;
    for (const refNode of refs) {
      if (!myAnc.has(refNode)) {
        throw new NotchDiagnosticError({
          code: "WF_NON_ANCESTOR_REF",
          message: `Node "${name}" references "$('${refNode}')", which is not an ancestor of "${name}"`,
          location: `nodes.${name}.params`,
          hint: `$('${refNode}') can only reference an upstream ancestor node.`,
        });
      }
    }
  }

  // 5. Compute release[n] = last index in order that reads n (edge consumer or $('n'))
  const indexInOrder = new Map<string, number>();
  for (let i = 0; i < order.length; i++) {
    indexInOrder.set(order[i]!, i);
  }

  const release: Record<string, number> = {};
  for (let i = 0; i < order.length; i++) {
    const name = order[i]!;
    let lastReader = i;
    for (const child of forwardChildren.get(name)!) {
      const childIdx = indexInOrder.get(child)!;
      if (childIdx > lastReader) lastReader = childIdx;
    }
    for (const reader of nodes.get(name)!.backReferencedBy) {
      const readerIdx = indexInOrder.get(reader);
      if (readerIdx !== undefined && readerIdx > lastReader) {
        lastReader = readerIdx;
      }
    }
    release[name] = lastReader;
  }

  return { entryNode: entryName, order, release };
}

function assertAcyclicWithPath(
  workflowName: string,
  nodes: Map<string, ICompiledNode>,
): void {
  // 0 = unvisited, 1 = visiting (on stack), 2 = done
  const state = new Map<string, number>();
  const path: string[] = [];

  const dfs = (name: string): void => {
    state.set(name, 1);
    path.push(name);
    const compiled = nodes.get(name)!;
    for (const portEdges of compiled.outputs) {
      for (const edge of portEdges) {
        const targetState = state.get(edge.targetNode) ?? 0;
        if (targetState === 1) {
          const cycleStart = path.indexOf(edge.targetNode);
          const cyclePath = [...path.slice(cycleStart), edge.targetNode].join(
            " -> ",
          );
          throw new NotchDiagnosticError({
            code: "WF_CYCLE",
            message: `Workflow "${workflowName}": graph contains a cycle (${cyclePath})`,
            location: `nodes.${edge.targetNode}`,
            hint: "Remove the back-edge so execution forms a DAG.",
          });
        }
        if (targetState === 0) {
          dfs(edge.targetNode);
        }
      }
    }
    path.pop();
    state.set(name, 2);
  };

  for (const name of nodes.keys()) {
    if ((state.get(name) ?? 0) === 0) {
      dfs(name);
    }
  }
}

function compileAndValidateParams(
  nodeName: string,
  schema: IActionSchema,
  params: JsonObject,
  cache: Map<string, unknown>,
  errors: IDiagnosticOptions[],
): void {
  const walk = (
    value: unknown,
    pathSuffix: string,
    isStatic: boolean,
  ): void => {
    if (typeof value === "string") {
      try {
        const ast = compileExpression(value);
        if (ast) {
          cache.set(value, ast);
          if (isStatic) {
            assertStaticExpression(
              value,
              `nodes.${nodeName}.params${pathSuffix}`,
            );
          }
        }
      } catch (err) {
        if (err instanceof NotchDiagnosticError) {
          errors.push({
            code: err.code,
            message: `Invalid expression in node "${nodeName}"${pathSuffix}: ${err.message}`,
            location: `nodes.${nodeName}.params${pathSuffix}`,
            ...(err.hint ? { hint: err.hint } : {}),
          });
        } else {
          errors.push({
            code: "WF_INVALID_EXPR",
            message: `Invalid expression in node "${nodeName}"${pathSuffix}: ${err instanceof Error ? err.message : String(err)}`,
            location: `nodes.${nodeName}.params${pathSuffix}`,
            hint: "Check ={{ ... }} syntax and avoid blocked properties.",
          });
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${pathSuffix}[${i}]`, isStatic));
      return;
    }
    if (typeof value === "object" && value !== null) {
      for (const [k, v] of Object.entries(value)) {
        walk(v, `${pathSuffix}.${k}`, isStatic);
      }
    }
  };

  for (const [paramName, paramVal] of Object.entries(params)) {
    const paramSchema = schema.params[paramName];
    const isStatic = Boolean(paramSchema?.static);
    walk(paramVal, `.${paramName}`, isStatic);
  }
}

function assertNoDuplicateWebhooks(
  workflowName: string,
  nodes: Map<string, ICompiledNode>,
): void {
  const webhookPaths = new Map<string, string>();
  for (const [nodeName, compiled] of nodes.entries()) {
    const params = compiled.definition.params ?? {};
    if (compiled.schema.kind === "webhook" && typeof params.path === "string") {
      const normalized = params.path.startsWith("/")
        ? params.path
        : `/${params.path}`;
      const existing = webhookPaths.get(normalized);
      if (existing) {
        throw new NotchDiagnosticError({
          code: "WF_DUPLICATE_WEBHOOK",
          message: `Duplicate webhook route "${normalized}" in workflow "${workflowName}"`,
          location: `nodes.${nodeName}.params.path`,
          hint: `Route "${normalized}" is already bound by node "${existing}". Use a distinct webhook path.`,
        });
      }
      webhookPaths.set(normalized, nodeName);
    }
  }
}

function resolvePortIndex(
  nodeName: string,
  portNames: readonly string[],
  portRef: string | number,
  direction: "input" | "output",
): number {
  if (typeof portRef === "number") {
    if (
      !Number.isInteger(portRef) ||
      portRef < 0 ||
      portRef >= portNames.length
    ) {
      throw new NotchDiagnosticError({
        code: "WF_INVALID_PORT",
        message: `Node "${nodeName}": ${direction} port index ${portRef} out of range (0..${Math.max(0, portNames.length - 1)})`,
        location: `nodes.${nodeName}`,
        hint:
          portNames.length > 0
            ? `Available ${direction}s: ${portNames.join(", ")}`
            : `Node "${nodeName}" has no ${direction} ports.`,
      });
    }
    return portRef;
  }

  const idx = portNames.indexOf(portRef);
  if (idx === -1) {
    const suggestion = didYouMean(portRef, portNames);
    throw new NotchDiagnosticError({
      code: "WF_INVALID_PORT",
      message: `Node "${nodeName}": unknown ${direction} port "${portRef}"`,
      location: `nodes.${nodeName}`,
      hint: suggestion
        ? `Did you mean "${suggestion}"? Available ${direction}s: ${portNames.join(", ")}`
        : `Available ${direction}s: ${portNames.join(", ")}`,
    });
  }
  return idx;
}
