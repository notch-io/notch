/**
 * Live pure `notch: 1` YAML preview drawer (zero `x`/`y`, zero pinned outputs).
 *
 * @module @notch/platform/ui/drawer
 */

import { useEffect, useState } from "preact/hooks";
import { exportWorkflowYaml } from "../api/index.ts";
import { useEditor } from "../state/index.ts";

export function YamlPreviewDrawer() {
  const { workflow, setRightDrawer, showToast } = useEditor();
  const [yamlText, setYamlText] = useState("");

  useEffect(() => {
    let active = true;
    void exportWorkflowYaml(workflow)
      .then((res) => {
        if (active && res.yaml) setYamlText(res.yaml);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [workflow]);

  const copyYaml = async () => {
    await navigator.clipboard.writeText(yamlText);
    showToast("Copied YAML to clipboard");
  };

  return (
    <aside class="right-drawer" style={{ width: "440px" }}>
      <div class="drawer-header">
        <div>
          <h3 class="drawer-title">Workflow YAML</h3>
          <div class="form-hint">Pure notch: 1 output (no x/y or pins)</div>
        </div>
        <div style={{ display: "flex", gap: "6px" }}>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => void copyYaml()}
          >
            Copy
          </button>
          <button
            type="button"
            class="btn btn-sm btn-ghost"
            onClick={() => setRightDrawer("none")}
          >
            ✕
          </button>
        </div>
      </div>
      <div class="drawer-scroll">
        <pre class="json-pre" style={{ minHeight: "100%" }}>
          {yamlText || "# Empty workflow"}
        </pre>
      </div>
    </aside>
  );
}
