/**
 * Pure `notch: 1` YAML validation, import, serialization, and atomic save helpers.
 * Never persists UI-only coordinates (`x`, `y`) or ephemeral pinned outputs.
 *
 * @module @notch/platform/server
 */

import { isAbsolute } from "node:path";
import { atomicWrite } from "@notch/core";
import {
  compileWorkflowDefinition,
  type ICompiledWorkflow,
  type IWorkflowDefinition,
  isPlainObject,
  NotchDiagnosticError,
  parseWorkflowDefinition,
  parseYamlFile,
  parseYamlText,
  type SchemaResolver,
} from "@notch/workflow";
import type { IApiDiagnostic } from "../types/index.ts";

/** Converts any thrown error (especially `NotchDiagnosticError`) into UI diagnostics. */
export function toApiDiagnostics(err: unknown): IApiDiagnostic[] {
  if (err instanceof NotchDiagnosticError) {
    return err.errors.map((d) => ({
      code: d.code ?? err.code,
      message: d.message,
      ...(d.location ? { location: d.location } : {}),
      ...(d.hint ? { hint: d.hint } : {}),
    }));
  }
  return [
    {
      code: "PLATFORM_ERROR",
      message: err instanceof Error ? err.message : String(err),
    },
  ];
}

/**
 * Strips any unknown/editor-only fields so exported YAML contains only valid
 * `notch: 1` keys (never `x`, `y`, or pinned outputs).
 */
export function sanitizeWorkflowDefinition(
  raw: IWorkflowDefinition,
): IWorkflowDefinition {
  const clean: IWorkflowDefinition = {
    notch: 1,
    name: raw.name.trim(),
    nodes: raw.nodes.map((node) => {
      const def: IWorkflowDefinition["nodes"][number] = {
        name: node.name.trim(),
        type: node.type.trim(),
      };
      if (isPlainObject(node.params) && Object.keys(node.params).length > 0) {
        def.params = node.params;
      }
      if (node.onError && node.onError !== "stop") {
        def.onError = node.onError;
      }
      if (
        node.retry &&
        (node.retry.maxTries !== undefined || node.retry.delayMs !== undefined)
      ) {
        def.retry = {
          ...(node.retry.maxTries !== undefined
            ? { maxTries: node.retry.maxTries }
            : {}),
          ...(node.retry.delayMs !== undefined
            ? { delayMs: node.retry.delayMs }
            : {}),
        };
      }
      if (node.timeoutMs !== undefined) {
        def.timeoutMs = node.timeoutMs;
      }
      if (node.alwaysOutputData === true) {
        def.alwaysOutputData = true;
      }
      if (node.disabled === true) {
        def.disabled = true;
      }
      return def;
    }),
    connections: raw.connections.map((conn) => {
      const out: IWorkflowDefinition["connections"][number] = {
        from: conn.from.trim(),
        to: conn.to.trim(),
      };
      if (
        conn.fromOutput !== undefined &&
        conn.fromOutput !== 0 &&
        conn.fromOutput !== "main"
      ) {
        out.fromOutput = conn.fromOutput;
      }
      if (
        conn.toInput !== undefined &&
        conn.toInput !== 0 &&
        conn.toInput !== "main"
      ) {
        out.toInput = conn.toInput;
      }
      return out;
    }),
  };

  if (raw.env && raw.env.length > 0) clean.env = [...raw.env];
  if (raw.timeoutMs !== undefined) clean.timeoutMs = raw.timeoutMs;
  if (raw.maxConcurrency !== undefined)
    clean.maxConcurrency = raw.maxConcurrency;
  if (raw.errorWorkflow) clean.errorWorkflow = raw.errorWorkflow;
  if (raw.output) clean.output = raw.output;
  if (raw.log) clean.log = raw.log;
  if (raw.logMaxMB !== undefined) clean.logMaxMB = raw.logMaxMB;
  if (raw.maxBinaryBytes !== undefined)
    clean.maxBinaryBytes = raw.maxBinaryBytes;
  if (raw.maxRunBinaryBytes !== undefined)
    clean.maxRunBinaryBytes = raw.maxRunBinaryBytes;
  if (raw.maxItemsPerPort !== undefined)
    clean.maxItemsPerPort = raw.maxItemsPerPort;

  return clean;
}

/**
 * Serializes a sanitized `IWorkflowDefinition` into readable block-style `notch: 1` YAML.
 */
export function serializeWorkflowYaml(definition: IWorkflowDefinition): string {
  const clean = sanitizeWorkflowDefinition(definition);
  return `${Bun.YAML.stringify(clean, null, 2).trimEnd()}\n`;
}

/**
 * Validates and compiles either a raw YAML string or an `IWorkflowDefinition`.
 */
export function validateWorkflowInput(
  input: { yaml?: string; workflow?: unknown },
  resolveSchema: SchemaResolver,
): {
  ok: boolean;
  compiled?: ICompiledWorkflow;
  definition?: IWorkflowDefinition;
  diagnostics: IApiDiagnostic[];
} {
  try {
    const rawObj =
      typeof input.yaml === "string"
        ? parseYamlText(input.yaml, "workflow.yaml")
        : input.workflow;
    const definition = parseWorkflowDefinition(rawObj, "workflow.yaml");
    const compiled = compileWorkflowDefinition(definition, resolveSchema);
    return { ok: true, compiled, definition, diagnostics: [] };
  } catch (err) {
    return { ok: false, diagnostics: toApiDiagnostics(err) };
  }
}

/**
 * Loads a workflow YAML file from an absolute path and parses it into `IWorkflowDefinition`.
 */
export async function importWorkflowFromPath(
  filePath: string,
  resolveSchema: SchemaResolver,
): Promise<{
  ok: boolean;
  path: string;
  workflow?: IWorkflowDefinition;
  diagnostics: IApiDiagnostic[];
}> {
  if (!isAbsolute(filePath)) {
    return {
      ok: false,
      path: filePath,
      diagnostics: [
        {
          code: "YAML_RELATIVE_PATH",
          message: `Workflow path must be absolute: "${filePath}"`,
          location: filePath,
          hint: "Provide an absolute path starting with '/'.",
        },
      ],
    };
  }

  try {
    const raw = await parseYamlFile(filePath);
    const workflow = parseWorkflowDefinition(raw, filePath);
    try {
      compileWorkflowDefinition(workflow, resolveSchema);
      return { ok: true, path: filePath, workflow, diagnostics: [] };
    } catch (compileErr) {
      // Return the parsed workflow alongside compile diagnostics so the user can fix it visually.
      return {
        ok: true,
        path: filePath,
        workflow,
        diagnostics: toApiDiagnostics(compileErr),
      };
    }
  } catch (err) {
    return { ok: false, path: filePath, diagnostics: toApiDiagnostics(err) };
  }
}

/**
 * Validates and atomically writes a sanitized `notch: 1` workflow YAML file.
 */
export async function saveWorkflowToPath(
  filePath: string,
  workflow: IWorkflowDefinition,
  resolveSchema: SchemaResolver,
): Promise<{
  ok: boolean;
  path: string;
  yaml?: string;
  diagnostics: IApiDiagnostic[];
}> {
  if (!isAbsolute(filePath)) {
    return {
      ok: false,
      path: filePath,
      diagnostics: [
        {
          code: "YAML_RELATIVE_PATH",
          message: `Save path must be absolute: "${filePath}"`,
          location: filePath,
          hint: "Provide an absolute path ending in .yaml.",
        },
      ],
    };
  }

  if (filePath.split(/[\\/]/).includes("..")) {
    return {
      ok: false,
      path: filePath,
      diagnostics: [
        {
          code: "YAML_TRAVERSAL_PATH",
          message: `Path traversal ("..") is not allowed: "${filePath}"`,
          location: filePath,
        },
      ],
    };
  }

  const sanitized = sanitizeWorkflowDefinition(workflow);
  const yaml = serializeWorkflowYaml(sanitized);

  let diagnostics: IApiDiagnostic[] = [];
  try {
    const parsed = parseWorkflowDefinition(sanitized, filePath);
    compileWorkflowDefinition(parsed, resolveSchema);
  } catch (err) {
    diagnostics = toApiDiagnostics(err);
  }

  await atomicWrite(filePath, yaml, { mode: 0o600 });
  return { ok: true, path: filePath, yaml, diagnostics };
}
