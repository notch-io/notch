/**
 * Separate item lineage store, D.4 assignment rules, ancestor resolution, and
 * strict JSON validation / fan-out cloning.
 *
 * @module @notch/core/storage
 */

import type { Item, JsonObject, JsonValue } from "@notch/node-api";

/** Single `(node, itemIndex)` origin pointer. */
export interface ItemOrigin {
  node: string;
  index: number;
}

/**
 * Validates that `value` is strictly plain JSON (no BigInt, functions, symbols,
 * cycles, NaN/Infinity, or class instances like Date/RegExp/Map/Set).
 */
export function assertPlainJsonValue(value: unknown, path = "json"): void {
  const seen = new WeakSet<object>();

  const check = (val: unknown, loc: string): void => {
    if (val === null) return;
    const t = typeof val;
    if (t === "string" || t === "boolean") return;
    if (t === "number") {
      if (!Number.isFinite(val as number)) {
        throw new Error(`Non-finite number at ${loc}`);
      }
      return;
    }
    if (
      t === "bigint" ||
      t === "function" ||
      t === "symbol" ||
      t === "undefined"
    ) {
      throw new Error(`Non-JSON value (${t}) at ${loc}`);
    }
    if (t === "object") {
      const obj = val as object;
      if (seen.has(obj)) {
        throw new Error(`Circular reference at ${loc}`);
      }
      seen.add(obj);

      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i++) {
          check(val[i], `${loc}[${i}]`);
        }
        seen.delete(obj);
        return;
      }

      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        const name =
          (obj as { constructor?: { name?: string } }).constructor?.name ??
          "Object";
        throw new Error(`Class instance (${name}) is not plain JSON at ${loc}`);
      }

      for (const [k, v] of Object.entries(obj)) {
        if (v === undefined) {
          throw new Error(
            `Undefined property "${k}" is not plain JSON at ${loc}`,
          );
        }
        check(v, `${loc}.${k}`);
      }
      seen.delete(obj);
    }
  };

  check(value, path);
}

/** Deep-clones a validated JSON value so fan-out branches cannot share mutable objects. */
export function cloneJsonValue<T extends JsonValue>(val: T): T {
  return structuredClone(val);
}

/** Deep-clones an `Item` for fan-out isolation. */
export function cloneItem(item: Item): Item {
  const cloned: Item = {
    json: cloneJsonValue(item.json) as JsonObject,
  };
  if (item.binary) {
    cloned.binary = { ...item.binary };
  }
  if (item.error) {
    cloned.error = cloneJsonValue(
      item.error as unknown as JsonValue,
    ) as unknown as NonNullable<Item["error"]>;
  }
  return cloned;
}

/**
 * Stores compact `(node, index)` lineage links for every emitted item in a run,
 * independent of item payload retention.
 */
export class LineageStore {
  private readonly origins = new Map<string, ItemOrigin[][]>();
  private readonly identityMap = new WeakMap<object, ItemOrigin[]>();
  private readonly eachMap = new WeakMap<object, ItemOrigin[]>();

  /** Registers an input item's identity so pass-through nodes (filter/sort) preserve lineage. */
  registerInputIdentity(item: Item, origin: ItemOrigin): void {
    this.identityMap.set(item, [origin]);
  }

  /** Tags an item returned from `ctx.each` with its exact source input item origin. */
  tagEachOutput(item: Item, origin: ItemOrigin): void {
    this.eachMap.set(item, [origin]);
  }

  /**
   * Records lineage for all output items of `nodeName` across its output ports,
   * applying the D.4 assignment rules in strict priority order.
   */
  recordNodeOutputs(
    nodeName: string,
    portOutputs: Item[][],
    inputPorts: Record<string, readonly Item[]>,
    inputOrigins: Record<string, ItemOrigin[]>,
  ): void {
    const portNames = Object.keys(inputPorts);
    const totalInputs = portNames.reduce(
      (sum, p) => sum + (inputPorts[p]?.length ?? 0),
      0,
    );
    const allInputOrigins = portNames.flatMap((p) => inputOrigins[p] ?? []);

    const flatOrigins: ItemOrigin[][] = [];

    for (const items of portOutputs) {
      for (let outIdx = 0; outIdx < items.length; outIdx++) {
        const item = items[outIdx]!;
        const resolved = this.resolveItemOrigin(
          item,
          outIdx,
          items.length,
          portNames,
          inputPorts,
          inputOrigins,
          totalInputs,
          allInputOrigins,
        );
        flatOrigins.push(resolved);
      }
    }

    this.origins.set(nodeName, flatOrigins);
  }

  private resolveItemOrigin(
    item: Item,
    outIdx: number,
    portItemCount: number,
    portNames: string[],
    inputPorts: Record<string, readonly Item[]>,
    inputOrigins: Record<string, ItemOrigin[]>,
    totalInputs: number,
    allInputOrigins: ItemOrigin[],
  ): ItemOrigin[] {
    // 1. Node set `from` explicitly
    if (item.from && item.from.length > 0) {
      return item.from.map((ref) => {
        const portItems = inputPorts[ref.input];
        if (!portItems) {
          throw new Error(`Invalid item.from input port "${ref.input}"`);
        }
        if (
          !Number.isInteger(ref.index) ||
          ref.index < 0 ||
          ref.index >= portItems.length
        ) {
          throw new Error(
            `Invalid item.from index ${ref.index} for port "${ref.input}" (length=${portItems.length})`,
          );
        }
        const origin = inputOrigins[ref.input]?.[ref.index];
        if (!origin) {
          throw new Error(
            `Missing lineage origin for input "${ref.input}" index ${ref.index}`,
          );
        }
        return origin;
      });
    }

    // 2. Output object is an input object (WeakMap identity)
    const byIdentity = this.identityMap.get(item);
    if (byIdentity) {
      return byIdentity;
    }

    // 3. Item was returned from ctx.each
    const byEach = this.eachMap.get(item);
    if (byEach) {
      return byEach;
    }

    // 4. Exactly one input item across all ports
    if (totalInputs === 1 && allInputOrigins.length === 1) {
      return [allInputOrigins[0]!];
    }

    // 5. One input port and equal counts
    if (portNames.length === 1) {
      const onlyPort = portNames[0]!;
      const inLen = inputPorts[onlyPort]?.length ?? 0;
      if (inLen === portItemCount && inLen > 0) {
        const origin = inputOrigins[onlyPort]?.[outIdx];
        if (origin) return [origin];
      }
    }

    // 6. One output item -> all input items
    if (portItemCount === 1 && allInputOrigins.length > 0) {
      return [...allInputOrigins];
    }

    // 7. Otherwise: none
    return [];
  }

  /**
   * Resolves the unique ancestor item index in `targetNode` for `(currentNode, inputOrigin)`.
   * Throws with a hint if unresolved or ambiguous—never falls back to item 0.
   */
  resolveAncestorIndex(startOrigins: ItemOrigin[], targetNode: string): number {
    const found = new Set<number>();
    const visited = new Set<string>();
    const queue: ItemOrigin[] = [...startOrigins];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      const key = `${curr.node}:${curr.index}`;
      if (visited.has(key)) continue;
      visited.add(key);

      if (curr.node === targetNode) {
        found.add(curr.index);
        continue;
      }

      const parentOrigins = this.origins.get(curr.node)?.[curr.index];
      if (parentOrigins) {
        for (const p of parentOrigins) {
          queue.push(p);
        }
      }
    }

    if (found.size === 1) {
      return found.values().next().value!;
    }
    if (found.size === 0) {
      throw new Error(
        `Could not resolve paired item from "${targetNode}" (no lineage link). Use $('${targetNode}').first() or $('${targetNode}').all().`,
      );
    }
    throw new Error(
      `Ambiguous paired item from "${targetNode}" (${found.size} matching items). Use $('${targetNode}').first() or $('${targetNode}').all().`,
    );
  }
}
