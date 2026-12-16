/**
 * Declarative `action.yaml` v1 parser, path containment guard, and node parameter validator.
 *
 * @module @notch/workflow/validation
 */

import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import {
  didYouMean,
  type IDiagnosticOptions,
  NotchDiagnosticError,
} from "../diagnostics/index.ts";
import type {
  ActionParamType,
  IActionParamSchema,
  IActionSchema,
  IDynamicPortSpec,
  JsonObject,
  JsonValue,
  NodeKind,
} from "../types/index.ts";
import {
  actionSchemaTable,
  findDuplicateYamlKeys,
  validateObjectTable,
} from "./SchemaTable.ts";

/** Maximum allowed YAML file size (1 MB) to guard against parser DoS. */
export const maxYamlBytes = 1024 * 1024;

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
 * Validates a workflow/param path: absolute, `@workflow/...`, or `@data/...` (without `..` escapes).
 *
 * @param p - Path string to validate.
 * @returns `true` when valid.
 */
export function isValidNotchPath(p: string): boolean {
  if (p.startsWith("@workflow/") || p.startsWith("@data/")) {
    const rest = p.slice(p.indexOf("/") + 1);
    if (!rest) return false;
    const segments = rest.split(/[\\/]/);
    return !segments.includes("..");
  }
  return isAbsolute(p);
}

/**
 * Parses a YAML string, rejecting duplicate keys before delegating to `Bun.YAML.parse`.
 *
 * @param text - Raw YAML text.
 * @param sourceLabel - Label for diagnostic locations.
 * @returns Parsed YAML value.
 */
export function parseYamlText(text: string, sourceLabel = "yaml"): unknown {
  const dupErrors = findDuplicateYamlKeys(text);
  if (dupErrors.length > 0) {
    const first = dupErrors[0]!;
    throw new NotchDiagnosticError(
      {
        ...first,
        location: first.location
          ? `${sourceLabel}:${first.location}`
          : sourceLabel,
      },
      dupErrors.map((e) => ({
        ...e,
        location: e.location ? `${sourceLabel}:${e.location}` : sourceLabel,
      })),
    );
  }
  return Bun.YAML.parse(text);
}

/**
 * Parses a YAML file via `Bun.YAML.parse`, enforcing an absolute path, max byte limit,
 * and duplicate-key checks.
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
      code: "YAML_RELATIVE_PATH",
      message: `YAML path must be absolute: "${filePath}"`,
      location: filePath,
      hint: "Provide a full absolute path starting with '/' (or drive root on Windows).",
    });
  }

  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new NotchDiagnosticError({
      code: "YAML_NOT_FOUND",
      message: `YAML file does not exist: "${filePath}"`,
      location: filePath,
      hint: "Verify the file path exists on disk.",
    });
  }

  if (file.size > maxBytes) {
    throw new NotchDiagnosticError({
      code: "YAML_TOO_LARGE",
      message: `YAML file "${filePath}" exceeds max size (${file.size} > ${maxBytes} bytes)`,
      location: filePath,
      hint: `Keep YAML files under ${maxBytes} bytes.`,
    });
  }

  const text = await file.text();
  return parseYamlText(text, filePath);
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
      code: "ACT_PATH_ESCAPE",
      message: `Path "${targetPath}" escapes base directory "${baseDir}"`,
      location: `${baseDir} -> ${targetPath}`,
      hint: "Keep runs.main and node files strictly inside the node package directory.",
    });
  }

  return realTarget;
}

/**
 * Validates and normalizes a raw parsed `action.yaml` v1 object into `IActionSchema`.
 *
 * @param raw - Raw parsed YAML value.
 * @param sourceLabel - File path or label for error context.
 * @returns Validated `IActionSchema`.
 */
export function validateActionSchema(
  raw: unknown,
  sourceLabel = "action.yaml",
): IActionSchema {
  const errors: IDiagnosticOptions[] = [];
  validateObjectTable(raw, actionSchemaTable, sourceLabel, errors, "ACT");

  if (!isPlainObject(raw)) {
    throw new NotchDiagnosticError(errors[0]!, errors);
  }

  const params: Record<string, IActionParamSchema> = {};
  if (isPlainObject(raw.params)) {
    for (const [paramName, paramRaw] of Object.entries(raw.params)) {
      if (!isPlainObject(paramRaw)) continue;
      const paramLoc = `${sourceLabel}.params.${paramName}`;
      const options = Array.isArray(paramRaw.options)
        ? (paramRaw.options as string[])
        : undefined;

      if (paramRaw.type === "enum" && (!options || options.length === 0)) {
        errors.push({
          code: "ACT_ENUM_NO_OPTIONS",
          message: `Enum parameter "${paramName}" must declare non-empty "options"`,
          location: `${paramLoc}.options`,
          hint: "Add an 'options: [...]' array of allowed enum strings.",
        });
      }

      if (
        typeof paramRaw.min === "number" &&
        typeof paramRaw.max === "number" &&
        paramRaw.min > paramRaw.max
      ) {
        errors.push({
          code: "ACT_INVALID_RANGE",
          message: `Parameter "${paramName}" has min (${paramRaw.min}) > max (${paramRaw.max})`,
          location: paramLoc,
          hint: "Ensure min <= max.",
        });
      }

      params[paramName] = {
        type: paramRaw.type as ActionParamType,
        ...(typeof paramRaw.required === "boolean"
          ? { required: paramRaw.required }
          : {}),
        ...(paramRaw.default !== undefined
          ? { default: paramRaw.default as JsonValue }
          : {}),
        ...(typeof paramRaw.description === "string"
          ? { description: paramRaw.description }
          : {}),
        ...(options ? { options } : {}),
        ...(typeof paramRaw.min === "number" ? { min: paramRaw.min } : {}),
        ...(typeof paramRaw.max === "number" ? { max: paramRaw.max } : {}),
        ...(typeof paramRaw.static === "boolean"
          ? { static: paramRaw.static }
          : {}),
        ...(typeof paramRaw.secret === "boolean"
          ? { secret: paramRaw.secret }
          : {}),
      };
    }
  }

  // Validate dynamic port references
  for (const [portField, rawPorts] of [
    ["inputs", raw.inputs],
    ["outputs", raw.outputs],
  ] as const) {
    if (isPlainObject(rawPorts) && typeof rawPorts.fromParam === "string") {
      const targetParam = params[rawPorts.fromParam];
      if (!targetParam) {
        errors.push({
          code: "ACT_UNKNOWN_PORT_PARAM",
          message: `Dynamic ${portField}.fromParam "${rawPorts.fromParam}" does not match any parameter`,
          location: `${sourceLabel}.${portField}.fromParam`,
          hint: `Declare "${rawPorts.fromParam}" with type: "string[]" and static: true in params.`,
        });
      } else if (targetParam.type !== "string[]" || !targetParam.static) {
        errors.push({
          code: "ACT_INVALID_PORT_PARAM",
          message: `Dynamic ${portField}.fromParam "${rawPorts.fromParam}" must have type "string[]" and static: true`,
          location: `${sourceLabel}.${portField}.fromParam`,
          hint: `Set type: "string[]" and static: true on params.${rawPorts.fromParam}.`,
        });
      }
    }
  }

  if (
    isPlainObject(raw.runs) &&
    typeof raw.runs.main === "string" &&
    isAbsolute(raw.runs.main)
  ) {
    errors.push({
      code: "ACT_ABSOLUTE_MAIN",
      message: `"runs.main" must be a relative path inside the node package`,
      location: `${sourceLabel}.runs.main`,
      hint: 'Use a relative path such as "code/index.ts".',
    });
  }

  if (errors.length > 0) {
    throw new NotchDiagnosticError(errors[0]!, errors);
  }

  const runsMain = (raw.runs as { main: string }).main;
  const schema: IActionSchema = {
    apiVersion: 1,
    version: String(raw.version),
    name: String(raw.name).trim(),
    kind: raw.kind as NodeKind,
    inputs: raw.inputs as string[] | IDynamicPortSpec,
    outputs: raw.outputs as string[] | IDynamicPortSpec,
    params,
    runs: { main: runsMain },
  };

  if (typeof raw.description === "string") {
    schema.description = raw.description;
  }
  if (Array.isArray(raw.capabilities)) {
    schema.capabilities = raw.capabilities as NonNullable<
      IActionSchema["capabilities"]
    >;
  }

  return schema;
}

/**
 * Resolves static or dynamic (`{ fromParam, extra }`) port names for a node instance.
 *
 * @param spec - Port list or dynamic port spec from `action.yaml`.
 * @param params - Normalized node parameters.
 * @returns Resolved array of port names.
 */
export function resolveNodePorts(
  spec: readonly string[] | IDynamicPortSpec,
  params: JsonObject | undefined,
): string[] {
  if (Array.isArray(spec)) {
    return [...spec];
  }
  const dyn = spec as IDynamicPortSpec;
  const paramVal = params?.[dyn.fromParam];
  const dynamicNames = Array.isArray(paramVal)
    ? paramVal.filter((v): v is string => typeof v === "string")
    : [];
  const extraNames = dyn.extra ?? [];
  return [...dynamicNames, ...extraNames];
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
 * @param collector - Optional diagnostic array for multi-error collection.
 * @returns Normalized `JsonObject` with defaults applied.
 */
export function validateNodeParams(
  schema: IActionSchema,
  rawParams: JsonObject | undefined,
  nodeName: string,
  collector?: IDiagnosticOptions[],
): JsonObject {
  const errors: IDiagnosticOptions[] = collector ?? [];
  const input: Record<string, JsonValue> = rawParams ? { ...rawParams } : {};
  const result: JsonObject = {};

  const validParamNames = Object.keys(schema.params);
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(schema.params, key)) {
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
      errors.push({
        code: "WF_UNKNOWN_PARAM",
        message: `Unknown parameter "${key}" on node "${nodeName}" (${schema.name})`,
        location: `nodes.${nodeName}.params.${key}`,
        hint: hints.join(" "),
      });
    }
  }

  for (const [paramName, paramSchema] of Object.entries(schema.params)) {
    const provided = input[paramName];
    const loc = `nodes.${nodeName}.params.${paramName}`;
    if (provided === undefined) {
      if (paramSchema.default !== undefined) {
        result[paramName] = paramSchema.default;
      } else if (paramSchema.required) {
        errors.push({
          code: "WF_MISSING_PARAM",
          message: `Missing required parameter "${paramName}" on node "${nodeName}" (${schema.name})`,
          location: loc,
          hint: `Add "${paramName}" (${paramSchema.type}) to nodes.${nodeName}.params.`,
        });
      }
      continue;
    }

    if (!isExpressionString(provided)) {
      validateStaticParamValue(provided, paramSchema, loc, errors);
    }

    result[paramName] = provided;
  }

  if (!collector && errors.length > 0) {
    throw new NotchDiagnosticError(errors[0]!, errors);
  }

  return result;
}

function validateStaticParamValue(
  value: JsonValue,
  schema: IActionParamSchema,
  location: string,
  errors: IDiagnosticOptions[],
): void {
  switch (schema.type) {
    case "string":
      if (typeof value !== "string") {
        errors.push({
          code: "WF_INVALID_PARAM_TYPE",
          message: `${location} must be a string`,
          location,
        });
        return;
      }
      if (schema.min !== undefined && value.length < schema.min) {
        errors.push({
          code: "WF_PARAM_OUT_OF_RANGE",
          message: `${location} length (${value.length}) must be >= ${schema.min}`,
          location,
        });
      }
      if (schema.max !== undefined && value.length > schema.max) {
        errors.push({
          code: "WF_PARAM_OUT_OF_RANGE",
          message: `${location} length (${value.length}) must be <= ${schema.max}`,
          location,
        });
      }
      break;

    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push({
          code: "WF_INVALID_PARAM_TYPE",
          message: `${location} must be a finite number`,
          location,
        });
        return;
      }
      if (schema.min !== undefined && value < schema.min) {
        errors.push({
          code: "WF_PARAM_OUT_OF_RANGE",
          message: `${location} (${value}) must be >= ${schema.min}`,
          location,
        });
      }
      if (schema.max !== undefined && value > schema.max) {
        errors.push({
          code: "WF_PARAM_OUT_OF_RANGE",
          message: `${location} (${value}) must be <= ${schema.max}`,
          location,
        });
      }
      break;

    case "boolean":
      if (typeof value !== "boolean") {
        errors.push({
          code: "WF_INVALID_PARAM_TYPE",
          message: `${location} must be a boolean`,
          location,
        });
      }
      break;

    case "path":
      if (typeof value !== "string" || !isValidNotchPath(value)) {
        errors.push({
          code: "WF_INVALID_PATH",
          message: `${location} must be an absolute path, @workflow/..., or @data/...`,
          location,
          hint: "Use an absolute path (e.g. /var/data/file.json) or @workflow/... / @data/... prefix without '..'.",
        });
      }
      break;

    case "enum": {
      const allowed = schema.options ?? schema.values ?? [];
      if (typeof value !== "string" || !allowed.includes(value)) {
        const suggestion =
          typeof value === "string" ? didYouMean(value, allowed) : undefined;
        errors.push({
          code: "WF_INVALID_ENUM",
          message: `${location} must be one of [${allowed.join(", ")}]`,
          location,
          hint: suggestion
            ? `Did you mean "${suggestion}"?`
            : `Allowed values: ${allowed.join(", ")}`,
        });
      }
      break;
    }

    case "string[]":
      if (
        !Array.isArray(value) ||
        value.some((entry) => typeof entry !== "string")
      ) {
        errors.push({
          code: "WF_INVALID_PARAM_TYPE",
          message: `${location} must be an array of strings`,
          location,
        });
        return;
      }
      if (schema.min !== undefined && value.length < schema.min) {
        errors.push({
          code: "WF_PARAM_OUT_OF_RANGE",
          message: `${location} must have at least ${schema.min} item(s)`,
          location,
        });
      }
      if (schema.max !== undefined && value.length > schema.max) {
        errors.push({
          code: "WF_PARAM_OUT_OF_RANGE",
          message: `${location} must have at most ${schema.max} item(s)`,
          location,
        });
      }
      break;

    case "record":
      if (!isPlainObject(value)) {
        errors.push({
          code: "WF_INVALID_PARAM_TYPE",
          message: `${location} must be a key-value object`,
          location,
        });
      }
      break;

    case "json":
      break;
  }
}
