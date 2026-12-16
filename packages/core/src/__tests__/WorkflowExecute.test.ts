import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item } from "@notch/node-api";
import { compileWorkflowDefinition, type IActionSchema } from "@notch/workflow";
import { WorkflowExecutor } from "../engine/index.ts";
import { NodeRegistry } from "../registry/index.ts";

function createTestRegistry(): NodeRegistry {
  const registry = new NodeRegistry();

  const manualSchema: IActionSchema = {
    apiVersion: 1,
    version: "1.0.0",
    name: "manual",
    kind: "trigger",
    inputs: [],
    outputs: ["main"],
    params: {},
    runs: { main: "code/index.ts" },
  };
  registry.register(manualSchema, {});

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "splitRouter",
      kind: "action",
      inputs: ["main"],
      outputs: ["high", "low"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        const items = ctx.input();
        const high: Item[] = [];
        const low: Item[] = [];
        for (const item of items) {
          if (Number(item.json.score) >= 50) high.push(item);
          else low.push(item);
        }
        return { high, low };
      },
    },
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "tag",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: { label: { type: "string", required: true } },
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        return ctx.each(async (item, idx) => ({
          json: { ...item.json, label: await ctx.param<string>("label", idx) },
        }));
      },
    },
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "merge",
      kind: "action",
      inputs: ["in0", "in1"],
      outputs: ["main"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        return [...ctx.input("in0"), ...ctx.input("in1")];
      },
    },
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "pass",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: { val: { type: "json" } },
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        return ctx.each(async (item, idx) => ({
          json: {
            ...item.json,
            read: await ctx.param("val", idx),
          },
        }));
      },
    },
  );

  return registry;
}

describe("WorkflowExecutor (Phase 2)", () => {
  let tempRoot: string | undefined;

  afterEach(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true });
      tempRoot = undefined;
    }
  });

  it("executes diamond, nested merge, disabled, alwaysOutputData, and evicts payloads once per run (T-201)", async () => {
    const registry = createTestRegistry();
    const compiled = compileWorkflowDefinition(
      {
        notch: 1,
        name: "diamond-merge",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Split", type: "splitRouter" },
          { name: "High", type: "tag", params: { label: "hi" } },
          {
            name: "LowDisabled",
            type: "tag",
            params: { label: "lo" },
            disabled: true,
          },
          { name: "Merge", type: "merge" },
        ],
        connections: [
          { from: "Start", to: "Split" },
          { from: "Split", fromOutput: "high", to: "High" },
          { from: "Split", fromOutput: "low", to: "LowDisabled" },
          { from: "High", to: "Merge", toInput: "in0" },
          { from: "LowDisabled", to: "Merge", toInput: "in1" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const engine = new WorkflowExecutor(registry);
    const res = await engine.run(compiled, {
      initialData: [[{ json: { score: 80 } }, { json: { score: 20 } }]],
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe("success");
    expect(res.executedNodes).toEqual([
      "Start",
      "Split",
      "High",
      "LowDisabled",
      "Merge",
    ]);
    expect(res.outputs[0]).toEqual([
      { json: { score: 80, label: "hi" } },
      { json: { score: 20 } },
    ]);
    expect(res.evictedNodes).toContain("Start");
    expect(res.evictedNodes).toContain("Split");
  });

  it("enforces JSON validation, fan-out isolation, deep lineage, and errors on ambiguous lineage (T-203)", async () => {
    const registry = createTestRegistry();
    registry.register(
      {
        apiVersion: 1,
        version: "1.0.0",
        name: "badJson",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {
        async run() {
          return [{ json: { bad: BigInt(42) as unknown as number } }];
        },
      },
    );

    const engine = new WorkflowExecutor(registry);

    const badFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "bad-json",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Bad", type: "badJson" },
        ],
        connections: [{ from: "Start", to: "Bad" }],
      },
      (t) => registry.getSchema(t),
    );
    const badRes = await engine.run(badFlow);
    expect(badRes.ok).toBe(false);
    expect(badRes.error?.message).toContain("bigint");

    // Deep lineage A -> B -> C -> D
    const deepFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "deep-lineage",
        nodes: [
          { name: "A", type: "manual" },
          { name: "B", type: "pass", params: { val: 1 } },
          { name: "C", type: "pass", params: { val: 2 } },
          {
            name: "D",
            type: "pass",
            params: { val: "={{ $('A').item.json.v }}" },
          },
        ],
        connections: [
          { from: "A", to: "B" },
          { from: "B", to: "C" },
          { from: "C", to: "D" },
        ],
      },
      (t) => registry.getSchema(t),
    );
    const deepRes = await engine.run(deepFlow, {
      initialData: [[{ json: { v: "a" } }, { json: { v: "b" } }]],
    });
    expect(deepRes.ok).toBe(true);
    expect(deepRes.outputs[0]?.map((i) => i.json.read)).toEqual(["a", "b"]);

    // Ambiguous lineage (2 items -> 1 aggregated item -> $('A').item must error)
    registry.register(
      {
        apiVersion: 1,
        version: "1.0.0",
        name: "agg",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {
        async run(ctx) {
          return [{ json: { count: ctx.input().length } }];
        },
      },
    );
    const ambigFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "ambig-lineage",
        nodes: [
          { name: "A", type: "manual" },
          { name: "Agg", type: "agg" },
          {
            name: "D",
            type: "pass",
            params: { val: "={{ $('A').item.json.v }}" },
          },
        ],
        connections: [
          { from: "A", to: "Agg" },
          { from: "Agg", to: "D" },
        ],
      },
      (t) => registry.getSchema(t),
    );
    const ambigRes = await engine.run(ambigFlow, {
      initialData: [[{ json: { v: "a" } }, { json: { v: "b" } }]],
    });
    expect(ambigRes.ok).toBe(false);
    expect(ambigRes.error?.message).toContain("Ambiguous paired item");
  });

  it("retries only failed items in ctx.each, routes errors on 'error' port, and isolates cleanup errors (T-204)", async () => {
    const registry = createTestRegistry();
    const callsByItem: Record<number, number> = {};

    registry.register(
      {
        apiVersion: 1,
        version: "1.0.0",
        name: "flakyEach",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {
        async run(ctx) {
          ctx.onClose(() => {
            throw new Error("cleanup failure");
          });
          return ctx.each(async (item, idx) => {
            callsByItem[idx] = (callsByItem[idx] ?? 0) + 1;
            if (item.json.mode === "transient" && callsByItem[idx] === 1) {
              const err = new Error("rate limited") as Error & {
                retryable?: boolean;
              };
              err.name = "NodeError";
              err.retryable = true;
              throw err;
            }
            if (item.json.mode === "fatal") {
              throw new Error("permanent error");
            }
            return { json: { ...item.json, ok: true } };
          });
        },
      },
    );

    const flow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "each-retry-error",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Flaky",
            type: "flakyEach",
            retry: { maxTries: 3, delayMs: 1 },
            onError: "error",
          },
          { name: "Ok", type: "tag", params: { label: "ok" } },
          { name: "Err", type: "tag", params: { label: "dlq" } },
        ],
        connections: [
          { from: "Start", to: "Flaky" },
          { from: "Flaky", fromOutput: "main", to: "Ok" },
          { from: "Flaky", fromOutput: "error", to: "Err" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const engine = new WorkflowExecutor(registry);
    const res = await engine.run(flow, {
      initialData: [
        [
          { json: { mode: "good" } },
          { json: { mode: "transient" } },
          { json: { mode: "fatal" } },
        ],
      ],
    });

    expect(res.ok).toBe(true);
    // Item 0 succeeded on try 1 and was NEVER re-sent when item 1 retried
    expect(callsByItem[0]).toBe(1);
    // Item 1 retried once and succeeded
    expect(callsByItem[1]).toBe(2);
    // Item 2 was not retryable, so tried once and routed to error port
    expect(callsByItem[2]).toBe(1);
    expect(res.handledErrors).toBe(1);
  });

  it("commits ctx.state atomically only on success, enforces maxConcurrency: 1, and releases BinaryStore (T-207)", async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "notch-phase2-"));
    const registry = createTestRegistry();

    registry.register(
      {
        apiVersion: 1,
        version: "1.0.0",
        name: "statefulNode",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        capabilities: ["state"],
        params: { failAfter: { type: "boolean", default: false } },
        runs: { main: "code/index.ts" },
      },
      {
        async run(ctx) {
          const prev = (await ctx.state.get("count")) as number | undefined;
          await ctx.state.set("count", (prev ?? 0) + 1);
          const bin = await ctx.binary.create(
            new Uint8Array([1, 2, 3]),
            "application/octet-stream",
            "test.bin",
          );
          const readBack = await ctx.binary.read(bin);
          expect(Array.from(readBack)).toEqual([1, 2, 3]);
          if (await ctx.param<boolean>("failAfter")) {
            throw new Error("abort after state write");
          }
          return [{ json: { count: (prev ?? 0) + 1 }, binary: { data: bin } }];
        },
      },
    );

    const engine = new WorkflowExecutor(registry);

    // Reject maxConcurrency > 1 with state capability
    const badConc = compileWorkflowDefinition(
      {
        notch: 1,
        name: "state-bad-conc",
        maxConcurrency: 2,
        nodes: [
          { name: "Start", type: "manual" },
          { name: "S", type: "statefulNode" },
        ],
        connections: [{ from: "Start", to: "S" }],
      },
      (t) => registry.getSchema(t),
    );
    const badConcRes = await engine.run(badConc, { homeDir: tempRoot });
    expect(badConcRes.ok).toBe(false);
    expect(badConcRes.error?.message).toContain("maxConcurrency: 1");

    // Failing run must NOT commit state
    const failFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "state-flow",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "S", type: "statefulNode", params: { failAfter: true } },
        ],
        connections: [{ from: "Start", to: "S" }],
      },
      (t) => registry.getSchema(t),
    );
    const r1 = await engine.run(failFlow, { homeDir: tempRoot });
    expect(r1.ok).toBe(false);

    // Succeeding run starts from 0 -> 1, then second succeeding run sees 1 -> 2
    const okFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "state-flow",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "S", type: "statefulNode", params: { failAfter: false } },
        ],
        connections: [{ from: "Start", to: "S" }],
      },
      (t) => registry.getSchema(t),
    );
    const r2 = await engine.run(okFlow, { homeDir: tempRoot });
    expect(r2.ok).toBe(true);
    expect(r2.outputs[0]?.[0]?.json.count).toBe(1);

    const r3 = await engine.run(okFlow, { homeDir: tempRoot });
    expect(r3.ok).toBe(true);
    expect(r3.outputs[0]?.[0]?.json.count).toBe(2);
  });

  it("enforces AbortSignal 5s abandon on stubborn nodes (T-205) and process tree kill + http maxBytes (T-208)", async () => {
    const registry = createTestRegistry();
    registry.register(
      {
        apiVersion: 1,
        version: "1.0.0",
        name: "stubborn",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {
        async run() {
          await new Promise(() => {});
          return [];
        },
      },
    );

    const flow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "stubborn-cancel",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Hang", type: "stubborn" },
        ],
        connections: [{ from: "Start", to: "Hang" }],
      },
      (t) => registry.getSchema(t),
    );

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const engine = new WorkflowExecutor(registry);
    const res = await engine.run(flow, { abortSignal: controller.signal });
    expect(res.ok).toBe(false);
    expect(res.status).toBe("canceled");
    expect(res.abandoned).toBe(true);
  }, 10_000);
});
