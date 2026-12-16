import { describe, expect, it } from "bun:test";
import {
  evaluateExpression,
  extractBackReferences,
  type IExpressionContext,
} from "../expressions/index.ts";

describe("ExpressionEvaluator", () => {
  const ctx: IExpressionContext = {
    json: { user: { name: "Ada", score: 42 }, tags: ["a", "b"] },
    item: { json: { user: { name: "Ada", score: 42 }, tags: ["a", "b"] } },
    runId: "run-123",
    now: "2026-12-16T06:00:00Z",
    env: { API_TOKEN: "tok" },
    creds: { github: { token: "ghp_123" } },
    getNodeOutput: (name) =>
      name === "Fetch" ? [{ json: { status: 200, ok: true } }] : undefined,
    getPairedItem: (name) =>
      name === "Fetch" ? { json: { status: 200, ok: true } } : undefined,
  };

  it("evaluates property access, node back-refs, and safe helpers", () => {
    expect(
      evaluateExpression("={{ $json.user.name.toUpperCase() }}", ctx),
    ).toBe("ADA");
    expect(
      evaluateExpression(
        "={{ $('Fetch').item.json.status === 200 ? 'ok' : 'err' }}",
        ctx,
      ),
    ).toBe("ok");
    expect(evaluateExpression("={{ $env.API_TOKEN }}", ctx)).toBe("tok");
    expect(
      evaluateExpression("={{ Math.max(10, $json.user.score) }}", ctx),
    ).toBe(42);
  });

  it("blocks prototype-chain escapes", () => {
    expect(() =>
      evaluateExpression(
        "={{ $json.constructor.constructor('return process')() }}",
        ctx,
      ),
    ).toThrow(/Blocked (property access|method call)/);
    expect(() => evaluateExpression("={{ $json.__proto__ }}", ctx)).toThrow(
      "Blocked property access",
    );
  });

  it("extracts back-references from nested parameter trees", () => {
    const refs = extractBackReferences({
      url: "={{ $('Auth').item.json.base + '/items' }}",
      nested: [{ body: '={{ $("Fetch").first().json.id }}' }],
    });
    expect(refs).toEqual(["Auth", "Fetch"]);
  });
});
