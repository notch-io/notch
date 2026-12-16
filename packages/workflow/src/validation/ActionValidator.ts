/**
 * Declarative `action.yaml` parser, path containment guard, and node parameter validator.
 *
 * @module @notch/workflow/validation
 */

import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { didYouMean, NotchDiagnosticError } from "../diagnostics/index.ts";
import type {
  ActionParamType,
  IActionParamSchema,
  IActionSchema,
  IWebhookAuthRule,
  JsonObject,
  JsonValue,
  NodeKind,
} from "../types/index.ts";

/** Maximum allowed YAML file size (1 MB) to guard against parser DoS. */
export const maxYamlBytes = 1024 * 1024;

const validNodeKinds = new Set<NodeKind>([
  "action",
  "router",
  "webhook",
  "trigger",
]);

const validParamTypes = new Set<ActionParamType>([
  "string",
  "number",
  "boolean",
  "json",
  "path",
  "enum",
  "string[]",
  "record",
]);

/**
 * Checks whether a value is a plain JSON object record.
 *
 * @param value - Unknown value to inspect.
 * @returns `true` if `value` is a non-null, non-array object.
 */
export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Checks whether a string is a Notch expression (`={{ ... }}`).
 *
 * @param value - Parameter value to test.
 * @returns `true` if `value` starts with `={{` and ends with `}}`.
 */
export function isExpressionString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trimStart().startsWith("={{") &&
    value.trimEnd().endsWith("}}")
  );
}

/**
 * Parses a YAML file via `Bun.YAML.parse`, enforcing an absolute path and max byte limit.
 *
 * @param filePath - Absolute path to the YAML file.
 * @param maxBytes - Maximum allowed byte size (defaults to `1 MB`).
 * @returns Parsed YAML value.
 */
export async function parseYamlFile(
  filePath: string,
  maxBytes: number = maxYamlBytes,
): Promise<unknown> {
  if (!isAbsolute(filePath)) {
    throw new NotchDiagnosticError({
      message: `YAML path must be absolute: "${filePath}"`,
      location: filePath,
      hint: "Provide a full absolute path starting with '/' (or drive root on Windows).",
    });
  }

  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error(`YAML file does not exist: "${filePath}"`);
  }

  if (file.size > maxBytes) {
    throw new Error(
      `YAML file "${filePath}" exceeds max size (${file.size} > ${maxBytes} bytes)`,
    );
  }

  const text = await file.text();
  return Bun.YAML.parse(text);
}

/**
 * Verifies that `targetPath` resolves strictly inside `baseDir` (preventing `..`
 * traversal and symlink escapes).
 *
 * @param baseDir - Absolute root directory that must contain `targetPath`.
 * @param targetPath - Relative or absolute path to verify.
 * @returns Resolved canonical path inside `baseDir`.
 */
export async function assertPathContainment(
  baseDir: string,
  targetPath: string,
): Promise<string> {
  if (!isAbsolute(baseDir)) {
    throw new Error(`Base directory must be absolute: "${baseDir}"`);
  }

  const realBase = await realpath(baseDir);
  const candidate = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(realBase, targetPath);
  const realTarget = await realpath(candidate);

  const rel = relative(realBase, realTarget);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new NotchDiagnosticError({
      message: `Path "${targetPath}" escapes base directory "${baseDir}"`,
      location: `${baseDir} -> ${targetPath}`,
      hint: "Keep runs.main and node files strictly inside the node package directory.",
    });
  }

  return realTarget;
}

/**
 * Validates and normalizes a raw parsed `action.yaml` object into `IActionSchema`.
 *
 * @param raw - Raw parsed YAML value.
 * @param sourceLabel - File path or label for error context.
 * @returns Validated `IActionSchema`.
 */
export function validateActionSchema(
  raw: unknown,
  sourceLabel = "action.yaml",
): IActionSchema {
  if (!isPlainObject(raw)) {
    throw new Error(`${sourceLabel}: root must be a YAML mapping`);
  }

  if (typeof raw.name !== "string" || raw.name.trim() === "") {
    throw new Error(`${sourceLabel}: "name" must be a non-empty string`);
  }

  if (
    typeof raw.kind !== "string" ||
    !validNodeKinds.has(raw.kind as NodeKind)
  ) {
    throw new Error(
      `${sourceLabel}: "kind" must be one of action, router, webhook, trigger`,
    );
  }

  const inputs = parseStringArray(
    raw.inputs,
    ["main"],
    `${sourceLabel}.inputs`,
  );
  const outputs = parseStringArray(
    raw.outputs,
    ["main"],
    `${sourceLabel}.outputs`,
  );

  let requiredInputs: number | undefined;
  if (raw.requiredInputs !== undefined) {
    if (
      typeof raw.requiredInputs !== "number" ||
      !Number.isInteger(raw.requiredInputs) ||
      raw.requiredInputs < 1
    ) {
      throw new Error(
        `${sourceLabel}: "requiredInputs" must be a positive integer`,
      );
    }
    requiredInputs = raw.requiredInputs;
  }

  const params: Record<string, IActionParamSchema> = {};
  if (raw.params !== undefined) {
    if (!isPlainObject(raw.params)) {
      throw new Error(`${sourceLabel}: "params" must be a mapping`);
    }
    for (const [paramName, paramRaw] of Object.entries(raw.params)) {
      params[paramName] = parseParamSchema(
        paramRaw,
        `${sourceLabel}.params.${paramName}`,
      );
    }
  }

  if (
    !isPlainObject(raw.runs) ||
    typeof raw.runs.main !== "string" ||
    raw.runs.main.trim() === ""
  ) {
    throw new Error(`${sourceLabel}: "runs.main" must be a non-empty string`);
  }

  if (isAbsolute(raw.runs.main)) {
    throw new Error(
      `${sourceLabel}: "runs.main" must be a relative path inside the node package`,
    );
  }

  const auth = parseWebhookAuth(raw.auth, `${sourceLabel}.auth`);

  const schema: IActionSchema = {
    name: raw.name.trim(),
    kind: raw.kind as NodeKind,
    inputs,
    outputs,
    params,
    runs: { main: raw.runs.main },
  };

  if (typeof raw.description === "string") {
    schema.description = raw.description;
  }
  if (requiredInputs !== undefined) {
    schema.requiredInputs = requiredInputs;
  }
  if (auth !== undefined) {
    schema.auth = auth;
  }

  return schema;
}

/**
 * Loads and validates an `action.yaml` file from disk.
 *
 * @param actionYamlPath - Absolute path to `action.yaml`.
 * @returns Validated `IActionSchema`.
 */
export async function loadAndValidateActionSchema(
  actionYamlPath: string,
): Promise<IActionSchema> {
  const raw = await parseYamlFile(actionYamlPath);
  return validateActionSchema(raw, actionYamlPath);
}

/**
 * Validates a node's configured parameters against its `IActionSchema` and applies defaults.
 *
 * @param schema - Node's validated `action.yaml` schema.
 * @param rawParams - Raw parameters from workflow YAML.
 * @param nodeName - Node name for error messages.
 * @returns Normalized `JsonObject` with defaults applied.
 */
export function validateNodeParams(
  schema: IActionSchema,
  rawParams: JsonObject | undefined,
  nodeName: string,
): JsonObject {
  const input: Record<string, JsonValue> = rawParams ? { ...rawParams } : {};
  const result: JsonObject = {};

  const validParamNames = Object.keys(schema.params);
  for (const key of Object.keys(input)) {
    if (!(key in schema.params)) {
      const suggestion = didYouMean(key, validParamNames);
      const hints: string[] = [];
      if (suggestion) {
        hints.push(`Did you mean "${suggestion}"?`);
      }
      hints.push(
        validParamNames.length > 0
          ? `Available params: ${validParamNames.join(", ")}`
          : `Node "${schema.name}" accepts no parameters`,
      );
      throw new NotchDiagnosticError({
        message: `Unknown parameter "${key}" on node "${nodeName}" (${schema.name})`,
        location: `nodes.${nodeName}.params.${key}`,
        hint: hints.join(" "),
      });
    }
  }

  for (const [paramName, paramSchema] of Object.entries(schema.params)) {
    const provided = input[paramName];
    if (provided === undefined) {
      if (paramSchema.default !== undefined) {
        result[paramName] = paramSchema.default;
      } else if (paramSchema.required) {
        throw new NotchDiagnosticError({
          message: `Missing required parameter "${paramName}" on node "${nodeName}" (${schema.name})`,
          location: `nodes.${nodeName}.params.${paramName}`,
          hint: `Add "${paramName}" (${paramSchema.type}) to nodes.${nodeName}.params.`,
        });
      }
      continue;
    }

    if (!isExpressionString(provided)) {
      validateStaticParamValue(
        provided,
        paramSchema,
        `Node "${nodeName}".params.${paramName}`,
      );
    }

    result[paramName] = provided;
  }

  return result;
}

function parseStringArray(
  raw: unknown,
  fallback: string[],
  label: string,
): string[] {
  if (raw === undefined) {
    return fallback;
  }
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new Error(`${label} must be an array of strings`);
  }
  return raw as string[];
}

function parseParamSchema(raw: unknown, label: string): IActionParamSchema {
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be a mapping`);
  }

  if (
    typeof raw.type !== "string" ||
    !validParamTypes.has(raw.type as ActionParamType)
  ) {
    throw new Error(`${label}.type "${String(raw.type)}" is invalid`);
  }

  const param: IActionParamSchema = {
    type: raw.type as ActionParamType,
  };

  if (typeof raw.required === "boolean") {
    param.required = raw.required;
  }
  if (raw.default !== undefined) {
    param.default = raw.default as JsonValue;
  }
  if (typeof raw.description === "string") {
    param.description = raw.description;
  }
  if (raw.values !== undefined) {
    if (
      !Array.isArray(raw.values) ||
      raw.values.some((v) => typeof v !== "string")
    ) {
      throw new Error(`${label}.values must be an array of strings`);
    }
    param.values = raw.values as string[];
  }

  if (param.type === "enum" && (!param.values || param.values.length === 0)) {
    throw new Error(`${label}: enum parameter must declare non-empty "values"`);
  }

  return param;
}

function parseWebhookAuth(
  raw: unknown,
  label: string,
): IWebhookAuthRule | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainObject(raw)) {
    throw new Error(`${label} must be a mapping`);
  }
  if (
    raw.type !== "none" &&
    raw.type !== "header" &&
    raw.type !== "bearer" &&
    raw.type !== "hmac"
  ) {
    throw new Error(`${label}.type must be none, header, bearer, or hmac`);
  }

  const rule: IWebhookAuthRule = { type: raw.type };
  if (typeof raw.header === "string") {
    rule.header = raw.header;
  }
  if (typeof raw.secretEnv === "string") {
    rule.secretEnv = raw.secretEnv;
  }
  if (raw.algorithm === "sha256" || raw.algorithm === "sha512") {
    rule.algorithm = raw.algorithm;
  }
  return rule;
}

function validateStaticParamValue(
  value: JsonValue,
  schema: IActionParamSchema,
  label: string,
): void {
  switch (schema.type) {
    case "string":
      if (typeof value !== "string") {
        throw new Error(`${label} must be a string`);
      }
      break;
    case "number":
      if (typeof value !== "number" || Number.isNaN(value)) {
        throw new Error(`${label} must be a number`);
      }
      break;
    case "boolean":
      if (typeof value !== "boolean") {
        throw new Error(`${label} must be a boolean`);
      }
      break;
    case "path":
      if (typeof value !== "string" || !isAbsolute(value)) {
        throw new NotchDiagnosticError({
          message: `${label} must be an absolute path`,
          location: label,
          hint: "Use an absolute path (e.g. /var/data/file.json).",
        });
      }
      break;
    case "enum":
      if (typeof value !== "string" || !schema.values?.includes(value)) {
        const suggestion =
          typeof value === "string" && schema.values
            ? didYouMean(value, schema.values)
            : undefined;
        throw new NotchDiagnosticError({
          message: `${label} must be one of [${schema.values?.join(", ") ?? ""}]`,
          location: label,
          hint: suggestion
            ? `Did you mean "${suggestion}"?`
            : `Allowed values: ${schema.values?.join(", ") ?? ""}`,
        });
      }
      break;
    case "string[]":
      if (
        !Array.isArray(value) ||
        value.some((entry) => typeof entry !== "string")
      ) {
        throw new Error(`${label} must be an array of strings`);
      }
      break;
    case "record":
      if (!isPlainObject(value)) {
        throw new Error(`${label} must be a key-value object`);
      }
      break;
    case "json":
      break;
  }
}
