/**
 * Bottom collapsible Logs panel (32px collapsed / 220px open) displaying
 * compile diagnostics and the latest in-memory test run summary.
 *
 * @module @notch/platform/ui/layout
 */

import { useEditor } from "../state/index.ts";
import { ChevronIcon } from "./Icons.tsx";

export function BottomLogsPanel() {
  const { logsOpen, setLogsOpen, lastRun, diagnostics, setActiveTab } =
    useEditor();

  return (
    <section class={`logs-panel${logsOpen ? " open" : ""}`}>
      <div class="logs-header" onClick={() => setLogsOpen(!logsOpen)}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <span
            style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
          >
            <ChevronIcon size={13} direction={logsOpen ? "down" : "right"} />
            Logs
          </span>
          {lastRun && (
            <span
              class={`badge ${lastRun.ok ? "badge-success" : "badge-danger"}`}
            >
              {lastRun.status}
            </span>
          )}
          {diagnostics.length > 0 && (
            <span class="badge badge-warning">
              {diagnostics.length} diagnostic
              {diagnostics.length === 1 ? "" : "s"}
            </span>
          )}
        </div>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          onClick={(e) => {
            e.stopPropagation();
            setActiveTab("logs");
          }}
        >
          Open Full Logs
        </button>
      </div>

      {logsOpen && (
        <div class="logs-body">
          {diagnostics.map((d, idx) => (
            <div key={`diag-${idx}`} class="log-row">
              <span style={{ color: "var(--color-warning)", fontWeight: 600 }}>
                [{d.code}]
              </span>
              <span>{d.message}</span>
              {d.location && (
                <span style={{ color: "var(--text-muted)" }}>
                  at {d.location}
                </span>
              )}
              {d.hint && (
                <span style={{ color: "var(--color-success)" }}>
                  hint: {d.hint}
                </span>
              )}
            </div>
          ))}

          {lastRun && (
            <>
              {lastRun.error && (
                <div class="log-row">
                  <span
                    style={{ color: "var(--color-danger)", fontWeight: 600 }}
                  >
                    [error]
                  </span>
                  <span>
                    {lastRun.error.node ? `${lastRun.error.node}: ` : ""}
                    {lastRun.error.message}
                  </span>
                </div>
              )}
              {lastRun.nodes.map((node) => (
                <div key={node.name} class="log-row">
                  <span
                    style={{
                      color:
                        node.status === "success"
                          ? "var(--color-success)"
                          : node.status === "failed"
                            ? "var(--color-danger)"
                            : "var(--text-muted)",
                      width: "68px",
                    }}
                  >
                    {node.status}
                  </span>
                  <span style={{ fontWeight: 600, minWidth: "130px" }}>
                    {node.name}
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>
                    {node.ms}ms
                  </span>
                  <span style={{ color: "var(--text-muted)" }}>
                    in={node.itemsIn} out={node.itemsOut}
                  </span>
                </div>
              ))}
            </>
          )}

          {diagnostics.length === 0 && !lastRun && (
            <div style={{ color: "var(--text-muted)" }}>
              No output yet. Execute the workflow to see run details here.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
