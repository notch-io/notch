import { describe, expect, it } from "bun:test";
import { NodeRegistry, WorkflowExecute } from "@notch/core";
import { compileWorkflowDefinition } from "@notch/workflow";
import { loadBaseNodes } from "../index.ts";

describe("@notch/nodes-base extended 9", () => {
  it("loads all 25 base nodes and runs switch, splitOut, aggregate, merge, and wait", async () => {
    const registry = new NodeRegistry();
    const count = await loadBaseNodes(registry);
    expect(count).toBe(25);

    const compiled = compileWorkflowDefinition(
      {
        name: "flow-shaping",
        nodes: [
          {
            name: "Start",
            type: "manual",
            params: { payload: { items: [{ kind: "a" }, { kind: "b" }] } },
          },
          {
            name: "Split",
            type: "splitOut",
            params: { fieldToSplitOut: "items" },
          },
          {
            name: "Route",
            type: "switch",
            params: { value: "={{ $json.kind }}", cases: ["a", "b"] },
          },
          { name: "WaitA", type: "wait", params: { durationMs: 5 } },
          { name: "Merge", type: "merge", params: { mode: "append" } },
          {
            name: "Collect",
            type: "aggregate",
            params: { destinationFieldName: "all" },
          },
        ],
        connections: [
          { from: "Start", to: "Split" },
          { from: "Split", to: "Route" },
          { from: "Route", fromOutput: "case0", to: "WaitA" },
          { from: "WaitA", to: "Merge", toInput: 0 },
          { from: "Route", fromOutput: "case1", to: "Merge", toInput: 1 },
          { from: "Merge", to: "Collect" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const engine = new WorkflowExecute(registry);
    const res = await engine.run(compiled);
    expect(res.ok).toBe(true);
    expect(res.data[0]?.[0]?.json.all).toEqual([{ kind: "a" }, { kind: "b" }]);
  });

  it("runs code node in isolated subprocess and hard-kills runaway loops", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);
    const engine = new WorkflowExecute(registry);

    const okFlow = compileWorkflowDefinition(
      {
        name: "code-ok",
        nodes: [
          { name: "Start", type: "manual", params: { payload: { n: 21 } } },
          {
            name: "Double",
            type: "code",
            params: {
              jsCode: "return items.map(i => ({ n: i.json.n * 2 }));",
            },
          },
        ],
        connections: [{ from: "Start", to: "Double" }],
      },
      (t) => registry.getSchema(t),
    );
    const okRes = await engine.run(okFlow);
    expect(okRes.ok).toBe(true);
    expect(okRes.data[0]?.[0]?.json.n).toBe(42);

    const hangFlow = compileWorkflowDefinition(
      {
        name: "code-hang",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Hang",
            type: "code",
            params: {
              timeoutMs: 100,
              jsCode: "while (true) {}",
            },
          },
        ],
        connections: [{ from: "Start", to: "Hang" }],
      },
      (t) => registry.getSchema(t),
    );
    const hangRes = await engine.run(hangFlow);
    expect(hangRes.ok).toBe(false);
  });

  it("runs exec, htmlExtract, and rssFeedRead", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);
    const engine = new WorkflowExecute(registry);

    const server = Bun.serve({
      port: 0,
      fetch() {
        return new Response(
          `<?xml version="1.0"?>
          <rss><channel>
            <item><title>Notch 1.0</title><link>https://example.com/1</link><description>Fast</description></item>
          </channel></rss>`,
          { headers: { "content-type": "application/xml" } },
        );
      },
    });

    try {
      const flow = compileWorkflowDefinition(
        {
          name: "io-nodes",
          nodes: [
            { name: "Start", type: "manual" },
            {
              name: "Echo",
              type: "exec",
              params: { command: "echo", args: ["notch-ok"] },
            },
            {
              name: "Html",
              type: "htmlExtract",
              params: {
                html: "<div><span>alpha</span><span>beta</span></div>",
                selector: "span",
              },
            },
            {
              name: "Feed",
              type: "rssFeedRead",
              params: { url: `http://127.0.0.1:${server.port}/rss`, limit: 5 },
            },
          ],
          connections: [
            { from: "Start", to: "Echo" },
            { from: "Echo", to: "Html" },
            { from: "Html", to: "Feed" },
          ],
        },
        (t) => registry.getSchema(t),
      );

      let htmlMatches: unknown;
      let echoOut: unknown;
      const res = await engine.run(flow, {
        onNodeFinish(name, _status, items) {
          if (name === "Echo") echoOut = items[0]?.[0]?.json;
          if (name === "Html") htmlMatches = items[0]?.[0]?.json.matches;
        },
      });

      expect(res.ok).toBe(true);
      expect((echoOut as { stdout: string }).stdout.trim()).toBe("notch-ok");
      expect(htmlMatches).toEqual(["alpha", "beta"]);
      expect(res.data[0]?.[0]?.json.title).toBe("Notch 1.0");
    } finally {
      server.stop(true);
    }
  });
});
