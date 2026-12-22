/**
 * Input/Output data viewer pane (JSON tree & Table views).
 *
 * @module @notch/platform/ui/ndv
 */

import type { Item } from "@notch/node-api";
import { useMemo, useState } from "preact/hooks";
import { JsonExprTree, startExprDrag } from "./JsonExprTree.tsx";

export interface IDataPaneProps {
  title: string;
  ports: Record<string, Item[]> | undefined;
  emptyHint: string;
  pinned?: boolean;
  headerAction?: preact.ComponentChildren;
  children?: preact.ComponentChildren;
}

export function DataPane({
  title,
  ports,
  emptyHint,
  pinned,
  headerAction,
  children,
}: IDataPaneProps) {
  const [view, setView] = useState<"json" | "table">("json");
  const portNames = ports ? Object.keys(ports) : [];
  const [selectedPort, setSelectedPort] = useState<string>(
    portNames[0] ?? "main",
  );
  const activePort = portNames.includes(selectedPort)
    ? selectedPort
    : (portNames[0] ?? "main");
  const items = ports?.[activePort] ?? [];

  const columns = useMemo(() => {
    const keys = new Set<string>();
    for (const item of items.slice(0, 50)) {
      for (const k of Object.keys(item.json)) keys.add(k);
    }
    return [...keys];
  }, [items]);

  return (
    <div class="ndv-pane">
      <div class="ndv-pane-header">
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <strong
            style={{
              fontSize: "13px",
              textTransform: "uppercase",
              letterSpacing: "0.04em",
            }}
          >
            {title}
          </strong>
          {items.length > 0 && (
            <span class={`badge ${pinned ? "badge-pinned" : "badge-success"}`}>
              {items.length} item{items.length === 1 ? "" : "s"}
            </span>
          )}
          {pinned && <span class="badge badge-pinned">Pinned</span>}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
          {headerAction}
          <button
            type="button"
            class={`btn btn-sm${view === "json" ? "" : " btn-ghost"}`}
            onClick={() => setView("json")}
          >
            JSON
          </button>
          <button
            type="button"
            class={`btn btn-sm${view === "table" ? "" : " btn-ghost"}`}
            onClick={() => setView("table")}
          >
            Table
          </button>
        </div>
      </div>

      {portNames.length > 1 && (
        <div
          style={{
            display: "flex",
            gap: "4px",
            padding: "6px 12px",
            borderBottom: "1px solid var(--border-color)",
          }}
        >
          {portNames.map((p) => (
            <button
              key={p}
              type="button"
              class={`btn btn-sm${activePort === p ? "" : " btn-ghost"}`}
              onClick={() => setSelectedPort(p)}
            >
              {p} ({ports?.[p]?.length ?? 0})
            </button>
          ))}
        </div>
      )}

      <div class="ndv-pane-body">
        {children}
        {!children && items.length === 0 && (
          <div
            class="form-hint"
            style={{ textAlign: "center", marginTop: "32px" }}
          >
            {emptyHint}
          </div>
        )}
        {!children && items.length > 0 && view === "json" && (
          <JsonExprTree items={items} />
        )}
        {!children && items.length > 0 && view === "table" && (
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                {columns.map((c) => (
                  <th
                    key={c}
                    draggable
                    style={{ cursor: "grab" }}
                    title={`Drag to map {{ $json.${c} }}`}
                    onDragStart={(e) => startExprDrag(e, [c])}
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((item, idx) => (
                <tr key={idx}>
                  <td style={{ color: "var(--text-muted)" }}>{idx}</td>
                  {columns.map((c) => {
                    const val = item.json[c];
                    return (
                      <td
                        key={c}
                        draggable
                        style={{ cursor: "grab" }}
                        onDragStart={(e) => startExprDrag(e, [c])}
                      >
                        {val === undefined
                          ? ""
                          : typeof val === "object"
                            ? JSON.stringify(val)
                            : String(val)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
