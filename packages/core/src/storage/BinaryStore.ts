/**
 * Per-run in-memory binary store with byte limits and release-schedule eviction.
 *
 * @module @notch/core/storage
 */

import type { BinaryRef } from "@notch/node-api";

interface StoredBinary {
  bytes: Uint8Array;
  ownerNode: string;
}

/**
 * In-memory per-run store for opaque `BinaryRef` handles.
 */
export class BinaryStore {
  private readonly entries = new Map<string, StoredBinary>();
  private readonly idsByNode = new Map<string, Set<string>>();
  private totalBytes = 0;

  constructor(
    private readonly maxBinaryBytes: number = 10 * 1024 * 1024,
    private readonly maxRunBinaryBytes: number = 256 * 1024 * 1024,
  ) {}

  /**
   * Stores `bytes` and returns an opaque `BinaryRef` handle.
   */
  create(
    ownerNode: string,
    bytes: Uint8Array,
    mimeType: string,
    fileName?: string,
  ): BinaryRef {
    if (bytes.byteLength > this.maxBinaryBytes) {
      throw new Error(
        `Binary payload (${bytes.byteLength} bytes) exceeds maxBinaryBytes (${this.maxBinaryBytes})`,
      );
    }
    if (this.totalBytes + bytes.byteLength > this.maxRunBinaryBytes) {
      throw new Error(
        `Run binary store (${this.totalBytes + bytes.byteLength} bytes) exceeds maxRunBinaryBytes (${this.maxRunBinaryBytes})`,
      );
    }

    const id = crypto.randomUUID();
    const copy = new Uint8Array(bytes);
    this.entries.set(id, { bytes: copy, ownerNode });
    this.totalBytes += copy.byteLength;

    let nodeIds = this.idsByNode.get(ownerNode);
    if (!nodeIds) {
      nodeIds = new Set();
      this.idsByNode.set(ownerNode, nodeIds);
    }
    nodeIds.add(id);

    return {
      id,
      size: copy.byteLength,
      mimeType,
      ...(fileName !== undefined ? { fileName } : {}),
    };
  }

  /**
   * Reads the raw bytes for `ref`, throwing if evicted or unknown.
   */
  read(ref: BinaryRef): Uint8Array {
    const entry = this.entries.get(ref.id);
    if (!entry) {
      throw new Error(
        `BinaryRef "${ref.id}" is unavailable or already released`,
      );
    }
    return new Uint8Array(entry.bytes);
  }

  /**
   * Releases all binary entries owned by `nodeName` according to the compile-time `release` schedule.
   */
  releaseNode(nodeName: string): void {
    const nodeIds = this.idsByNode.get(nodeName);
    if (!nodeIds) return;
    for (const id of nodeIds) {
      const entry = this.entries.get(id);
      if (entry) {
        this.totalBytes -= entry.bytes.byteLength;
        this.entries.delete(id);
      }
    }
    this.idsByNode.delete(nodeName);
  }

  /** Returns current total bytes held in the run store. */
  getTotalBytes(): number {
    return this.totalBytes;
  }
}
