/**
 * Collapsible left sidebar rail (42px collapsed / 200px expanded) matching n8n's
 * `MainSidebar.vue` dimensions and styling.
 *
 * @module @notch/platform/ui/layout
 */

import { useEditor } from "../state/index.ts";

export function LeftSidebar() {
  const {
    activeTab,
    setActiveTab,
    rightDrawer,
    setRightDrawer,
    sidebarExpanded,
    setSidebarExpanded,
    theme,
    toggleTheme,
  } = useEditor();

  return (
    <aside class={`left-sidebar${sidebarExpanded ? " expanded" : ""}`}>
      <div class="sidebar-group">
        <button
          type="button"
          class="sidebar-item"
          onClick={() => setSidebarExpanded(!sidebarExpanded)}
          title={sidebarExpanded ? "Collapse sidebar" : "Expand sidebar"}
        >
          <span>{sidebarExpanded ? "«" : "»"}</span>
          {sidebarExpanded && <span>Notch Platform</span>}
        </button>

        <button
          type="button"
          class={`sidebar-item${activeTab === "editor" ? " active" : ""}`}
          onClick={() => setActiveTab("editor")}
          title="Workflow Editor"
        >
          <span>◇</span>
          {sidebarExpanded && <span>Editor</span>}
        </button>

        <button
          type="button"
          class={`sidebar-item${rightDrawer === "nodes" ? " active" : ""}`}
          onClick={() => {
            setActiveTab("editor");
            setRightDrawer(rightDrawer === "nodes" ? "none" : "nodes");
          }}
          title="Nodes List"
        >
          <span>+</span>
          {sidebarExpanded && <span>Nodes</span>}
        </button>

        <button
          type="button"
          class={`sidebar-item${activeTab === "secrets" ? " active" : ""}`}
          onClick={() => setActiveTab("secrets")}
          title="Secrets"
        >
          <span>⚿</span>
          {sidebarExpanded && <span>Secrets</span>}
        </button>

        <button
          type="button"
          class={`sidebar-item${activeTab === "logs" ? " active" : ""}`}
          onClick={() => setActiveTab("logs")}
          title="Logs & Run History"
        >
          <span>≡</span>
          {sidebarExpanded && <span>Logs</span>}
        </button>
      </div>

      <div class="sidebar-group">
        <button
          type="button"
          class="sidebar-item"
          onClick={toggleTheme}
          title="Toggle Light / Dark theme"
        >
          <span>{theme === "dark" ? "☀" : "☾"}</span>
          {sidebarExpanded && (
            <span>{theme === "dark" ? "Light theme" : "Dark theme"}</span>
          )}
        </button>
      </div>
    </aside>
  );
}
