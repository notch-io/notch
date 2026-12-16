/**
 * Single table-driven validator, JSON Schema generator, and duplicate-key YAML
 * scanner shared by workflow (`notch: 1`) and node (`apiVersion: 1`) definitions.
 *
 * @module @notch/workflow/validation
 */

import { didYouMean, type IDiagnosticOptions } from "../diagnostics/index.ts";

/** Field descriptor in a validation table. */
export type TableFieldSpec =
  | {
      kind: "literal";
      value: string | number | boolean;
      required?: boolean;
      description?: string;
    }
  | {
      kind: "string";
      required?: boolean;
      minLength?: number;
      description?: string;
    }
  | {
      kind: "number";
      required?: boolean;
      min?: number;
      max?: number;
      integer?: boolean;
      description?: string;
    }
  | {
      kind: "boolean";
      required?: boolean;
      description?: string;
    }
  | {
      kind: "enum";
      values: readonly string[];
      required?: boolean;
      description?: string;
    }
  | {
      kind: "stringArray";
      required?: boolean;
      description?: string;
    }
  | {
      kind: "record";
      required?: boolean;
      valueSpec?: TableFieldSpec;
      description?: string;
    }
  | {
      kind: "object";
      required?: boolean;
      table: ObjectTableSpec;
      description?: string;
    }
  | {
      kind: "arrayOf";
      required?: boolean;
      itemSpec: TableFieldSpec;
      description?: string;
    }
  | {
      kind: "union";
      required?: boolean;
      options: readonly TableFieldSpec[];
      description?: string;
    }
  | {
      kind: "any";
      required?: boolean;
      description?: string;
    };

/** Object schema table with named fields. */
export interface ObjectTableSpec {
  fields: Record<string, TableFieldSpec>;
  description?: string;
}

/** Workflow `retry` object table. */
const retryTable: ObjectTableSpec = {
  description: "Per-node retry policy.",
  fields: {
    maxTries: { kind: "number", integer: true, min: 1, max: 5 },
    delayMs: { kind: "number", integer: true, min: 0, max: 60_000 },
  },
};

/** Workflow `nodes[]` item table. */
const workflowNodeTable: ObjectTableSpec = {
  description: "A node instance in a Notch v1 workflow.",
  fields: {
    name: { kind: "string", required: true, minLength: 1 },
    type: { kind: "string", required: true, minLength: 1 },
    params: { kind: "record" },
    retry: { kind: "object", table: retryTable },
    timeoutMs: { kind: "number", integer: true, min: 1 },
    onError: { kind: "enum", values: ["stop", "continue", "error"] },
    disabled: { kind: "boolean" },
    alwaysOutputData: { kind: "boolean" },
  },
};

/** Workflow `connections[]` item table. */
const workflowConnectionTable: ObjectTableSpec = {
  description: "Directed edge between two workflow nodes.",
  fields: {
    from: { kind: "string", required: true, minLength: 1 },
    to: { kind: "string", required: true, minLength: 1 },
    fromOutput: {
      kind: "union",
      options: [{ kind: "string" }, { kind: "number", integer: true, min: 0 }],
    },
    toInput: {
      kind: "union",
      options: [{ kind: "string" }, { kind: "number", integer: true, min: 0 }],
    },
  },
};

/** Top-level `workflow.yaml` v1 validation table. */
export const workflowSchemaTable: ObjectTableSpec = {
  description: "Notch v1 declarative workflow YAML.",
  fields: {
    notch: { kind: "literal", value: 1, required: true },
    name: { kind: "string", required: true, minLength: 1 },
    env: { kind: "stringArray" },
    timeoutMs: { kind: "number", integer: true, min: 1 },
    maxConcurrency: { kind: "number", integer: true, min: 1 },
    errorWorkflow: { kind: "string", minLength: 1 },
    output: { kind: "string", minLength: 1 },
    log: { kind: "string", minLength: 1 },
    logMaxMB: { kind: "number", min: 1 },
    maxBinaryBytes: { kind: "number", integer: true, min: 1 },
    maxRunBinaryBytes: { kind: "number", integer: true, min: 1 },
    maxItemsPerPort: { kind: "number", integer: true, min: 1 },
    nodes: {
      kind: "arrayOf",
      required: true,
      itemSpec: { kind: "object", table: workflowNodeTable },
    },
    connections: {
      kind: "arrayOf",
      required: true,
      itemSpec: { kind: "object", table: workflowConnectionTable },
    },
  },
};

/** `action.yaml` parameter definition table. */
const actionParamTable: ObjectTableSpec = {
  description: "Parameter declaration in action.yaml v1.",
  fields: {
    type: {
      kind: "enum",
      required: true,
      values: [
        "string",
        "number",
        "boolean",
        "json",
        "path",
        "enum",
        "string[]",
        "record",
      ],
    },
    required: { kind: "boolean" },
    default: { kind: "any" },
    description: { kind: "string" },
    options: { kind: "stringArray" },
    min: { kind: "number" },
    max: { kind: "number" },
    static: { kind: "boolean" },
    secret: { kind: "boolean" },
  },
};

/** Dynamic port specification table (`{ fromParam, extra? }`). */
const dynamicPortTable: ObjectTableSpec = {
  description:
    "Dynamic port specification derived from a static string[] param.",
  fields: {
    fromParam: { kind: "string", required: true, minLength: 1 },
    extra: { kind: "stringArray" },
  },
};

/** `action.yaml` `runs` object table. */
const actionRunsTable: ObjectTableSpec = {
  description: "Entrypoint specification for a Notch node.",
  fields: {
    main: { kind: "string", required: true, minLength: 1 },
  },
};

/** Top-level `action.yaml` v1 validation table. */
export const actionSchemaTable: ObjectTableSpec = {
  description: "Notch v1 node action.yaml manifest.",
  fields: {
    apiVersion: { kind: "literal", value: 1, required: true },
    name: { kind: "string", required: true, minLength: 1 },
    version: { kind: "string", required: true, minLength: 1 },
    kind: {
      kind: "enum",
      required: true,
      values: ["action", "trigger", "webhook"],
    },
    description: { kind: "string" },
    inputs: {
      kind: "union",
      required: true,
      options: [
        { kind: "stringArray" },
        { kind: "object", table: dynamicPortTable },
      ],
    },
    outputs: {
      kind: "union",
      required: true,
      options: [
        { kind: "stringArray" },
        { kind: "object", table: dynamicPortTable },
      ],
    },
    capabilities: {
      kind: "arrayOf",
      itemSpec: {
        kind: "enum",
        values: ["state", "process", "http", "workflows"],
      },
    },
    params: {
      kind: "record",
      required: true,
      valueSpec: { kind: "object", table: actionParamTable },
    },
    runs: { kind: "object", required: true, table: actionRunsTable },
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates `value` against `table`, collecting all diagnostics into `errors`.
 */
export function validateObjectTable(
  value: unknown,
  table: ObjectTableSpec,
  location: string,
  errors: IDiagnosticOptions[],
  codePrefix: "WF" | "ACT",
): void {
  if (!isPlainObject(value)) {
    errors.push({
      code: `${codePrefix}_INVALID_TYPE`,
      message: `Expected an object at "${location || "root"}"`,
      location: location || "root",
      hint: "Provide a YAML mapping/object.",
    });
    return;
  }

  const knownKeys = Object.keys(table.fields);

  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(table.fields, key)) {
      const suggestion = didYouMean(key, knownKeys);
      const loc = location ? `${location}.${key}` : key;
      errors.push({
        code: `${codePrefix}_UNKNOWN_KEY`,
        message: `Unknown key "${key}"`,
        location: loc,
        hint: suggestion
          ? `Did you mean "${suggestion}"?`
          : `Allowed keys: ${knownKeys.join(", ")}`,
      });
    }
  }

  for (const [key, spec] of Object.entries(table.fields)) {
    const loc = location ? `${location}.${key}` : key;
    if (!Object.hasOwn(value, key) || value[key] === undefined) {
      if (spec.required) {
        errors.push({
          code: `${codePrefix}_MISSING_REQUIRED`,
          message: `Missing required field "${key}"`,
          location: loc,
          hint: `Add "${key}" to ${location || "root"}.`,
        });
      }
      continue;
    }
    validateField(value[key], spec, loc, errors, codePrefix);
  }
}

function matchesFieldQuiet(value: unknown, spec: TableFieldSpec): boolean {
  const probe: IDiagnosticOptions[] = [];
  validateField(value, spec, "", probe, "WF");
  return probe.length === 0;
}

function validateField(
  value: unknown,
  spec: TableFieldSpec,
  location: string,
  errors: IDiagnosticOptions[],
  codePrefix: "WF" | "ACT",
): void {
  switch (spec.kind) {
    case "any":
      return;

    case "literal":
      if (value !== spec.value) {
        errors.push({
          code: `${codePrefix}_INVALID_VERSION`,
          message: `Expected ${JSON.stringify(spec.value)} at "${location}", got ${JSON.stringify(value)}`,
          location,
          hint: `Set "${location}" to ${JSON.stringify(spec.value)}.`,
        });
      }
      return;

    case "string":
      if (typeof value !== "string") {
        errors.push({
          code: `${codePrefix}_INVALID_TYPE`,
          message: `Expected string at "${location}", got ${typeof value}`,
          location,
        });
        return;
      }
      if (
        spec.minLength !== undefined &&
        value.trim().length < spec.minLength
      ) {
        errors.push({
          code: `${codePrefix}_INVALID_VALUE`,
          message: `String at "${location}" must not be empty`,
          location,
        });
      }
      return;

    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push({
          code: `${codePrefix}_INVALID_TYPE`,
          message: `Expected finite number at "${location}", got ${typeof value}`,
          location,
        });
        return;
      }
      if (spec.integer && !Number.isInteger(value)) {
        errors.push({
          code: `${codePrefix}_INVALID_VALUE`,
          message: `Expected integer at "${location}", got ${value}`,
          location,
        });
      }
      if (spec.min !== undefined && value < spec.min) {
        errors.push({
          code: `${codePrefix}_OUT_OF_RANGE`,
          message: `Value at "${location}" (${value}) must be >= ${spec.min}`,
          location,
        });
      }
      if (spec.max !== undefined && value > spec.max) {
        errors.push({
          code: `${codePrefix}_OUT_OF_RANGE`,
          message: `Value at "${location}" (${value}) must be <= ${spec.max}`,
          location,
        });
      }
      return;

    case "boolean":
      if (typeof value !== "boolean") {
        errors.push({
          code: `${codePrefix}_INVALID_TYPE`,
          message: `Expected boolean at "${location}", got ${typeof value}`,
          location,
        });
      }
      return;

    case "enum":
      if (typeof value !== "string" || !spec.values.includes(value)) {
        const suggestion =
          typeof value === "string"
            ? didYouMean(value, spec.values)
            : undefined;
        errors.push({
          code: `${codePrefix}_INVALID_ENUM`,
          message: `Invalid value ${JSON.stringify(value)} at "${location}"`,
          location,
          hint: suggestion
            ? `Did you mean "${suggestion}"? Valid options: ${spec.values.join(", ")}`
            : `Valid options: ${spec.values.join(", ")}`,
        });
      }
      return;

    case "stringArray":
      if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
        errors.push({
          code: `${codePrefix}_INVALID_TYPE`,
          message: `Expected string[] at "${location}"`,
          location,
        });
      }
      return;

    case "record":
      if (!isPlainObject(value)) {
        errors.push({
          code: `${codePrefix}_INVALID_TYPE`,
          message: `Expected object/record at "${location}"`,
          location,
        });
        return;
      }
      if (spec.valueSpec) {
        for (const [k, v] of Object.entries(value)) {
          validateField(
            v,
            spec.valueSpec,
            `${location}.${k}`,
            errors,
            codePrefix,
          );
        }
      }
      return;

    case "object":
      validateObjectTable(value, spec.table, location, errors, codePrefix);
      return;

    case "arrayOf":
      if (!Array.isArray(value)) {
        errors.push({
          code: `${codePrefix}_INVALID_TYPE`,
          message: `Expected array at "${location}"`,
          location,
        });
        return;
      }
      for (let i = 0; i < value.length; i++) {
        validateField(
          value[i],
          spec.itemSpec,
          `${location}[${i}]`,
          errors,
          codePrefix,
        );
      }
      return;

    case "union":
      for (const opt of spec.options) {
        if (matchesFieldQuiet(value, opt)) {
          return;
        }
      }
      errors.push({
        code: `${codePrefix}_INVALID_TYPE`,
        message: `Value at "${location}" does not match any allowed schema`,
        location,
      });
      return;
  }
}

/**
 * Scans raw YAML text for duplicate keys within the same mapping block.
 * Reports diagnostics because `Bun.YAML.parse` silently keeps the last key.
 */
export function findDuplicateYamlKeys(yamlText: string): IDiagnosticOptions[] {
  const errors: IDiagnosticOptions[] = [];
  const lines = yamlText.split(/\r?\n/);

  interface Frame {
    indent: number;
    keys: Set<string>;
    parentKey: string;
  }

  const stack: Frame[] = [{ indent: -1, keys: new Set(), parentKey: "" }];
  let blockScalarIndent: number | null = null;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx]!;
    const trimmed = rawLine.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }

    const indent = rawLine.length - rawLine.trimStart().length;

    if (blockScalarIndent !== null) {
      if (indent > blockScalarIndent) {
        continue;
      }
      blockScalarIndent = null;
    }

    // Sequence item prefix `- ` opens a fresh mapping context at item indent
    let effectiveIndent = indent;
    let content = trimmed;
    if (content.startsWith("- ") || content === "-") {
      while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) {
        stack.pop();
      }
      if (content === "-") {
        continue;
      }
      effectiveIndent = indent + 2;
      content = content.slice(2).trim();
      stack.push({
        indent: effectiveIndent,
        keys: new Set(),
        parentKey: `${stack[stack.length - 1]!.parentKey}[]`,
      });
    } else {
      while (stack.length > 1 && stack[stack.length - 1]!.indent > indent) {
        stack.pop();
      }
      if (stack[stack.length - 1]!.indent < indent) {
        stack.push({
          indent,
          keys: new Set(),
          parentKey: stack[stack.length - 1]!.parentKey,
        });
      }
    }

    // Ignore flow mappings/arrays on a single line for simple key scanning
    if (content.startsWith("{") || content.startsWith("[")) {
      continue;
    }

    const keyMatch =
      /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*:(?:\s|$)/.exec(content);
    if (!keyMatch) {
      continue;
    }

    const key = keyMatch[1] ?? keyMatch[2] ?? keyMatch[3]!;
    const frame = stack[stack.length - 1]!;
    if (frame.keys.has(key)) {
      const loc = frame.parentKey ? `${frame.parentKey}.${key}` : key;
      errors.push({
        code: "YAML_DUPLICATE_KEY",
        message: `Duplicate YAML key "${key}" on line ${lineIdx + 1}`,
        location: loc,
        hint: `Remove or merge the duplicate "${key}" key.`,
      });
    } else {
      frame.keys.add(key);
    }

    const afterColon = content.slice(keyMatch[0].length).trim();
    if (
      afterColon === "|" ||
      afterColon === ">" ||
      afterColon === "|-" ||
      afterColon === ">-"
    ) {
      blockScalarIndent = effectiveIndent;
    }
  }

  return errors;
}

function fieldToJsonSchema(spec: TableFieldSpec): Record<string, unknown> {
  switch (spec.kind) {
    case "any":
      return {};
    case "literal":
      return { const: spec.value };
    case "string":
      return {
        type: "string",
        ...(spec.minLength !== undefined ? { minLength: spec.minLength } : {}),
      };
    case "number":
      return {
        type: spec.integer ? "integer" : "number",
        ...(spec.min !== undefined ? { minimum: spec.min } : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
      };
    case "boolean":
      return { type: "boolean" };
    case "enum":
      return { type: "string", enum: [...spec.values] };
    case "stringArray":
      return { type: "array", items: { type: "string" } };
    case "record":
      return {
        type: "object",
        additionalProperties: spec.valueSpec
          ? fieldToJsonSchema(spec.valueSpec)
          : true,
      };
    case "object":
      return objectTableToJsonSchema(spec.table);
    case "arrayOf":
      return {
        type: "array",
        items: fieldToJsonSchema(spec.itemSpec),
      };
    case "union":
      return {
        oneOf: spec.options.map((opt) => fieldToJsonSchema(opt)),
      };
  }
}

function objectTableToJsonSchema(
  table: ObjectTableSpec,
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, spec] of Object.entries(table.fields)) {
    properties[key] = fieldToJsonSchema(spec);
    if (spec.required) {
      required.push(key);
    }
  }

  return {
    type: "object",
    ...(table.description ? { description: table.description } : {}),
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

/** Generates JSON Schema Draft 2020-12 for Notch `workflow.yaml` v1. */
export function generateWorkflowJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Notch Workflow v1",
    ...objectTableToJsonSchema(workflowSchemaTable),
  };
}

/** Generates JSON Schema Draft 2020-12 for Notch `action.yaml` v1. */
export function generateActionJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "Notch Action v1",
    ...objectTableToJsonSchema(actionSchemaTable),
  };
}
