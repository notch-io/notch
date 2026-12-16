import { describe, expect, it } from "bun:test";
import {
  compileWorkflowDefinition,
  parseWorkflowDefinition,
} from "../compiler/index.ts";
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
      method: { type: "enum", options: ["GET", "POST"], default: "GET" },
    },
    runs: { main: "code/index.ts" },
  },
  files: {
    name: "files",
    kind: "action",
    inputs: ["main"],
    outputs: ["main"],
    params: {
      operation: { type: "enum", options: ["read", "write"], default: "read" },
      filePath: { type: "path", required: true },
    },
    runs: { main: "code/index.ts" },
  },
};

describe("NotchDiagnosticError & Static Checks", () => {
  it("suggests typo fixes for unknown params with diagnostic code", () => {
    try {
      compileWorkflowDefinition(
        {
          notch: 1,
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
      const diag = err as NotchDiagnosticError;
      expect(diag.code).toBe("WF_UNKNOWN_PARAM");
      expect(diag.message).toContain("at nodes.Fetch.params.urll");
      expect(diag.message).toContain('Did you mean "url"?');
    }
  });

  it("rejects invalid expressions and prototype escapes at compile time", () => {
    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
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

  it("detects duplicate webhook paths and rejects N-21 unknown YAML keys while collecting all errors (T-101)", () => {
    expect(() =>
      compileWorkflowDefinition(
        {
          notch: 1,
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

    try {
      parseWorkflowDefinition({
        notch: 1,
        name: "bad-keys",
        conections: [],
        nodes: [
          { name: "Start", type: "manual", onerror: "stop", retry: "yes" },
        ],
        connections: [],
      });
      expect(true).toBe(false);
    } catch (err) {
      expect(err).toBeInstanceOf(NotchDiagnosticError);
      const diag = err as NotchDiagnosticError;
      expect(diag.errors.length).toBeGreaterThanOrEqual(3);
      expect(diag.message).toContain("conections");
      expect(diag.message).toContain('Did you mean "connections"?');
    }
  });
});
