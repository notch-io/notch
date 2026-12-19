import { render } from "preact";
import { AppShell } from "./layout/index.ts";
import { EditorProvider } from "./state/index.ts";

const root = document.getElementById("root");
if (root) {
  render(
    <EditorProvider>
      <AppShell />
    </EditorProvider>,
    root,
  );
}
