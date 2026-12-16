/**
 * Single-node invoker: AbortSignal tree + 5s abandon grace, retry policy,
 * output JSON/port/limit validation, `onError` routing, and cleanup isolation.
 *
 * @module @notch/core/engine
 */

import type { Item, Outputs } from "@notch/node-api";
import type { ICompiledNode, ICompiledWorkflow } from "@notch/workflow";
import { RunContext } from "../context/index.ts";
import {
  assertPlainJsonValue,
  type ItemOrigin,
  LineageStore,
} from "../storage/index.ts";
import {
  computeBackoffWithJitter,
  isRetryableError,
  normalizeRetryConfig,
  sleepWithAbort,
  toItemError,
} from "./RetryPolicy.ts";

const abandonedGraceMs = 5000;

/** Outcome of invoking a single action node. */
export interface INodeInvokeResult {
  status: "success" | "failed" | "canceled";
  abandoned?: boolean;
  handledErrors: number;
  portOutputs: Record<string, Item[]>;
  itemsOut: number;
  error?: { message: string; node: string; code?: string | number };
}

async function raceWithAbortGrace<T>(
  workPromise: Promise<T>,
  signal: AbortSignal,
): Promise<{ ok: true; value: T } | { ok: false; abandoned: boolean }> {
  if (signal.aborted) {
    return { ok: false, abandoned: false };
  }

  let abortTimer: ReturnType<typeof setTimeout> | undefined;
  let onAbortRef: (() => void) | undefined;

  const abortPromise = new Promise<{ ok: false; abandoned: boolean }>(
    (resolve) => {
      onAbortRef = () => {
        abortTimer = setTimeout(() => {
          resolve({ ok: false, abandoned: true });
        }, abandonedGraceMs);
      };
      signal.addEventListener("abort", onAbortRef, { once: true });
    },
  );

  try {
    const result = await Promise.race([
      workPromise.then((value) => ({ ok: true as const, value })),
      abortPromise,
    ]);
    return result;
  } finally {
    if (abortTimer !== undefined) clearTimeout(abortTimer);
    if (onAbortRef) signal.removeEventListener("abort", onAbortRef);
  }
}

function normalizeAndValidateOutputs(
  raw: Outputs,
  compiled: ICompiledNode,
  maxItemsPerPort: number,
): { portOutputs: Record<string, Item[]>; portArrays: Item[][] } {
  const outputNames = compiled.resolvedOutputs ?? ["main"];
  const portOutputs: Record<string, Item[]> = {};
  for (const name of outputNames) {
    portOutputs[name] = [];
  }

  if (Array.isArray(raw)) {
    const basePorts = outputNames.filter((n) => n !== "error");
    if (basePorts.length > 1) {
      throw new Error(
        `Node "${compiled.definition.name}" has multiple outputs (${basePorts.join(", ")}) and must return an object keyed by port name`,
      );
    }
    const targetPort = outputNames[0] ?? "main";
    portOutputs[targetPort] = raw;
  } else if (typeof raw === "object" && raw !== null) {
    for (const [portName, items] of Object.entries(raw)) {
      if (!outputNames.includes(portName)) {
        throw new Error(
          `Node "${compiled.definition.name}" returned unknown output port "${portName}" (declared: ${outputNames.join(", ")})`,
        );
      }
      if (!Array.isArray(items)) {
        throw new Error(
          `Node "${compiled.definition.name}" output port "${portName}" must be an array of items`,
        );
      }
      portOutputs[portName] = items;
    }
  } else {
    throw new Error(
      `Node "${compiled.definition.name}" must return Item[] or Record<string, Item[]>`,
    );
  }

  for (const [portName, items] of Object.entries(portOutputs)) {
    if (items.length > maxItemsPerPort) {
      throw new Error(
        `Node "${compiled.definition.name}" port "${portName}" emitted ${items.length} items, exceeding maxItemsPerPort (${maxItemsPerPort})`,
      );
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (
        typeof item !== "object" ||
        item === null ||
        typeof item.json !== "object" ||
        item.json === null ||
        Array.isArray(item.json)
      ) {
        throw new Error(
          `Invalid item at ${compiled.definition.name}.${portName}[${i}]: expected { json: object }`,
        );
      }
      assertPlainJsonValue(
        item.json,
        `${compiled.definition.name}.${portName}[${i}].json`,
      );
    }
  }

  const portArrays = outputNames.map((n) => portOutputs[n] ?? []);
  return { portOutputs, portArrays };
}

/**
 * Invokes a v1 action node with per-node timeout, retry policy, `onError` routing,
 * `alwaysOutputData`, output validation, lineage recording, and cleanup isolation.
 */
export async function invokeActionNode(options: {
  workflow: ICompiledWorkflow;
  compiled: ICompiledNode;
  runFn: (ctx: RunContext) => Promise<Outputs>;
  createContext: (signal: AbortSignal) => RunContext;
  inputPorts: Record<string, readonly Item[]>;
  inputOrigins: Record<string, ItemOrigin[]>;
  firstInputPort: string;
  firstOutputPort: string;
  workflowSignal: AbortSignal;
  lineageStore: LineageStore;
  onCleanupError: (err: unknown) => void;
}): Promise<INodeInvokeResult> {
  const { compiled, workflow, workflowSignal } = options;
  const nodeName = compiled.definition.name;

  // Register input object identities for WeakMap lineage rule (filter/sort pass-through)
  for (const [portName, items] of Object.entries(options.inputPorts)) {
    const origins = options.inputOrigins[portName] ?? [];
    for (let i = 0; i < items.length; i++) {
      const origin = origins[i];
      if (origin) {
        options.lineageStore.registerInputIdentity(items[i]!, origin);
      }
    }
  }

  const nodeTimeoutMs = compiled.definition.timeoutMs;
  const nodeAbort = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  if (nodeTimeoutMs !== undefined) {
    timeoutId = setTimeout(() => nodeAbort.abort(), nodeTimeoutMs);
  }
  const combinedSignal = AbortSignal.any([workflowSignal, nodeAbort.signal]);

  const { maxTries, delayMs } = normalizeRetryConfig(compiled.definition.retry);
  let lastError: unknown;
  let eachHandledErrors = 0;

  try {
    for (let attempt = 0; attempt < maxTries; attempt++) {
      if (combinedSignal.aborted) {
        return {
          status: "canceled",
          handledErrors: eachHandledErrors,
          portOutputs: {},
          itemsOut: 0,
        };
      }

      const ctx = options.createContext(combinedSignal);
      let rawOutputs: Outputs | undefined;
      let attemptErr: unknown;
      let hasErr = false;

      try {
        const raced = await raceWithAbortGrace(
          options.runFn(ctx),
          combinedSignal,
        );
        if (!raced.ok) {
          return {
            status: "canceled",
            abandoned: raced.abandoned,
            handledErrors: eachHandledErrors,
            portOutputs: {},
            itemsOut: 0,
          };
        }
        rawOutputs = raced.value;
      } catch (err) {
        attemptErr = err;
        hasErr = true;
      } finally {
        const closeErrors = await ctx.runCloseHandlers();
        for (const cErr of closeErrors) {
          options.onCleanupError(cErr);
        }
      }

      const eachStats = ctx.getEachStats();
      eachHandledErrors += eachStats.handledErrors;

      if (!hasErr && rawOutputs !== undefined) {
        try {
          const { portOutputs, portArrays } = normalizeAndValidateOutputs(
            rawOutputs,
            compiled,
            workflow.maxItemsPerPort,
          );
          let totalOut = portArrays.reduce((s, a) => s + a.length, 0);
          if (compiled.definition.alwaysOutputData && totalOut === 0) {
            const emptyItem: Item = { json: {} };
            portOutputs[options.firstOutputPort] = [emptyItem];
            totalOut = 1;
          }
          const finalArrays = (compiled.resolvedOutputs ?? ["main"]).map(
            (n) => portOutputs[n] ?? [],
          );
          options.lineageStore.recordNodeOutputs(
            nodeName,
            finalArrays,
            options.inputPorts,
            options.inputOrigins,
          );
          return {
            status: "success",
            handledErrors: eachHandledErrors,
            portOutputs,
            itemsOut: totalOut,
          };
        } catch (validationErr) {
          // Output validation errors are never retried
          lastError = validationErr;
          break;
        }
      }

      lastError = attemptErr;
      if (
        !eachStats.used &&
        attempt + 1 < maxTries &&
        isRetryableError(attemptErr)
      ) {
        try {
          await sleepWithAbort(
            computeBackoffWithJitter(delayMs, attempt),
            combinedSignal,
          );
          continue;
        } catch {
          return {
            status: "canceled",
            handledErrors: eachHandledErrors,
            portOutputs: {},
            itemsOut: 0,
          };
        }
      }
      break;
    }

    if (combinedSignal.aborted) {
      return {
        status: "canceled",
        handledErrors: eachHandledErrors,
        portOutputs: {},
        itemsOut: 0,
      };
    }

    const onError = compiled.definition.onError ?? "stop";
    const itemErr = toItemError(lastError, nodeName);

    if (onError === "continue" || onError === "error") {
      const inItems = options.inputPorts[options.firstInputPort] ?? [
        { json: {} },
      ];
      const outItems: Item[] = inItems.map((it) => ({
        json: it.json,
        ...(it.binary ? { binary: it.binary } : {}),
        error: itemErr,
      }));
      const targetPort =
        onError === "continue" ? options.firstOutputPort : "error";
      const portOutputs: Record<string, Item[]> = {};
      for (const name of compiled.resolvedOutputs ?? ["main"]) {
        portOutputs[name] = name === targetPort ? outItems : [];
      }
      const finalArrays = (compiled.resolvedOutputs ?? ["main"]).map(
        (n) => portOutputs[n] ?? [],
      );
      options.lineageStore.recordNodeOutputs(
        nodeName,
        finalArrays,
        options.inputPorts,
        options.inputOrigins,
      );
      return {
        status: "failed",
        handledErrors: eachHandledErrors + outItems.length,
        portOutputs,
        itemsOut: outItems.length,
        error: {
          message: itemErr.message,
          node: nodeName,
          ...(itemErr.code !== undefined ? { code: itemErr.code } : {}),
        },
      };
    }

    return {
      status: "failed",
      handledErrors: eachHandledErrors,
      portOutputs: {},
      itemsOut: 0,
      error: {
        message: itemErr.message,
        node: nodeName,
        ...(itemErr.code !== undefined ? { code: itemErr.code } : {}),
      },
    };
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}
