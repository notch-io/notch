/**
 * In-memory pin output editor for the NDV Output pane (never written to YAML).
 *
 * @module @notch/platform/ui/ndv
 */

import type { Item } from "@notch/node-api";
import { useState } from "preact/hooks";

export interface IPinDataEditorProps {
  initialItems: Item[];
  onSave: (items: Item[]) => void;
  onCancel: () => void;
}

export function PinDataEditor({
  initialItems,
  onSave,
  onCancel,
}: IPinDataEditorProps) {
  const [text, setText] = useState(
    JSON.stringify(
      initialItems.length > 0 ? initialItems : [{ json: { example: true } }],
      null,
      2,
    ),
  );
  const [error, setError] = useState<string | undefined>(undefined);

  const handleSave = () => {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) {
        setError(
          "Pinned output must be a JSON array of { json: { ... } } items.",
        );
        return;
      }
      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i] as { json?: unknown };
        if (
          typeof item !== "object" ||
          item === null ||
          typeof item.json !== "object" ||
          item.json === null ||
          Array.isArray(item.json)
        ) {
          setError(`Item ${i} must have a plain object "json" property.`);
          return;
        }
      }
      setError(undefined);
      onSave(parsed as Item[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid JSON");
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        height: "100%",
      }}
    >
      <div class="form-hint">
        Pinned output stays <strong>in memory only</strong> for this editor
        session and is never exported to YAML.
      </div>
      <textarea
        class="field-textarea"
        style={{ flex: 1, minHeight: "220px" }}
        value={text}
        onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
      />
      {error && (
        <div style={{ color: "var(--color-danger)", fontSize: "12px" }}>
          {error}
        </div>
      )}
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "6px" }}>
        <button type="button" class="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          class="btn btn-sm btn-primary"
          onClick={handleSave}
        >
          Pin in memory
        </button>
      </div>
    </div>
  );
}
