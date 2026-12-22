/**
 * Interactive JSON tree for NDV Input/Output panes where any field can be
 * dragged onto a parameter input to insert `={{ $json.<path> }}`.
 *
 * @module @notch/platform/ui/ndv
 */

import type { Item, JsonValue } from "@notch/node-api";
import { useState } from "preact/hooks";

/** Builds a safe `={{ $json... }}` expression for a field path. */
export function buildJsonExpr(segments: Array<string | number>): string {
  let expr = "$json";
  for (const seg of segments) {
    if (typeof seg === "number") {
      expr += `[${seg}]`;
    } else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) {
      expr += `.${seg}`;
    } else {
      expr += `[${JSON.stringify(seg)}]`;
    }
  }
  return `={{ ${expr} }}`;
}

export function startExprDrag(
  e: DragEvent,
  segments: Array<string | number>,
): void {
  if (!e.dataTransfer) return;
  const expr = buildJsonExpr(segments);
  e.dataTransfer.effectAllowed = "copy";
  e.dataTransfer.setData("application/x-notch-expr", expr);
  e.dataTransfer.setData("text/plain", expr);
}

function JsonNode({
  label,
  value,
  path,
  depth,
}: {
  label: string;
  value: JsonValue;
  path: Array<string | number>;
  depth: number;
}) {
  const [open, setOpen] = useState(depth < 2);
  const isArray = Array.isArray(value);
  const isObject =
    value !== null && typeof value === "object" && !Array.isArray(value);
  const hasChildren =
    (isArray && value.length > 0) ||
    (isObject && Object.keys(value).length > 0);

  return (
    <div style={{ paddingLeft: depth > 0 ? "14px" : "0" }}>
      <div class="json-tree-row">
        {hasChildren ? (
          <button
            type="button"
            class="json-tree-toggle"
            onClick={() => setOpen(!open)}
            aria-label={open ? "Collapse" : "Expand"}
          >
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span class="json-tree-spacer" />
        )}

        <span
          class="json-tree-key"
          draggable
          title={`Drag to map ${buildJsonExpr(path)}`}
          onDragStart={(e) => startExprDrag(e, path)}
        >
          {label}
        </span>

        <span class="json-tree-colon">:</span>

        {isArray ? (
          <span class="json-tree-meta">[{value.length}]</span>
        ) : isObject ? (
          <span class="json-tree-meta">
            {"{"}
            {Object.keys(value).length}
            {"}"}
          </span>
        ) : (
          <span
            class={`json-tree-val ${
              value === null
                ? "null"
                : typeof value === "string"
                  ? "string"
                  : typeof value === "number"
                    ? "number"
                    : "boolean"
            }`}
          >
            {typeof value === "string" ? JSON.stringify(value) : String(value)}
          </span>
        )}
      </div>

      {hasChildren && open && (
        <div>
          {isArray
            ? value.map((child, idx) => (
                <JsonNode
                  key={idx}
                  label={`[${idx}]`}
                  value={child}
                  path={[...path, idx]}
                  depth={depth + 1}
                />
              ))
            : Object.entries(value).map(([k, v]) => (
                <JsonNode
                  key={k}
                  label={k}
                  value={v}
                  path={[...path, k]}
                  depth={depth + 1}
                />
              ))}
        </div>
      )}
    </div>
  );
}

export function JsonExprTree({ items }: { items: Item[] }) {
  return (
    <div class="json-tree">
      {items.map((item, idx) => (
        <div key={idx} class="json-tree-item">
          {items.length > 1 && (
            <div class="json-tree-item-header">Item {idx}</div>
          )}
          {Object.entries(item.json).map(([k, v]) => (
            <JsonNode key={k} label={k} value={v} path={[k]} depth={0} />
          ))}
        </div>
      ))}
    </div>
  );
}
