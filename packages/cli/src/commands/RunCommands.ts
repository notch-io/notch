/**
 * Execution, validation, schema, and diagnostics CLI commands (`run`, `validate`, `schema`, `doctor`).
 *
 * @module @notch/cli/commands
 */

import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  buildSecretList,
  redactLogValue,
  redactText,
  WorkflowExecutor,
} from "@notch/core";
import type { Item } from "@notch/node-api";
import {
  compileWorkflowFromFile,
  generateActionJsonSchema,
  generateWorkflowJsonSchema,
  NotchDiagnosticError,
} from "@notch/workflow";
import type { Command } from "commander";
import {
  createLoadedRegistry,
  type ICliContext,
  parsePositiveInt,
} from "./CliContext.ts";
import { readDaemonInfo } from "./DaemonCommands.ts";

interface IRunOptions {
  from?: string;
  node?: string;
  input?: string;
  timeout?: number;
}

/** Registers `run`, `validate`, `schema`, and `doctor` on `program`. */
export function registerRunCommands(program: Command, ctx: ICliContext): void {
  program
    .command("run")
    .description("Execute a workflow once")
    .argument("<abs-workflow.yaml>", "Absolute path to workflow YAML")
    .option("--from <node>", "Start execution from a specific node")
    .option("--node <name>", "Legacy alias for --from")
    .option("--input <abs-file.json>", "Absolute path to initial JSON items")
    .option("--timeout <ms>", "Execution timeout in ms", parsePositiveInt)
    .action(async (workflowPath: string, opts: IRunOptions) => {
      const code = await executeRun(workflowPath, opts, ctx);
      ctx.setExitCode(code);
    });

  program
    .command("validate")
    .description("Validate a workflow YAML without executing node code")
    .argument("<abs-workflow.yaml>", "Absolute path to workflow YAML")
    .option("--json", "Output machine-readable JSON")
    .action(async (workflowPath: string, opts: { json?: boolean }) => {
      const code = await executeValidate(workflowPath, Boolean(opts.json), ctx);
      ctx.setExitCode(code);
    });

  program
    .command("schema")
    .description("Print JSON Schema for workflow or action manifests")
    .argument("<target>", "Schema target: workflow | action")
    .action((target: string) => {
      if (target === "workflow") {
        ctx.io.stdout(JSON.stringify(generateWorkflowJsonSchema(), null, 2));
        return;
      }
      if (target === "action") {
        ctx.io.stdout(JSON.stringify(generateActionJsonSchema(), null, 2));
        return;
      }
      ctx.io.stderr("Usage: notch schema <workflow | action>");
      ctx.setExitCode(2);
    });

  program
    .command("doctor")
    .description("Inspect Notch home, loaded/broken nodes, and daemon health")
    .option("--json", "Output machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const code = await executeDoctor(Boolean(opts.json), ctx);
      ctx.setExitCode(code);
    });
}

async function executeRun(
  workflowPath: string,
  opts: IRunOptions,
  ctx: ICliContext,
): Promise<number> {
  if (!isAbsolute(workflowPath)) {
    ctx.io.stderr(`Workflow path must be absolute: "${workflowPath}"`);
    return 2;
  }

  const targetNode = opts.from ?? opts.node;
  let initialData: Item[][] | undefined;
  if (opts.input !== undefined) {
    if (!isAbsolute(opts.input)) {
      ctx.io.stderr(`--input path must be absolute: "${opts.input}"`);
      return 2;
    }
    const parsedInput = (await Bun.file(opts.input).json()) as unknown;
    const arr = Array.isArray(parsedInput) ? parsedInput : [parsedInput];
    initialData = [
      arr.map((entry) =>
        typeof entry === "object" && entry !== null && "json" in entry
          ? (entry as Item)
          : {
              json:
                typeof entry === "object" &&
                entry !== null &&
                !Array.isArray(entry)
                  ? (entry as Item["json"])
                  : { value: entry as Item["json"][string] },
            },
      ),
    ];
  }

  const registry = await createLoadedRegistry(ctx.store);
  const creds = await ctx.store.loadSecrets();
  const secretList = buildSecretList(process.env, creds);
  let compiled;
  try {
    compiled = await compileWorkflowFromFile(workflowPath, (type) =>
      registry.getSchema(type),
    );
  } catch (err) {
    ctx.io.stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }

  const controller = new AbortController();
  const onSigInt = () => controller.abort();
  process.once("SIGINT", onSigInt);
  const signal =
    opts.timeout !== undefined
      ? AbortSignal.any([controller.signal, AbortSignal.timeout(opts.timeout)])
      : controller.signal;

  try {
    const engine = new WorkflowExecutor(registry);
    const result = await engine.run(compiled, {
      creds,
      homeDir: ctx.store.homeDir,
      abortSignal: signal,
      ...(targetNode !== undefined ? { startNode: targetNode } : {}),
      ...(initialData !== undefined ? { initialData } : {}),
    });

    if (!result.ok) {
      ctx.io.stderr(
        redactText(
          `Workflow "${compiled.name}" failed at node "${result.error?.node ?? "unknown"}": ${result.error?.message ?? "Unknown error"}`,
          secretList,
        ),
      );
      return 1;
    }

    const items = result.outputs.flat();
    ctx.io.stdout(
      `Workflow "${compiled.name}" completed (${result.executedNodes.length} node(s), ${items.length} output item(s)).`,
    );
    for (const item of items) {
      ctx.io.stdout(
        JSON.stringify(redactLogValue(item.json, secretList), null, 2),
      );
    }
    return 0;
  } finally {
    process.off("SIGINT", onSigInt);
  }
}

async function executeValidate(
  workflowPath: string,
  jsonFlag: boolean,
  ctx: ICliContext,
): Promise<number> {
  if (!isAbsolute(workflowPath)) {
    const msg = `Workflow path must be absolute: "${workflowPath}"`;
    if (jsonFlag) {
      ctx.io.stdout(
        JSON.stringify({
          v: 1,
          valid: false,
          errors: [{ code: "WF_RELATIVE_PATH", message: msg }],
        }),
      );
    } else {
      ctx.io.stderr(msg);
    }
    return 2;
  }

  const registry = await createLoadedRegistry(ctx.store);
  try {
    const compiled = await compileWorkflowFromFile(workflowPath, (t) =>
      registry.getSchema(t),
    );
    if (jsonFlag) {
      ctx.io.stdout(
        JSON.stringify({
          v: 1,
          valid: true,
          workflow: compiled.name,
          nodes: compiled.nodes.size,
          startNodes: compiled.startNodes,
        }),
      );
    } else {
      ctx.io.stdout(
        `Valid workflow "${compiled.name}" (${compiled.nodes.size} node(s)).`,
      );
    }
    return 0;
  } catch (err) {
    if (err instanceof NotchDiagnosticError) {
      if (jsonFlag) {
        ctx.io.stdout(
          JSON.stringify({ v: 1, valid: false, errors: err.errors }),
        );
      } else {
        ctx.io.stderr(err.message);
      }
      return 2;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonFlag) {
      ctx.io.stdout(
        JSON.stringify({
          v: 1,
          valid: false,
          errors: [{ code: "WF_VALIDATION_ERROR", message: msg }],
        }),
      );
    } else {
      ctx.io.stderr(msg);
    }
    return 2;
  }
}

async function executeDoctor(
  jsonFlag: boolean,
  ctx: ICliContext,
): Promise<number> {
  const warnings: string[] = [];
  const checks: Record<string, unknown> = { homeDir: ctx.store.homeDir };

  if (process.platform !== "win32") {
    for (const [label, p, expectedMax] of [
      ["homeDir", ctx.store.homeDir, 0o700],
      ["secretsPath", ctx.store.secretsPath, 0o600],
    ] as const) {
      try {
        const st = await stat(p);
        const mode = st.mode & 0o777;
        if ((mode & ~expectedMax) !== 0) {
          warnings.push(
            `${label} (${p}) has permissive mode ${mode.toString(8)}; expected <= ${expectedMax.toString(8)}`,
          );
        }
      } catch {
        // Absent is ok
      }
    }
  }

  const registry = await createLoadedRegistry(ctx.store);
  const broken = [...registry.getBrokenNodes().entries()].map(
    ([name, error]) => ({ name, error }),
  );
  if (broken.length > 0) {
    warnings.push(`${broken.length} broken node(s) isolated`);
  }

  const daemonInfo = await readDaemonInfo(ctx.store);
  let daemonAlive = false;
  if (daemonInfo) {
    const cPort = daemonInfo.controlPort ?? daemonInfo.port!;
    try {
      const res = await fetch(`http://127.0.0.1:${cPort}/_notch/status`, {
        headers: { authorization: `Bearer ${daemonInfo.token}` },
        signal: AbortSignal.timeout(1000),
      });
      daemonAlive = res.ok;
    } catch {
      daemonAlive = false;
    }
  }

  checks.loadedNodes = registry.listSchemas().length;
  checks.brokenNodes = broken;
  checks.daemonRunning = daemonAlive;
  checks.warnings = warnings;

  if (jsonFlag) {
    ctx.io.stdout(
      JSON.stringify({ v: 1, ok: warnings.length === 0, ...checks }, null, 2),
    );
  } else {
    ctx.io.stdout(`Notch home: ${ctx.store.homeDir}`);
    ctx.io.stdout(`Loaded nodes: ${registry.listSchemas().length}`);
    ctx.io.stdout(`Daemon running: ${daemonAlive ? "yes" : "no"}`);
    for (const w of warnings) {
      ctx.io.stdout(`  WARN: ${w}`);
    }
  }
  return 0;
}
