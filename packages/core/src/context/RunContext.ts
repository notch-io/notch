/**
 * Runtime `RunContext` implementation passed to v1 `action` nodes (`Node.run(ctx)`).
 *
 * @module @notch/core/context
 */

import type {
  BinaryRef,
  HttpResponse,
  Item,
  JsonValue,
  Outputs,
  RunContext as IRunContext,
} from "@notch/node-api";
import type {
  ICompiledNode,
  IExpressionContext,
  INodeExecutionData,
  JsonValue as WfJsonValue,
} from "@notch/workflow";
import {
  createHttpCapability,
  createProcessCapability,
  createRunJavaScriptCapability,
} from "../engine/Capabilities.ts";
import {
  type IPathResolutionContext,
  resolveAndValidateParam,
} from "../engine/ParamResolver.ts";
import {
  computeBackoffWithJitter,
  isRetryableError,
  normalizeRetryConfig,
  sleepWithAbort,
  toItemError,
} from "../engine/RetryPolicy.ts";
import type {
  BinaryStore,
  ItemOrigin,
  LineageStore,
  StateStore,
} from "../storage/index.ts";

/** Options required to construct a v1 `RunContext`. */
export interface IRunContextOptions {
  node: ICompiledNode;
  inputPorts: Record<string, readonly Item[]>;
  inputOrigins: Record<string, ItemOrigin[]>;
  firstInputPort: string;
  firstOutputPort: string;
  runId: string;
  now: string;
  signal: AbortSignal;
  env: Record<string, string | undefined>;
  creds: Record<string, JsonValue>;
  expressionCache: Map<string, unknown>;
  pathContext: IPathResolutionContext;
  binaryStore: BinaryStore;
  stateStore: StateStore;
  lineageStore: LineageStore;
  getNodeOutput: (nodeName: string) => Item[] | undefined;
  onLog: (
    level: "info" | "warn" | "error",
    message: string,
    data?: JsonValue,
  ) => void;
  onRespond: (response: HttpResponse) => void;
  onRunSubWorkflow: (path: string, items: Item[]) => Promise<Item[]>;
}

/**
 * Concrete v1 `RunContext` with per-item `each()`, validated `param()`,
 * opaque `binary`, buffered `state`, `http`, `process`, `runJavaScript`, and `workflows`.
 */
export class RunContext implements IRunContext {
  readonly signal: AbortSignal;
  readonly runId: string;
  readonly nodeName: string;
  readonly binary: IRunContext["binary"];
  readonly state: IRunContext["state"];
  readonly http: IRunContext["http"];
  readonly process: IRunContext["process"];
  readonly workflows: IRunContext["workflows"];

  private readonly closeHandlers: Array<() => void | Promise<void>> = [];
  private responded = false;
  private eachUsed = false;
  private eachHandledErrors = 0;

  constructor(private readonly options: IRunContextOptions) {
    this.signal = options.signal;
    this.runId = options.runId;
    this.nodeName = options.node.definition.name;

    this.binary = {
      create: async (
        bytes: Uint8Array,
        mimeType: string,
        fileName?: string,
      ): Promise<BinaryRef> =>
        options.binaryStore.create(this.nodeName, bytes, mimeType, fileName),
      read: async (ref: BinaryRef): Promise<Uint8Array> =>
        options.binaryStore.read(ref),
    };

    this.state = {
      get: async (key: string) => options.stateStore.get(this.nodeName, key),
      set: async (key: string, value: JsonValue) =>
        options.stateStore.set(this.nodeName, key, value),
    };

    this.http = createHttpCapability(options.signal);
    this.process = createProcessCapability(options.signal);
    this.workflows = {
      run: (path: string, items: Item[]) =>
        options.onRunSubWorkflow(path, items),
    };
  }

  /** @inheritdoc */
  input(port?: string): readonly Item[] {
    const portName = port ?? this.options.firstInputPort;
    return this.options.inputPorts[portName] ?? [];
  }

  /** @inheritdoc */
  async param<T extends JsonValue = JsonValue>(
    name: string,
    itemIndex = 0,
  ): Promise<T> {
    const items = this.input();
    const currentItem = items[itemIndex] ?? { json: {} };
    const origin =
      this.options.inputOrigins[this.options.firstInputPort]?.[itemIndex];

    const exprContext: IExpressionContext = {
      json: currentItem.json as unknown as Record<string, WfJsonValue>,
      item: currentItem as unknown as INodeExecutionData,
      runId: this.runId,
      now: this.options.now,
      env: this.options.env,
      creds: this.options.creds as unknown as Record<string, WfJsonValue>,
      getNodeOutput: (targetNodeName: string) =>
        this.options.getNodeOutput(targetNodeName) as unknown as
          INodeExecutionData[] | undefined,
      getPairedItem: (targetNodeName: string) => {
        if (!origin) {
          throw new Error(
            `Could not resolve paired item from "${targetNodeName}" (no input origin). Use $('${targetNodeName}').first() or $('${targetNodeName}').all().`,
          );
        }
        const targetIdx = this.options.lineageStore.resolveAncestorIndex(
          [origin],
          targetNodeName,
        );
        const targetItems = this.options.getNodeOutput(targetNodeName);
        if (!targetItems || !targetItems[targetIdx]) {
          throw new Error(
            `Paired item ${targetIdx} on "${targetNodeName}" is unavailable`,
          );
        }
        return targetItems[targetIdx] as unknown as INodeExecutionData;
      },
    };

    return resolveAndValidateParam<T>(this.options.node, name, exprContext, {
      expressionCache: this.options.expressionCache,
      pathContext: this.options.pathContext,
    });
  }

  /** @inheritdoc */
  async each(
    fn: (
      item: Item,
      index: number,
    ) => Promise<Item | Item[] | Record<string, Item | Item[]>>,
  ): Promise<Outputs> {
    this.eachUsed = true;
    const items = this.input();
    const origins =
      this.options.inputOrigins[this.options.firstInputPort] ?? [];
    const { maxTries, delayMs } = normalizeRetryConfig(
      this.options.node.definition.retry,
    );
    const onError = this.options.node.definition.onError ?? "stop";
    const outPorts: Record<string, Item[]> = {};
    const ensurePort = (port: string): Item[] => {
      let arr = outPorts[port];
      if (!arr) {
        arr = [];
        outPorts[port] = arr;
      }
      return arr;
    };

    for (let i = 0; i < items.length; i++) {
      if (this.signal.aborted) {
        throw new Error("Aborted during item iteration");
      }
      const item = items[i]!;
      const origin = origins[i] ?? { node: this.nodeName, index: i };
      let lastErr: unknown;
      let succeeded = false;

      for (let attempt = 0; attempt < maxTries; attempt++) {
        try {
          const res = await fn(item, i);
          if (Array.isArray(res)) {
            const target = ensurePort(this.options.firstOutputPort);
            for (const entry of res) {
              this.options.lineageStore.tagEachOutput(entry, origin);
              target.push(entry);
            }
          } else if (typeof res === "object" && res !== null && "json" in res) {
            const single = res as Item;
            this.options.lineageStore.tagEachOutput(single, origin);
            ensurePort(this.options.firstOutputPort).push(single);
          } else {
            for (const [portName, val] of Object.entries(
              res as Record<string, Item | Item[]>,
            )) {
              const target = ensurePort(portName);
              const list = Array.isArray(val) ? val : [val];
              for (const entry of list) {
                this.options.lineageStore.tagEachOutput(entry, origin);
                target.push(entry);
              }
            }
          }
          succeeded = true;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt + 1 < maxTries && isRetryableError(err)) {
            await sleepWithAbort(
              computeBackoffWithJitter(delayMs, attempt),
              this.signal,
            );
            continue;
          }
          break;
        }
      }

      if (!succeeded) {
        if (onError === "stop") {
          throw lastErr;
        }
        this.eachHandledErrors++;
        const errItem: Item = {
          json: item.json,
          ...(item.binary ? { binary: item.binary } : {}),
          error: toItemError(lastErr, this.nodeName),
        };
        this.options.lineageStore.tagEachOutput(errItem, origin);
        if (onError === "continue") {
          ensurePort(this.options.firstOutputPort).push(errItem);
        } else {
          ensurePort("error").push(errItem);
        }
      }
    }

    return outPorts;
  }

  /** @inheritdoc */
  log(
    level: "info" | "warn" | "error",
    message: string,
    data?: JsonValue,
  ): void {
    this.options.onLog(level, message, data);
  }

  /** @inheritdoc */
  async runJavaScript(source: string, input: JsonValue): Promise<JsonValue> {
    const runner = createRunJavaScriptCapability(this.signal);
    return runner(source, input);
  }

  /** @inheritdoc */
  respond(response: HttpResponse): void {
    if (this.responded) return;
    this.responded = true;
    this.options.onRespond(response);
  }

  /** @inheritdoc */
  idempotencyKey(itemIndex: number): string {
    return `${this.runId}:${this.nodeName}:${itemIndex}`;
  }

  /** @inheritdoc */
  onClose(fn: () => void | Promise<void>): void {
    this.closeHandlers.push(fn);
  }

  /** Returns whether `each()` was used and how many item errors it handled. */
  getEachStats(): { used: boolean; handledErrors: number } {
    return { used: this.eachUsed, handledErrors: this.eachHandledErrors };
  }

  /** Runs registered `onClose` callbacks, returning any errors for logging only. */
  async runCloseHandlers(): Promise<unknown[]> {
    const errors: unknown[] = [];
    for (const fn of this.closeHandlers) {
      try {
        await fn();
      } catch (err) {
        errors.push(err);
      }
    }
    return errors;
  }
}
