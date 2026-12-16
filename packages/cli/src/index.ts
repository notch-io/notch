/**
 * `@notch/cli` — Headless CLI and loopback daemon entrypoint for Notch.
 *
 * @module @notch/cli
 */

import { runCli } from "./commands/index.ts";

export * from "./commands/index.ts";
export * from "./daemon/index.ts";
export * from "./registry/index.ts";

if (import.meta.main) {
  const code = await runCli(Bun.argv.slice(2));
  process.exit(code);
}
