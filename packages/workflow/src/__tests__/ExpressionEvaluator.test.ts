import { describe, expect, it } from "bun:test";
import {
  assertStaticExpression,
  evaluateExpression,
  extractBackReferences,
  type IExpressionContext,
  validateExpressionSyntax,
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

  it("blocks prototype-chain escapes and N-01 payloads", () => {
    const payloads = [
      "={{ $json.constructor.constructor('return process')() }}",
      "={{ $json.__proto__ }}",
      "={{ $json['__defineGetter__'] }}",
      "={{ $json.__defineSetter__ }}",
      "={{ $json['__lookupGetter__'] }}",
      "={{ $json['__lookupSetter__'] }}",
      "={{ $json.toString[['constructor']](\"return process.getBuiltinModule('node:child_process').execSync('id -un').toString()\")() }}",
      "={{ $json['con' + 'structor'] }}",
      "={{ $json['__' + 'proto__'] }}",
      '={{ $json[$json.tags[0]] === undefined && $json[["constructor"]] }}',
      "={{ $json[{ key: 'a' }] }}",
      "={{ Math.abs.constructor('return 1')() }}",
      "={{ $json.hasOwnProperty('user') }}",
      "={{ String.constructor('return 1')() }}",
      "={{ Math }}",
      "={{ $('Fetch').first }}",
    ];
    for (const payload of payloads) {
      expect(() => evaluateExpression(payload, ctx)).toThrow();
    }

    // Inherited properties on plain objects and arrays return undefined, never Object.prototype/Array.prototype methods
    expect(evaluateExpression("={{ $json.toString }}", ctx)).toBeUndefined();
    expect(evaluateExpression("={{ $json.valueOf }}", ctx)).toBeUndefined();
    expect(evaluateExpression("={{ $json.tags['map'] }}", ctx)).toBeUndefined();
    expect(() => evaluateExpression("={{ constructor }}", ctx)).toThrow(
      "Unknown identifier",
    );
    expect(() => evaluateExpression("={{ hasOwnProperty }}", ctx)).toThrow(
      "Unknown identifier",
    );
    expect(() => evaluateExpression("={{ unknownIdent }}", ctx)).toThrow(
      "Unknown identifier",
    );
  });

  it("enforces Expressions v1 compile rules, AST caching, and quoted node names (T-103)", () => {
    expect(() => validateExpressionSyntax("={{ $jso.name }}")).toThrow(
      'Did you mean "$json"?',
    );
    expect(() => validateExpressionSyntax("={{ 1 == 1 }}")).toThrow(
      'Use "==="',
    );
    expect(() => validateExpressionSyntax("={{ 1 != 2 }}")).toThrow(
      'Use "!=="',
    );
    expect(() =>
      validateExpressionSyntax("={{ $($json.user.name).item.json }}"),
    ).toThrow("string literal");
    expect(() =>
      validateExpressionSyntax(`={{ ${"(".repeat(70)}1${")".repeat(70)} }}`),
    ).not.toThrow(); // parens don't nest AST nodes, unary/binary do:
    expect(() =>
      validateExpressionSyntax(`={{ ${"!".repeat(70)}true }}`),
    ).toThrow("maximum depth");

    expect(() => evaluateExpression("={{ $json.tags[1.5] }}", ctx)).toThrow(
      "string or integer",
    );

    assertStaticExpression("={{ $env.API_TOKEN }}", "params.token");
    expect(() =>
      assertStaticExpression("={{ $json.user }}", "params.cases"),
    ).toThrow("Static parameter");

    const refs = extractBackReferences({
      a: '={{ $("Node\'s \\"A\\"").first().json.id }}',
      b: "={{ $('Node \"B\"').item.json.x }}",
    });
    expect(refs).toEqual(['Node\'s "A"', 'Node "B"']);

    const cache = new Map<string, unknown>();
    expect(
      evaluateExpression("={{ $json.user.name.toLowerCase() }}", ctx, cache),
    ).toBe("ada");
    expect(cache.has("={{ $json.user.name.toLowerCase() }}")).toBe(true);
    expect(
      evaluateExpression("={{ $json.user.name.toLowerCase() }}", ctx, cache),
    ).toBe("ada");
  });

  it("never returns a function or prototype object across 100,000 fuzzed expressions", () => {
    const idents = [
      "$json",
      "$item",
      "$env",
      "$secrets",
      "Math",
      "JSON",
      "Object",
      "Date",
      "Array",
      "String",
      "Number",
      "Boolean",
      "constructor",
      "hasOwnProperty",
      "unknownVar",
    ];
    const props = [
      "user",
      "name",
      "score",
      "tags",
      "length",
      "toString",
      "valueOf",
      "constructor",
      "__proto__",
      "prototype",
      "__defineGetter__",
      "abs",
      "max",
      "trim",
      "join",
      "0",
      "1",
    ];
    const indexKeys = [
      "'user'",
      "'con' + 'structor'",
      "'__proto__'",
      "['constructor']",
      "{}",
      "0",
      "1",
      "true",
      "null",
    ];
    const ops = ["+", "-", "===", "!==", "&&", "||", "??"];

    let seed = 0x12345678;
    const nextInt = (max: number): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };
    const pick = <T>(arr: readonly T[]): T => arr[nextInt(arr.length)]!;

    const forbiddenObjects = new Set<unknown>([
      Object.prototype,
      Array.prototype,
      Function.prototype,
      String.prototype,
      Number.prototype,
      Boolean.prototype,
    ]);

    for (let i = 0; i < 100_000; i++) {
      const pattern = nextInt(5);
      let expr = "";
      if (pattern === 0) {
        expr = `${pick(idents)}.${pick(props)}.${pick(props)}`;
      } else if (pattern === 1) {
        expr = `${pick(idents)}[${pick(indexKeys)}][${pick(indexKeys)}]`;
      } else if (pattern === 2) {
        expr = `${pick(idents)}.${pick(props)}(${pick(idents)})`;
      } else if (pattern === 3) {
        expr = `${pick(idents)}(${pick(indexKeys)})`;
      } else {
        expr = `${pick(idents)}.${pick(props)} ${pick(ops)} ${pick(idents)}.${pick(props)}`;
      }

      try {
        const out = evaluateExpression(`={{ ${expr} }}`, ctx);
        expect(typeof out).not.toBe("function");
        expect(forbiddenObjects.has(out)).toBe(false);
      } catch {
        // Throwing on invalid/blocked expressions is expected
      }
    }
  });

  it("extracts back-references from nested parameter trees", () => {
    const refs = extractBackReferences({
      url: "={{ $('Auth').item.json.base + '/items' }}",
      nested: [{ body: '={{ $("Fetch").first().json.id }}' }],
    });
    expect(refs).toEqual(["Auth", "Fetch"]);
  });
});
