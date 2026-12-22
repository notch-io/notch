/**
 * 3-pane Node Details View modal (`Input | Settings | Output`).
 *
 * @module @notch/platform/ui/ndv
 */

import type { Item } from "@notch/node-api";
import { useEffect, useMemo, useState } from "preact/hooks";
import { CloseIcon } from "../layout/index.ts";
import { useEditor } from "../state/index.ts";
import { DataPane } from "./DataPane.tsx";
import { NodeSettingsPane } from "./NodeSettingsPane.tsx";
import { PinDataEditor } from "./PinDataEditor.tsx";

export function NdvModal({ nodeName }: { nodeName: string }) {
  const {
    workflow,
    schemas,
    nodeIo,
    nodeErrors,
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

  useEffect(() => {
    setNameDraft(nodeName);
  }, [nodeName]);

  if (!node) return null;

  const schema = schemas.get(node.type);
  const io = nodeIo[nodeName];
  const pinned = pinnedOutputs[nodeName];
  const outputPorts = pinned ?? io?.outputs;
  const firstOutPort =
    (Array.isArray(schema?.outputs) ? schema.outputs[0] : undefined) ?? "main";

  const resolvedInputs = useMemo(() => {
    if (io?.inputs && Object.keys(io.inputs).length > 0) return io.inputs;
    const ports: Record<string, Item[]> = {};
    for (const conn of workflow.connections) {
      if (conn.to !== nodeName) continue;
      const upstream = pinnedOutputs[conn.from] ?? nodeIo[conn.from]?.outputs;
      if (!upstream) continue;
      const outKey =
        typeof conn.fromOutput === "string" ? conn.fromOutput : "main";
      const inKey = typeof conn.toInput === "string" ? conn.toInput : "main";
      const items =
        upstream[outKey] ?? upstream[Object.keys(upstream)[0] ?? "main"] ?? [];
      ports[inKey] = [...(ports[inKey] ?? []), ...items];
    }
    return Object.keys(ports).length > 0 ? ports : undefined;
  }, [io?.inputs, nodeIo, nodeName, pinnedOutputs, workflow.connections]);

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
            <CloseIcon size={14} />
            Close
          </button>
        </header>

        <div class="ndv-panes">
          <DataPane
            title="Input"
            ports={resolvedInputs}
            emptyHint="Run the workflow or upstream node (or pin upstream output) to inspect input items."
          />

          <NodeSettingsPane
            node={node}
            schema={schema}
            isRunning={isRunning}
            error={nodeErrors[nodeName]}
            onExecute={() => {
              setEditingPin(false);
              void executeNode(nodeName);
            }}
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
