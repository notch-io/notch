import { describe, expect, it } from "bun:test";
import { compileWorkflowDefinition } from "../compiler/index.ts";
import type { IActionSchema } from "../types/index.ts";

const schemas: Record<string, IActionSchema> = {
  manual: {
    name: "manual",
    kind: "trigger",
    inputs: [],
    outputs: ["main"],
    params: {},
    runs: { main: "code/index.ts" },
  },
  set: {
    name: "set",
    kind: "action",
    inputs: ["main"],
    outputs: ["main"],
    params: {
      value: { type: "json", required: true },
    },
    runs: { main: "code/index.ts" },
  },
  if: {
    name: "if",
    kind: "action",
    inputs: ["main"],
    outputs: ["true", "false"],
    params: {},
    runs: { main: "code/index.ts" },
  },
  switch: {
    name: "switch",
    kind: "action",
    inputs: ["main"],
    outputs: { fromParam: "cases", extra: ["fallback"] },
    params: {
      cases: { type: "string[]", required: true, static: true },
    },
    runs: { main: "code/index.ts" },
  },
};

describe("YamlCompiler", () => {
  it("computes consumerCount, backReferencedBy, startNodes, and entryPlans", () => {
    const compiled = compileWorkflowDefinition(
      {
        notch: 1,
        name: "test-flow",
        log: "/var/log/notch/test.log",
        nodes: [
          { name: "Start", type: "manual" },
          { name: "Check", type: "if" },
          {
            name: "Format",
            type: "set",
            params: { value: "={{ $('Start').item.json.id }}" },
          },
        ],
        connections: [
          { from: "Start", to: "Check" },
          { from: "Check", fromOutput: "true", to: "Format" },
        ],
      },
      (type) => schemas[type],
    );

    expect(compiled.startNodes).toEqual(["Start"]);
    expect(compiled.nodes.get("Start")?.consumerCount).toBe(1);
    expect(compiled.nodes.get("Start")?.backReferencedBy).toEqual(["Format"]);
    expect(compiled.nodes.get("Check")?.outputs[0]).toHaveLength(1);
    const plan = compiled.entryPlans.get("Start");
    expect(plan?.order).toEqual(["Start", "Check", "Format"]);
    expect(plan?.release.Start).toBe(2);
  });

  it("compiles dynamic 5-case switch with zero engine code naming switch (T-104)", () => {
    const compiled = compileWorkflowDefinition(
      {
        notch: 1,
        name: "dyn-switch",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Route",
            type: "switch",
            params: { cases: ["a", "b", "c", "d", "e"] },
          },
          { name: "Out5", type: "set", params: { value: 5 } },
        ],
        connections: [
          { from: "Start", to: "Route" },
          { from: "Route", fromOutput: "e", to: "Out5" },
        ],
      },
      (type) => schemas[type],
    );
    expect(compiled.nodes.get("Route")?.resolvedOutputs).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
      "fallback",
    ]);
  });

  it("rejects graph cycles (with cycle path), relative log paths, out-of-bounds toInput, unreachable nodes, and non-ancestor refs (T-102)", () => {
    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
          name: "bad-log",
          log: "relative/test.log",
          nodes: [{ name: "Start", type: "manual" }],
          connections: [],
        },
        (type) => schemas[type],
      ),
    ).toThrow("must be absolute");

    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
          name: "cyclic",
          nodes: [
            { name: "Start", type: "manual" },
            { name: "A", type: "set", params: { value: 1 } },
            { name: "B", type: "set", params: { value: 2 } },
          ],
          connections: [
            { from: "Start", to: "A" },
            { from: "A", to: "B" },
            { from: "B", to: "A" },
          ],
        },
        (type) => schemas[type],
      ),
    ).toThrow("A -> B -> A");

    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
          name: "bad-to-input",
          nodes: [
            { name: "Start", type: "manual" },
            { name: "A", type: "set", params: { value: 1 } },
          ],
          connections: [{ from: "Start", to: "A", toInput: 7 }],
        },
        (type) => schemas[type],
      ),
    ).toThrow("out of range");

    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
          name: "unreachable",
          nodes: [
            { name: "Start", type: "manual" },
            { name: "Orphan", type: "set", params: { value: 1 } },
          ],
          connections: [],
        },
        (type) => schemas[type],
      ),
    ).toThrow("not reachable");

    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
          name: "non-ancestor",
          nodes: [
            { name: "Start", type: "manual" },
            { name: "Left", type: "set", params: { value: 1 } },
            {
              name: "Right",
              type: "set",
              params: { value: "={{ $('Left').item.json }}" },
            },
          ],
          connections: [
            { from: "Start", to: "Left" },
            { from: "Start", to: "Right" },
          ],
        },
        (type) => schemas[type],
      ),
    ).toThrow("not an ancestor");
  });

  it("produces deterministic topological order across random DAGs (T-102)", () => {
    let seed = 42;
    const nextInt = (max: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };

    for (let trial = 0; trial < 50; trial++) {
      const nCount = 4 + nextInt(8);
      const nodes = [
        { name: "Start", type: "manual" },
        ...Array.from({ length: nCount }, (_, i) => ({
          name: `N${i}`,
          type: "set",
          params: { value: i },
        })),
      ];
      const connections: Array<{ from: string; to: string }> = [];
      for (let i = 0; i < nCount; i++) {
        // Ensure every node is reachable from Start or an earlier node
        const parentIdx = nextInt(i + 1);
        const from = parentIdx === 0 ? "Start" : `N${parentIdx - 1}`;
        connections.push({ from, to: `N${i}` });
        if (i > 1 && nextInt(2) === 0) {
          connections.push({ from: `N${nextInt(i)}`, to: `N${i}` });
        }
      }

      const def = {
        notch: 1 as const,
        name: `dag-${trial}`,
        nodes,
        connections,
      };
      const c1 = compileWorkflowDefinition(def, (t) => schemas[t]);
      const c2 = compileWorkflowDefinition(def, (t) => schemas[t]);
      const p1 = c1.entryPlans.get("Start")!;
      const p2 = c2.entryPlans.get("Start")!;

      expect(p1.order).toEqual(p2.order);
      expect(new Set(p1.order).size).toBe(nodes.length);
      const pos = new Map(p1.order.map((n, idx) => [n, idx]));
      for (const edge of connections) {
        expect(pos.get(edge.from)!).toBeLessThan(pos.get(edge.to)!);
      }
    }
  });
});
