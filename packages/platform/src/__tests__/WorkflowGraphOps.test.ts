import { describe, expect, it } from "bun:test";
import type { IWorkflowDefinition } from "@notch/workflow";
import {
  addConnectionSafe,
  deriveWorkflowName,
  renameNodeInWorkflow,
  uniqueNodeName,
} from "../ui/state/index.ts";

describe("WorkflowGraphOps", () => {
  it("generates predictable Title Case node names and workflow slugs", () => {
    expect(uniqueNodeName("httpRequest", [])).toBe("Http Request");
    expect(
      uniqueNodeName("httpRequest", [
        { name: "Http Request", type: "httpRequest" },
      ]),
    ).toBe("Http Request 2");
    expect(
      uniqueNodeName("rss-feed", [
        { name: "rss feed", type: "rss-feed" },
        { name: "Rss Feed 2", type: "rss-feed" },
      ]),
    ).toBe("Rss Feed 3");

    expect(deriveWorkflowName("untitled-workflow", "httpRequest")).toBe(
      "http-request-workflow",
    );
    expect(deriveWorkflowName("my-custom-name", "httpRequest")).toBe(
      "my-custom-name",
    );
  });

  it("prevents self-loops, duplicates, and cycles when connecting nodes", () => {
    const wf: IWorkflowDefinition = {
      notch: 1,
      name: "test",
      nodes: [
        { name: "A", type: "t" },
        { name: "B", type: "a" },
        { name: "C", type: "a" },
      ],
      connections: [
        { from: "A", to: "B" },
        { from: "B", to: "C" },
      ],
    };

    expect(addConnectionSafe(wf, { from: "A", to: "A" }).ok).toBe(false);
    expect(
      addConnectionSafe(wf, { from: "A", to: "B", fromOutput: "main" }).ok,
    ).toBe(false);
    expect(addConnectionSafe(wf, { from: "C", to: "A" }).ok).toBe(false);

    const valid = addConnectionSafe(wf, { from: "A", to: "C" });
    expect(valid.ok).toBe(true);
  });

  it("renames nodes across connections and $node[...] expression references", () => {
    const wf: IWorkflowDefinition = {
      notch: 1,
      name: "test",
      nodes: [
        { name: "Fetch Data", type: "httpRequest" },
        {
          name: "Format",
          type: "code",
          params: {
            message: '={{ $node["Fetch Data"].json.title }}',
            nested: { fallback: "={{ $node['Fetch Data'].json.id }}" },
          },
        },
      ],
      connections: [{ from: "Fetch Data", to: "Format" }],
    };

    const dup = renameNodeInWorkflow(wf, "Fetch Data", "format");
    expect(dup.ok).toBe(false);

    const renamed = renameNodeInWorkflow(wf, "Fetch Data", "API Fetch");
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;

    expect(renamed.workflow.nodes[0]?.name).toBe("API Fetch");
    expect(renamed.workflow.connections[0]?.from).toBe("API Fetch");
    expect(renamed.workflow.nodes[1]?.params?.message).toBe(
      '={{ $node["API Fetch"].json.title }}',
    );
    expect(
      (renamed.workflow.nodes[1]?.params?.nested as Record<string, unknown>)
        ?.fallback,
    ).toBe('={{ $node["API Fetch"].json.id }}');
  });
});
