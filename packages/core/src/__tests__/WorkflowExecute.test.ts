import { describe, expect, it } from "bun:test";
import {
  compileWorkflowDefinition,
  type IActionSchema,
  type INodeExecutionData,
} from "@notch/workflow";
import { WorkflowExecute } from "../engine/index.ts";
import { NodeRegistry } from "../registry/index.ts";

function createTestRegistry(): NodeRegistry {
  const registry = new NodeRegistry();

  const manualSchema: IActionSchema = {
    name: "manual",
    kind: "trigger",
    inputs: [],
    outputs: ["main"],
    params: {},
    runs: { main: "code/index.ts" },
  };
  registry.register(manualSchema, {});

  const routerSchema: IActionSchema = {
    name: "splitRouter",
    kind: "action",
    inputs: ["main"],
    outputs: ["high", "low"],
    params: {},
    runs: { main: "code/index.ts" },
  };
  registry.register(routerSchema, {
    async execute() {
      const items = this.getInputData(0);
      const high: INodeExecutionData[] = [];
      const low: INodeExecutionData[] = [];
      for (const item of items) {
        if (Number(item.json.score) >= 50) {
          high.push(item);
        } else {
          low.push(item);
        }
      }
      return [high, low];
    },
  });

  const tagSchema: IActionSchema = {
    name: "tag",
    kind: "action",
    inputs: ["main"],
    outputs: ["main"],
    params: { label: { type: "string", required: true } },
    runs: { main: "code/index.ts" },
  };
  registry.register(tagSchema, {
    async execute() {
      const items = this.getInputData(0);
      return [
        items.map((item, idx) => ({
          json: {
            ...item.json,
            label: this.getNodeParameter<string>("label", idx),
            idempotencyKey: this.getIdempotencyKey(idx),
          },
          pairedItem: { item: idx },
        })),
      ];
    },
  });

  const mergeSchema: IActionSchema = {
    name: "merge",
    kind: "action",
    inputs: ["in0", "in1"],
    outputs: ["main"],
    params: {},
    runs: { main: "code/index.ts" },
  };
  registry.register(mergeSchema, {
    async execute() {
      return [[...this.getInputData(0), ...this.getInputData(1)]];
    },
  });

  return registry;
}

describe("WorkflowExecute", () => {
  it("executes branching, multi-input merge, and zero-retention eviction", async () => {
    const registry = createTestRegistry();
    const compiled = compileWorkflowDefinition(
      {
        notch: 1,
        name: "branch-merge",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Split", type: "splitRouter" },
          { name: "HighTag", type: "tag", params: { label: "vip" } },
          { name: "LowTag", type: "tag", params: { label: "std" } },
          { name: "Merge", type: "merge" },
        ],
        connections: [
          { from: "Start", to: "Split" },
          { from: "Split", fromOutput: "high", to: "HighTag" },
          { from: "Split", fromOutput: "low", to: "LowTag" },
          { from: "HighTag", to: "Merge", toInput: 0 },
          { from: "LowTag", to: "Merge", toInput: 1 },
        ],
      },
      (type) => registry.getSchema(type),
    );

    const engine = new WorkflowExecute(registry);
    const result = await engine.run(compiled, {
      runId: "run-branch-1",
      initialData: [[{ json: { score: 80 } }, { json: { score: 10 } }]],
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("success");
    expect(result.lastNodeExecuted).toBe("Merge");
    expect(result.data[0]).toHaveLength(2);
    expect(result.evictedNodes).toContain("Start");
    expect(result.evictedNodes).toContain("Split");
    expect(result.evictedNodes).toContain("HighTag");
    expect(result.evictedNodes).toContain("LowTag");
  });

  it("retries transient errors and fails fast on non-transient errors", async () => {
    const registry = createTestRegistry();
    let transientAttempts = 0;
    let clientAttempts = 0;

    registry.register(
      {
        name: "flaky",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: { mode: { type: "string", required: true } },
        runs: { main: "code/index.ts" },
      },
      {
        async execute() {
          const mode = this.getNodeParameter<string>("mode", 0);
          if (mode === "transient") {
            transientAttempts++;
            if (transientAttempts < 3) {
              const err = new Error("Rate limited") as Error & { code: number };
              err.code = 429;
              throw err;
            }
            return [[{ json: { attempts: transientAttempts } }]];
          }
          clientAttempts++;
          const err = new Error("Bad request") as Error & { code: number };
          err.code = 400;
          throw err;
        },
      },
    );

    const engine = new WorkflowExecute(registry);

    const okFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "retry-transient",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Flaky",
            type: "flaky",
            params: { mode: "transient" },
            retry: { retryOnFail: true, maxTries: 3, waitBetweenTries: 1 },
          },
        ],
        connections: [{ from: "Start", to: "Flaky" }],
      },
      (t) => registry.getSchema(t),
    );
    const okRes = await engine.run(okFlow);
    expect(okRes.ok).toBe(true);
    expect(transientAttempts).toBe(3);

    let hookCalled = false;
    const failFlow = compileWorkflowDefinition(
      {
        notch: 1,
        name: "fail-fast-400",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Flaky",
            type: "flaky",
            params: { mode: "client" },
            retry: { retryOnFail: true, maxTries: 3, waitBetweenTries: 1 },
          },
        ],
        connections: [{ from: "Start", to: "Flaky" }],
      },
      (t) => registry.getSchema(t),
    );
    const failRes = await engine.run(failFlow, {
      onWorkflowError: () => {
        hookCalled = true;
      },
    });
    expect(failRes.ok).toBe(false);
    expect(clientAttempts).toBe(1);
    expect(hookCalled).toBe(true);
  });

  it("routes errors via continueErrorOutput and enforces AbortSignal", async () => {
    const registry = createTestRegistry();
    registry.register(
      {
        name: "boom",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {
        async execute() {
          throw new Error("Exploded");
        },
      },
    );

    const compiled = compileWorkflowDefinition(
      {
        notch: 1,
        name: "error-routing",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Boom",
            type: "boom",
            onError: "error",
          },
          { name: "HandleErr", type: "tag", params: { label: "dlq" } },
        ],
        connections: [
          { from: "Start", to: "Boom" },
          { from: "Boom", fromOutput: 1, to: "HandleErr" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const engine = new WorkflowExecute(registry);
    const res = await engine.run(compiled, {
      initialData: [[{ json: { orderId: "ord-9" } }]],
    });
    expect(res.ok).toBe(true);
    expect(res.lastNodeExecuted).toBe("HandleErr");
    expect(res.data[0]?.[0]?.json.orderId).toBe("ord-9");
    expect(res.data[0]?.[0]?.json.error).toBe("Exploded");

    const controller = new AbortController();
    controller.abort();
    const canceled = await engine.run(compiled, {
      abortSignal: controller.signal,
    });
    expect(canceled.status).toBe("canceled");
  });

  it("retains intermediate outputs for A->B->C->D when $('A').item is used (T-008)", async () => {
    const registry = new NodeRegistry();
    registry.register(
      {
        name: "manual",
        description: "Trigger",
        kind: "trigger",
        inputs: [],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {
        async execute() {
          return [this.getInputData(0)];
        },
      },
    );
    registry.register(
      {
        name: "pass",
        description: "Pass-through",
        kind: "action",
        inputs: ["main"],
        outputs: ["main"],
        params: { val: { type: "string" } },
        runs: { main: "code/index.ts" },
      },
      {
        async execute() {
          const items = this.getInputData(0);
          return [
            items.map((item, idx) => ({
              json: {
                ...item.json,
                read: this.getNodeParameter("val", idx, ""),
              },
              pairedItem: { item: idx },
            })),
          ];
        },
      },
    );

    const compiled = compileWorkflowDefinition(
      {
        notch: 1,
        name: "deep-lineage",
        nodes: [
          { name: "A", type: "manual" },
          { name: "B", type: "pass" },
          { name: "C", type: "pass" },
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

    const engine = new WorkflowExecute(registry);
    const res = await engine.run(compiled, {
      initialData: [[{ json: { v: "a" } }, { json: { v: "b" } }]],
    });
    expect(res.ok).toBe(true);
    expect(res.data[0]?.map((item) => item.json.read)).toEqual(["a", "b"]);
  });
});
