/**
 * Stack-based `v1` workflow execution engine with zero-retention memory forwarding,
 * multi-input merge waiting, exponential-backoff transient retries, error routing,
 * and atomic secret-redacted `.log` streaming.
 *
 * @module @notch/core/engine
 */

import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  addPairedItemLineage,
  assignPairedItems,
  compileWorkflowFromFile,
  type ICompiledNode,
  type ICompiledWorkflow,
  type IExecuteData,
  type INodeExecutionData,
  type INodeExecutionError,
  type ISourceData,
  type JsonValue,
  NotchDiagnosticError,
} from "@notch/workflow";
import { ExecuteContext, TriggerContext } from "../context/index.ts";
import { ExecutionLogWriter } from "../logging/index.ts";
import type { NodeRegistry } from "../registry/index.ts";

/** Execution status of a completed workflow run. */
export type WorkflowRunStatus = "success" | "error" | "canceled";

/** Summary returned when a workflow run finishes. */
export interface IWorkflowRunResult {
  /** `true` if the run succeeded without an unhandled workflow error. */
  ok: boolean;
  /** Unique execution run ID. */
  runId: string;
  /** Final execution status. */
  status: WorkflowRunStatus;
  /** Name of the last node that executed. */
  lastNodeExecuted?: string;
  /** Output items from the final executed node. */
  data: INodeExecutionData[][];
  /** Error details if `status === "error"`. */
  error?: INodeExecutionError;
  /** Ordered list of node names executed during the run. */
  executedNodes: string[];
  /** Node names whose outputs were evicted early via zero-retention forwarding. */
  evictedNodes: string[];
}

/** Lifecycle hooks and runtime options for `WorkflowExecute.run()`. */
export interface IWorkflowExecuteOptions {
  /** Optional explicit run ID (defaults to `crypto.randomUUID()`). */
  runId?: string;
  /** Optional single start node override (e.g., from a trigger/webhook or `--node`). */
  startNode?: string;
  /** Optional initial items fed into the start node. */
  initialData?: INodeExecutionData[][];
  /** Optional destination node to stop after (for isolated testing). */
  destinationNode?: string;
  /** Environment variables exposed as `$env`. */
  env?: Record<string, string | undefined>;
  /** Credential map exposed as `$creds`. */
  creds?: Record<string, JsonValue>;
  /** Optional external abort signal for cooperative cancellation. */
  abortSignal?: AbortSignal;
  /** Optional run-level timeout in milliseconds. */
  executionTimeoutMs?: number;
  /** Optional custom log writer (auto-created from `workflow.log` if omitted). */
  logWriter?: ExecutionLogWriter;
  /** Called before each node executes. */
  onNodeStart?: (nodeName: string) => void;
  /** Called after each node finishes. */
  onNodeFinish?: (
    nodeName: string,
    status: "success" | "error" | "skipped",
    items: INodeExecutionData[][],
  ) => void;
  /** Called when the workflow stops due to an unhandled node error. */
  onWorkflowError?: (result: IWorkflowRunResult) => Promise<void> | void;
  /** Called when a node (such as `respondToWebhook`) sends an HTTP response. */
  onSendResponse?: (response: {
    status?: number;
    headers?: Record<string, string>;
    body?: JsonValue;
  }) => void;
  /** Active canonical workflow file paths on the call stack (recursion guard). */
  workflowCallStack?: string[];
  /** Maximum allowed sub-workflow nesting depth (default `10`). */
  maxSubWorkflowDepth?: number;
}

interface StackEntry {
  node: ICompiledNode;
  data: IExecuteData;
}

interface WaitingEntry {
  node: ICompiledNode;
  main: (INodeExecutionData[] | null)[];
  source: (ISourceData | null)[];
}

/**
 * Core execution engine driving compiled Notch workflows.
 */
export class WorkflowExecute {
  constructor(private readonly registry: NodeRegistry) {}

  /**
   * Executes a compiled workflow graph from start/trigger nodes to completion.
   *
   * @param workflow - Compiled workflow graph.
   * @param options - Execution options and lifecycle hooks.
   * @returns Structured run result.
   */
  async run(
    workflow: ICompiledWorkflow,
    options: IWorkflowExecuteOptions = {},
  ): Promise<IWorkflowRunResult> {
    const runId = options.runId ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const rawEnv = options.env ?? process.env;
    const env: Record<string, string | undefined> = {};
    if (workflow.env) {
      for (const key of workflow.env) {
        if (rawEnv[key] !== undefined) {
          env[key] = rawEnv[key];
        }
      }
    }
    const creds = options.creds ?? {};
    const maxDepth = Math.max(1, options.maxSubWorkflowDepth ?? 10);
    const parentStack = options.workflowCallStack ?? [];
    const currentStack = [...parentStack];

    if (workflow.sourcePath) {
      const realSource = await realpath(workflow.sourcePath);
      if (currentStack.includes(realSource)) {
        throw new NotchDiagnosticError({
          message: `Sub-workflow recursion detected: ${[...currentStack, realSource].join(" -> ")}`,
          location: realSource,
          hint: "Break the cycle between sub-workflows so calls form a DAG.",
        });
      }
      if (currentStack.length >= maxDepth) {
        throw new NotchDiagnosticError({
          message: `Exceeded maximum sub-workflow depth (${maxDepth})`,
          location: realSource,
          hint: "Reduce sub-workflow nesting depth or increase maxSubWorkflowDepth.",
        });
      }
      currentStack.push(realSource);
    }

    const controller = new AbortController();
    const timeoutId =
      options.executionTimeoutMs !== undefined
        ? setTimeout(
            () => controller.abort(new Error("Workflow execution timed out")),
            options.executionTimeoutMs,
          )
        : undefined;

    const onExternalAbort = () =>
      controller.abort(options.abortSignal?.reason ?? new Error("Canceled"));
    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        onExternalAbort();
      } else {
        options.abortSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    const logWriter =
      options.logWriter ??
      (workflow.log
        ? new ExecutionLogWriter(workflow.log, workflow.logMaxMB, env, creds)
        : undefined);

    const stack: StackEntry[] = [];
    const waiting = new Map<string, WaitingEntry[]>();
    const nodeOutputs = new Map<string, INodeExecutionData[]>();
    const nodeSources = new Map<string, (ISourceData | null)[]>();
    const remainingConsumers = new Map<string, number>();
    const backRefHolders = new Map<string, Set<string>>();

    let retainAllForLineage = false;
    for (const [name, compiled] of workflow.nodes.entries()) {
      remainingConsumers.set(name, compiled.consumerCount);
      backRefHolders.set(name, new Set(compiled.backReferencedBy));
      if (compiled.backReferencedBy.length > 0) {
        retainAllForLineage = true;
      }
    }

    const startNodeNames = options.startNode
      ? [options.startNode]
      : workflow.startNodes;

    for (const startName of startNodeNames) {
      const startCompiled = workflow.nodes.get(startName);
      if (!startCompiled) {
        throw new Error(
          `Workflow "${workflow.name}": start node "${startName}" not found`,
        );
      }
      const seedMain = options.initialData ?? [[{ json: {} }]];
      stack.push({
        node: startCompiled,
        data: {
          main: seedMain,
          source: seedMain.map(() => null),
        },
      });
    }

    const executedNodes: string[] = [];
    const evictedNodes: string[] = [];
    let lastNodeExecuted: string | undefined;
    let lastOutputData: INodeExecutionData[][] = [];
    let executionCount = 0;

    try {
      while (stack.length > 0 || waiting.size > 0) {
        if (controller.signal.aborted) {
          return this.buildResult({
            ok: false,
            runId,
            status: "canceled",
            ...(lastNodeExecuted !== undefined ? { lastNodeExecuted } : {}),
            data: lastOutputData,
            error: { message: "Workflow execution canceled" },
            executedNodes,
            evictedNodes,
          });
        }

        if (stack.length === 0) {
          const drained = this.drainWaitingNode(workflow, waiting);
          if (!drained) {
            break;
          }
          stack.push(drained);
        }

        const entry = stack.shift()!;
        const nodeName = entry.node.definition.name;

        executionCount++;
        if (executionCount > workflow.maxNodeExecutions) {
          const loopErr: INodeExecutionError = {
            message: `Exceeded maxNodeExecutions (${workflow.maxNodeExecutions}) at node "${nodeName}"`,
            node: nodeName,
          };
          const failedResult = this.buildResult({
            ok: false,
            runId,
            status: "error",
            ...(lastNodeExecuted !== undefined ? { lastNodeExecuted } : {}),
            data: lastOutputData,
            error: loopErr,
            executedNodes,
            evictedNodes,
          });
          await options.onWorkflowError?.(failedResult);
          return failedResult;
        }

        options.onNodeStart?.(nodeName);
        const startTime = performance.now();

        // Stamp pairedItem lineage on incoming items
        const stampedMain = entry.data.main.map((portItems, inputIdx) =>
          portItems ? addPairedItemLineage(portItems, inputIdx) : null,
        );
        const preparedData: IExecuteData = {
          main: stampedMain,
          source: entry.data.source,
        };

        const stepOutcome = await this.executeSingleNode(
          workflow,
          entry.node,
          preparedData,
          {
            runId,
            now,
            env,
            creds,
            abortSignal: controller.signal,
            nodeOutputs,
            nodeSources,
            hasExplicitInitialData: options.initialData !== undefined,
            onSendResponse: options.onSendResponse,
            onExecuteSubWorkflow: async (
              targetPath: string,
              inputItems: INodeExecutionData[],
            ) => {
              if (!isAbsolute(targetPath)) {
                throw new NotchDiagnosticError({
                  message: `Sub-workflow path must be absolute: "${targetPath}"`,
                  location: entry.node.definition.name,
                  hint: "Provide an absolute path to the sub-workflow YAML file.",
                });
              }
              const targetReal = await realpath(targetPath);
              if (currentStack.includes(targetReal)) {
                throw new NotchDiagnosticError({
                  message: `Sub-workflow recursion detected: ${[...currentStack, targetReal].join(" -> ")}`,
                  location: `${entry.node.definition.name} -> ${targetReal}`,
                  hint: "Break the cycle between sub-workflows so calls form a DAG.",
                });
              }
              if (currentStack.length >= maxDepth) {
                throw new NotchDiagnosticError({
                  message: `Exceeded maximum sub-workflow depth (${maxDepth})`,
                  location: `${entry.node.definition.name} -> ${targetReal}`,
                  hint: "Reduce sub-workflow nesting depth or increase maxSubWorkflowDepth.",
                });
              }
              const subWorkflow = await compileWorkflowFromFile(
                targetReal,
                (t) => this.registry.getSchema(t),
              );
              const subResult = await this.run(subWorkflow, {
                initialData: [inputItems],
                env,
                creds,
                abortSignal: controller.signal,
                workflowCallStack: currentStack,
                maxSubWorkflowDepth: maxDepth,
              });
              if (!subResult.ok) {
                throw new Error(
                  subResult.error?.message ??
                    `Sub-workflow "${subWorkflow.name}" failed`,
                );
              }
              return subResult.data[0] ?? [];
            },
          },
        );

        const durationMs = Math.round(performance.now() - startTime);

        if (stepOutcome.error && !stepOutcome.outputs) {
          executedNodes.push(nodeName);
          lastNodeExecuted = nodeName;
          await logWriter?.appendStep({
            runId,
            nodeName,
            status: "error",
            durationMs,
            itemCount: 0,
            detail: stepOutcome.error,
          });
          options.onNodeFinish?.(nodeName, "error", []);

          const failedResult = this.buildResult({
            ok: false,
            runId,
            status: "error",
            lastNodeExecuted,
            data: lastOutputData,
            error: stepOutcome.error,
            executedNodes,
            evictedNodes,
          });
          await options.onWorkflowError?.(failedResult);
          return failedResult;
        }

        const outputs = stepOutcome.outputs ?? [];
        const totalItems = outputs.reduce((sum, port) => sum + port.length, 0);
        executedNodes.push(nodeName);
        lastNodeExecuted = nodeName;
        lastOutputData = outputs;

        // Retain output for downstream consumers / back-references
        const flattened = outputs.flat();
        nodeOutputs.set(nodeName, flattened);
        nodeSources.set(nodeName, preparedData.source);

        // Release upstream outputs that no longer have consumers or back-refs
        this.releaseUpstreamOutputs(
          nodeName,
          preparedData.source,
          entry.node.definition.params,
          remainingConsumers,
          backRefHolders,
          nodeOutputs,
          nodeSources,
          evictedNodes,
          retainAllForLineage,
        );

        await logWriter?.appendStep({
          runId,
          nodeName,
          status: stepOutcome.skipped ? "skipped" : "success",
          durationMs,
          itemCount: totalItems,
          detail: flattened.slice(0, 5),
        });
        options.onNodeFinish?.(
          nodeName,
          stepOutcome.skipped ? "skipped" : "success",
          outputs,
        );

        if (options.destinationNode === nodeName) {
          break;
        }

        // Enqueue downstream nodes in v1 LIFO order
        this.enqueueChildren(workflow, entry.node, outputs, stack, waiting);
      }

      // Evict any remaining intermediate outputs at run completion
      return this.buildResult({
        ok: true,
        runId,
        status: "success",
        ...(lastNodeExecuted !== undefined ? { lastNodeExecuted } : {}),
        data: lastOutputData,
        executedNodes,
        evictedNodes,
      });
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
      if (options.abortSignal) {
        options.abortSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  }

  private async executeSingleNode(
    workflow: ICompiledWorkflow,
    compiled: ICompiledNode,
    executeData: IExecuteData,
    runtime: {
      runId: string;
      now: string;
      env: Record<string, string | undefined>;
      creds: Record<string, JsonValue>;
      abortSignal: AbortSignal;
      nodeOutputs: Map<string, INodeExecutionData[]>;
      nodeSources: Map<string, (ISourceData | null)[]>;
      hasExplicitInitialData: boolean;
      onSendResponse:
        | ((response: {
            status?: number;
            headers?: Record<string, string>;
            body?: JsonValue;
          }) => void)
        | undefined;
      onExecuteSubWorkflow: (
        workflowPath: string,
        inputItems: INodeExecutionData[],
      ) => Promise<INodeExecutionData[]>;
    },
  ): Promise<{
    outputs?: INodeExecutionData[][];
    error?: INodeExecutionError;
    skipped?: boolean;
  }> {
    const nodeName = compiled.definition.name;
    const inputCounts = executeData.main.map((port) => port?.length ?? 0);

    // Disabled or already-seeded trigger/webhook pass-through
    if (
      compiled.definition.disabled ||
      compiled.schema.kind === "webhook" ||
      (compiled.schema.kind === "trigger" && runtime.hasExplicitInitialData)
    ) {
      const passThrough = executeData.main.map((port) => port ?? []);
      return {
        outputs: assignPairedItems(passThrough, inputCounts),
        skipped: compiled.definition.disabled ?? false,
      };
    }

    // One-shot trigger invocation (e.g. `manual` during `notch run`)
    if (compiled.schema.kind === "trigger") {
      const registeredTrigger = this.registry.get(compiled.definition.type);
      if (!registeredTrigger?.implementation.trigger) {
        const passThrough = executeData.main.map((port) => port ?? []);
        return { outputs: assignPairedItems(passThrough, inputCounts) };
      }

      let emitted: INodeExecutionData[][] | undefined;
      let triggerError: Error | undefined;
      const ctx = new TriggerContext({
        node: compiled,
        mode: "manual",
        abortSignal: runtime.abortSignal,
        creds: runtime.creds,
        onEmit: (data) => {
          if (emitted === undefined) {
            emitted = data;
          }
        },
        onError: (err) => {
          triggerError = err;
        },
      });

      const handle = await registeredTrigger.implementation.trigger.call(ctx);
      await handle.manualTriggerFunction?.();
      await handle.closeFunction?.();
      if (triggerError) {
        return { error: normalizeError(triggerError, nodeName) };
      }
      return { outputs: emitted ?? [[]] };
    }

    const registered = this.registry.get(compiled.definition.type);
    if (!registered || !registered.implementation.execute) {
      return {
        error: {
          message: `Node type "${compiled.definition.type}" has no execute() implementation`,
          node: nodeName,
        },
      };
    }

    const retryConfig = compiled.definition.retry;
    const maxTries = retryConfig?.retryOnFail
      ? Math.min(5, Math.max(1, retryConfig.maxTries ?? 3))
      : 1;
    const baseDelayMs = Math.min(
      10000,
      Math.max(0, retryConfig?.waitBetweenTries ?? 500),
    );

    let lastError: INodeExecutionError | undefined;

    for (let attempt = 0; attempt < maxTries; attempt++) {
      if (runtime.abortSignal.aborted) {
        return {
          error: { message: "Aborted during node execution", node: nodeName },
        };
      }

      const ctx = new ExecuteContext({
        node: compiled,
        executeData,
        runId: runtime.runId,
        now: runtime.now,
        maxBinaryBytes: workflow.maxBinaryBytes,
        abortSignal: runtime.abortSignal,
        env: runtime.env,
        creds: runtime.creds,
        getNodeOutput: (name) => runtime.nodeOutputs.get(name),
        getNodeSource: (name) => runtime.nodeSources.get(name),
        ...(runtime.onSendResponse
          ? { onSendResponse: runtime.onSendResponse }
          : {}),
        onExecuteSubWorkflow: runtime.onExecuteSubWorkflow,
        expressionCache: workflow.parsedExpressions,
      });

      try {
        const rawOutputs = await registered.implementation.execute.call(ctx);
        await ctx.runCloseFunctions();

        if (rawOutputs === null) {
          return { outputs: compiled.outputs.map(() => []) };
        }

        let normalized = assignPairedItems(rawOutputs, inputCounts);
        if (
          compiled.definition.alwaysOutputData &&
          normalized.every((port) => port.length === 0)
        ) {
          normalized = [[{ json: {}, pairedItem: { item: 0 } }]];
        }
        return { outputs: normalized };
      } catch (err) {
        await ctx.runCloseFunctions().catch(() => undefined);
        lastError = normalizeError(err, nodeName);

        const canRetry =
          attempt + 1 < maxTries && isTransientError(err, lastError);
        if (canRetry) {
          const backoffMs = computeExponentialBackoff(baseDelayMs, attempt);
          await sleepWithAbort(backoffMs, runtime.abortSignal);
          continue;
        }
        break;
      }
    }

    const finalError: INodeExecutionError = lastError ?? {
      message: "Unknown node execution error",
      node: nodeName,
    };

    const errorPolicy = compiled.definition.onError ?? "stop";
    if (
      errorPolicy === "continue" ||
      errorPolicy === ("continueRegularOutput" as string)
    ) {
      const passThrough = executeData.main[0] ?? [];
      return {
        outputs: [passThrough],
        error: finalError,
      };
    }

    if (
      errorPolicy === "error" ||
      errorPolicy === ("continueErrorOutput" as string)
    ) {
      const inputItems = executeData.main[0] ?? [{ json: {} }];
      const errorPortIndex = Math.max(1, compiled.outputs.length - 1);
      const outputs: INodeExecutionData[][] = Array.from(
        { length: errorPortIndex + 1 },
        () => [],
      );
      outputs[errorPortIndex] = inputItems.map((item, idx) => ({
        json: {
          ...item.json,
          error: finalError.message,
        },
        error: finalError,
        pairedItem: { item: idx },
      }));
      return { outputs, error: finalError };
    }

    return { error: finalError };
  }

  private enqueueChildren(
    workflow: ICompiledWorkflow,
    sourceNode: ICompiledNode,
    outputs: INodeExecutionData[][],
    stack: StackEntry[],
    waiting: Map<string, WaitingEntry[]>,
  ): void {
    const toUnshift: StackEntry[] = [];

    for (
      let outputIdx = 0;
      outputIdx < sourceNode.outputs.length;
      outputIdx++
    ) {
      const portItems = outputs[outputIdx];
      if (!portItems || portItems.length === 0) {
        continue;
      }

      const edges = sourceNode.outputs[outputIdx] ?? [];
      for (const edge of edges) {
        const targetNode = workflow.nodes.get(edge.targetNode);
        if (!targetNode) {
          continue;
        }

        const sourceMeta: ISourceData = {
          previousNode: sourceNode.definition.name,
          previousNodeOutput: outputIdx,
        };

        if (targetNode.inputCount <= 1) {
          toUnshift.push({
            node: targetNode,
            data: {
              main: [portItems],
              source: [sourceMeta],
            },
          });
          continue;
        }

        // Multi-input merge node: park in waiting until all inputs arrive
        let entries = waiting.get(edge.targetNode);
        if (!entries) {
          entries = [];
          waiting.set(edge.targetNode, entries);
        }

        let slot = entries.find(
          (candidate) => candidate.main[edge.targetInputIndex] === null,
        );
        if (!slot) {
          slot = {
            node: targetNode,
            main: Array.from({ length: targetNode.inputCount }, () => null),
            source: Array.from({ length: targetNode.inputCount }, () => null),
          };
          entries.push(slot);
        }

        slot.main[edge.targetInputIndex] = portItems;
        slot.source[edge.targetInputIndex] = sourceMeta;

        const allInputsReady = slot.main.every((port) => port !== null);
        if (allInputsReady) {
          const idx = entries.indexOf(slot);
          if (idx !== -1) {
            entries.splice(idx, 1);
          }
          if (entries.length === 0) {
            waiting.delete(edge.targetNode);
          }
          toUnshift.push({
            node: targetNode,
            data: {
              main: slot.main,
              source: slot.source,
            },
          });
        }
      }
    }

    // Unshift in reverse order so the first edge executes first (v1 depth-first)
    for (let i = toUnshift.length - 1; i >= 0; i--) {
      stack.unshift(toUnshift[i]!);
    }
  }

  private releaseUpstreamOutputs(
    currentNodeName: string,
    sources: (ISourceData | null)[],
    _params: unknown,
    remainingConsumers: Map<string, number>,
    backRefHolders: Map<string, Set<string>>,
    nodeOutputs: Map<string, INodeExecutionData[]>,
    nodeSources: Map<string, (ISourceData | null)[]>,
    evictedNodes: string[],
    retainAllForLineage: boolean,
  ): void {
    const touchedUpstreams = new Set<string>();

    for (const src of sources) {
      if (!src) continue;
      const prev = src.previousNode;
      touchedUpstreams.add(prev);
      const rem = remainingConsumers.get(prev);
      if (rem !== undefined && rem > 0) {
        remainingConsumers.set(prev, rem - 1);
      }
    }

    for (const [upstreamName, holders] of backRefHolders.entries()) {
      if (holders.delete(currentNodeName)) {
        touchedUpstreams.add(upstreamName);
      }
    }

    if (retainAllForLineage) {
      return;
    }

    for (const upstreamName of touchedUpstreams) {
      const rem = remainingConsumers.get(upstreamName) ?? 0;
      const holders = backRefHolders.get(upstreamName)?.size ?? 0;
      if (rem === 0 && holders === 0 && nodeOutputs.has(upstreamName)) {
        nodeOutputs.delete(upstreamName);
        nodeSources.delete(upstreamName);
        evictedNodes.push(upstreamName);
      }
    }
  }

  private drainWaitingNode(
    _workflow: ICompiledWorkflow,
    waiting: Map<string, WaitingEntry[]>,
  ): StackEntry | undefined {
    for (const [nodeName, entries] of waiting.entries()) {
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]!;
        const populatedCount = entry.main.filter(
          (port) => port !== null && port.length > 0,
        ).length;

        if (populatedCount >= 1) {
          entries.splice(i, 1);
          if (entries.length === 0) {
            waiting.delete(nodeName);
          }
          return {
            node: entry.node,
            data: {
              main: entry.main.map((port) => port ?? []),
              source: entry.source,
            },
          };
        }
      }
    }
    waiting.clear();
    return undefined;
  }

  private buildResult(params: IWorkflowRunResult): IWorkflowRunResult {
    return params;
  }
}

function normalizeError(err: unknown, nodeName: string): INodeExecutionError {
  if (err instanceof Error) {
    const maybeCode = (err as { code?: string | number }).code;
    const maybeTransient = (err as { transient?: boolean }).transient;
    const result: INodeExecutionError = {
      message: err.message,
      node: nodeName,
    };
    if (maybeCode !== undefined) {
      result.code = maybeCode;
    }
    if (maybeTransient !== undefined) {
      result.transient = maybeTransient;
    }
    return result;
  }
  return {
    message: String(err),
    node: nodeName,
  };
}

function isTransientError(
  err: unknown,
  normalized: INodeExecutionError,
): boolean {
  if (normalized.transient === true) {
    return true;
  }
  const code = normalized.code;
  if (
    code === 429 ||
    (typeof code === "number" && code >= 500 && code < 600) ||
    code === "ETIMEDOUT" ||
    code === "ECONNRESET" ||
    code === "ECONNREFUSED" ||
    code === "EAI_AGAIN"
  ) {
    return true;
  }
  if (
    err instanceof Error &&
    /429|timeout|ECONNRESET|ETIMEDOUT/i.test(err.message)
  ) {
    return true;
  }
  return false;
}

function computeExponentialBackoff(
  baseDelayMs: number,
  attempt: number,
): number {
  const exp = baseDelayMs * 2 ** attempt;
  const jitter = Math.floor(exp * 0.2 * Math.random());
  return exp + jitter;
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
