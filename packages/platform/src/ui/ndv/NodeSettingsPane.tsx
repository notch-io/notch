/**
 * Center Settings pane inside the 3-pane NDV modal (`Parameters | Settings` tabs
 * and `Execute node` action).
 *
 * @module @notch/platform/ui/ndv
 */

import type { IActionSchema, IWorkflowNodeDefinition } from "@notch/workflow";
import { useState } from "preact/hooks";
import { NodeExecSettings } from "./NodeExecSettings.tsx";
import { SchemaForm } from "./SchemaForm.tsx";

export interface INodeSettingsPaneProps {
  node: IWorkflowNodeDefinition;
  schema: IActionSchema | undefined;
  isRunning: boolean;
  error?: string | undefined;
  onExecute: () => void;
  onChange: (
    updater: (n: IWorkflowNodeDefinition) => IWorkflowNodeDefinition,
  ) => void;
}

export function NodeSettingsPane({
  node,
  schema,
  isRunning,
  error,
  onExecute,
  onChange,
}: INodeSettingsPaneProps) {
  const [tab, setTab] = useState<"params" | "settings">("params");

  return (
    <div class="ndv-pane">
      <div class="ndv-pane-header">
        <div class="ndv-tabs">
          <button
            type="button"
            class={`ndv-tab${tab === "params" ? " active" : ""}`}
            onClick={() => setTab("params")}
          >
            Parameters
          </button>
          <button
            type="button"
            class={`ndv-tab${tab === "settings" ? " active" : ""}`}
            onClick={() => setTab("settings")}
          >
            Settings
          </button>
        </div>

        <button
          type="button"
          class="btn btn-sm btn-primary"
          disabled={isRunning}
          onClick={onExecute}
        >
          ▶ Execute node
        </button>
      </div>

      <div class="ndv-pane-body">
        {error && <div class="ndv-error-banner">{error}</div>}
        {tab === "params" ? (
          <SchemaForm
            schema={schema}
            params={node.params ?? {}}
            onChange={(nextParams) =>
              onChange((n) => ({ ...n, params: nextParams }))
            }
          />
        ) : (
          <NodeExecSettings node={node} onChange={onChange} />
        )}
      </div>
    </div>
  );
}
