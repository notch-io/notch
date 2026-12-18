/**
 * Workflow registry and daemon status CLI commands (`workflow status|info|add|remove`).
 *
 * @module @notch/cli/commands
 */

import { isAbsolute } from "node:path";
import { compileWorkflowFromFile } from "@notch/workflow";
import type { Command } from "commander";
import {
  createLoadedRegistry,
  type ICliContext,
  parsePositiveInt,
} from "./CliContext.ts";
import {
  executeServe,
  executeStop,
  type IServeOptions,
  notifyDaemonReload,
  parsePort,
  readDaemonInfo,
} from "./DaemonCommands.ts";

interface IDaemonWorkflowSummary {
  name: string;
  status?: "active" | "failed";
  error?: string;
  nodeCount: number;
  triggers: string[];
  webhooks: string[];
  log?: string;
}

interface IDaemonStatusPayload {
  ok: boolean;
  workflows: IDaemonWorkflowSummary[];
  webhooks: string[];
  queue: { active: number; queued: number; draining: boolean };
}

/** Registers `workflow` and its subcommands on `program`. */
export function registerWorkflowCommands(
  program: Command,
  ctx: ICliContext,
): void {
  const wfCmd = program
    .command("workflow")
    .description("Manage and inspect registered workflows")
    .action(async () => {
      const code = await executeWorkflowStatus(undefined, ctx);
      ctx.setExitCode(code);
    });

  wfCmd
    .command("init")
    .description("Run background webhook and trigger daemon")
    .option("--host <host>", "Webhook bind host")
    .option("--port <n>", "Webhook HTTP port", parsePort)
    .option("--concurrency <n>", "Maximum concurrent runs", parsePositiveInt)
    .option(
      "--drain-timeout <ms>",
      "Graceful drain timeout in ms",
      parsePositiveInt,
    )
    .action(async (opts: IServeOptions) => {
      const code = await executeServe(opts, ctx);
      ctx.setExitCode(code);
    });

  wfCmd
    .command("stop")
    .description("Stop the running Notch daemon")
    .action(async () => {
      const code = await executeStop(ctx);
      ctx.setExitCode(code);
    });

  wfCmd
    .command("status")
    .description("Show daemon status and loaded workflows")
    .action(async () => {
      const code = await executeWorkflowStatus(undefined, ctx);
      ctx.setExitCode(code);
    });

  wfCmd
    .command("info")
    .description("Show detailed daemon info for a workflow")
    .argument("<workflow-name>", "Workflow name")
    .action(async (name: string) => {
      const code = await executeWorkflowStatus(name, ctx);
      ctx.setExitCode(code);
    });

  wfCmd
    .command("add")
    .description("Register a workflow YAML and reload the daemon")
    .argument("<abs-workflow.yaml>", "Absolute path to workflow YAML")
    .action(async (workflowPath: string) => {
      const code = await executeWorkflowAdd(workflowPath, ctx);
      ctx.setExitCode(code);
    });

  wfCmd
    .command("remove")
    .description("Unregister a workflow and reload the daemon")
    .argument("<target>", "Workflow name or absolute path")
    .action(async (target: string) => {
      const code = await executeWorkflowRemove(target, ctx);
      ctx.setExitCode(code);
    });
}

async function executeWorkflowAdd(
  workflowPath: string,
  ctx: ICliContext,
): Promise<number> {
  if (!isAbsolute(workflowPath)) {
    ctx.io.stderr(`Workflow path must be absolute: "${workflowPath}"`);
    return 1;
  }

  const registry = await createLoadedRegistry(ctx.store);
  const compiled = await compileWorkflowFromFile(workflowPath, (type) =>
    registry.getSchema(type),
  );

  await ctx.store.addWorkflow(compiled.name, workflowPath);
  const reloaded = await notifyDaemonReload(ctx.store);

  ctx.io.stdout(
    `Added workflow "${compiled.name}" (${workflowPath})${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function executeWorkflowRemove(
  target: string,
  ctx: ICliContext,
): Promise<number> {
  const removed = await ctx.store.removeWorkflow(target);
  if (!removed) {
    ctx.io.stderr(`Workflow not found in registry: "${target}"`);
    return 1;
  }

  const reloaded = await notifyDaemonReload(ctx.store);
  ctx.io.stdout(
    `Removed workflow "${removed.name}"${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function executeWorkflowStatus(
  targetName: string | undefined,
  ctx: ICliContext,
): Promise<number> {
  const info = await readDaemonInfo(ctx.store);
  if (!info) {
    ctx.io.stderr(
      "Notch daemon is not running. Start it with: notch workflow init",
    );
    return 3;
  }
  const controlPort = info.controlPort ?? info.port!;

  let payload: IDaemonStatusPayload;
  try {
    const res = await fetch(`http://127.0.0.1:${controlPort}/_notch/status`, {
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      ctx.io.stderr(`Daemon status request failed (HTTP ${res.status})`);
      return 3;
    }
    payload = (await res.json()) as IDaemonStatusPayload;
  } catch {
    ctx.io.stderr(
      "Notch daemon is not running. Start it with: notch workflow init",
    );
    return 3;
  }

  if (targetName !== undefined) {
    const wf = payload.workflows.find((w) => w.name === targetName);
    if (!wf) {
      ctx.io.stderr(`Workflow "${targetName}" is not loaded on the daemon`);
      return 1;
    }
    const statusSuffix = wf.status === "failed" ? " [FAILED]" : "";
    ctx.io.stdout(`${wf.name} (${wf.nodeCount} node(s))${statusSuffix}`);
    if (wf.error) {
      ctx.io.stdout(`  error: ${wf.error}`);
    }
    if (wf.triggers.length > 0) {
      ctx.io.stdout(`  triggers: ${wf.triggers.join(", ")}`);
    }
    if (wf.webhooks.length > 0) {
      ctx.io.stdout(`  webhooks: ${wf.webhooks.join(", ")}`);
    }
    if (wf.log) {
      ctx.io.stdout(`  log: ${wf.log}`);
    }
    return 0;
  }

  ctx.io.stdout(
    `Daemon: http://127.0.0.1:${info.port ?? controlPort} (active runs: ${payload.queue.active}, queued: ${payload.queue.queued})`,
  );
  if (payload.workflows.length === 0) {
    ctx.io.stdout("No workflows loaded on daemon.");
    return 0;
  }

  for (const wf of payload.workflows) {
    const endpoints = [
      ...wf.triggers,
      ...wf.webhooks.map((w) => `webhook ${w}`),
    ].join(", ");
    const statusTag = wf.status === "failed" ? " [FAILED]" : "";
    ctx.io.stdout(
      `  ${wf.name.padEnd(22)} ${wf.nodeCount} node(s)${statusTag}${endpoints ? ` [${endpoints}]` : ""}`,
    );
  }
  return 0;
}
