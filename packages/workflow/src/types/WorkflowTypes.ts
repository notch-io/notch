/**
 * Core JSON, binary, schema, node, and compiled workflow graph types for Notch.
 *
 * @module @notch/workflow/types
 */

/** Primitive JSON value. */
export type JsonPrimitive = string | number | boolean | null;

/** Recursive JSON value. */
export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

/** Plain JSON object. */
export interface JsonObject {
  [key: string]: JsonValue;
}

/** Plain JSON array. */
export type JsonArray = JsonValue[];

/**
 * Standardized inline binary payload carried inside `INodeExecutionData.json`.
 * Notch never writes temporary binary files to disk.
 */
export interface IBinaryJson {
  /** Discriminator marker identifying an inline binary payload. */
  data: "binary";
  /** Base64-encoded binary contents. */
  base64: string;
  /** Byte length of the decoded payload. */
  size: number;
  /** MIME content type (e.g. `"application/pdf"`). */
  mimeType: string;
  /** Optional original file name. */
  fileName?: string;
}

/**
 * Tracks which upstream input item produced a downstream item.
 */
export interface IPairedItemData {
  /** Zero-based index of the item in the upstream input array. */
  item: number;
  /** Zero-based input port index on the current node (defaults to `0`). */
  input?: number;
  /** Optional explicit upstream source override. */
  sourceOverwrite?: ISourceData;
}

/**
 * Identifies the upstream node, output port, and run index that fed an input port.
 */
export interface ISourceData {
  /** Name of the upstream node. */
  previousNode: string;
  /** Zero-based output port index on the upstream node. */
  previousNodeOutput?: number;
  /** Zero-based run index of the upstream node. */
  previousNodeRun?: number;
}

/**
 * Structured error payload attached to an item or returned on failure.
 */
export interface INodeExecutionError {
  /** Human-readable error message. */
  message: string;
  /** Optional machine-readable error code or HTTP status. */
  code?: string | number;
  /** Optional node name where the error originated. */
  node?: string;
  /** Whether the error is considered transient and safe to retry. */
  transient?: boolean;
  /** Optional additional diagnostic details. */
  details?: JsonObject;
}

/**
 * Single data item passed between nodes in Notch.
 */
export interface INodeExecutionData {
  /** Strictly JSON-serializable payload. */
  json: JsonObject;
  /** Lineage pointer(s) back to the input item(s) that produced this item. */
  pairedItem?: IPairedItemData | IPairedItemData[];
  /** Optional error metadata when routed to an error output. */
  error?: INodeExecutionError;
}

/**
 * Connection data queued for a single node execution.
 */
export interface IExecuteData {
  /** Main input port arrays (`main[inputIndex] = items`). */
  main: (INodeExecutionData[] | null)[];
  /** Source metadata corresponding to each input port. */
  source: (ISourceData | null)[];
}

/**
 * Universal node kinds supported by Notch v1.
 */
export type NodeKind = "action" | "webhook" | "trigger";

/**
 * Node failure handling policy.
 */
export type NodeErrorBehavior = "stop" | "continue" | "error";

/**
 * Retry configuration for a node.
 */
export interface IRetryConfig {
  /** Maximum attempts including the initial try (clamped to 1..5). */
  maxTries?: number;
  /** Base delay in milliseconds before exponential backoff (0..60000). */
  delayMs?: number;
  /** Legacy flag retained until Phase 2 execution rewrite. */
  retryOnFail?: boolean;
  /** Legacy delay retained until Phase 2 execution rewrite. */
  waitBetweenTries?: number;
}

/**
 * Supported parameter types in `action.yaml`.
 */
export type ActionParamType =
  | "string"
  | "number"
  | "boolean"
  | "json"
  | "path"
  | "enum"
  | "string[]"
  | "record";

/**
 * Declarative parameter schema entry in `action.yaml`.
 */
export interface IActionParamSchema {
  /** Parameter value type. */
  type: ActionParamType;
  /** Whether the parameter is required when not defaulted. */
  required?: boolean;
  /** Default value if omitted in workflow YAML. */
  default?: JsonValue;
  /** Allowed values when `type === "enum"`. */
  options?: string[];
  /** Legacy alias for `options`. */
  values?: string[];
  /** Minimum value (for `number`) or length (for `string`/`string[]`). */
  min?: number;
  /** Maximum value (for `number`) or length (for `string`/`string[]`). */
  max?: number;
  /** When true, parameter may only use `$env` / `$secrets` (no item expressions). */
  static?: boolean;
  /** When true, parameter value is masked by log/output redactors. */
  secret?: boolean;
  /** Short human-readable description. */
  description?: string;
}

/**
 * Dynamic port specification derived from a static `string[]` parameter.
 */
export interface IDynamicPortSpec {
  /** Name of the static `string[]` parameter supplying port names. */
  fromParam: string;
  /** Additional static port names appended after the dynamic ones. */
  extra?: string[];
}

/**
 * Declarative metadata contract parsed from a node's `action.yaml`.
 */
export interface IActionSchema {
  /** Schema version (`1` in Notch v1). */
  apiVersion?: 1;
  /** Node semantic version string (e.g. `"1.0.0"`). */
  version?: string;
  /** Unique node type identifier (e.g. `"httpRequest"`, `"if"`). */
  name: string;
  /** Human-readable description of the node. */
  description?: string;
  /** Node execution category. */
  kind: NodeKind;
  /** Input port names or dynamic port spec. */
  inputs: string[] | IDynamicPortSpec;
  /** Output port names or dynamic port spec. */
  outputs: string[] | IDynamicPortSpec;
  /** Optional declared engine capabilities. */
  capabilities?: Array<"state" | "process" | "http" | "workflows">;
  /** Parameter definitions keyed by parameter name. */
  params: Record<string, IActionParamSchema>;
  /** Entrypoint configuration. */
  runs: {
    /** Relative path from node root to the entrypoint (e.g. `"code/index.ts"`). */
    main: string;
  };
}

/**
 * Raw node entry inside a workflow YAML file.
 */
export interface IWorkflowNodeDefinition {
  /** Unique node name within the workflow. */
  name: string;
  /** Registered node type name (matches `IActionSchema.name`). */
  type: string;
  /** Node parameter values (may contain `={{ ... }}` expressions). */
  params?: JsonObject;
  /** Explicit error handling mode (defaults to `"stop"`). */
  onError?: NodeErrorBehavior;
  /** Optional retry configuration. */
  retry?: IRetryConfig;
  /** Optional per-node execution timeout in milliseconds. */
  timeoutMs?: number;
  /** Emit an empty `{}` item if all outputs would otherwise be empty. */
  alwaysOutputData?: boolean;
  /** Disable execution and pass input through. */
  disabled?: boolean;
}

/**
 * Directed connection between two workflow nodes.
 */
export interface IWorkflowConnectionDefinition {
  /** Upstream node name. */
  from: string;
  /** Output port name or zero-based index on the upstream node (default `0`). */
  fromOutput?: string | number;
  /** Downstream node name. */
  to: string;
  /** Input port name or zero-based index on the downstream node (default `0`). */
  toInput?: string | number;
}

/**
 * Raw workflow definition parsed from a workflow YAML file (`notch: 1`).
 */
export interface IWorkflowDefinition {
  /** Workflow schema version (`1`). */
  notch: 1;
  /** Workflow name. */
  name: string;
  /** Allow-listed environment variable names visible to `$env`. */
  env?: string[];
  /** Workflow execution timeout in milliseconds (default `3600000`). */
  timeoutMs?: number;
  /** Maximum concurrent runs of this workflow (default `1`). */
  maxConcurrency?: number;
  /** Optional error workflow path (`@workflow/...` or absolute). */
  errorWorkflow?: string;
  /** Explicit output node name when invoked as a sub-workflow with multiple leaves. */
  output?: string;
  /** Absolute or `@data/...` path to the execution log file. */
  log?: string;
  /** Maximum log file size in megabytes before rotation (default `25`). */
  logMaxMB?: number;
  /** Maximum inline binary size in bytes (default `10 * 1024 * 1024`). */
  maxBinaryBytes?: number;
  /** Maximum total binary store size per run in bytes (default `256 * 1024 * 1024`). */
  maxRunBinaryBytes?: number;
  /** Maximum items emitted per output port (default `100000`). */
  maxItemsPerPort?: number;
  /** Ordered list of nodes in the workflow. */
  nodes: IWorkflowNodeDefinition[];
  /** Directed connections between nodes. */
  connections: IWorkflowConnectionDefinition[];
}

/**
 * Compile-time topological execution plan and release schedule for one entry node.
 */
export interface ICompiledEntryPlan {
  /** Trigger or webhook entry node name. */
  entryNode: string;
  /** Deterministic depth-first topological execution order. */
  order: string[];
  /** Map from node name to the last index in `order` that reads its outputs. */
  release: Record<string, number>;
}

/**
 * Resolved outgoing edge on a compiled node.
 */
export interface ICompiledEdge {
  /** Downstream node name. */
  targetNode: string;
  /** Zero-based output port index on the source node. */
  sourceOutputIndex: number;
  /** Zero-based input port index on the target node. */
  targetInputIndex: number;
}

/**
 * Compiled node with precomputed graph and zero-retention metadata.
 */
export interface ICompiledNode {
  /** Node definition with defaults applied. */
  definition: IWorkflowNodeDefinition;
  /** Validated `action.yaml` schema for this node's type. */
  schema: IActionSchema;
  /** Resolved input port names (including dynamic ports). */
  resolvedInputs?: string[];
  /** Resolved output port names (including dynamic ports). */
  resolvedOutputs?: string[];
  /** Number of connected input ports on this node. */
  inputCount: number;
  /** Outgoing edges grouped by output port index. */
  outputs: ICompiledEdge[][];
  /** Number of downstream edges that consume this node's output. */
  consumerCount: number;
  /** Names of downstream nodes that reference this node via `$('NodeName')`. */
  backReferencedBy: string[];
}

/**
 * Validated, in-memory compiled workflow graph ready for execution.
 */
export interface ICompiledWorkflow {
  /** Workflow name. */
  name: string;
  /** Optional canonical absolute path to the source YAML file. */
  sourcePath?: string;
  /** Allow-listed environment variable names visible to `$env`. */
  env?: string[];
  /** Workflow execution timeout in milliseconds. */
  timeoutMs: number;
  /** Maximum concurrent runs of this workflow. */
  maxConcurrency: number;
  /** Optional error workflow path. */
  errorWorkflow?: string;
  /** Explicit output node name for sub-workflow calls. */
  output?: string;
  /** Optional absolute `.log` file path. */
  log?: string;
  /** Maximum log file size in megabytes before rotation. */
  logMaxMB: number;
  /** Maximum inline binary size in bytes. */
  maxBinaryBytes: number;
  /** Maximum binary store bytes per run. */
  maxRunBinaryBytes: number;
  /** Maximum items per output port. */
  maxItemsPerPort: number;
  /** Maximum node executions per run (legacy; removed in Phase 2). */
  maxNodeExecutions: number;
  /** Map of node name to compiled node metadata. */
  nodes: Map<string, ICompiledNode>;
  /** Identified start/trigger node names. */
  startNodes: string[];
  /** Compile-time topological order and release schedule per entry node. */
  entryPlans: Map<string, ICompiledEntryPlan>;
  /** Cached parsed expression ASTs keyed by expression template string. */
  parsedExpressions: Map<string, unknown>;
}

/**
 * Runtime execution context interface passed to `action` and `router` nodes.
 * Implemented by `@notch/core`'s `ExecuteContext`.
 */
export interface IExecuteFunctions {
  /** Returns the items on the specified input port. */
  getInputData(inputIndex?: number): INodeExecutionData[];
  /** Resolves a node parameter, evaluating any `={{ ... }}` expression for `itemIndex`. */
  getNodeParameter<T extends JsonValue = JsonValue>(
    parameterName: string,
    itemIndex: number,
    fallbackValue?: T,
  ): T;
  /** Encodes bytes into an inline `IBinaryJson` object, enforcing `maxBinaryBytes`. */
  toBinaryJson(
    bytes: Uint8Array,
    mimeType: string,
    fileName?: string,
  ): IBinaryJson;
  /** Decodes an `IBinaryJson` object back into a `Uint8Array`. */
  fromBinaryJson(binary: IBinaryJson): Uint8Array;
  /** Returns a deterministic SHA-256 idempotency key for the current run, node, and item. */
  getIdempotencyKey(itemIndex: number): string;
  /** Returns the run's `AbortSignal` for cooperative cancellation/timeouts. */
  getAbortSignal(): AbortSignal;
  /** Registers a cleanup callback executed when the node finishes. */
  registerCloseFunction(fn: () => Promise<void> | void): void;
  /** Returns the current execution run ID. */
  getRunId(): string;
  /** Returns the current node's name. */
  getNodeName(): string;
  /** Sends an HTTP response back to a waiting webhook caller (if any). */
  sendResponse(response: {
    status?: number;
    headers?: Record<string, string>;
    body?: JsonValue;
  }): void;
  /** Compiles and executes a sub-workflow file with recursion-depth and cycle protection. */
  executeSubWorkflow(
    workflowPath: string,
    inputItems?: INodeExecutionData[],
  ): Promise<INodeExecutionData[]>;
}

/** Mode in which a trigger node is activated. */
export type TriggerMode = "manual" | "trigger";

/**
 * Response returned by a `trigger` node to tear down its listener.
 */
export interface ITriggerResponse {
  /** Stops the trigger listener cleanly on daemon shutdown or unregister. */
  closeFunction?: () => Promise<void> | void;
  /** Invoked during one-shot `manual` runs (`notch run`) to emit an initial item. */
  manualTriggerFunction?: () => Promise<void> | void;
}

/**
 * Runtime context interface passed to `trigger` nodes.
 */
export interface ITriggerFunctions {
  /** Emits items into the workflow engine to start a new execution run. */
  emit(data: INodeExecutionData[][]): void;
  /** Reports an asynchronous trigger error so failures are never silent. */
  emitError(error: Error): void;
  /** Returns `"manual"` during one-shot `notch run` or `"trigger"` in daemon mode. */
  getMode(): TriggerMode;
  /** Resolves a static parameter on the trigger node. */
  getNodeParameter<T extends JsonValue = JsonValue>(
    parameterName: string,
    fallbackValue?: T,
  ): T;
  /** Returns the trigger's `AbortSignal`. */
  getAbortSignal(): AbortSignal;
}

/**
 * Runtime context interface passed to `webhook` nodes.
 */
export interface IWebhookFunctions {
  /** Returns the parsed request body. */
  getBodyData(): JsonValue;
  /** Returns the raw, unmodified request body bytes. */
  getRawBody(): Uint8Array;
  /** Returns normalized lowercase request headers. */
  getHeaderData(): Record<string, string>;
  /** Returns parsed URL query parameters. */
  getQueryData(): Record<string, string>;
  /** Verifies an HMAC signature against the raw request body using `Bun.CryptoHasher`. */
  verifyHmac(
    rawBody: string | Uint8Array,
    signature: string,
    secret: string,
    algorithm?: "sha256" | "sha512",
  ): boolean;
  /** Resolves a static parameter on the webhook node. */
  getNodeParameter<T extends JsonValue = JsonValue>(
    parameterName: string,
    fallbackValue?: T,
  ): T;
  /** Returns the webhook's `AbortSignal`. */
  getAbortSignal(): AbortSignal;
}

/**
 * Result returned by a `webhook` node execution.
 */
export interface IWebhookResponseData {
  /** Workflow items emitted downstream (omit or empty to short-circuit). */
  workflowData?: INodeExecutionData[][];
  /** Optional custom HTTP response returned immediately to the caller. */
  webhookResponse?: {
    status?: number;
    headers?: Record<string, string>;
    body?: JsonValue;
  };
}

/**
 * Executable node contract implemented by every Notch node package.
 */
export interface INodeType {
  /** Optional inline schema metadata (when not loaded solely from `action.yaml`). */
  description?: IActionSchema;
  /** Executes an `action` or `router` node. */
  execute?(this: IExecuteFunctions): Promise<INodeExecutionData[][] | null>;
  /** Activates a long-lived `trigger` node. */
  trigger?(this: ITriggerFunctions): Promise<ITriggerResponse>;
  /** Handles an incoming HTTP request for a `webhook` node. */
  webhook?(this: IWebhookFunctions): Promise<IWebhookResponseData>;
}
