/**
 * `@notch/nodes-base` — Fundamental built-in primitive nodes for Notch.
 *
 * @module @notch/nodes-base
 */

import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { NodeRegistry } from "@notch/core";
import { validateActionSchema } from "@notch/workflow";
import { bundledBaseNodes } from "./nodes/index.ts";

export * from "./nodes/index.ts";

/** Absolute path to the built-in nodes directory. */
export const baseNodesDir = join(dirname(import.meta.path), "nodes");

/**
 * Loads all built-in `@notch/nodes-base` nodes into a `NodeRegistry`.
 * Uses disk discovery in source/dev mode and falls back to Bun-compiled
 * `.yaml` imports inside `bun build --compile` standalone binaries.
 *
 * @param registry - Target node registry.
 * @returns Number of loaded base nodes.
 */
export async function loadBaseNodes(registry: NodeRegistry): Promise<number> {
  try {
    const info = await stat(baseNodesDir);
    if (info.isDirectory()) {
      return await registry.loadNodesDirectory(baseNodesDir);
    }
  } catch {
    // Running inside a standalone compiled binary where disk nodes dir is absent
  }

  for (const entry of bundledBaseNodes) {
    const schema = validateActionSchema(
      entry.schema,
      `${entry.name}/action.yaml`,
    );
    registry.register(schema, entry.node);
  }
  return bundledBaseNodes.length;
}
