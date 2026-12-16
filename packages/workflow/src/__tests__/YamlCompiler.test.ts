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
    kind: "router",
    inputs: ["main"],
    outputs: ["true", "false"],
    params: {},
    runs: { main: "code/index.ts" },
  },
};

describe("YamlCompiler", () => {
  it("computes consumerCount, backReferencedBy, and startNodes", () => {
    const compiled = compileWorkflowDefinition(
      {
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
  });

  it("rejects graph cycles and relative log paths", () => {
    expect(() =>
      compileWorkflowDefinition(
        {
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
          name: "cyclic",
          nodes: [
            { name: "A", type: "set", params: { value: 1 } },
            { name: "B", type: "set", params: { value: 2 } },
          ],
          connections: [
            { from: "A", to: "B" },
            { from: "B", to: "A" },
          ],
        },
        (type) => schemas[type],
      ),
    ).toThrow("cycle");
  });
});
