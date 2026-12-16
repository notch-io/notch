/**
 * Dynamic node registry loading `<node>/action.yaml` + `<node>/code/index.ts`
 * packages with path-containment verification.
 *
 * @module @notch/core/registry
 */

import { readdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { Node as INodeV1 } from "@notch/node-api";
import {
  assertPathContainment,
  type IActionSchema,
  loadAndValidateActionSchema,
} from "@notch/workflow";

/** Registered node entry pairing its schema and implementation. */
export interface IRegisteredNode {
  /** Validated `action.yaml` metadata. */
  schema: IActionSchema;
  /** Executable v1 `Node` implementation. */
  implementation: INodeV1;
}

/**
 * In-memory registry of built-in and community Notch nodes.
 */
export class NodeRegistry {
  private readonly nodes = new Map<string, IRegisteredNode>();

  /**
   * Registers a node schema and implementation directly in memory.
   *
   * @param schema - Validated `IActionSchema`.
   * @param implementation - Node implementation.
   */
  register(schema: IActionSchema, implementation: INodeV1): void {
    this.nodes.set(schema.name, { schema, implementation });
  }

  /**
   * Clears all registered nodes from memory.
   */
  clear(): void {
    this.nodes.clear();
  }

  /**
   * Loads and registers a single self-contained node folder (`action.yaml` + `runs.main`).
   *
   * @param nodeDirPath - Absolute path to the node directory.
   * @returns The registered node entry.
   */
  async loadNodeDirectory(nodeDirPath: string): Promise<IRegisteredNode> {
    if (!isAbsolute(nodeDirPath)) {
      throw new Error(`Node directory path must be absolute: "${nodeDirPath}"`);
    }

    const actionYamlPath = join(nodeDirPath, "action.yaml");
    const schema = await loadAndValidateActionSchema(actionYamlPath);
    const mainPath = await assertPathContainment(nodeDirPath, schema.runs.main);

    const mod = (await import(mainPath)) as {
      default?: INodeV1;
      node?: INodeV1;
    };
    const implementation = mod.default ?? mod.node;
    if (!implementation || typeof implementation !== "object") {
      throw new Error(
        `Node "${schema.name}" entrypoint "${schema.runs.main}" must export a default Node`,
      );
    }

    const entry: IRegisteredNode = { schema, implementation };
    this.nodes.set(schema.name, entry);
    return entry;
  }

  /**
   * Scans a parent directory for node subdirectories and loads each one.
   *
   * @param rootDirPath - Absolute path containing node subdirectories.
   * @returns Number of loaded nodes.
   */
  async loadNodesDirectory(rootDirPath: string): Promise<number> {
    if (!isAbsolute(rootDirPath)) {
      throw new Error(
        `Nodes root directory must be absolute: "${rootDirPath}"`,
      );
    }

    const entries = await readdir(rootDirPath, { withFileTypes: true });
    let loaded = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      await this.loadNodeDirectory(join(rootDirPath, entry.name));
      loaded++;
    }
    return loaded;
  }

  /**
   * Returns a registered node entry by type name.
   *
   * @param nodeType - Node type name.
   * @returns Registered node entry or `undefined`.
   */
  get(nodeType: string): IRegisteredNode | undefined {
    return this.nodes.get(nodeType);
  }

  /**
   * Returns a registered node's `IActionSchema` by type name.
   *
   * @param nodeType - Node type name.
   * @returns `IActionSchema` or `undefined`.
   */
  getSchema(nodeType: string): IActionSchema | undefined {
    return this.nodes.get(nodeType)?.schema;
  }

  /**
   * Lists all registered node schemas.
   *
   * @returns Array of `IActionSchema`.
   */
  listSchemas(): IActionSchema[] {
    return [...this.nodes.values()].map((entry) => entry.schema);
  }
}
