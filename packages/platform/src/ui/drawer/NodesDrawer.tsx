/**
 * Right-side Nodes Creator Drawer populated straight from `NodeRegistry`
 * (`action.yaml` schemas).
 *
 * @module @notch/platform/ui/drawer
 */

import type { IActionSchema } from "@notch/workflow";
import { useMemo, useState } from "preact/hooks";
import { CloseIcon } from "../layout/index.ts";
import { useEditor } from "../state/index.ts";

export function NodesDrawer() {
  const {
    schemas,
    brokenNodes,
    addNode,
    setRightDrawer,
    setPendingConnectFrom,
    pendingConnectFrom,
  } = useEditor();
  const [query, setQuery] = useState("");

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const groups: Record<"trigger" | "webhook" | "action", IActionSchema[]> = {
      trigger: [],
      webhook: [],
      action: [],
    };
    for (const s of schemas.values()) {
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !(s.description ?? "").toLowerCase().includes(q)
      ) {
        continue;
      }
      groups[s.kind].push(s);
    }
    groups.trigger.sort((a, b) => a.name.localeCompare(b.name));
    groups.webhook.sort((a, b) => a.name.localeCompare(b.name));
    groups.action.sort((a, b) => a.name.localeCompare(b.name));
    return groups;
  }, [query, schemas]);

  const close = () => {
    setRightDrawer("none");
    setPendingConnectFrom(undefined);
  };

  return (
    <aside class="right-drawer">
      <div class="drawer-header">
        <div>
          <h3 class="drawer-title">
            {pendingConnectFrom
              ? `Connect from ${pendingConnectFrom.nodeName}`
              : "Nodes"}
          </h3>
          {pendingConnectFrom && (
            <div class="form-hint">Output: {pendingConnectFrom.outputPort}</div>
          )}
        </div>
        <button
          type="button"
          class="btn btn-sm btn-ghost btn-icon"
          onClick={close}
          aria-label="Close nodes drawer"
        >
          <CloseIcon size={14} />
        </button>
      </div>

      <div
        style={{
          padding: "12px 16px",
          borderBottom: "1px solid var(--border-color)",
        }}
      >
        <input
          class="field-input"
          placeholder="Search installed nodes..."
          value={query}
          onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
          autofocus
        />
      </div>

      <div class="drawer-scroll">
        {schemas.size === 0 && (
          <div class="form-hint">
            No nodes loaded. Install nodes with <code>notch nodes install</code>
            .
          </div>
        )}

        {(["trigger", "webhook", "action"] as const).map((kind) => {
          const list = grouped[kind];
          if (list.length === 0) return null;
          return (
            <div key={kind} style={{ marginBottom: "18px" }}>
              <div
                style={{
                  fontSize: "12.5px",
                  fontWeight: 600,
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                  color: "var(--text-muted)",
                  padding: "0 14px 8px",
                }}
              >
                {kind}s ({list.length})
              </div>
              {list.map((schema) => (
                <div
                  key={schema.name}
                  class="node-list-item"
                  onClick={() => {
                    addNode(schema);
                    close();
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span style={{ fontWeight: 600, fontSize: "15px" }}>
                      {schema.name}
                    </span>
                    <span class="form-hint">{schema.version ?? "1.0.0"}</span>
                  </div>
                  {schema.description && (
                    <div class="form-hint">{schema.description}</div>
                  )}
                </div>
              ))}
            </div>
          );
        })}

        {brokenNodes.length > 0 && (
          <div
            style={{
              marginTop: "16px",
              borderTop: "1px solid var(--border-color)",
              paddingTop: "12px",
            }}
          >
            <div
              style={{
                fontSize: "12.5px",
                fontWeight: 600,
                color: "var(--color-danger)",
                marginBottom: "6px",
              }}
            >
              Broken nodes ({brokenNodes.length})
            </div>
            {brokenNodes.map((b) => (
              <div
                key={b.name}
                class="form-hint"
                style={{ marginBottom: "4px" }}
              >
                <strong>{b.name}:</strong> {b.error}
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
