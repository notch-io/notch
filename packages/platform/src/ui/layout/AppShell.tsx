/**
 * Root layout shell combining header, left sidebar, main workspace view,
 * right drawers (`Nodes` / `YAML Preview`), bottom Logs panel, NDV modal, and toast.
 *
 * @module @notch/platform/ui/layout
 */

import { WorkflowCanvas } from "../canvas/index.ts";
import { NodesDrawer, YamlPreviewDrawer } from "../drawer/index.ts";
import { NdvModal } from "../ndv/index.ts";
import { useEditor } from "../state/index.ts";
import { LogsView, SecretsView } from "../views/index.ts";
import { BottomLogsPanel } from "./BottomLogsPanel.tsx";
import { LeftSidebar } from "./LeftSidebar.tsx";
import { MainHeader } from "./MainHeader.tsx";

export function AppShell() {
  const { activeTab, rightDrawer, ndvNodeName, toast } = useEditor();

  return (
    <div class="app-shell">
      <MainHeader />
      <div class="app-body">
        <LeftSidebar />
        <main class="app-main">
          {activeTab === "editor" && (
            <>
              <WorkflowCanvas />
              <BottomLogsPanel />
            </>
          )}
          {activeTab === "secrets" && <SecretsView />}
          {activeTab === "logs" && <LogsView />}

          {rightDrawer === "nodes" && <NodesDrawer />}
          {rightDrawer === "yaml" && <YamlPreviewDrawer />}
        </main>
      </div>

      {ndvNodeName && <NdvModal nodeName={ndvNodeName} />}

      {toast && (
        <div
          style={{
            position: "fixed",
            bottom: "20px",
            right: "20px",
            padding: "9px 14px",
            borderRadius: "8px",
            background: "var(--surface-0)",
            border: "1px solid var(--border-strong)",
            boxShadow: "var(--shadow-md)",
            fontSize: "13px",
            zIndex: 200,
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
