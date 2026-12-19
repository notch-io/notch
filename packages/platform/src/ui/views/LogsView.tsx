/**
 * Read-only Logs & Run Journal viewer reading directly from Notch's redacted
 * JSONL log files (`ExecutionLogWriter`) and `~/.notch/journal/*.jsonl`.
 * Never touches or mutates the running daemon process.
 *
 * @module @notch/platform/ui/views
 */

import type { IRunSummary } from "@notch/core";
import { useCallback, useEffect, useState } from "preact/hooks";
import type { ILogLineEntry } from "../../types/index.ts";
import { fetchJournalRuns, fetchWorkflowLogs } from "../api/index.ts";
import { useEditor } from "../state/index.ts";

export function LogsView() {
  const { workflow, sourcePath, showToast } = useEditor();
  const [runs, setRuns] = useState<IRunSummary[]>([]);
  const [logPath, setLogPath] = useState(workflow.log ?? "");
  const [lines, setLines] = useState<ILogLineEntry[]>([]);
  const [resolvedPath, setResolvedPath] = useState<string | undefined>(
    undefined,
  );

  const loadRuns = useCallback(async () => {
    try {
      const res = await fetchJournalRuns();
      setRuns(res.runs);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load journal");
    }
  }, [showToast]);

  const loadLogs = useCallback(async () => {
    const target = logPath.trim();
    if (!target) return;
    try {
      const res = await fetchWorkflowLogs(
        target,
        workflow.name,
        sourcePath,
        150,
      );
      if (!res.ok) {
        showToast(res.error ?? "Failed to read logs");
        return;
      }
      setResolvedPath(res.path);
      setLines(res.lines);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to read logs");
    }
  }, [logPath, showToast, sourcePath, workflow.name]);

  useEffect(() => {
    void loadRuns();
    if (workflow.log) {
      setLogPath(workflow.log);
      void loadLogs();
    }
  }, [loadLogs, loadRuns, workflow.log]);

  return (
    <div class="page-view">
      <div class="page-card" style={{ marginBottom: "20px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "14px",
          }}
        >
          <div>
            <h2 style={{ margin: "0 0 4px", fontSize: "18px" }}>
              Workflow Log File (Read-Only)
            </h2>
            <div class="form-hint">
              Reads Notch's rotating, secret-redacted JSONL logs directly from
              disk.
            </div>
          </div>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => void loadLogs()}
          >
            Refresh
          </button>
        </div>

        <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
          <input
            class="field-input"
            placeholder="@data/logs/news.jsonl or /abs/path/to/file.jsonl"
            value={logPath}
            onInput={(e) => setLogPath((e.target as HTMLInputElement).value)}
          />
          <button
            type="button"
            class="btn btn-primary"
            onClick={() => void loadLogs()}
          >
            Load
          </button>
        </div>

        {resolvedPath && (
          <div class="form-hint" style={{ marginBottom: "8px" }}>
            File: <code>{resolvedPath}</code>
          </div>
        )}

        {lines.length === 0 ? (
          <div class="form-hint">No log lines loaded.</div>
        ) : (
          <pre class="json-pre" style={{ maxHeight: "300px" }}>
            {lines
              .map((l) =>
                l.ts && l.runId && l.node
                  ? `[${l.ts}] [${l.runId}] [${l.node}] status=${l.status ?? "unknown"} ms=${l.ms ?? 0} items=${l.items ?? 0}${l.error ? ` error=${JSON.stringify(l.error)}` : ""}${l.detail ? ` detail=${JSON.stringify(l.detail)}` : ""}`
                  : l.raw,
              )
              .join("\n")}
          </pre>
        )}
      </div>

      <div class="page-card">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "14px",
          }}
        >
          <div>
            <h2 style={{ margin: "0 0 4px", fontSize: "18px" }}>
              Run Journal (Read-Only)
            </h2>
            <div class="form-hint">
              Recorded runs from <code>~/.notch/journal/*.jsonl</code>.
            </div>
          </div>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => void loadRuns()}
          >
            Refresh
          </button>
        </div>

        {runs.length === 0 ? (
          <div class="form-hint">No runs recorded in journal yet.</div>
        ) : (
          <table class="data-table">
            <thead>
              <tr>
                <th>Run ID</th>
                <th>Workflow</th>
                <th>Status</th>
                <th>Duration</th>
                <th>Started</th>
              </tr>
            </thead>
            <tbody>
              {runs.slice(0, 100).map((run) => (
                <tr key={run.runId}>
                  <td style={{ fontFamily: "var(--font-family-mono)" }}>
                    {run.runId.slice(0, 8)}
                  </td>
                  <td>{run.workflow}</td>
                  <td>
                    <span
                      class={`badge ${run.status === "success" ? "badge-success" : run.status === "error" || run.status === "interrupted" ? "badge-danger" : "badge-warning"}`}
                    >
                      {run.status}
                    </span>
                  </td>
                  <td>{run.ms !== undefined ? `${run.ms}ms` : "—"}</td>
                  <td style={{ color: "var(--text-muted)" }}>
                    {run.startedAt ?? run.acceptedAt ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
