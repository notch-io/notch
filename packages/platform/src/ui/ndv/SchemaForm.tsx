/**
 * Dynamic form generator rendering all 8 `action.yaml` v1 parameter types
 * (`string`, `number`, `boolean`, `enum`, `string[]`, `record`, `json`, `path`)
 * with an Expression toggle (`={{ ... }}`) for non-static fields.
 *
 * @module @notch/platform/ui/ndv
 */

import type {
  IActionParamSchema,
  IActionSchema,
  JsonObject,
  JsonValue,
} from "@notch/workflow";
import { useEffect, useState } from "preact/hooks";
import { handleTextareaTab } from "./TextEditUtils.ts";

export interface ISchemaFormProps {
  schema: IActionSchema | undefined;
  params: JsonObject;
  onChange: (nextParams: JsonObject) => void;
}

function isExpr(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trimStart().startsWith("={{") &&
    value.trimEnd().endsWith("}}")
  );
}

const multilineParamNames =
  /^(body|text|message|template|code|script|prompt|content|description|markdown|html|sql|query)$/i;

function JsonRecordField({
  spec,
  value,
  onChange,
}: {
  spec: IActionParamSchema;
  value: JsonValue | undefined;
  onChange: (val: JsonValue | undefined) => void;
}) {
  const formatVal = (v: JsonValue | undefined) =>
    v === undefined
      ? ""
      : typeof v === "string"
        ? v
        : JSON.stringify(v, null, 2);

  const [draft, setDraft] = useState(() => formatVal(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatVal(value));
  }, [focused, value]);

  const applyRaw = (raw: string) => {
    setDraft(raw);
    if (!raw.trim()) {
      onChange(undefined);
      return;
    }
    try {
      onChange(JSON.parse(raw) as JsonValue);
    } catch {
      onChange(raw);
    }
  };

  return (
    <textarea
      class="field-textarea"
      rows={4}
      value={draft}
      placeholder={spec.type === "record" ? '{ "key": "value" }' : "{}"}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onKeyDown={(e) => handleTextareaTab(e, applyRaw)}
      onInput={(e) => applyRaw((e.target as HTMLTextAreaElement).value)}
    />
  );
}

function StringArrayField({
  value,
  onChange,
}: {
  value: JsonValue | undefined;
  onChange: (val: JsonValue | undefined) => void;
}) {
  const formatArr = (v: JsonValue | undefined) =>
    Array.isArray(v) ? v.map(String).join("\n") : "";

  const [draft, setDraft] = useState(() => formatArr(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setDraft(formatArr(value));
  }, [focused, value]);

  const applyRaw = (raw: string) => {
    setDraft(raw);
    const lines = raw
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    onChange(lines);
  };

  return (
    <textarea
      class="field-textarea"
      rows={3}
      placeholder="One value per line"
      value={draft}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        setDraft(formatArr(value));
      }}
      onKeyDown={(e) => handleTextareaTab(e, applyRaw)}
      onInput={(e) => applyRaw((e.target as HTMLTextAreaElement).value)}
    />
  );
}

function ParamControl({
  name,
  spec,
  value,
  onChange,
}: {
  name: string;
  spec: IActionParamSchema;
  value: JsonValue | undefined;
  onChange: (val: JsonValue | undefined) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [multiline, setMultiline] = useState(
    () =>
      (typeof value === "string" && value.includes("\n")) ||
      (spec.type === "string" && multilineParamNames.test(name)),
  );
  const exprMode = isExpr(value);
  const options = spec.options ?? spec.values ?? [];

  const handleDrop = (e: DragEvent) => {
    if (spec.static) return;
    const expr =
      e.dataTransfer?.getData("application/x-notch-expr") ||
      e.dataTransfer?.getData("text/plain");
    setDragOver(false);
    if (!expr) return;
    e.preventDefault();
    onChange(expr);
  };

  const toggleExpr = () => {
    if (exprMode) {
      onChange(spec.default ?? "");
    } else {
      const inner =
        value === undefined || value === "" ? "$json." : JSON.stringify(value);
      onChange(`={{ ${inner} }}`);
    }
  };

  return (
    <div class="form-field">
      <div class="form-label-row">
        <label class="form-label">
          {name}
          {spec.required && (
            <span style={{ color: "var(--color-danger)", marginLeft: "3px" }}>
              *
            </span>
          )}
          {spec.secret && (
            <span
              class="badge badge-warning"
              style={{ marginLeft: "6px", height: "22px", fontSize: "12px" }}
            >
              secret
            </span>
          )}
        </label>
        {!spec.static && (
          <button
            type="button"
            class={`btn btn-sm${exprMode ? " btn-primary" : " btn-ghost"}`}
            style={{ height: "24px", padding: "0 8px", fontSize: "12px" }}
            onClick={toggleExpr}
            title="Toggle ={{ ... }} expression mode"
          >
            fx
          </button>
        )}
      </div>

      <div
        class={`field-drop-wrap${dragOver ? " active" : ""}`}
        onDragOver={(e) => {
          if (spec.static) return;
          e.preventDefault();
          if (!dragOver) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
      >
        {exprMode ? (
          multiline ? (
            <textarea
              class="field-textarea"
              rows={3}
              value={String(value)}
              placeholder="={{ $json.value }}"
              onKeyDown={(e) => handleTextareaTab(e, (next) => onChange(next))}
              onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)}
            />
          ) : (
            <input
              class="field-input"
              style={{ fontFamily: "var(--font-family-mono)" }}
              value={String(value)}
              placeholder="={{ $json.value }}"
              onKeyDown={(e) => {
                if (e.key === "Enter" && e.shiftKey) {
                  e.preventDefault();
                  setMultiline(true);
                }
              }}
              onInput={(e) => onChange((e.target as HTMLInputElement).value)}
            />
          )
        ) : spec.type === "boolean" ? (
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              fontSize: "13px",
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(value ?? spec.default ?? false)}
              onChange={(e) => onChange((e.target as HTMLInputElement).checked)}
            />
            <span>
              {Boolean(value ?? spec.default ?? false) ? "true" : "false"}
            </span>
          </label>
        ) : spec.type === "enum" ? (
          <select
            class="field-select"
            value={String(value ?? spec.default ?? "")}
            onChange={(e) => onChange((e.target as HTMLSelectElement).value)}
          >
            {!spec.required && <option value="">—</option>}
            {options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        ) : spec.type === "number" ? (
          <input
            type="number"
            class="field-input"
            min={spec.min}
            max={spec.max}
            value={
              value === undefined
                ? spec.default !== undefined
                  ? String(spec.default)
                  : ""
                : String(value)
            }
            onInput={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              onChange(raw === "" ? undefined : Number(raw));
            }}
          />
        ) : spec.type === "json" || spec.type === "record" ? (
          <JsonRecordField spec={spec} value={value} onChange={onChange} />
        ) : spec.type === "string[]" ? (
          <StringArrayField value={value} onChange={onChange} />
        ) : multiline && spec.type !== "path" ? (
          <textarea
            class="field-textarea"
            rows={3}
            placeholder={spec.default !== undefined ? String(spec.default) : ""}
            value={value === undefined ? "" : String(value)}
            onKeyDown={(e) =>
              handleTextareaTab(e, (next) =>
                onChange(next === "" ? undefined : next),
              )
            }
            onInput={(e) => {
              const raw = (e.target as HTMLTextAreaElement).value;
              onChange(raw === "" ? undefined : raw);
            }}
          />
        ) : (
          <input
            class="field-input"
            placeholder={
              spec.type === "path"
                ? "/abs/path or @data/file or @workflow/file"
                : spec.default !== undefined
                  ? String(spec.default)
                  : ""
            }
            value={value === undefined ? "" : String(value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.shiftKey && spec.type !== "path") {
                e.preventDefault();
                setMultiline(true);
              }
            }}
            onInput={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              onChange(raw === "" ? undefined : raw);
            }}
          />
        )}
      </div>

      {spec.description && <div class="form-hint">{spec.description}</div>}
    </div>
  );
}

export function SchemaForm({ schema, params, onChange }: ISchemaFormProps) {
  if (!schema) {
    return (
      <div class="form-field">
        <label class="form-label">Raw Parameters (JSON)</label>
        <div class="form-hint">
          Schema not installed locally — editing raw JSON parameters.
        </div>
        <textarea
          class="field-textarea"
          rows={10}
          value={JSON.stringify(params, null, 2)}
          onInput={(e) => {
            try {
              const parsed = JSON.parse(
                (e.target as HTMLTextAreaElement).value,
              ) as JsonObject;
              onChange(parsed);
            } catch {
              // Wait for valid JSON
            }
          }}
        />
      </div>
    );
  }

  const entries = Object.entries(schema.params);
  if (entries.length === 0) {
    return (
      <div class="form-hint" style={{ marginTop: "8px" }}>
        This node has no configurable parameters in <code>action.yaml</code>.
      </div>
    );
  }

  return (
    <div>
      {entries.map(([name, spec]) => (
        <ParamControl
          key={name}
          name={name}
          spec={spec}
          value={params[name]}
          onChange={(val) => {
            const next: JsonObject = { ...params };
            if (val === undefined) delete next[name];
            else next[name] = val;
            onChange(next);
          }}
        />
      ))}
    </div>
  );
}
