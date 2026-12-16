/**
 * `@notch/nodes-base` — Fundamental built-in primitive nodes for Notch.
 *
 * @module @notch/nodes-base
 */

import { dirname, join } from "node:path";
import type { NodeRegistry } from "@notch/core";

export * from "./nodes/index.ts";

/** Absolute path to the built-in nodes directory. */
export const baseNodesDir = join(dirname(import.meta.path), "nodes");

/**
 * Loads all built-in `@notch/nodes-base` nodes into a `NodeRegistry`.
 *
 * @param registry - Target node registry.
 * @returns Number of loaded base nodes.
 */
export async function loadBaseNodes(registry: NodeRegistry): Promise<number> {
  return registry.loadNodesDirectory(baseNodesDir);
}
