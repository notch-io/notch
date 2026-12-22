/**
 * Top header bar with centered overlapping segmented tabs (`Editor | Secrets | Logs`),
 * segmented tabs (`Editor | Secrets | Logs`), workflow title editing, validation
 * badge, and Import / Save / Export YAML dialogs.
 *
 * @module @notch/platform/ui/layout
 */

import { useState } from "preact/hooks";
import {
  exportWorkflowYaml,
  importWorkflow,
  saveWorkflowFile,
} from "../api/index.ts";
import { type ActiveTab, useEditor } from "../state/index.ts";
import { handleTextareaTab } from "../ndv/index.ts";
import { MoonIcon, NotchLogo, SunIcon } from "./Icons.tsx";

export function MainHeader() {
  const {
    workflow,
    sourcePath,
    diagnostics,
    activeTab,
    setActiveTab,
    setWorkflowName,
    loadWorkflow,
    newWorkflow,
    setSourcePath,
    setRightDrawer,
    rightDrawer,
    theme,
    toggleTheme,
    showToast,
  } = useEditor();

  const [importOpen, setImportOpen] = useState(false);
  const [importPath, setImportPath] = useState("");
  const [importText, setImportText] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [savePath, setSavePath] = useState(sourcePath ?? "");

  const handleImport = async () => {
    try {
      const res = await importWorkflow(
        importPath.trim() ? { path: importPath.trim() } : { yaml: importText },
      );
      if (!res.workflow) {
        showToast(res.diagnostics[0]?.message ?? "Import failed");
        return;
      }
      loadWorkflow(res.workflow, res.path, res.diagnostics);
      setImportOpen(false);
      setImportPath("");
      setImportText("");
      showToast(`Imported "${res.workflow.name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Import failed");
    }
  };

  const handleSave = async () => {
    const target = savePath.trim();
    if (!target) {
      showToast("Enter an absolute file path ending in .yaml");
      return;
    }
    try {
      const res = await saveWorkflowFile(target, workflow);
      if (!res.ok) {
        showToast(res.diagnostics[0]?.message ?? "Save failed");
        return;
      }
      setSourcePath(res.path);
      setSaveOpen(false);
      showToast(`Saved ${res.path}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Save failed");
    }
  };

  const handleExportDownload = async () => {
    try {
      const res = await exportWorkflowYaml(workflow);
      if (!res.yaml) return;
      const blob = new Blob([res.yaml], { type: "application/x-yaml" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${workflow.name || "workflow"}.yaml`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("Downloaded workflow YAML");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Export failed");
    }
  };

  const tabs: Array<{ id: ActiveTab; label: string }> = [
    { id: "editor", label: "Editor" },
    { id: "secrets", label: "Secrets" },
    { id: "logs", label: "Logs" },
  ];

  return (
    <>
      <header class="main-header">
        <div class="header-left">
          <NotchLogo size={28} />
          <input
            class="workflow-name-input"
            value={workflow.name}
            onInput={(e) =>
              setWorkflowName((e.target as HTMLInputElement).value)
            }
            aria-label="Workflow name"
          />
          {diagnostics.length === 0 ? (
            <span class="badge badge-success">Valid</span>
          ) : (
            <span
              class="badge badge-danger"
              title={diagnostics.map((d) => d.message).join("\n")}
            >
              {diagnostics.length} issue{diagnostics.length === 1 ? "" : "s"}
            </span>
          )}
        </div>

        <nav class="segment-bar" aria-label="Primary view">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              class={`segment-tab${activeTab === tab.id ? " active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div class="header-right">
          <button type="button" class="btn btn-sm" onClick={newWorkflow}>
            New
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() => setImportOpen(true)}
          >
            Import
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={() =>
              setRightDrawer(rightDrawer === "yaml" ? "none" : "yaml")
            }
          >
            YAML
          </button>
          <button
            type="button"
            class="btn btn-sm"
            onClick={handleExportDownload}
          >
            Export
          </button>
          <button
            type="button"
            class="btn btn-sm btn-primary"
            onClick={() => {
              setSavePath(sourcePath ?? "");
              setSaveOpen(true);
            }}
          >
            Save
          </button>
          <button
            type="button"
            class="btn btn-sm btn-ghost btn-icon"
            onClick={toggleTheme}
            title={
              theme === "dark"
                ? "Switch to light theme"
                : "Switch to dark theme"
            }
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
          </button>
        </div>
      </header>

      {importOpen && (
        <div
          class="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setImportOpen(false);
          }}
        >
          <div class="modal-card">
            <h3 style={{ margin: "0 0 12px" }}>Import Workflow YAML</h3>
            <div class="form-field">
              <label class="form-label">Absolute file path</label>
              <input
                class="field-input"
                placeholder="/abs/path/to/workflow.yaml"
                value={importPath}
                onInput={(e) =>
                  setImportPath((e.target as HTMLInputElement).value)
                }
              />
            </div>
            <div class="form-field">
              <label class="form-label">Or paste YAML directly</label>
              <textarea
                class="field-textarea"
                rows={8}
                placeholder="notch: 1&#10;name: my-workflow&#10;nodes: []&#10;connections: []"
                value={importText}
                onKeyDown={(e) => handleTextareaTab(e, setImportText)}
                onInput={(e) =>
                  setImportText((e.target as HTMLTextAreaElement).value)
                }
              />
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: "8px",
              }}
            >
              <button
                type="button"
                class="btn"
                onClick={() => setImportOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn btn-primary"
                onClick={() => void handleImport()}
              >
                Import
              </button>
            </div>
          </div>
        </div>
      )}

      {saveOpen && (
        <div
          class="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSaveOpen(false);
          }}
        >
          <div class="modal-card">
            <h3 style={{ margin: "0 0 12px" }}>Save Workflow YAML</h3>
            <p class="form-hint" style={{ marginTop: 0 }}>
              Choose a file path to save this workflow as YAML.
            </p>
            <div class="form-field">
              <label class="form-label">Absolute destination path</label>
              <input
                class="field-input"
                placeholder="/abs/path/to/workflow.yaml"
                value={savePath}
                onInput={(e) =>
                  setSavePath((e.target as HTMLInputElement).value)
                }
              />
            </div>
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: "8px",
              }}
            >
              <button
                type="button"
                class="btn"
                onClick={() => setSaveOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                class="btn btn-primary"
                onClick={() => void handleSave()}
              >
                Save YAML
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
