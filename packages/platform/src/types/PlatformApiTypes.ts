/**
 * Shared request/response types for `@notch/platform`'s plain-HTTP API.
 *
 * @module @notch/platform/types
 */

import type {
  INodeIoSnapshot,
  INodeRunSummary,
  IRunSummary,
  ISingleNodeRunResult,
} from "@notch/core";
import type { Item, JsonValue } from "@notch/node-api";
import type { IActionSchema, IWorkflowDefinition } from "@notch/workflow";

/** Diagnostic item returned to the UI from `@notch/workflow` compilation. */
export interface IApiDiagnostic {
  code: string;
  message: string;
  location?: string;
  hint?: string;
}

/** Response returned by `GET /api/nodes`. */
export interface INodesListResponse {
  nodes: IActionSchema[];
  broken: Array<{ name: string; error: string }>;
}

/** Response returned by `POST /api/workflow/validate`. */
export interface IValidateResponse {
  ok: boolean;
  diagnostics: IApiDiagnostic[];
  startNodes?: string[];
  resolvedPorts?: Record<string, { inputs: string[]; outputs: string[] }>;
}

/** Response returned by `POST /api/workflow/import`. */
export interface IImportWorkflowResponse {
  ok: boolean;
  path?: string;
  workflow?: IWorkflowDefinition;
  diagnostics: IApiDiagnostic[];
}

/** Response returned by `POST /api/workflow/export`. */
export interface IExportWorkflowResponse {
  ok: boolean;
  yaml?: string;
  diagnostics: IApiDiagnostic[];
}

/** Response returned by `POST /api/workflow/save`. */
export interface ISaveWorkflowResponse {
  ok: boolean;
  path?: string;
  yaml?: string;
  diagnostics: IApiDiagnostic[];
}

/** Request payload for `POST /api/run`. */
export interface IRunWorkflowRequest {
  workflow: IWorkflowDefinition;
  sourcePath?: string;
  startNode?: string;
  /** Ephemeral in-memory pinned outputs (never written to YAML). */
  pinnedOutputs?: Record<string, Record<string, Item[]>>;
}

/** Response returned by `POST /api/run`. */
export interface IRunWorkflowResponse {
  runId: string;
  ok: boolean;
  status: "success" | "error" | "canceled";
  handledErrors: number;
  error?: { message: string; node?: string; code?: string | number };
  outputs: Item[][];
  nodes: INodeRunSummary[];
  executedNodes: string[];
  nodeOutputs?: Record<string, INodeIoSnapshot>;
  diagnostics?: IApiDiagnostic[];
}

/** Request payload for `POST /api/run-node`. */
export interface IRunSingleNodeRequest {
  workflow: IWorkflowDefinition;
  nodeName: string;
  sourcePath?: string;
  inputPorts?: Record<string, Item[]>;
  upstreamOutputs?: Record<string, Item[]>;
}

/** Response returned by `POST /api/run-node`. */
export interface IRunSingleNodeResponse extends ISingleNodeRunResult {
  diagnostics?: IApiDiagnostic[];
}

/** Masked secret key entry returned by `GET /api/secrets`. */
export interface ISecretEntrySummary {
  service: string;
  key: string;
  hasValue: boolean;
  reference: string;
}

/** Response returned by `GET /api/secrets`. */
export interface ISecretsListResponse {
  path: string;
  entries: ISecretEntrySummary[];
}

/** Response returned by `POST /api/secrets/reveal`. */
export interface IRevealSecretResponse {
  ok: boolean;
  service: string;
  key: string;
  value?: string;
  error?: string;
}

/** Request payload for `PUT /api/secrets`. */
export interface ISaveSecretsRequest {
  secrets: Record<string, Record<string, string>>;
}

/** Response returned by `GET /api/runs`. */
export interface IJournalRunsResponse {
  runs: IRunSummary[];
}

/** Parsed log entry returned by `GET /api/logs`. */
export interface ILogLineEntry {
  raw: string;
  ts?: string;
  runId?: string;
  node?: string;
  status?: string;
  ms?: number;
  items?: number;
  error?: JsonValue;
  detail?: JsonValue;
}

/** Response returned by `GET /api/logs`. */
export interface ILogsResponse {
  ok: boolean;
  path?: string;
  lines: ILogLineEntry[];
  error?: string;
}

/** Runtime config injected by `@notch/cli` so `@notch/platform` never imports `@notch/cli`. */
export interface IPlatformRuntimeConfig {
  homeDir: string;
  nodesDir: string;
  customNodesDir: string;
  secretsPath: string;
  journalDir: string;
  loadNodesLock: () => Promise<{
    official: Record<string, { hash: string; version: string }>;
    custom: Record<
      string,
      { hash: string; version: string; replace?: boolean }
    >;
  }>;
  loadSecrets: () => Promise<Record<string, JsonValue>>;
}

/** Options accepted by `startPlatformServer()`. */
export interface IPlatformServerOptions {
  /** Runtime paths & loaders. */
  runtime: IPlatformRuntimeConfig;
  /** Bind host (defaults to `"127.0.0.1"`). */
  host?: string;
  /** HTTP port (defaults to `5680`). */
  port?: number;
  /** Optional initial workflow file path to expose via `GET /api/bootstrap`. */
  initialFile?: string;
}

/** Initial bootstrap payload loaded when the SPA boots. */
export interface IBootstrapResponse {
  initialFile?: string;
  initialWorkflow?: IWorkflowDefinition;
  initialDiagnostics?: IApiDiagnostic[];
}
