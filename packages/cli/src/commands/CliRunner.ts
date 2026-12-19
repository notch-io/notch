/**
 * Commander-based CLI entrypoint for `notch`.
 *
 * @module @notch/cli/commands
 */

import { Command, CommanderError } from "commander";
import cliPkg from "../../package.json";
import { RegistryStore } from "../registry/index.ts";
import type { ICliContext, ICliIo } from "./CliContext.ts";
import { registerDaemonCommands } from "./DaemonCommands.ts";
import { registerNodesCommands } from "./NodesCommands.ts";
import { registerPlatformCommands } from "./PlatformCommands.ts";
import { registerRunCommands } from "./RunCommands.ts";
import { registerWorkflowCommands } from "./WorkflowCommands.ts";

export type { ICliIo } from "./CliContext.ts";

const defaultIo: ICliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

function createProgram(ctx: ICliContext): Command {
  const program = new Command();
  program
    .name("notch")
    .description("Notch — Headless Bun Workflow Engine")
    .version(`notch ${cliPkg.version}`, "-v, --version")
    .exitOverride()
    .configureOutput({
      writeOut: (str) => ctx.io.stdout(str.trimEnd()),
      writeErr: (str) => ctx.io.stderr(str.trimEnd()),
    });

  program
    .command("version")
    .description("Print CLI version")
    .action(() => {
      ctx.io.stdout(`notch ${cliPkg.version}`);
    });

  registerRunCommands(program, ctx);
  registerDaemonCommands(program, ctx);
  registerWorkflowCommands(program, ctx);
  registerNodesCommands(program, ctx);
  registerPlatformCommands(program, ctx);

  return program;
}

/**
 * Executes a `notch` CLI command and returns an exit code (`0`, `1`, `2`, or `3`).
 *
 * @param args - CLI arguments excluding binary and script path.
 * @param io - Optional stdout/stderr writers.
 * @param store - Optional `RegistryStore` override.
 * @returns Process exit code.
 */
export async function runCli(
  args: readonly string[],
  io: ICliIo = defaultIo,
  store: RegistryStore = new RegistryStore(),
): Promise<number> {
  let exitCode = 0;
  const ctx: ICliContext = {
    io,
    store,
    setExitCode: (code) => {
      exitCode = code;
    },
  };

  const program = createProgram(ctx);

  if (args.length === 0) {
    program.outputHelp();
    return 0;
  }

  try {
    await program.parseAsync([...args], { from: "user" });
    return exitCode;
  } catch (err) {
    if (err instanceof CommanderError) {
      return err.exitCode;
    }
    io.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}
