import { describe, expect, it } from "bun:test";
import type { Item } from "@notch/node-api";
import { compileWorkflowDefinition } from "@notch/workflow";
import { WorkflowExecutor } from "../engine/index.ts";
import { NodeRegistry } from "../registry/index.ts";

function createEditorTestRegistry(counters: {
  sourceRuns: number;
  transformRuns: number;
}): NodeRegistry {
  const registry = new NodeRegistry();

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "manual",
      kind: "trigger",
      inputs: [],
      outputs: ["main"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    {},
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "sourceAction",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    {
      async run() {
        counters.sourceRuns++;
        return [{ json: { value: "live", secretEcho: "super-secret-value" } }];
      },
    },
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "transformAction",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: { prefix: { type: "string", default: "ok:" } },
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        counters.transformRuns++;
        const prefix = await ctx.param<string>("prefix");
        return ctx.input().map((item) => ({
          json: { out: `${prefix}${String(item.json.value ?? "")}` },
        }));
      },
    },
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "slowAction",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          ctx.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
        return [{ json: { done: true } }];
      },
    },
  );

  return registry;
}

describe("WorkflowExecutor editor hooks", () => {
  it("bypasses execution for pinnedOutputs and feeds downstream nodes", async () => {
    const counters = { sourceRuns: 0, transformRuns: 0 };
    const registry = createEditorTestRegistry(counters);
    const workflow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "pin-test",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Source", type: "sourceAction" },
          {
            name: "Transform",
            type: "transformAction",
            params: { prefix: "p:" },
          },
        ],
        connections: [
          { from: "Start", to: "Source" },
          { from: "Source", to: "Transform" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const pinned: Item[] = [{ json: { value: "pinned-item" } }];
    const executor = new WorkflowExecutor(registry);
    const result = await executor.run(workflow, {
      pinnedOutputs: { Source: { main: pinned } },
      captureNodeOutputs: true,
    });

    expect(result.ok).toBe(true);
    expect(counters.sourceRuns).toBe(0);
    expect(counters.transformRuns).toBe(1);
    expect(result.outputs[0]).toEqual([{ json: { out: "p:pinned-item" } }]);
    expect(result.nodeOutputs?.Source?.outputs.main).toEqual(pinned);
    expect(result.nodeOutputs?.Transform?.outputs.main).toEqual([
      { json: { out: "p:pinned-item" } },
    ]);
  });

  it("omits nodeOutputs by default and redacts secrets when captureNodeOutputs is true", async () => {
    const counters = { sourceRuns: 0, transformRuns: 0 };
    const registry = createEditorTestRegistry(counters);
    const workflow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "redact-test",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Source", type: "sourceAction" },
        ],
        connections: [{ from: "Start", to: "Source" }],
      },
      (t) => registry.getSchema(t),
    );

    const executor = new WorkflowExecutor(registry);

    const defaultResult = await executor.run(workflow, {
      creds: { api: { token: "super-secret-value" } },
    });
    expect(defaultResult.ok).toBe(true);
    expect(defaultResult.nodeOutputs).toBeUndefined();

    const capturedResult = await executor.run(workflow, {
      creds: { api: { token: "super-secret-value" } },
      captureNodeOutputs: true,
    });
    expect(capturedResult.ok).toBe(true);
    expect(capturedResult.nodeOutputs?.Source?.outputs.main?.[0]?.json).toEqual(
      {
        value: "live",
        secretEcho: "***REDACTED***",
      },
    );
  });

  it("runSingleNode executes only the target node and respects AbortSignal", async () => {
    const counters = { sourceRuns: 0, transformRuns: 0 };
    const registry = createEditorTestRegistry(counters);
    const workflow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "single-test",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Source", type: "sourceAction" },
          {
            name: "Transform",
            type: "transformAction",
            params: { prefix: "single:" },
          },
          { name: "Slow", type: "slowAction" },
        ],
        connections: [
          { from: "Start", to: "Source" },
          { from: "Source", to: "Transform" },
          { from: "Transform", to: "Slow" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const executor = new WorkflowExecutor(registry);
    const single = await executor.runSingleNode(workflow, "Transform", {
      inputPorts: { main: [{ json: { value: "abc" } }] },
    });
    expect(single.ok).toBe(true);
    expect(single.status).toBe("success");
    expect(counters.sourceRuns).toBe(0);
    expect(counters.transformRuns).toBe(1);
    expect(single.outputs.main).toEqual([{ json: { out: "single:abc" } }]);

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    const canceled = await executor.runSingleNode(workflow, "Slow", {
      inputPorts: { main: [{ json: {} }] },
      abortSignal: controller.signal,
    });
    expect(canceled.ok).toBe(false);
    expect(canceled.status).toBe("canceled");
  });
});
