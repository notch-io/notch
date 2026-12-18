/**
 * Shared CLI execution context, I/O interface, and registry helpers.
 *
 * @module @notch/cli/commands
 */

import { readdir, stat } from "node:fs/promises";
import { NodeRegistry } from "@notch/core";
import { InvalidArgumentError } from "commander";
import type { RegistryStore } from "../registry/index.ts";

/** Writer interface injected for testable CLI output. */
export interface ICliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

/** Shared context passed to command registration modules. */
export interface ICliContext {
  io: ICliIo;
  store: RegistryStore;
  setExitCode: (code: number) => void;
}

/** Returns `true` when `dirPath` exists and is a directory. */
export async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

/** Loads official and custom node schemas into a fresh `NodeRegistry`. */
export async function createLoadedRegistry(
  store: RegistryStore,
): Promise<NodeRegistry> {
  const registry = new NodeRegistry();
  const lock = await store.loadNodesLock();
  for (const [dir, entries] of [
    [store.nodesDir, lock.official],
    [store.customNodesDir, lock.custom],
  ] as const) {
    if (await isDirectory(dir)) {
      await registry.loadSchemasDirectory(dir, entries);
    }
  }
  return registry;
}

/** Lists non-hidden node directory names under `dirPath` (excluding `node_modules`). */
export async function listNodeDirNames(dirPath: string): Promise<Set<string>> {
  const names = new Set<string>();
  if (!(await isDirectory(dirPath))) {
    return names;
  }
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      entry.name !== "node_modules"
    ) {
      names.add(entry.name);
    }
  }
  return names;
}

/** Commander option parser requiring a positive integer. */
export function parsePositiveInt(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(
      `Expected a positive integer, got "${value}"`,
    );
  }
  return parsed;
}
