/**
 * 3-pane Node Details View modal (`Input | Settings | Output`) matching n8n's
 * `NodeDetailsView.vue` (inset 24px, radius 16px, center pane 420px).
 *
 * @module @notch/platform/ui/ndv
 */

import { useState } from "preact/hooks";
import { useEditor } from "../state/index.ts";
import { DataPane } from "./DataPane.tsx";
import { NodeSettingsPane } from "./NodeSettingsPane.tsx";
import { PinDataEditor } from "./PinDataEditor.tsx";

export function NdvModal({ nodeName }: { nodeName: string }) {
  const {
    workflow,
    schemas,
    nodeIo,
    pinnedOutputs,
    isRunning,
    setNdvNodeName,
    updateNode,
    renameNode,
    executeNode,
    setPinnedOutput,
    clearPinnedOutput,
  } = useEditor();

  const node = workflow.nodes.find((n) => n.name === nodeName);
  const [nameDraft, setNameDraft] = useState(nodeName);
  const [editingPin, setEditingPin] = useState(false);

  if (!node) return null;

  const schema = schemas.get(node.type);
  const io = nodeIo[nodeName];
  const pinned = pinnedOutputs[nodeName];
  const outputPorts = pinned ?? io?.outputs;
  const firstOutPort =
    (Array.isArray(schema?.outputs) ? schema.outputs[0] : undefined) ?? "main";

  return (
    <div
      class="ndv-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) setNdvNodeName(undefined);
      }}
    >
      <div class="ndv-dialog">
        <header class="ndv-header">
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <input
              class="workflow-name-input"
              value={nameDraft}
              onInput={(e) =>
                setNameDraft((e.target as HTMLInputElement).value)
              }
              onBlur={() => {
                if (!renameNode(nodeName, nameDraft)) setNameDraft(nodeName);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  (e.target as HTMLInputElement).blur();
                }
              }}
              aria-label="Node name"
            />
            <span class="form-hint">{node.type}</span>
          </div>

          <button
            type="button"
            class="btn btn-sm btn-ghost"
            onClick={() => setNdvNodeName(undefined)}
          >
            ✕ Close
          </button>
        </header>

        <div class="ndv-panes">
          <DataPane
            title="Input"
            ports={io?.inputs}
            emptyHint="Run the workflow or upstream node to inspect input items."
          />

          <NodeSettingsPane
            node={node}
            schema={schema}
            isRunning={isRunning}
            onExecute={() => void executeNode(nodeName)}
            onChange={(updater) => updateNode(nodeName, updater)}
          />

          <DataPane
            title="Output"
            ports={outputPorts}
            pinned={Boolean(pinned)}
            emptyHint="Click Execute node to see output, or pin sample data in memory."
            headerAction={
              pinned ? (
                <button
                  type="button"
                  class="btn btn-sm"
                  onClick={() => clearPinnedOutput(nodeName)}
                >
                  Unpin
                </button>
              ) : (
                <button
                  type="button"
                  class="btn btn-sm"
                  onClick={() => setEditingPin(!editingPin)}
                >
                  {editingPin ? "Close Pin" : "Pin"}
                </button>
              )
            }
          >
            {editingPin ? (
              <PinDataEditor
                initialItems={outputPorts?.[firstOutPort] ?? []}
                onSave={(items) => {
                  setPinnedOutput(nodeName, firstOutPort, items);
                  setEditingPin(false);
                }}
                onCancel={() => setEditingPin(false)}
              />
            ) : undefined}
          </DataPane>
        </div>
      </div>
    </div>
  );
}
