/**
 * Daemon lifecycle, run journal, and log inspection commands (`serve`, `stop`, `runs`, `logs`).
 *
 * @module @notch/cli/commands
 */

import { isAbsolute } from "node:path";
import { queryJournalRuns, resolveNotchPath } from "@notch/core";
import { compileWorkflowFromFile } from "@notch/workflow";
import { type Command, InvalidArgumentError } from "commander";
import { DaemonServer } from "../daemon/index.ts";
import type { RegistryStore } from "../registry/index.ts";
import {
  createLoadedRegistry,
  type ICliContext,
  parsePositiveInt,
} from "./CliContext.ts";

export interface IServeOptions {
  host?: string;
  port?: number;
  concurrency?: number;
  drainTimeout?: number;
}

export function parsePort(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new InvalidArgumentError(
      `Expected port between 0 and 65535, got "${value}"`,
    );
  }
  return parsed;
}

/** Reads `daemon.json` if present and valid. */
export async function readDaemonInfo(
  store: RegistryStore,
): Promise<{ port?: number; controlPort?: number; token: string } | undefined> {
  const file = Bun.file(store.daemonJsonPath);
  if (!(await file.exists())) return undefined;
  try {
    const info = (await file.json()) as {
      port?: number;
      controlPort?: number;
      token?: string;
    };
    if (!info.token || (!info.controlPort && !info.port)) return undefined;
    return { ...info, token: info.token };
  } catch {
    return undefined;
  }
}

/** Requests the running daemon to hot-reload workflows and nodes. */
export async function notifyDaemonReload(
  store: RegistryStore,
): Promise<boolean> {
  try {
    const info = await readDaemonInfo(store);
    if (!info) return false;
    const controlPort = info.controlPort ?? info.port!;
    const res = await fetch(`http://127.0.0.1:${controlPort}/_notch/reload`, {
      method: "POST",
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Registers `serve` (deprecated), `stop` (deprecated), `runs`, and `logs` on `program`. */
export function registerDaemonCommands(
  program: Command,
  ctx: ICliContext,
): void {
  // TODO: Remove deprecated top-level "serve" and "stop" commands in an upcoming update.
  program
    .command("serve")
    .description(
      'Deprecated: use "notch workflow init" (will be removed in upcoming updates)',
    )
    .option("--host <host>", "Webhook bind host")
    .option("--port <n>", "Webhook HTTP port", parsePort)
    .option("--concurrency <n>", "Maximum concurrent runs", parsePositiveInt)
    .option(
      "--drain-timeout <ms>",
      "Graceful drain timeout in ms",
      parsePositiveInt,
    )
    .action(async (opts: IServeOptions) => {
      ctx.io.stderr(
        'Warning: "notch serve" is deprecated; use "notch workflow init" instead. It will be removed in upcoming updates.',
      );
      const code = await executeServe(opts, ctx);
      ctx.setExitCode(code);
    });

  program
    .command("stop")
    .description(
      'Deprecated: use "notch workflow stop" (will be removed in upcoming updates)',
    )
    .action(async () => {
      ctx.io.stderr(
        'Warning: "notch stop" is deprecated; use "notch workflow stop" instead. It will be removed in upcoming updates.',
      );
      const code = await executeStop(ctx);
      ctx.setExitCode(code);
    });

  const runsCmd = program
    .command("runs")
    .description("Inspect recorded workflow runs in the journal")
    .option("--workflow <name>", "Filter by workflow name")
    .option("--status <status>", "Filter by run status")
    .option("--json", "Output machine-readable JSON")
    .action(
      async (opts: { workflow?: string; status?: string; json?: boolean }) => {
        const code = await executeRunsList(opts, ctx);
        ctx.setExitCode(code);
      },
    );

  runsCmd
    .command("show")
    .description("Show detailed events for a single run")
    .argument("<runId>", "Run ID or unique prefix")
    .option("--json", "Output machine-readable JSON")
    .action(async (runId: string, opts: { json?: boolean }) => {
      const code = await executeRunsShow(runId, Boolean(opts.json), ctx);
      ctx.setExitCode(code);
    });

  program
    .command("logs")
    .description("View workflow execution logs")
    .argument("<target>", "Workflow name or absolute log file path")
    .option("--lines <n>", "Number of trailing lines to show", parsePositiveInt)
    .option("--json", "Print raw JSONL lines")
    .action(
      async (target: string, opts: { lines?: number; json?: boolean }) => {
        const code = await executeLogs(target, opts, ctx);
        ctx.setExitCode(code);
      },
    );
}

/** Starts the background webhook and trigger daemon (`notch workflow init`). */
export async function executeServe(
  opts: IServeOptions,
  ctx: ICliContext,
): Promise<number> {
  let resolveServe!: (code: number) => void;
  const serveDone = new Promise<number>((resolve) => {
    resolveServe = resolve;
  });

  const daemon = new DaemonServer({
    store: ctx.store,
    ...(opts.host ? { host: opts.host } : {}),
    ...(opts.port !== undefined ? { port: opts.port } : {}),
    ...(opts.concurrency !== undefined
      ? { concurrency: opts.concurrency }
      : {}),
    ...(opts.drainTimeout !== undefined
      ? { drainTimeoutMs: opts.drainTimeout }
      : {}),
    onStopRequested: () => {
      void daemon.stop().then(() => resolveServe(0));
    },
  });

  const info = await daemon.start();
  ctx.io.stdout(
    `Notch daemon listening on http://${opts.host ?? "127.0.0.1"}:${info.port} (control: 127.0.0.1:${info.controlPort}, ${info.workflowCount} workflow(s) loaded).`,
  );

  let stopping = false;
  const gracefulExit = (code: number) => {
    if (stopping) return;
    stopping = true;
    void daemon.stop().then(() => resolveServe(code));
  };

  const onSig = () => gracefulExit(0);
  const onUnhandledRejection = (reason: unknown) => {
    console.error("[notch] unhandledRejection in daemon:", reason);
  };
  const onUncaughtException = (err: Error) => {
    console.error("[notch] uncaughtException in daemon:", err);
    gracefulExit(1);
  };

  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
    try {
      process.once(sig as NodeJS.Signals, onSig);
    } catch {
      // Signal unsupported on this OS
    }
  }
  process.on("unhandledRejection", onUnhandledRejection);
  process.once("uncaughtException", onUncaughtException);

  try {
    return await serveDone;
  } finally {
    process.off("unhandledRejection", onUnhandledRejection);
    process.off("uncaughtException", onUncaughtException);
  }
}

/** Stops the running Notch daemon (`notch workflow stop`). */
export async function executeStop(ctx: ICliContext): Promise<number> {
  const info = await readDaemonInfo(ctx.store);
  if (!info) {
    ctx.io.stderr("Notch daemon is not running.");
    return 1;
  }
  const controlPort = info.controlPort ?? info.port;
  try {
    const res = await fetch(`http://127.0.0.1:${controlPort}/_notch/stop`, {
      method: "POST",
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) {
      ctx.io.stderr(`Failed to stop daemon (HTTP ${res.status})`);
      return 1;
    }
    ctx.io.stdout("Notch daemon stopping.");
    return 0;
  } catch {
    ctx.io.stderr("Notch daemon is not running.");
    return 1;
  }
}

async function executeRunsShow(
  runId: string,
  jsonFlag: boolean,
  ctx: ICliContext,
): Promise<number> {
  const runs = await queryJournalRuns(ctx.store.journalDir);
  const match = runs.find(
    (r) => r.runId === runId || r.runId.startsWith(runId),
  );
  if (!match) {
    ctx.io.stderr(`Run "${runId}" not found in journal.`);
    return 1;
  }
  if (jsonFlag) {
    ctx.io.stdout(JSON.stringify(match, null, 2));
    return 0;
  }
  ctx.io.stdout(
    `Run ${match.runId} (${match.workflow}) status=${match.status}${match.ms !== undefined ? ` ms=${match.ms}` : ""}`,
  );
  if (match.error) ctx.io.stdout(`  error: ${match.error}`);
  for (const ev of match.events) {
    ctx.io.stdout(
      `  ${ev.ts}  ${ev.event}${ev.reason ? ` (${ev.reason})` : ""}`,
    );
  }
  return 0;
}

async function executeRunsList(
  opts: { workflow?: string; status?: string; json?: boolean },
  ctx: ICliContext,
): Promise<number> {
  const runs = await queryJournalRuns(ctx.store.journalDir, {
    ...(opts.workflow ? { workflow: opts.workflow } : {}),
    ...(opts.status ? { status: opts.status } : {}),
  });

  if (opts.json) {
    ctx.io.stdout(JSON.stringify({ v: 1, runs }, null, 2));
    return 0;
  }
  if (runs.length === 0) {
    ctx.io.stdout("No runs recorded in journal.");
    return 0;
  }
  for (const r of runs) {
    ctx.io.stdout(
      `${r.runId}  ${r.workflow.padEnd(20)}  ${r.status.padEnd(12)}  ${r.startedAt ?? r.acceptedAt ?? ""}`,
    );
  }
  return 0;
}

async function executeLogs(
  target: string,
  opts: { lines?: number; json?: boolean },
  ctx: ICliContext,
): Promise<number> {
  const maxLines = opts.lines ?? 50;
  const rawJson = Boolean(opts.json);

  let logPath: string | undefined;
  if (isAbsolute(target)) {
    logPath = target;
  } else {
    const data = await ctx.store.load();
    const entry = data.workflows[target];
    if (!entry) {
      ctx.io.stderr(`Workflow "${target}" not found in registry`);
      return 1;
    }
    const registry = await createLoadedRegistry(ctx.store);
    const compiled = await compileWorkflowFromFile(entry.path, (type) =>
      registry.getSchema(type),
    );
    logPath = compiled.log
      ? resolveNotchPath(compiled.log, {
          workflowName: compiled.name,
          workflowSourcePath: entry.path,
          homeDir: ctx.store.homeDir,
        })
      : undefined;
  }

  if (!logPath) {
    ctx.io.stderr(`No log file configured for "${target}"`);
    return 1;
  }

  const file = Bun.file(logPath);
  const rotatedFile = Bun.file(`${logPath}.1`);
  if (!(await file.exists()) && !(await rotatedFile.exists())) {
    ctx.io.stdout(`Log file is empty or does not exist yet: ${logPath}`);
    return 0;
  }

  const collected: string[] = [];
  if (await file.exists()) {
    const text = await file.text();
    for (const l of text.trimEnd().split("\n")) {
      if (l) collected.push(l);
    }
  }
  if (collected.length < maxLines && (await rotatedFile.exists())) {
    const rotText = await rotatedFile.text();
    const rotLines = rotText.trimEnd().split("\n").filter(Boolean);
    const needed = maxLines - collected.length;
    collected.unshift(...rotLines.slice(-needed));
  }

  const tail = collected.slice(-maxLines);
  for (const line of tail) {
    if (rawJson) {
      ctx.io.stdout(line);
      continue;
    }
    try {
      const parsed = JSON.parse(line) as {
        ts?: string;
        runId?: string;
        node?: string;
        status?: string;
        ms?: number;
        items?: number;
        error?: unknown;
      };
      if (parsed.ts && parsed.runId && parsed.node) {
        const errPart = parsed.error
          ? ` error=${JSON.stringify(parsed.error)}`
          : "";
        ctx.io.stdout(
          `[${parsed.ts}] [${parsed.runId}] [${parsed.node}] status=${parsed.status ?? "unknown"} ms=${parsed.ms ?? 0} items=${parsed.items ?? 0}${errPart}`,
        );
        continue;
      }
    } catch {
      // Legacy plain-text line
    }
    ctx.io.stdout(line);
  }
  return 0;
}
