/**
 * Public types-only contract for Notch v1 nodes (`NODE_API_VERSION = 1`).
 *
 * @module @notch/node-api
 */

export { nodeApiDts } from "./DtsTemplate.ts";

/** Current Notch Node API version. */
export const NODE_API_VERSION = 1 as const;

/** JSON primitive value. */
export type JsonPrimitive = string | number | boolean | null;

/** JSON object value. */
export type JsonObject = { [key: string]: JsonValue };

/** JSON array value. */
export type JsonArray = JsonValue[];

/** Any valid JSON value. */
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

/** Opaque reference to binary bytes stored in the per-run binary store. */
export interface BinaryRef {
  /** Opaque store identifier. */
  readonly id: string;
  /** Byte length of the binary payload. */
  readonly size: number;
  /** MIME media type. */
  readonly mimeType: string;
  /** Optional original filename. */
  readonly fileName?: string;
}

/** Structured error metadata attached to an item on `onError: continue` or `error` port routing. */
export interface ItemError {
  /** Human-readable error message. */
  message: string;
  /** Optional machine-readable error code. */
  code?: string | number;
  /** Name of the node that produced the error. */
  node?: string;
  /** Whether the failure was marked retryable. */
  retryable?: boolean;
  /** Optional structured JSON error details. */
  details?: JsonObject;
}

/** Standard item flowing between Notch v1 nodes. */
export interface Item {
  /** Plain JSON payload for this item. */
  json: JsonObject;
  /** Optional named binary attachments. */
  binary?: Record<string, BinaryRef>;
  /** Optional explicit lineage back-references to input ports and item indexes. */
  from?: Array<{ input: string; index: number }>;
  /** Optional error metadata when routed via `continue` or `error`. */
  error?: ItemError;
}

/** Output shape returned by `Node.run()`. Array form is valid only for single-output nodes. */
export type Outputs = Item[] | Record<string, Item[]>;

/** HTTP response payload used by `RunContext.respond()` and `WebhookResult`. */
export interface HttpResponse {
  /** HTTP status code (default `200`). */
  status?: number;
  /** Optional HTTP response headers. */
  headers?: Record<string, string>;
  /** Optional JSON or text response body. */
  body?: JsonValue;
}

/** Structural error contract recognized by the engine (`error.name === "NodeError"`). */
export interface NodeErrorLike extends Error {
  /** Optional machine-readable error code. */
  code?: string | number;
  /** Marks whether this error is safe to retry. */
  retryable?: boolean;
  /** Optional structured JSON error details. */
  details?: JsonObject;
}

/** Cancellable timer handle returned by `TriggerContext.at()` and `TriggerContext.every()`. */
export interface TimerHandle {
  /** Cancels the scheduled timer. */
  cancel(): void;
}

/** Handle returned by `Node.start()` for long-lived triggers. */
export interface TriggerHandle {
  /** Optional cleanup callback invoked on daemon reload/shutdown. */
  stop?(): void | Promise<void>;
  /** Optional manual trigger callback invoked during one-shot `notch run`. */
  triggerNow?(): void | Promise<void>;
}

/** Result returned by `Node.handle()` for webhook nodes. */
export interface WebhookResult {
  /** Items emitted to downstream nodes (omit or empty to short-circuit). */
  items?: Item[];
  /** Optional immediate HTTP response override. */
  response?: HttpResponse;
}

/** Shared capabilities available on all v1 node contexts. */
export interface BaseContext {
  /** Cancellation signal aborted on timeout, cancel, or daemon shutdown. */
  readonly signal: AbortSignal;
  /** Evaluates and validates a declared node parameter. */
  param<T extends JsonValue = JsonValue>(
    name: string,
    itemIndex?: number,
  ): Promise<T>;
  /** Emits a structured log message through the engine's redacting sink. */
  log(
    level: "info" | "warn" | "error",
    message: string,
    data?: JsonValue,
  ): void;
  /** Engine-owned persistent state scoped to `(workflow, node)`. */
  state: {
    get(key: string): Promise<JsonValue | undefined>;
    set(key: string, value: JsonValue): Promise<void>;
  };
  /** Size-limited, signal-aware HTTP client. */
  http: {
    fetch(
      url: string,
      init?: RequestInit & { maxBytes?: number },
    ): Promise<Response>;
  };
}

/** Context passed to `Node.run(ctx)` for `action` nodes. */
export interface RunContext extends BaseContext {
  /** Returns immutable input items on the named port (defaults to the first input port). */
  input(port?: string): readonly Item[];
  /** Executes `fn` per input item with isolated per-item retry and error routing. */
  each(
    fn: (
      item: Item,
      index: number,
    ) => Promise<Item | Item[] | Record<string, Item | Item[]>>,
  ): Promise<Outputs>;
  /** Per-run binary store operations. */
  binary: {
    create(
      bytes: Uint8Array,
      mimeType: string,
      fileName?: string,
    ): Promise<BinaryRef>;
    read(ref: BinaryRef): Promise<Uint8Array>;
  };
  /** Subprocess execution capability with tree kill and output caps. */
  process: {
    run(
      cmd: string[],
      options?: {
        cwd?: string;
        stdin?: Uint8Array;
        env?: Record<string, string>;
        maxBytes?: number;
      },
    ): Promise<{ exitCode: number; stdout: Uint8Array; stderr: Uint8Array }>;
  };
  /** Runs user JavaScript inside a `BUN_BE_BUN=1` subprocess of this binary. */
  runJavaScript(source: string, input: JsonValue): Promise<JsonValue>;
  /** Invokes a sub-workflow synchronously within the current run's recursion budget. */
  workflows: {
    run(path: string, items: Item[]): Promise<Item[]>;
  };
  /** Sends an HTTP response for `responseMode: responseNode` webhooks (first call wins). */
  respond(response: HttpResponse): void;
  /** Unique identifier of the current run. */
  readonly runId: string;
  /** Name of the current node in the workflow. */
  readonly nodeName: string;
  /** Deterministic idempotency key for `(runId, nodeName, itemIndex)`. */
  idempotencyKey(itemIndex: number): string;
  /** Registers a cleanup callback executed after `run()` finishes. */
  onClose(fn: () => void | Promise<void>): void;
}

/** Context passed to `Node.start(ctx)` for `trigger` nodes. */
export interface TriggerContext extends BaseContext {
  /** Execution mode (`"manual"` for one-shot runs, `"daemon"` for `notch serve`). */
  readonly mode: "manual" | "daemon";
  /** Submits emitted items to the daemon admission queue. */
  emit(items: Item[]): Promise<{ accepted: boolean }>;
  /** Reports an asynchronous trigger failure. */
  fail(error: Error): void;
  /** Schedules a one-shot callback at `when` (safe for arbitrarily long delays). */
  at(when: Date, fn: () => void | Promise<void>): TimerHandle;
  /** Schedules a non-overlapping recurring callback (`ms >= 1000`). */
  every(ms: number, fn: () => void | Promise<void>): TimerHandle;
}

/** Context passed to `Node.handle(ctx)` for `webhook` nodes. */
export interface WebhookContext extends BaseContext {
  /** Incoming HTTP request details including raw unmodified body bytes. */
  readonly request: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly query: Record<string, string>;
    readonly rawBody: Uint8Array;
    json(): JsonValue;
  };
  /** Constant-time string comparison. */
  safeEqual(a: string, b: string): boolean;
  /** Computes an HMAC digest over `data`. */
  hmac(
    algorithm: "sha1" | "sha256" | "sha512",
    key: string,
    data: Uint8Array,
  ): Uint8Array;
}

/** Executable contract implemented by every Notch v1 node. */
export interface Node {
  run?(ctx: RunContext): Promise<Outputs>;
  start?(ctx: TriggerContext): Promise<TriggerHandle>;
  handle?(ctx: WebhookContext): Promise<WebhookResult>;
}

/** Supported `action.yaml` v1 parameter types. */
export type ParamType =
  | "string"
  | "number"
  | "boolean"
  | "json"
  | "path"
  | "enum"
  | "string[]"
  | "record";

/** Declarative parameter schema in `action.yaml` v1. */
export interface ParamSchema {
  type: ParamType;
  required?: boolean;
  default?: JsonValue;
  description?: string;
  options?: readonly string[];
  min?: number;
  max?: number;
  static?: boolean;
  secret?: boolean;
}

/** Dynamic port specification derived from a static `string[]` parameter. */
export interface DynamicPortSpec {
  fromParam: string;
  extra?: readonly string[];
}

/** Node kind in `action.yaml` v1. */
export type ActionKind = "action" | "trigger" | "webhook";

/** Declarative `action.yaml` v1 schema. */
export interface ActionSchema {
  apiVersion: 1;
  name: string;
  version: string;
  kind: ActionKind;
  description?: string;
  inputs: readonly string[] | DynamicPortSpec;
  outputs: readonly string[] | DynamicPortSpec;
  capabilities?: readonly ("state" | "process" | "http" | "workflows")[];
  params: Record<string, ParamSchema>;
  runs: {
    main: string;
  };
}
