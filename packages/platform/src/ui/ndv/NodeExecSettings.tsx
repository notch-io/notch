/**
 * Node-level execution policy controls (`onError`, `retry`, `timeoutMs`,
 * `alwaysOutputData`, `disabled`).
 *
 * @module @notch/platform/ui/ndv
 */

import type {
  IWorkflowNodeDefinition,
  NodeErrorBehavior,
} from "@notch/workflow";

export interface INodeExecSettingsProps {
  node: IWorkflowNodeDefinition;
  onChange: (
    updater: (n: IWorkflowNodeDefinition) => IWorkflowNodeDefinition,
  ) => void;
}

export function NodeExecSettings({ node, onChange }: INodeExecSettingsProps) {
  return (
    <div>
      <div class="form-field">
        <label class="form-label">On Error</label>
        <select
          class="field-select"
          value={node.onError ?? "stop"}
          onChange={(e) => {
            const val = (e.target as HTMLSelectElement)
              .value as NodeErrorBehavior;
            onChange((n) => ({ ...n, onError: val }));
          }}
        >
          <option value="stop">Stop workflow</option>
          <option value="continue">Continue (attach error to item)</option>
          <option value="error">Route to error output port</option>
        </select>
      </div>

      <div
        style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}
      >
        <div class="form-field">
          <label class="form-label">Retry Max Tries</label>
          <input
            type="number"
            min={1}
            max={5}
            class="field-input"
            value={node.retry?.maxTries ?? ""}
            placeholder="1"
            onInput={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              onChange((n) => ({
                ...n,
                retry: {
                  ...n.retry,
                  ...(raw === "" ? {} : { maxTries: Number(raw) }),
                },
              }));
            }}
          />
        </div>

        <div class="form-field">
          <label class="form-label">Retry Delay (ms)</label>
          <input
            type="number"
            min={0}
            max={60000}
            class="field-input"
            value={node.retry?.delayMs ?? ""}
            placeholder="1000"
            onInput={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              onChange((n) => ({
                ...n,
                retry: {
                  ...n.retry,
                  ...(raw === "" ? {} : { delayMs: Number(raw) }),
                },
              }));
            }}
          />
        </div>
      </div>

      <div class="form-field">
        <label class="form-label">Node Timeout (ms)</label>
        <input
          type="number"
          min={1}
          class="field-input"
          value={node.timeoutMs ?? ""}
          placeholder="Workflow default"
          onInput={(e) => {
            const raw = (e.target as HTMLInputElement).value;
            onChange((n) => {
              if (raw === "") {
                const { timeoutMs: _drop, ...rest } = n;
                return rest;
              }
              return { ...n, timeoutMs: Number(raw) };
            });
          }}
        />
      </div>

      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          marginBottom: "10px",
          fontSize: "13px",
        }}
      >
        <input
          type="checkbox"
          checked={Boolean(node.alwaysOutputData)}
          onChange={(e) =>
            onChange((n) => ({
              ...n,
              alwaysOutputData: (e.target as HTMLInputElement).checked,
            }))
          }
        />
        Always output data (emit empty item if empty)
      </label>

      <label
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          fontSize: "13px",
        }}
      >
        <input
          type="checkbox"
          checked={Boolean(node.disabled)}
          onChange={(e) =>
            onChange((n) => ({
              ...n,
              disabled: (e.target as HTMLInputElement).checked,
            }))
          }
        />
        Disable node (pass input straight through)
      </label>
    </div>
  );
}
