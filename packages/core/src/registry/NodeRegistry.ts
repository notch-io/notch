/**
 * Dynamic node registry supporting schema-only loading (`notch validate`),
 * lazy `import()` on execution, content-hashed `nodes.lock.json` resolution,
 * and per-node error isolation (`T-402`).
 *
 * @module @notch/core/registry
 */

import { readdir, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Node as INodeV1 } from "@notch/node-api";
import {
  assertPathContainment,
  type IActionSchema,
  loadAndValidateActionSchema,
} from "@notch/workflow";

/** Registered node entry pairing its schema and lazily-loaded implementation. */
export interface IRegisteredNode {
  /** Validated `action.yaml` metadata. */
  schema: IActionSchema;
  /** Executable v1 `Node` implementation (undefined until lazily imported). */
  implementation?: INodeV1;
  /** Canonical absolute path to `runs.main` for lazy `import()`. */
  mainPath?: string;
  /** Source directory of the node. */
  sourceDir?: string;
}

/** Lockfile tracking active content-hashed node versions. */
export interface INodesLockData {
  v: 1;
  official: Record<string, { hash: string; version: string }>;
  custom: Record<string, { hash: string; version: string; replace?: boolean }>;
}

/**
 * In-memory registry of built-in and community Notch nodes.
 */
export class NodeRegistry {
  private readonly nodes = new Map<string, IRegisteredNode>();
  private readonly broken = new Map<string, string>();

  /**
   * Registers a node schema and implementation directly in memory.
   */
  register(schema: IActionSchema, implementation: INodeV1): void {
    this.nodes.set(schema.name, { schema, implementation });
  }

  /**
   * Clears all registered nodes and broken-node diagnostics from memory.
   */
  clear(): void {
    this.nodes.clear();
    this.broken.clear();
  }

  /**
   * Returns a map of node directories/names that failed to load and were isolated.
   */
  getBrokenNodes(): ReadonlyMap<string, string> {
    return this.broken;
  }

  /**
   * Validates `action.yaml` and path containment for `runs.main` WITHOUT
   * importing or executing any node JavaScript/TypeScript code.
   */
  async loadSchemaDirectory(nodeDirPath: string): Promise<IRegisteredNode> {
    if (!isAbsolute(nodeDirPath)) {
      throw new Error(`Node directory path must be absolute: "${nodeDirPath}"`);
    }
    const actionYamlPath = join(nodeDirPath, "action.yaml");
    const schema = await loadAndValidateActionSchema(actionYamlPath);
    const mainPath = await assertPathContainment(nodeDirPath, schema.runs.main);

    const entry: IRegisteredNode = {
      schema,
      mainPath,
      sourceDir: nodeDirPath,
    };
    this.nodes.set(schema.name, entry);
    return entry;
  }

  /**
   * Loads a single node folder (`action.yaml` + eager `import(runs.main)`).
   */
  async loadNodeDirectory(nodeDirPath: string): Promise<IRegisteredNode> {
    const entry = await this.loadSchemaDirectory(nodeDirPath);
    await this.ensureImported(entry);
    return entry;
  }

  /**
   * Scans `rootDirPath` for node subdirectories and loads schemas lazily,
   * isolating any broken node so the remaining nodes still load.
   */
  async loadSchemasDirectory(
    rootDirPath: string,
    lockEntries?: Record<string, { hash: string }>,
  ): Promise<number> {
    if (!isAbsolute(rootDirPath)) {
      throw new Error(
        `Nodes root directory must be absolute: "${rootDirPath}"`,
      );
    }

    const entries = await readdir(rootDirPath, { withFileTypes: true });
    let loaded = 0;
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        entry.name.startsWith(".") ||
        entry.name === "node_modules"
      ) {
        continue;
      }
      const baseNodeDir = join(rootDirPath, entry.name);
      const lockedHash = lockEntries?.[entry.name]?.hash;
      const candidateDir = lockedHash
        ? join(baseNodeDir, lockedHash)
        : baseNodeDir;

      // Support content-hashed subdirectory if action.yaml is not at baseNodeDir
      let targetDir = candidateDir;
      if (!(await Bun.file(join(targetDir, "action.yaml")).exists())) {
        const subEntries = await readdir(baseNodeDir, {
          withFileTypes: true,
        }).catch(() => []);
        const hashDir = subEntries.find(
          (s) => s.isDirectory() && !s.name.startsWith("."),
        );
        if (hashDir) {
          targetDir = join(baseNodeDir, hashDir.name);
        }
      }

      try {
        await this.loadSchemaDirectory(targetDir);
        loaded++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.broken.set(entry.name, msg);
        console.error(`[notch] disabled broken node "${entry.name}": ${msg}`);
      }
    }
    return loaded;
  }

  /**
   * Scans `rootDirPath` and eagerly imports all valid node implementations.
   */
  async loadNodesDirectory(
    rootDirPath: string,
    lockEntries?: Record<string, { hash: string }>,
  ): Promise<number> {
    const count = await this.loadSchemasDirectory(rootDirPath, lockEntries);
    for (const entry of this.nodes.values()) {
      if (!entry.implementation && entry.mainPath) {
        try {
          await this.ensureImported(entry);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.broken.set(entry.schema.name, msg);
          this.nodes.delete(entry.schema.name);
          console.error(
            `[notch] disabled broken node "${entry.schema.name}": ${msg}`,
          );
        }
      }
    }
    return count;
  }

  /**
   * Returns a registered node entry by type name (without triggering lazy import).
   */
  get(nodeType: string): IRegisteredNode | undefined {
    return this.nodes.get(nodeType);
  }

  /**
   * Resolves a registered node entry by type name, lazily importing `runs.main` if needed.
   */
  async resolve(nodeType: string): Promise<IRegisteredNode | undefined> {
    const entry = this.nodes.get(nodeType);
    if (!entry) return undefined;
    if (!entry.implementation && entry.mainPath) {
      await this.ensureImported(entry);
    }
    return entry;
  }

  /**
   * Returns a registered node's `IActionSchema` by type name.
   */
  getSchema(nodeType: string): IActionSchema | undefined {
    return this.nodes.get(nodeType)?.schema;
  }

  /**
   * Lists all registered node schemas.
   */
  listSchemas(): IActionSchema[] {
    return [...this.nodes.values()].map((entry) => entry.schema);
  }

  private async ensureImported(entry: IRegisteredNode): Promise<void> {
    if (entry.implementation || !entry.mainPath) return;
    const mod = (await import(entry.mainPath)) as {
      default?: INodeV1;
      node?: INodeV1;
    };
    const implementation = mod.default ?? mod.node;
    if (!implementation || typeof implementation !== "object") {
      throw new Error(
        `Node "${entry.schema.name}" entrypoint "${entry.schema.runs.main}" must export a default Node`,
      );
    }
    entry.implementation = implementation;
  }
}

/**
 * Garbage-collects unused content-hash subdirectories in `nodesDir` not referenced by `lock`.
 */
export async function gcUnusedNodeHashes(
  nodesDir: string,
  activeHashes: Record<string, { hash: string }>,
): Promise<number> {
  let removed = 0;
  let nodeDirs;
  try {
    nodeDirs = await readdir(nodesDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  for (const nodeDir of nodeDirs) {
    if (
      !nodeDir.isDirectory() ||
      nodeDir.name.startsWith(".") ||
      nodeDir.name === "node_modules"
    ) {
      continue;
    }
    const activeHash = activeHashes[nodeDir.name]?.hash;
    if (!activeHash) continue;
    const fullNodeDir = join(nodesDir, nodeDir.name);
    const subDirs = await readdir(fullNodeDir, { withFileTypes: true }).catch(
      () => [],
    );
    for (const sub of subDirs) {
      if (!sub.isDirectory() || sub.name.startsWith(".")) continue;
      // Only remove 64-char hex content-hash directories that are no longer active
      if (/^[a-f0-9]{16,64}$/.test(sub.name) && sub.name !== activeHash) {
        await rm(join(fullNodeDir, sub.name), { recursive: true, force: true });
        removed++;
      }
    }
  }
  return removed;
}
