/**
 * Static-order v1 workflow execution engine (`D.3`): deterministic topological
 * execution, zero-retention payload/binary eviction, buffered atomic state commit,
 * sub-workflow recursion & output resolution, and non-throwing `run()` results.
 *
 * @module @notch/core/engine
 */

import { dirname } from "node:path";
import type { HttpResponse, Item, JsonValue } from "@notch/node-api";
import {
  compileWorkflowFromFile,
  type ICompiledWorkflow,
} from "@notch/workflow";
import { RunContext, TriggerContext } from "../context/index.ts";
import {
  buildSecretList,
  ExecutionLogWriter,
  redactLogValue,
  redactText,
} from "../logging/index.ts";
import type { NodeRegistry } from "../registry/index.ts";
import {
  BinaryStore,
  type ItemOrigin,
  LineageStore,
  StateStore,
} from "../storage/index.ts";
import { gatherNodeInputs, selectEntryPlan } from "./ExecutionPlan.ts";
import { invokeActionNode } from "./NodeInvoker.ts";
import {
  type IPathResolutionContext,
  resolveNotchPath,
} from "./ParamResolver.ts";

const maxSubWorkflowDepth = 10;

/** Summary entry for a single node in a completed run. */
export interface INodeRunSummary {
  name: string;
  status: "success" | "skipped" | "failed" | "canceled";
  ms: number;
  itemsIn: number;
  itemsOut: number;
}

/** Redacted input/output port snapshot captured for a single node during editor test runs. */
export interface INodeIoSnapshot {
  inputs: Record<string, Item[]>;
  outputs: Record<string, Item[]>;
}

/** Options passed to `WorkflowExecutor.run()`. */
export interface IWorkflowRunOptions {
  /** Entry trigger or webhook node name (defaults to first entry node). */
  startNode?: string;
  /** Initial items emitted by the trigger or webhook entry node. */
  initialData?: Item[][];
  /** External environment override (filtered by `workflow.env`). */
  env?: Record<string, string | undefined>;
  /** Secrets/credentials map from `~/.notch/secrets.yaml`. */
  creds?: Record<string, JsonValue>;
  /** External cancellation signal. */
  abortSignal?: AbortSignal;
  /** Optional home directory override for `@data/` and `state/`. */
  homeDir?: string;
  /** Optional log writer override. */
  logWriter?: ExecutionLogWriter;
  /** Callback for `ctx.respond()`. */
  onSendResponse?: (response: HttpResponse) => void;
  /** Sub-workflow call stack for cycle & depth enforcement. */
  workflowCallStack?: string[];
  /** Prevents recursive `errorWorkflow` invocations. */
  isErrorWorkflow?: boolean;
  /**
   * Ephemeral in-memory pinned outputs supplied by the editor platform.
   * When present, matching nodes emit these items instead of executing.
   * Never persisted to workflow YAML.
   */
  pinnedOutputs?: Record<string, Record<string, Item[]>>;
  /**
   * When `true`, captures secret-redacted per-node input/output snapshots on
   * the run result for editor inspection. Defaults to `false` so production
   * daemon runs retain zero-retention eviction.
   */
  captureNodeOutputs?: boolean;
}

/** Non-throwing structured result returned by `WorkflowExecutor.run()`. */
export interface IWorkflowRunResult {
  runId: string;
  ok: boolean;
  status: "success" | "error" | "canceled";
  abandoned?: boolean;
  handledErrors: number;
  error?: { message: string; node?: string; code?: string | number };
  outputs: Item[][];
  nodes: INodeRunSummary[];
  executedNodes: string[];
  evictedNodes: string[];
  /** Present only when `captureNodeOutputs: true`. All values are secret-redacted. */
  nodeOutputs?: Record<string, INodeIoSnapshot>;
}

/** Options passed to `WorkflowExecutor.runSingleNode()`. */
export interface ISingleNodeRunOptions {
  /** Input items keyed by input port name. */
  inputPorts?: Record<string, Item[]>;
  /** Optional upstream flat outputs for `$('NodeName')` back-references. */
  upstreamOutputs?: Record<string, Item[]>;
  /** External environment override (filtered by `workflow.env`). */
  env?: Record<string, string | undefined>;
  /** Secrets/credentials map from `~/.notch/secrets.yaml`. */
  creds?: Record<string, JsonValue>;
  /** External cancellation signal. */
  abortSignal?: AbortSignal;
  /** Optional home directory override for `@data/` and `state/`. */
  homeDir?: string;
}

/** Non-throwing structured result returned by `WorkflowExecutor.runSingleNode()`. */
export interface ISingleNodeRunResult {
  runId: string;
  ok: boolean;
  status: "success" | "failed" | "canceled";
  ms: number;
  itemsIn: number;
  itemsOut: number;
  inputs: Record<string, Item[]>;
  outputs: Record<string, Item[]>;
  error?: { message: string; node: string; code?: string | number };
}

/**
 * Deterministic static-order v1 workflow executor.
 */
export class WorkflowExecutor {
  constructor(private readonly registry: NodeRegistry) {}

  /**
   * Executes `workflow` from its entry node in compile-time topological order.
   * Never throws for anything occurring after compilation.
   */
  async run(
    workflow: ICompiledWorkflow,
    options: IWorkflowRunOptions = {},
  ): Promise<IWorkflowRunResult> {
    const runId = crypto.randomUUID();
    const now = new Date().toISOString();
    const nodesSummary: INodeRunSummary[] = [];
    const executedNodes: string[] = [];
    const evictedNodes: string[] = [];
    let handledErrors = 0;

    // Enforce state concurrency invariant (T-207)
    for (const compiled of workflow.nodes.values()) {
      if (
        compiled.schema.capabilities?.includes("state") &&
        workflow.maxConcurrency > 1
      ) {
        return {
          runId,
          ok: false,
          status: "error",
          handledErrors: 0,
          error: {
            message: `Workflow "${workflow.name}" uses stateful node "${compiled.definition.name}" and must have maxConcurrency: 1`,
            node: compiled.definition.name,
          },
          outputs: [],
          nodes: [],
          executedNodes: [],
          evictedNodes: [],
        };
      }
    }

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
    const extraSecrets: string[] = [];
    for (const compiled of workflow.nodes.values()) {
      for (const [paramName, paramSchema] of Object.entries(
        compiled.schema.params,
      )) {
        if (paramSchema.secret) {
          const val = compiled.definition.params?.[paramName];
          if (typeof val === "string" && !val.trim().startsWith("={{")) {
            extraSecrets.push(val);
          }
        }
      }
    }
    const secretList = buildSecretList(env, creds, extraSecrets);

    const pathCtx: IPathResolutionContext = {
      workflowName: workflow.name,
      ...(workflow.sourcePath
        ? { workflowSourcePath: workflow.sourcePath }
        : {}),
      ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    };
    const resolvedLogPath =
      !options.logWriter && workflow.log
        ? resolveNotchPath(workflow.log, pathCtx)
        : undefined;
    const logWriter =
      options.logWriter ??
      (resolvedLogPath
        ? ExecutionLogWriter.forPath(
            resolvedLogPath,
            workflow.logMaxMB,
            env,
            creds as Record<string, never>,
            extraSecrets,
          )
        : undefined);

    const runController = new AbortController();
    const workflowTimeout = setTimeout(
      () => runController.abort(),
      workflow.timeoutMs,
    );
    const onExternalAbort = () => runController.abort();
    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        runController.abort();
      } else {
        options.abortSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    const binaryStore = new BinaryStore(
      workflow.maxBinaryBytes,
      workflow.maxRunBinaryBytes,
    );
    const stateStore = new StateStore(workflow.name, options.homeDir, false);
    const lineageStore = new LineageStore();
    const nodePortOutputs = new Map<string, Record<string, Item[]>>();
    const nodeFlatOutputs = new Map<string, Item[]>();
    const capturedNodeOutputs: Record<string, INodeIoSnapshot> | undefined =
      options.captureNodeOutputs ? {} : undefined;
    const captureIo = (
      name: string,
      inputs: Record<string, Item[]>,
      outputs: Record<string, Item[]>,
    ) => {
      if (!capturedNodeOutputs) return;
      capturedNodeOutputs[name] = {
        inputs: redactLogValue(inputs, secretList) as Record<string, Item[]>,
        outputs: redactLogValue(outputs, secretList) as Record<string, Item[]>,
      };
    };
    const withCaptured = (res: IWorkflowRunResult): IWorkflowRunResult =>
      capturedNodeOutputs ? { ...res, nodeOutputs: capturedNodeOutputs } : res;

    let responded = false;
    const handleRespond = (res: HttpResponse) => {
      if (responded) return;
      responded = true;
      options.onSendResponse?.(res);
    };

    try {
      const plan = selectEntryPlan(workflow, options.startNode);
      const planOrderSet = new Set(plan.order);
      const releaseByIndex = new Map<number, string[]>();
      for (const [nodeName, relIdx] of Object.entries(plan.release)) {
        const list = releaseByIndex.get(relIdx) ?? [];
        list.push(nodeName);
        releaseByIndex.set(relIdx, list);
      }

      const retainAllForLineage = Array.from(workflow.nodes.values()).some(
        (n) => n.backReferencedBy.length > 0,
      );

      let lastNodeOutput: Item[][] = [];
      let lastNonEmptyOutput: Item[][] = [];

      for (let i = 0; i < plan.order.length; i++) {
        if (runController.signal.aborted) {
          return {
            runId,
            ok: false,
            status: "canceled",
            handledErrors,
            error: { message: "Workflow execution canceled" },
            outputs: lastNonEmptyOutput,
            nodes: nodesSummary,
            executedNodes,
            evictedNodes,
          };
        }

        const nodeName = plan.order[i]!;
        const compiled = workflow.nodes.get(nodeName)!;
        const startMs = Date.now();
        const isEntry = i === 0;
        const firstInputPort = compiled.resolvedInputs?.[0] ?? "main";
        const firstOutputPort = compiled.resolvedOutputs?.[0] ?? "main";

        let inputPorts: Record<string, Item[]> = {};
        let inputOrigins: Record<string, ItemOrigin[]> = {};
        let itemsIn = 0;

        if (!isEntry) {
          const gathered = gatherNodeInputs(
            workflow,
            nodeName,
            planOrderSet,
            nodePortOutputs,
          );
          inputPorts = gathered.inputPorts;
          inputOrigins = gathered.inputOrigins;
          itemsIn = gathered.totalItemsIn;
        } else if (options.initialData) {
          const initialItems = options.initialData[0] ?? [];
          inputPorts[firstInputPort] = initialItems;
          itemsIn = initialItems.length;
        }

        // Ephemeral in-memory pinned output override supplied by the platform UI
        const pinnedForNode = options.pinnedOutputs?.[nodeName];
        if (pinnedForNode) {
          const outNames = compiled.resolvedOutputs ?? ["main"];
          const pinnedPorts: Record<string, Item[]> = {};
          for (const outName of outNames) {
            pinnedPorts[outName] = pinnedForNode[outName] ?? [];
          }
          const outArrays = outNames.map((n) => pinnedPorts[n] ?? []);
          const itemsOut = outArrays.reduce((sum, arr) => sum + arr.length, 0);
          nodePortOutputs.set(nodeName, pinnedPorts);
          nodeFlatOutputs.set(nodeName, outArrays.flat());
          lineageStore.recordNodeOutputs(
            nodeName,
            outArrays,
            inputPorts,
            inputOrigins,
          );
          captureIo(nodeName, inputPorts, pinnedPorts);
          executedNodes.push(nodeName);
          lastNodeOutput = outArrays;
          if (itemsOut > 0) lastNonEmptyOutput = outArrays;
          nodesSummary.push({
            name: nodeName,
            status: "success",
            ms: Date.now() - startMs,
            itemsIn,
            itemsOut,
          });
          this.releaseAtStep(
            i,
            releaseByIndex,
            retainAllForLineage,
            nodePortOutputs,
            nodeFlatOutputs,
            binaryStore,
            evictedNodes,
          );
          continue;
        }

        // Skip non-entry nodes when every input port is empty
        if (!isEntry && itemsIn === 0) {
          const emptyPorts: Record<string, Item[]> = {};
          for (const outName of compiled.resolvedOutputs ?? ["main"]) {
            emptyPorts[outName] = [];
          }
          nodePortOutputs.set(nodeName, emptyPorts);
          nodeFlatOutputs.set(nodeName, []);
          captureIo(nodeName, inputPorts, emptyPorts);
          nodesSummary.push({
            name: nodeName,
            status: "skipped",
            ms: Date.now() - startMs,
            itemsIn: 0,
            itemsOut: 0,
          });
          await logWriter?.appendStep({
            runId,
            workflow: workflow.name,
            nodeName,
            status: "skipped",
            durationMs: Date.now() - startMs,
            itemCount: 0,
          });
          this.releaseAtStep(
            i,
            releaseByIndex,
            retainAllForLineage,
            nodePortOutputs,
            nodeFlatOutputs,
            binaryStore,
            evictedNodes,
          );
          continue;
        }

        // Disabled node forwards first input port to first output port
        if (compiled.definition.disabled) {
          const forwarded = inputPorts[firstInputPort] ?? [{ json: {} }];
          const outPorts: Record<string, Item[]> = {};
          for (const outName of compiled.resolvedOutputs ?? ["main"]) {
            outPorts[outName] = outName === firstOutputPort ? forwarded : [];
          }
          nodePortOutputs.set(nodeName, outPorts);
          nodeFlatOutputs.set(nodeName, forwarded);
          captureIo(nodeName, inputPorts, outPorts);
          lineageStore.recordNodeOutputs(
            nodeName,
            (compiled.resolvedOutputs ?? ["main"]).map(
              (n) => outPorts[n] ?? [],
            ),
            inputPorts,
            inputOrigins,
          );
          executedNodes.push(nodeName);
          nodesSummary.push({
            name: nodeName,
            status: "success",
            ms: Date.now() - startMs,
            itemsIn,
            itemsOut: forwarded.length,
          });
          this.releaseAtStep(
            i,
            releaseByIndex,
            retainAllForLineage,
            nodePortOutputs,
            nodeFlatOutputs,
            binaryStore,
            evictedNodes,
          );
          continue;
        }

        const registered = await this.registry.resolve(
          compiled.definition.type,
        );

        // Entry trigger or webhook node
        if (isEntry) {
          let emittedItems: Item[] = options.initialData?.[0] ?? [{ json: {} }];
          if (
            !options.initialData &&
            compiled.schema.kind === "trigger" &&
            registered?.implementation?.start
          ) {
            let captured: Item[] | undefined;
            const trigCtx = new TriggerContext({
              node: compiled,
              mode: "manual",
              signal: runController.signal,
              creds,
              env,
              expressionCache: workflow.parsedExpressions,
              pathContext: {
                workflowName: workflow.name,
                ...(workflow.sourcePath
                  ? { workflowSourcePath: workflow.sourcePath }
                  : {}),
                ...(options.homeDir ? { homeDir: options.homeDir } : {}),
              },
              onEmit: async (items) => {
                if (captured === undefined) captured = items;
                return { accepted: true };
              },
              onFail: () => {},
            });
            const handle = await registered.implementation.start(trigCtx);
            await handle.triggerNow?.();
            await handle.stop?.();
            if (captured !== undefined) {
              emittedItems = captured;
            }
          }

          const outPorts: Record<string, Item[]> = {
            [firstOutputPort]: emittedItems,
          };
          nodePortOutputs.set(nodeName, outPorts);
          nodeFlatOutputs.set(nodeName, emittedItems);
          captureIo(nodeName, inputPorts, outPorts);
          lineageStore.recordNodeOutputs(nodeName, [emittedItems], {}, {});
          executedNodes.push(nodeName);
          lastNodeOutput = [emittedItems];
          if (emittedItems.length > 0) lastNonEmptyOutput = [emittedItems];
          nodesSummary.push({
            name: nodeName,
            status: "success",
            ms: Date.now() - startMs,
            itemsIn,
            itemsOut: emittedItems.length,
          });
          await logWriter?.appendStep({
            runId,
            workflow: workflow.name,
            nodeName,
            status: "success",
            durationMs: Date.now() - startMs,
            itemCount: emittedItems.length,
          });
          this.releaseAtStep(
            i,
            releaseByIndex,
            retainAllForLineage,
            nodePortOutputs,
            nodeFlatOutputs,
            binaryStore,
            evictedNodes,
          );
          continue;
        }

        if (!registered?.implementation?.run) {
          const msg = `Node type "${compiled.definition.type}" is missing a run() implementation`;
          nodesSummary.push({
            name: nodeName,
            status: "failed",
            ms: Date.now() - startMs,
            itemsIn,
            itemsOut: 0,
          });
          await this.invokeErrorWorkflowIfConfigured(
            workflow,
            runId,
            nodeName,
            msg,
            options,
          );
          return {
            runId,
            ok: false,
            status: "error",
            handledErrors,
            error: { message: msg, node: nodeName },
            outputs: lastNonEmptyOutput,
            nodes: nodesSummary,
            executedNodes,
            evictedNodes,
          };
        }

        const invRes = await invokeActionNode({
          workflow,
          compiled,
          runFn: registered.implementation.run,
          inputPorts,
          inputOrigins,
          firstInputPort,
          firstOutputPort,
          workflowSignal: runController.signal,
          lineageStore,
          onCleanupError: (err) => {
            console.error(
              `[notch] cleanup error in "${workflow.name}/${nodeName}":`,
              err,
            );
          },
          createContext: (nodeSignal) =>
            new RunContext({
              node: compiled,
              inputPorts,
              inputOrigins,
              firstInputPort,
              firstOutputPort,
              runId,
              now,
              signal: nodeSignal,
              env,
              creds,
              expressionCache: workflow.parsedExpressions,
              pathContext: {
                workflowName: workflow.name,
                ...(workflow.sourcePath
                  ? { workflowSourcePath: workflow.sourcePath }
                  : {}),
                ...(options.homeDir ? { homeDir: options.homeDir } : {}),
              },
              binaryStore,
              stateStore,
              lineageStore,
              getNodeOutput: (name) => nodeFlatOutputs.get(name),
              onLog: (level, message) => {
                void logWriter?.appendStep({
                  runId,
                  workflow: workflow.name,
                  nodeName,
                  status: level === "error" ? "error" : "success",
                  durationMs: 0,
                  itemCount: 0,
                  detail: message,
                });
              },
              onRespond: handleRespond,
              onRunSubWorkflow: (subPath, items) =>
                this.runSubWorkflow(
                  subPath,
                  items,
                  workflow,
                  options,
                  runController.signal,
                  handleRespond,
                ),
            }),
        });

        handledErrors += invRes.handledErrors;
        const elapsedMs = Date.now() - startMs;

        if (invRes.status === "canceled") {
          nodesSummary.push({
            name: nodeName,
            status: "canceled",
            ms: elapsedMs,
            itemsIn,
            itemsOut: 0,
          });
          return {
            runId,
            ok: false,
            status: "canceled",
            ...(invRes.abandoned ? { abandoned: true } : {}),
            handledErrors,
            error: {
              message: invRes.abandoned
                ? "Workflow canceled (abandoned after 5s grace period; side effects may still occur)"
                : "Workflow execution canceled",
              node: nodeName,
            },
            outputs: lastNonEmptyOutput,
            nodes: nodesSummary,
            executedNodes,
            evictedNodes,
          };
        }

        if (
          invRes.status === "failed" &&
          invRes.itemsOut === 0 &&
          invRes.error
        ) {
          const redactedErrMsg = redactText(invRes.error.message, secretList);
          nodesSummary.push({
            name: nodeName,
            status: "failed",
            ms: elapsedMs,
            itemsIn,
            itemsOut: 0,
          });
          await logWriter?.appendStep({
            runId,
            workflow: workflow.name,
            nodeName,
            status: "error",
            durationMs: elapsedMs,
            itemCount: 0,
            detail: redactedErrMsg,
          });
          await this.invokeErrorWorkflowIfConfigured(
            workflow,
            runId,
            nodeName,
            redactedErrMsg,
            options,
          );
          return {
            runId,
            ok: false,
            status: "error",
            handledErrors,
            error: { ...invRes.error, message: redactedErrMsg },
            outputs: lastNonEmptyOutput,
            nodes: nodesSummary,
            executedNodes,
            evictedNodes,
          };
        }

        // Success or handled failure (`continue` / `error`)
        nodePortOutputs.set(nodeName, invRes.portOutputs);
        captureIo(nodeName, inputPorts, invRes.portOutputs);
        const outArrays = (compiled.resolvedOutputs ?? ["main"]).map(
          (n) => invRes.portOutputs[n] ?? [],
        );
        nodeFlatOutputs.set(nodeName, outArrays.flat());
        executedNodes.push(nodeName);
        lastNodeOutput = outArrays;
        if (outArrays.some((a) => a.length > 0)) {
          lastNonEmptyOutput = outArrays;
        }

        nodesSummary.push({
          name: nodeName,
          status: invRes.status === "failed" ? "failed" : "success",
          ms: elapsedMs,
          itemsIn,
          itemsOut: invRes.itemsOut,
        });
        await logWriter?.appendStep({
          runId,
          workflow: workflow.name,
          nodeName,
          status: invRes.status === "failed" ? "error" : "success",
          durationMs: elapsedMs,
          itemCount: invRes.itemsOut,
          ...(invRes.error
            ? { detail: redactText(invRes.error.message, secretList) }
            : {}),
        });

        this.releaseAtStep(
          i,
          releaseByIndex,
          retainAllForLineage,
          nodePortOutputs,
          nodeFlatOutputs,
          binaryStore,
          evictedNodes,
        );

        if (runController.signal.aborted) {
          return {
            runId,
            ok: false,
            status: "canceled",
            handledErrors,
            error: { message: "Workflow execution canceled" },
            outputs: lastNonEmptyOutput,
            nodes: nodesSummary,
            executedNodes,
            evictedNodes,
          };
        }
      }

      // Commit buffered state atomically ONLY after full run success
      await stateStore.commit();

      return withCaptured({
        runId,
        ok: true,
        status: "success",
        handledErrors,
        outputs:
          lastNonEmptyOutput.length > 0 ? lastNonEmptyOutput : lastNodeOutput,
        nodes: nodesSummary,
        executedNodes,
        evictedNodes,
      });
    } catch (err) {
      const msg = redactText(
        err instanceof Error ? err.message : String(err),
        secretList,
      );
      await this.invokeErrorWorkflowIfConfigured(
        workflow,
        runId,
        undefined,
        msg,
        options,
      );
      return {
        runId,
        ok: false,
        status: runController.signal.aborted ? "canceled" : "error",
        handledErrors,
        error: { message: msg },
        outputs: [],
        nodes: nodesSummary,
        executedNodes,
        evictedNodes,
      };
    } finally {
      clearTimeout(workflowTimeout);
      options.abortSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  /**
   * Executes a single node in isolation using supplied input items and optional
   * upstream outputs for `$('NodeName')` references. Never throws; outputs and
   * errors are secret-redacted. Used by `@notch/platform`'s "Execute Node" button.
   */
  async runSingleNode(
    workflow: ICompiledWorkflow,
    nodeName: string,
    options: ISingleNodeRunOptions = {},
  ): Promise<ISingleNodeRunResult> {
    const runId = crypto.randomUUID();
    const startMs = Date.now();
    const compiled = workflow.nodes.get(nodeName);
    if (!compiled) {
      return {
        runId,
        ok: false,
        status: "failed",
        ms: 0,
        itemsIn: 0,
        itemsOut: 0,
        inputs: {},
        outputs: {},
        error: {
          message: `Node "${nodeName}" not found in workflow`,
          node: nodeName,
        },
      };
    }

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
    const extraSecrets: string[] = [];
    for (const [paramName, paramSchema] of Object.entries(
      compiled.schema.params,
    )) {
      if (paramSchema.secret) {
        const val = compiled.definition.params?.[paramName];
        if (typeof val === "string" && !val.trim().startsWith("={{")) {
          extraSecrets.push(val);
        }
      }
    }
    const secretList = buildSecretList(env, creds, extraSecrets);
    const firstInputPort = compiled.resolvedInputs?.[0] ?? "main";
    const firstOutputPort = compiled.resolvedOutputs?.[0] ?? "main";

    const inputPorts: Record<string, Item[]> = {};
    for (const p of compiled.resolvedInputs ?? ["main"]) {
      inputPorts[p] = options.inputPorts?.[p] ?? [];
    }
    if (
      options.inputPorts &&
      Object.keys(options.inputPorts).length > 0 &&
      Object.values(inputPorts).every((a) => a.length === 0)
    ) {
      const firstSupplied = Object.values(options.inputPorts)[0];
      if (firstSupplied) inputPorts[firstInputPort] = firstSupplied;
    }
    const itemsIn = Object.values(inputPorts).reduce(
      (sum, arr) => sum + arr.length,
      0,
    );
    const redactedInputs = redactLogValue(inputPorts, secretList) as Record<
      string,
      Item[]
    >;

    const runController = new AbortController();
    const timeout = setTimeout(
      () => runController.abort(),
      compiled.definition.timeoutMs ?? workflow.timeoutMs,
    );
    const onExternalAbort = () => runController.abort();
    if (options.abortSignal) {
      if (options.abortSignal.aborted) {
        runController.abort();
      } else {
        options.abortSignal.addEventListener("abort", onExternalAbort, {
          once: true,
        });
      }
    }

    try {
      const registered = await this.registry.resolve(compiled.definition.type);
      if (compiled.schema.kind === "trigger") {
        let emittedItems: Item[] = [{ json: {} }];
        if (registered?.implementation?.start) {
          let captured: Item[] | undefined;
          const trigCtx = new TriggerContext({
            node: compiled,
            mode: "manual",
            signal: runController.signal,
            creds,
            env,
            expressionCache: workflow.parsedExpressions,
            pathContext: {
              workflowName: workflow.name,
              ...(workflow.sourcePath
                ? { workflowSourcePath: workflow.sourcePath }
                : {}),
              ...(options.homeDir ? { homeDir: options.homeDir } : {}),
            },
            onEmit: async (items) => {
              if (captured === undefined) captured = items;
              return { accepted: true };
            },
            onFail: () => {},
          });
          const handle = await registered.implementation.start(trigCtx);
          await handle.triggerNow?.();
          await handle.stop?.();
          if (captured !== undefined) emittedItems = captured;
        }
        const outPorts = { [firstOutputPort]: emittedItems };
        return {
          runId,
          ok: true,
          status: "success",
          ms: Date.now() - startMs,
          itemsIn,
          itemsOut: emittedItems.length,
          inputs: redactedInputs,
          outputs: redactLogValue(outPorts, secretList) as Record<
            string,
            Item[]
          >,
        };
      }

      if (!registered?.implementation?.run) {
        return {
          runId,
          ok: false,
          status: "failed",
          ms: Date.now() - startMs,
          itemsIn,
          itemsOut: 0,
          inputs: redactedInputs,
          outputs: {},
          error: {
            message: `Node type "${compiled.definition.type}" is missing a run() implementation`,
            node: nodeName,
          },
        };
      }

      const binaryStore = new BinaryStore(
        workflow.maxBinaryBytes,
        workflow.maxRunBinaryBytes,
      );
      const stateStore = new StateStore(workflow.name, options.homeDir, false);
      const lineageStore = new LineageStore();
      const inputOrigins: Record<string, ItemOrigin[]> = {};
      for (const [port, items] of Object.entries(inputPorts)) {
        inputOrigins[port] = items.map((_, idx) => ({
          node: "input",
          index: idx,
        }));
      }
      const upstreamMap = new Map<string, Item[]>(
        Object.entries(options.upstreamOutputs ?? {}),
      );

      const invRes = await invokeActionNode({
        workflow,
        compiled,
        runFn: registered.implementation.run,
        inputPorts,
        inputOrigins,
        firstInputPort,
        firstOutputPort,
        workflowSignal: runController.signal,
        lineageStore,
        onCleanupError: () => {},
        createContext: (nodeSignal) =>
          new RunContext({
            node: compiled,
            inputPorts,
            inputOrigins,
            firstInputPort,
            firstOutputPort,
            runId,
            now: new Date().toISOString(),
            signal: nodeSignal,
            env,
            creds,
            expressionCache: workflow.parsedExpressions,
            pathContext: {
              workflowName: workflow.name,
              ...(workflow.sourcePath
                ? { workflowSourcePath: workflow.sourcePath }
                : {}),
              ...(options.homeDir ? { homeDir: options.homeDir } : {}),
            },
            binaryStore,
            stateStore,
            lineageStore,
            getNodeOutput: (name) => upstreamMap.get(name),
            onLog: () => {},
            onRespond: () => {},
            onRunSubWorkflow: async () => [],
          }),
      });

      const redactedOutputs = redactLogValue(
        invRes.portOutputs,
        secretList,
      ) as Record<string, Item[]>;
      const redactedErr = invRes.error
        ? {
            ...invRes.error,
            message: redactText(invRes.error.message, secretList),
          }
        : undefined;

      return {
        runId,
        ok: invRes.status === "success",
        status: invRes.status,
        ms: Date.now() - startMs,
        itemsIn,
        itemsOut: invRes.itemsOut,
        inputs: redactedInputs,
        outputs: redactedOutputs,
        ...(redactedErr ? { error: redactedErr } : {}),
      };
    } catch (err) {
      return {
        runId,
        ok: false,
        status: runController.signal.aborted ? "canceled" : "failed",
        ms: Date.now() - startMs,
        itemsIn,
        itemsOut: 0,
        inputs: redactedInputs,
        outputs: {},
        error: {
          message: redactText(
            err instanceof Error ? err.message : String(err),
            secretList,
          ),
          node: nodeName,
        },
      };
    } finally {
      clearTimeout(timeout);
      options.abortSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  private releaseAtStep(
    stepIdx: number,
    releaseByIndex: Map<number, string[]>,
    retainAllForLineage: boolean,
    nodePortOutputs: Map<string, Record<string, Item[]>>,
    nodeFlatOutputs: Map<string, Item[]>,
    binaryStore: BinaryStore,
    evictedNodes: string[],
  ): void {
    if (retainAllForLineage) return;
    const toRelease = releaseByIndex.get(stepIdx);
    if (!toRelease) return;
    for (const name of toRelease) {
      binaryStore.releaseNode(name);
      if (nodePortOutputs.delete(name)) {
        nodeFlatOutputs.delete(name);
        evictedNodes.push(name);
      }
    }
  }

  private async runSubWorkflow(
    subPath: string,
    items: Item[],
    parentWorkflow: ICompiledWorkflow,
    parentOptions: IWorkflowRunOptions,
    signal: AbortSignal,
    onRespond: (res: HttpResponse) => void,
  ): Promise<Item[]> {
    const resolvedPath =
      subPath.startsWith("@workflow/") && parentWorkflow.sourcePath
        ? `${dirname(parentWorkflow.sourcePath)}/${subPath.slice("@workflow/".length)}`
        : subPath;

    const stack = parentOptions.workflowCallStack ?? [
      parentWorkflow.sourcePath ?? parentWorkflow.name,
    ];
    if (stack.length >= maxSubWorkflowDepth) {
      throw new Error(
        `Sub-workflow recursion depth exceeded max (${maxSubWorkflowDepth})`,
      );
    }
    if (stack.includes(resolvedPath)) {
      throw new Error(
        `Sub-workflow cycle detected: ${[...stack, resolvedPath].join(" -> ")}`,
      );
    }

    const child = await compileWorkflowFromFile(resolvedPath, (t) =>
      this.registry.getSchema(t),
    );
    const plan = selectEntryPlan(child);
    const leaves = plan.order.filter((name) => {
      const n = child.nodes.get(name)!;
      return n.outputs.every((edges) => edges.length === 0);
    });

    if (!child.output && leaves.length > 1) {
      throw new Error(
        `Sub-workflow "${child.name}" has multiple leaf nodes (${leaves.join(", ")}) and must declare "output:"`,
      );
    }
    const targetOutputNode = child.output ?? leaves[0];

    const res = await this.run(child, {
      ...parentOptions,
      initialData: [items],
      abortSignal: signal,
      onSendResponse: onRespond,
      workflowCallStack: [...stack, resolvedPath],
    });
    if (!res.ok) {
      throw new Error(
        res.error?.message ?? `Sub-workflow "${child.name}" failed`,
      );
    }
    if (targetOutputNode) {
      const idx = res.nodes.findIndex((n) => n.name === targetOutputNode);
      if (idx === -1 || res.nodes[idx]!.status === "skipped") {
        return [];
      }
    }
    return res.outputs[0] ?? [];
  }

  private async invokeErrorWorkflowIfConfigured(
    workflow: ICompiledWorkflow,
    runId: string,
    nodeName: string | undefined,
    errorMessage: string,
    options: IWorkflowRunOptions,
  ): Promise<void> {
    if (!workflow.errorWorkflow || options.isErrorWorkflow) {
      return;
    }
    try {
      const resolvedPath =
        workflow.errorWorkflow.startsWith("@workflow/") && workflow.sourcePath
          ? `${dirname(workflow.sourcePath)}/${workflow.errorWorkflow.slice("@workflow/".length)}`
          : workflow.errorWorkflow;
      const errWf = await compileWorkflowFromFile(resolvedPath, (t) =>
        this.registry.getSchema(t),
      );
      await this.run(errWf, {
        creds: options.creds ?? {},
        ...(options.env ? { env: options.env } : {}),
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
        isErrorWorkflow: true,
        initialData: [
          [
            {
              json: {
                workflow: workflow.name,
                runId,
                node: nodeName ?? null,
                error: errorMessage,
              },
            },
          ],
        ],
      });
    } catch (err) {
      console.error(
        `[notch] errorWorkflow "${workflow.errorWorkflow}" failed:`,
        err,
      );
    }
  }
}
