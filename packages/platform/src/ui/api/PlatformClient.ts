/**
 * Typed plain-HTTP client for `@notch/platform`'s `/api/*` endpoints.
 *
 * @module @notch/platform/ui/api
 */

import type {
  IBootstrapResponse,
  IExportWorkflowResponse,
  IImportWorkflowResponse,
  IJournalRunsResponse,
  ILogsResponse,
  INodesListResponse,
  IRevealSecretResponse,
  IRunSingleNodeRequest,
  IRunSingleNodeResponse,
  IRunWorkflowRequest,
  IRunWorkflowResponse,
  ISaveSecretsRequest,
  ISaveWorkflowResponse,
  ISecretsListResponse,
  IValidateResponse,
} from "../../types/index.ts";
import type { IWorkflowDefinition } from "@notch/workflow";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok && !(typeof data === "object" && data !== null && "ok" in data)) {
    throw new Error(data.error ?? `HTTP ${res.status}`);
  }
  return data;
}

/** Loads initial workflow file passed via `--file`, if any. */
export function fetchBootstrap(): Promise<IBootstrapResponse> {
  return requestJson<IBootstrapResponse>("/api/bootstrap");
}

/** Lists installed node schemas (`action.yaml`) and broken nodes. */
export function fetchNodes(): Promise<INodesListResponse> {
  return requestJson<INodesListResponse>("/api/nodes");
}

/** Validates a workflow definition or YAML text via `@notch/workflow`. */
export function validateWorkflow(payload: {
  yaml?: string;
  workflow?: IWorkflowDefinition;
}): Promise<IValidateResponse> {
  return requestJson<IValidateResponse>("/api/workflow/validate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** Imports a workflow from an absolute file path or raw YAML text. */
export function importWorkflow(payload: {
  path?: string;
  yaml?: string;
}): Promise<IImportWorkflowResponse> {
  return requestJson<IImportWorkflowResponse>("/api/workflow/import", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** Serializes the workflow definition into pure `notch: 1` YAML. */
export function exportWorkflowYaml(
  workflow: IWorkflowDefinition,
): Promise<IExportWorkflowResponse> {
  return requestJson<IExportWorkflowResponse>("/api/workflow/export", {
    method: "POST",
    body: JSON.stringify({ workflow }),
  });
}

/** Atomically saves the workflow YAML to an absolute disk path. */
export function saveWorkflowFile(
  path: string,
  workflow: IWorkflowDefinition,
): Promise<ISaveWorkflowResponse> {
  return requestJson<ISaveWorkflowResponse>("/api/workflow/save", {
    method: "POST",
    body: JSON.stringify({ path, workflow }),
  });
}

/** Runs the full workflow via plain HTTP and returns redacted per-node I/O. */
export function runWorkflow(
  payload: IRunWorkflowRequest,
): Promise<IRunWorkflowResponse> {
  return requestJson<IRunWorkflowResponse>("/api/run", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** Executes a single node in isolation via plain HTTP. */
export function runSingleNode(
  payload: IRunSingleNodeRequest,
): Promise<IRunSingleNodeResponse> {
  return requestJson<IRunSingleNodeResponse>("/api/run-node", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** Aborts an in-flight editor test run. */
export function stopRun(
  runId: string,
): Promise<{ ok: boolean; runId: string }> {
  return requestJson<{ ok: boolean; runId: string }>(
    `/api/runs/${encodeURIComponent(runId)}/stop`,
    { method: "POST" },
  );
}

/** Reads past run summaries from `~/.notch/journal` (read-only). */
export function fetchJournalRuns(
  workflow?: string,
): Promise<IJournalRunsResponse> {
  const qs = workflow ? `?workflow=${encodeURIComponent(workflow)}` : "";
  return requestJson<IJournalRunsResponse>(`/api/runs${qs}`);
}

/** Reads redacted JSONL log lines from a workflow log file (read-only). */
export function fetchWorkflowLogs(
  path: string,
  workflow?: string,
  sourcePath?: string,
  lines = 120,
): Promise<ILogsResponse> {
  const params = new URLSearchParams({ path, lines: String(lines) });
  if (workflow) params.set("workflow", workflow);
  if (sourcePath) params.set("sourcePath", sourcePath);
  return requestJson<ILogsResponse>(`/api/logs?${params.toString()}`);
}

/** Lists masked secret keys from `~/.notch/secrets.yaml`. */
export function fetchSecrets(): Promise<ISecretsListResponse> {
  return requestJson<ISecretsListResponse>("/api/secrets");
}

/** Reveals a single secret value explicitly on demand. */
export function revealSecret(
  service: string,
  key: string,
): Promise<IRevealSecretResponse> {
  return requestJson<IRevealSecretResponse>("/api/secrets/reveal", {
    method: "POST",
    body: JSON.stringify({ service, key }),
  });
}

/** Atomically saves `~/.notch/secrets.yaml` (`0o600`). */
export function saveSecrets(
  payload: ISaveSecretsRequest,
): Promise<ISecretsListResponse> {
  return requestJson<ISecretsListResponse>("/api/secrets", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}
