/**
 * Engine-owned persistent state store scoped to `(workflow, node)`.
 *
 * @module @notch/core/storage
 */

import { homedir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@notch/node-api";
import { atomicWrite, withLock } from "../platform/index.ts";
import { assertPlainJsonValue } from "./LineageStore.ts";

const maxStateFileBytes = 1024 * 1024;

function sanitizeSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/**
 * Buffered per-run (or immediate for triggers) state store backed by atomic JSON files.
 */
export class StateStore {
  private readonly stateDir: string;
  private readonly cache = new Map<string, Record<string, JsonValue>>();
  private readonly dirtyNodes = new Set<string>();

  constructor(
    private readonly workflowName: string,
    homeDir?: string,
    private readonly immediate = false,
  ) {
    const root = homeDir ?? process.env.NOTCH_HOME ?? join(homedir(), ".notch");
    this.stateDir = join(root, "state", sanitizeSegment(workflowName));
  }

  private filePathFor(nodeName: string): string {
    return join(this.stateDir, `${sanitizeSegment(nodeName)}.json`);
  }

  private async loadNodeMap(
    nodeName: string,
  ): Promise<Record<string, JsonValue>> {
    const existing = this.cache.get(nodeName);
    if (existing) {
      return existing;
    }
    const file = Bun.file(this.filePathFor(nodeName));
    let loaded: Record<string, JsonValue> = {};
    if (await file.exists()) {
      const parsed = (await file.json()) as unknown;
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        loaded = parsed as Record<string, JsonValue>;
      }
    }
    this.cache.set(nodeName, loaded);
    return loaded;
  }

  /** Gets a state value for `(workflowName, nodeName, key)`. */
  async get(nodeName: string, key: string): Promise<JsonValue | undefined> {
    const map = await this.loadNodeMap(nodeName);
    return Object.hasOwn(map, key) ? map[key] : undefined;
  }

  /** Sets a state value (validated as JSON <= 1 MB). Buffers unless `immediate === true`. */
  async set(nodeName: string, key: string, value: JsonValue): Promise<void> {
    assertPlainJsonValue(value, `state.${nodeName}.${key}`);
    const map = await this.loadNodeMap(nodeName);
    const updated = { ...map, [key]: value };
    const serialized = JSON.stringify(updated);
    if (Buffer.byteLength(serialized, "utf8") > maxStateFileBytes) {
      throw new Error(
        `State for "${this.workflowName}/${nodeName}" exceeds 1 MB limit`,
      );
    }
    this.cache.set(nodeName, updated);
    this.dirtyNodes.add(nodeName);

    if (this.immediate) {
      await this.commitNode(nodeName, serialized);
    }
  }

  /** Atomically commits all buffered state changes on run success. */
  async commit(): Promise<void> {
    for (const nodeName of this.dirtyNodes) {
      const map = this.cache.get(nodeName) ?? {};
      const serialized = JSON.stringify(map);
      await this.commitNode(nodeName, serialized);
    }
    this.dirtyNodes.clear();
  }

  private async commitNode(
    nodeName: string,
    serialized: string,
  ): Promise<void> {
    const target = this.filePathFor(nodeName);
    await withLock(`${target}.lock`, async () => {
      await atomicWrite(target, serialized, { mode: 0o600 });
    });
  }
}
