/**
 * Shared recursive parameter expression evaluator for node contexts.
 *
 * @module @notch/core/context
 */

import {
  evaluateExpression,
  type IExpressionContext,
  type JsonValue,
} from "@notch/workflow";

/**
 * Recursively evaluates `={{ ... }}` expressions inside a parameter value tree.
 *
 * @param raw - Raw parameter value from workflow YAML.
 * @param exprContext - Expression evaluation context.
 * @returns Evaluated parameter value.
 */
export function evaluateParameterTree(
  raw: unknown,
  exprContext: IExpressionContext,
  cache?: Map<string, unknown>,
): unknown {
  if (typeof raw === "string") {
    return evaluateExpression(raw, exprContext, cache);
  }
  if (Array.isArray(raw)) {
    return raw.map((entry) => evaluateParameterTree(entry, exprContext, cache));
  }
  if (typeof raw === "object" && raw !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      out[k] = evaluateParameterTree(v, exprContext, cache);
    }
    return out;
  }
  return raw;
}

/**
 * Builds a static expression context (no upstream items) for triggers and webhooks.
 *
 * @param creds - Loaded secrets/credentials map.
 * @param env - Environment variables map.
 * @param runId - Run identifier.
 * @returns Static expression context.
 */
export function createStaticExpressionContext(
  creds: Record<string, JsonValue> = {},
  env: Record<string, string | undefined> = process.env as Record<
    string,
    string | undefined
  >,
  runId = "static",
): IExpressionContext {
  return {
    json: {},
    item: { json: {} },
    runId,
    now: new Date().toISOString(),
    env,
    creds,
    getNodeOutput: () => undefined,
  };
}
