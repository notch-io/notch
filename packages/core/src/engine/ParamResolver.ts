/**
 * Single parameter resolver and runtime type/range/path validator for all
 * v1 node contexts (`RunContext`, `TriggerContext`, `WebhookContext`).
 *
 * @module @notch/core/engine
 */

import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { JsonValue } from "@notch/node-api";
import {
  evaluateExpression,
  type IActionParamSchema,
  type ICompiledNode,
  type IExpressionContext,
  type JsonValue as WfJsonValue,
} from "@notch/workflow";

/** Options for resolving a workflow-relative or `@data/` path. */
export interface IPathResolutionContext {
  workflowName: string;
  workflowSourcePath?: string;
  homeDir?: string;
}

/** Resolves an absolute, `@workflow/...`, or `@data/...` path with traversal containment. */
export function resolveNotchPath(
  rawPath: string,
  pathCtx?: IPathResolutionContext,
): string {
  if (rawPath.startsWith("@workflow/")) {
    const rel = rawPath.slice("@workflow/".length);
    if (!rel || rel.split(/[\\/]/).includes("..")) {
      throw new Error(`Invalid @workflow/ path: "${rawPath}"`);
    }
    const base = pathCtx?.workflowSourcePath
      ? dirname(pathCtx.workflowSourcePath)
      : undefined;
    if (!base) {
      throw new Error(
        `Cannot resolve "${rawPath}" without a workflow source file path`,
      );
    }
    const target = resolve(base, rel);
    const diff = relative(base, target);
    if (diff.startsWith("..") || isAbsolute(diff)) {
      throw new Error(`Path "${rawPath}" escapes workflow directory`);
    }
    return target;
  }

  if (rawPath.startsWith("@data/")) {
    const rel = rawPath.slice("@data/".length);
    if (!rel || rel.split(/[\\/]/).includes("..")) {
      throw new Error(`Invalid @data/ path: "${rawPath}"`);
    }
    const home =
      pathCtx?.homeDir ?? process.env.NOTCH_HOME ?? join(homedir(), ".notch");
    const safeName = (pathCtx?.workflowName ?? "default").replace(
      /[^a-zA-Z0-9._-]/g,
      "_",
    );
    const base = resolve(home, "data", safeName);
    const target = resolve(base, rel);
    const diff = relative(base, target);
    if (diff.startsWith("..") || isAbsolute(diff)) {
      throw new Error(`Path "${rawPath}" escapes @data directory`);
    }
    return target;
  }

  if (!isAbsolute(rawPath)) {
    throw new Error(
      `Path parameter must be absolute, @workflow/..., or @data/...: "${rawPath}"`,
    );
  }
  return rawPath;
}

function evaluateTree(
  raw: unknown,
  exprContext: IExpressionContext,
  cache?: Map<string, unknown>,
): unknown {
  if (typeof raw === "string") {
    return evaluateExpression(raw, exprContext, cache);
  }
  if (Array.isArray(raw)) {
    return raw.map((item) => evaluateTree(item, exprContext, cache));
  }
  if (typeof raw === "object" && raw !== null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      out[k] = evaluateTree(v, exprContext, cache);
    }
    return out;
  }
  return raw;
}

function validateEvaluatedParam(
  value: unknown,
  schema: IActionParamSchema,
  paramName: string,
  pathCtx?: IPathResolutionContext,
): JsonValue {
  switch (schema.type) {
    case "string": {
      if (typeof value !== "string") {
        throw new Error(
          `Parameter "${paramName}" must evaluate to a string, got ${typeof value}`,
        );
      }
      if (schema.min !== undefined && value.length < schema.min) {
        throw new Error(
          `Parameter "${paramName}" length (${value.length}) < min (${schema.min})`,
        );
      }
      if (schema.max !== undefined && value.length > schema.max) {
        throw new Error(
          `Parameter "${paramName}" length (${value.length}) > max (${schema.max})`,
        );
      }
      return value;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new Error(
          `Parameter "${paramName}" must evaluate to a finite number`,
        );
      }
      if (schema.min !== undefined && value < schema.min) {
        throw new Error(
          `Parameter "${paramName}" (${value}) < min (${schema.min})`,
        );
      }
      if (schema.max !== undefined && value > schema.max) {
        throw new Error(
          `Parameter "${paramName}" (${value}) > max (${schema.max})`,
        );
      }
      return value;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        throw new Error(`Parameter "${paramName}" must evaluate to a boolean`);
      }
      return value;
    }
    case "path": {
      if (typeof value !== "string") {
        throw new Error(
          `Parameter "${paramName}" must evaluate to a path string`,
        );
      }
      return resolveNotchPath(value, pathCtx);
    }
    case "enum": {
      const allowed = schema.options ?? schema.values ?? [];
      if (typeof value !== "string" || !allowed.includes(value)) {
        throw new Error(
          `Parameter "${paramName}" must be one of [${allowed.join(", ")}]`,
        );
      }
      return value;
    }
    case "string[]": {
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
        throw new Error(`Parameter "${paramName}" must evaluate to a string[]`);
      }
      if (schema.min !== undefined && value.length < schema.min) {
        throw new Error(
          `Parameter "${paramName}" length (${value.length}) < min (${schema.min})`,
        );
      }
      if (schema.max !== undefined && value.length > schema.max) {
        throw new Error(
          `Parameter "${paramName}" length (${value.length}) > max (${schema.max})`,
        );
      }
      return value as JsonValue;
    }
    case "record": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error(
          `Parameter "${paramName}" must evaluate to an object/record`,
        );
      }
      return value as JsonValue;
    }
    case "json":
      return value as JsonValue;
  }
}

/**
 * Resolves, evaluates, and validates a declared parameter for any v1 node context.
 */
export function resolveAndValidateParam<T extends JsonValue = JsonValue>(
  node: ICompiledNode,
  paramName: string,
  exprContext: IExpressionContext,
  options: {
    expressionCache?: Map<string, unknown>;
    pathContext?: IPathResolutionContext;
  } = {},
): T {
  const paramSchema = node.schema.params[paramName];
  if (!paramSchema) {
    throw new Error(
      `Parameter "${paramName}" is not declared in "${node.schema.name}" action.yaml`,
    );
  }

  const raw = node.definition.params?.[
    paramName as keyof typeof node.definition.params
  ] as WfJsonValue | undefined;

  if (raw === undefined) {
    if (paramSchema.default !== undefined) {
      return validateEvaluatedParam(
        paramSchema.default,
        paramSchema,
        paramName,
        options.pathContext,
      ) as T;
    }
    if (paramSchema.required) {
      throw new Error(
        `Missing required parameter "${paramName}" on node "${node.definition.name}"`,
      );
    }
    return undefined as unknown as T;
  }

  const evaluated = evaluateTree(raw, exprContext, options.expressionCache);
  if (evaluated === undefined) {
    if (paramSchema.default !== undefined) {
      return validateEvaluatedParam(
        paramSchema.default,
        paramSchema,
        paramName,
        options.pathContext,
      ) as T;
    }
    if (paramSchema.required) {
      throw new Error(
        `Parameter "${paramName}" on node "${node.definition.name}" evaluated to undefined`,
      );
    }
    return undefined as unknown as T;
  }

  return validateEvaluatedParam(
    evaluated,
    paramSchema,
    paramName,
    options.pathContext,
  ) as T;
}
