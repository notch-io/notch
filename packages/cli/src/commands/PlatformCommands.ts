/**
 * `notch platform` command launching the standalone plain-HTTP visual editor
 * on its own port (default `127.0.0.1:5680`), stopped cleanly with `Ctrl+C`.
 *
 * @module @notch/cli/commands
 */

import { resolve } from "node:path";
import { startPlatformServer } from "@notch/platform";
import type { Command } from "commander";
import type { ICliContext } from "./CliContext.ts";
import { parsePort } from "./DaemonCommands.ts";

interface IPlatformCommandOptions {
  host?: string;
  port?: number;
  file?: string;
}

/** Registers the `platform` command on `program`. */
export function registerPlatformCommands(
  program: Command,
  ctx: ICliContext,
): void {
  program
    .command("platform")
    .description(
      "Launch the visual YAML workflow editor (plain HTTP, separate from the daemon)",
    )
    .option("--host <host>", "Bind host (default 127.0.0.1)")
    .option("--port <n>", "HTTP port (default 5680)", parsePort)
    .option("--file <path>", "Optional workflow YAML file to open on startup")
    .action(async (opts: IPlatformCommandOptions) => {
      const code = await executePlatform(opts, ctx);
      ctx.setExitCode(code);
    });
}

/** Starts the Notch Platform server and blocks until `SIGINT` / `SIGTERM`. */
export async function executePlatform(
  opts: IPlatformCommandOptions,
  ctx: ICliContext,
): Promise<number> {
  const server = await startPlatformServer({
    host: opts.host ?? "127.0.0.1",
    port: opts.port ?? 5680,
    ...(opts.file ? { initialFile: resolve(opts.file) } : {}),
    runtime: {
      homeDir: ctx.store.homeDir,
      nodesDir: ctx.store.nodesDir,
      customNodesDir: ctx.store.customNodesDir,
      secretsPath: ctx.store.secretsPath,
      journalDir: ctx.store.journalDir,
      loadNodesLock: () => ctx.store.loadNodesLock(),
      loadSecrets: () => ctx.store.loadSecrets(),
    },
  });

  ctx.io.stdout(`Notch platform running at ${server.url} (Ctrl+C to stop).`);

  await new Promise<void>((resolveStop) => {
    let stopping = false;
    const onSig = () => {
      if (stopping) return;
      stopping = true;
      void server.stop().then(() => resolveStop());
    };
    for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
      try {
        process.once(sig as NodeJS.Signals, onSig);
      } catch {
        // Signal unsupported on this OS
      }
    }
  });

  return 0;
}
