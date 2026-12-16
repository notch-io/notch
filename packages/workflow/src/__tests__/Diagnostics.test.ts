import { describe, expect, it } from "bun:test";
import { compileWorkflowDefinition } from "../compiler/index.ts";
import { NotchDiagnosticError } from "../diagnostics/index.ts";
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
  webhook: {
    name: "webhook",
    kind: "webhook",
    inputs: [],
    outputs: ["main"],
    params: {
      path: { type: "string", required: true },
    },
    runs: { main: "code/index.ts" },
  },
  httpRequest: {
    name: "httpRequest",
    kind: "action",
    inputs: ["main"],
    outputs: ["main"],
    params: {
      url: { type: "string", required: true },
      method: { type: "enum", values: ["GET", "POST"], default: "GET" },
    },
    runs: { main: "code/index.ts" },
  },
  files: {
    name: "files",
    kind: "action",
    inputs: ["main"],
    outputs: ["main"],
    params: {
      operation: { type: "enum", values: ["read", "write"], default: "read" },
      filePath: { type: "path", required: true },
    },
    runs: { main: "code/index.ts" },
  },
};

describe("NotchDiagnosticError & Static Checks", () => {
  it("suggests typo fixes for unknown params without error codes", () => {
    try {
      compileWorkflowDefinition(
        {
          name: "typo-flow",
          nodes: [
            { name: "Start", type: "manual" },
            {
              name: "Fetch",
              type: "httpRequest",
              params: { urll: "https://example.com" },
            },
          ],
          connections: [{ from: "Start", to: "Fetch" }],
        },
        (t) => schemas[t],
      );
      expect(true).toBe(false);
    } catch (err) {
      expect(err).toBeInstanceOf(NotchDiagnosticError);
      const msg = (err as Error).message;
      expect(msg).not.toMatch(/E\d{3}/);
      expect(msg).toContain("at nodes.Fetch.params.urll");
      expect(msg).toContain('Did you mean "url"?');
    }
  });

  it("rejects invalid expressions and prototype escapes at compile time", () => {
    expect(() =>
      compileWorkflowDefinition(
        {
          name: "bad-expr",
          nodes: [
            { name: "Start", type: "manual" },
            {
              name: "Fetch",
              type: "httpRequest",
              params: { url: "={{ $json.constructor.name }}" },
            },
          ],
          connections: [{ from: "Start", to: "Fetch" }],
        },
        (t) => schemas[t],
      ),
    ).toThrow("Blocked property access");
  });

  it("detects duplicate webhook paths and concurrent file write collisions", () => {
    expect(() =>
      compileWorkflowDefinition(
        {
          name: "hook-collision",
          nodes: [
            { name: "H1", type: "webhook", params: { path: "/hooks/a" } },
            { name: "H2", type: "webhook", params: { path: "/hooks/a" } },
          ],
          connections: [],
        },
        (t) => schemas[t],
      ),
    ).toThrow('Duplicate webhook route "/hooks/a"');

    expect(() =>
      compileWorkflowDefinition(
        {
          name: "file-collision",
          nodes: [
            { name: "Start", type: "manual" },
            {
              name: "W1",
              type: "files",
              params: { operation: "write", filePath: "/tmp/shared.json" },
            },
            {
              name: "W2",
              type: "files",
              params: { operation: "write", filePath: "/tmp/shared.json" },
            },
          ],
          connections: [
            { from: "Start", to: "W1" },
            { from: "Start", to: "W2" },
          ],
        },
        (t) => schemas[t],
      ),
    ).toThrow('Concurrent write collision on "/tmp/shared.json"');
  });
});
