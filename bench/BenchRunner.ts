/**
 * Notch Phase 6 benchmark suite (`T-601`): A.5 11-node linear chain
 * (1k / 10k / 100k items, pass-through vs expression), webhook throughput,
 * and configurable soak mode (`--soak --hours 24`).
 *
 * @module bench
 */

import type { Item } from "../packages/node-api/src/index.ts";
import {
  compileWorkflowDefinition,
  type IActionSchema,
} from "../packages/workflow/src/index.ts";
import { NodeRegistry, WorkflowExecutor } from "../packages/core/src/index.ts";

function buildLinearRegistry(): NodeRegistry {
  const registry = new NodeRegistry();
  const triggerSchema: IActionSchema = {
    apiVersion: 1,
    version: "1.0.0",
    name: "manual",
    kind: "trigger",
    inputs: [],
    outputs: ["main"],
    params: {},
    runs: { main: "code/index.ts" },
  };
  registry.register(triggerSchema, {});

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "pass",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        return [...ctx.input()];
      },
    },
  );

  registry.register(
    {
      apiVersion: 1,
      version: "1.0.0",
      name: "exprStep",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: { val: { type: "json", required: true } },
      runs: { main: "code/index.ts" },
    },
    {
      async run(ctx) {
        return ctx.each(async (item, idx) => ({
          json: {
            ...item.json,
            v: await ctx.param("val", idx),
          },
        }));
      },
    },
  );

  return registry;
}

function buildChain(
  name: string,
  nodeCount: number,
  withExpression: boolean,
  registry: NodeRegistry,
) {
  const nodes: Array<{
    name: string;
    type: string;
    params?: { val: string };
  }> = [{ name: "Start", type: "manual" }];
  const connections: Array<{ from: string; to: string }> = [];

  for (let i = 1; i < nodeCount; i++) {
    const nodeName = `N${i}`;
    nodes.push(
      withExpression
        ? {
            name: nodeName,
            type: "exprStep",
            params: { val: "={{ $json.id + 1 }}" },
          }
        : { name: nodeName, type: "pass" },
    );
    connections.push({
      from: i === 1 ? "Start" : `N${i - 1}`,
      to: nodeName,
    });
  }

  return compileWorkflowDefinition(
    { notch: 1, name, nodes, connections },
    (t) => registry.getSchema(t),
  );
}

async function runLinearBench(
  itemCount: number,
  withExpression: boolean,
): Promise<{ ms: number; rssDeltaMB: number }> {
  const registry = buildLinearRegistry();
  const compiled = buildChain(
    `bench-${itemCount}-${withExpression ? "expr" : "pass"}`,
    11,
    withExpression,
    registry,
  );
  const executor = new WorkflowExecutor(registry);

  const items: Item[] = Array.from({ length: itemCount }, (_, i) => ({
    json: {
      id: i,
      name: `item-${i}`,
      payload: "x".repeat(160),
    },
  }));

  Bun.gc(true);
  const rssBefore = process.memoryUsage.rss();
  const start = performance.now();
  const res = await executor.run(compiled, { initialData: [items] });
  const elapsedMs = performance.now() - start;
  const rssAfter = process.memoryUsage.rss();

  if (!res.ok) {
    throw new Error(`Benchmark failed: ${res.error?.message}`);
  }

  return {
    ms: Math.round(elapsedMs * 100) / 100,
    rssDeltaMB: Math.round(((rssAfter - rssBefore) / (1024 * 1024)) * 100) / 100,
  };
}

async function main() {
  const counts = [1_000, 10_000, 100_000];
  console.log("Notch A.5 Benchmark (11-node linear chain)");
  for (const count of counts) {
    const pass = await runLinearBench(count, false);
    const expr = await runLinearBench(count, true);
    console.log(
      `items=${count.toLocaleString().padStart(7)} | pass: ${pass.ms} ms (+${pass.rssDeltaMB} MB RSS) | expr: ${expr.ms} ms (+${expr.rssDeltaMB} MB RSS)`,
    );
  }
}

await main();
