/**
 * `pairedItem` lineage propagation and iterative ancestor resolution.
 *
 * @module @notch/workflow/lineage
 */

import type {
  INodeExecutionData,
  IPairedItemData,
  ISourceData,
} from "../types/index.ts";

/** Default maximum hops when walking `pairedItem` history to guard against cycles. */
const maxLineageHops = 500;

/**
 * Stamps incoming items with `pairedItem` pointers referencing their position
 * on the current node's input port before node execution.
 *
 * @param items - Incoming items for a single input port.
 * @param inputIndex - Zero-based input port index.
 * @returns Shallow-copied items with normalized `pairedItem` metadata.
 */
export function addPairedItemLineage(
  items: INodeExecutionData[],
  inputIndex: number,
): INodeExecutionData[] {
  return items.map((item, itemIndex) => ({
    ...item,
    pairedItem:
      inputIndex === 0
        ? { item: itemIndex }
        : { item: itemIndex, input: inputIndex },
  }));
}

/**
 * Auto-assigns missing `pairedItem` pointers on a node's output items when the
 * cardinality unambiguously determines lineage (single input, 1:1 mapping, or N:1 aggregation).
 *
 * @param outputs - Output port arrays returned by a node.
 * @param inputCounts - Item count per input port on the node.
 * @returns Normalized output arrays with `pairedItem` filled where deterministic.
 */
export function assignPairedItems(
  outputs: (INodeExecutionData[] | undefined)[],
  inputCounts: number[],
): INodeExecutionData[][] {
  const totalInputs = inputCounts.reduce((sum, count) => sum + count, 0);
  const firstInputCount = inputCounts[0] ?? 0;

  return outputs.map((portItems) => {
    if (!portItems) {
      return [];
    }

    return portItems.map((item, outIndex) => {
      if (item.pairedItem !== undefined) {
        return item;
      }

      if (totalInputs === 1 && firstInputCount === 1) {
        return { ...item, pairedItem: { item: 0 } };
      }

      if (inputCounts.length === 1 && portItems.length === firstInputCount) {
        return { ...item, pairedItem: { item: outIndex } };
      }

      if (portItems.length === 1 && firstInputCount > 0) {
        return { ...item, pairedItem: { item: 0 } };
      }

      return item;
    });
  });
}

/**
 * Callback used by `resolvePairedItem` to inspect recorded lineage metadata
 * for a previously executed node.
 */
export interface ILineageLookup {
  /** Returns the recorded items and source ports for a given node execution. */
  getNodeData(nodeName: string):
    | {
        items: INodeExecutionData[];
        source: (ISourceData | null)[];
      }
    | undefined;
}

/**
 * Walks backwards through `pairedItem` pointers to find the item in
 * `targetNodeName` that produced `itemIndex` of `currentNodeName`.
 *
 * @param currentNodeName - Starting node name.
 * @param itemIndex - Item index on `currentNodeName`.
 * @param targetNodeName - Upstream ancestor node name to resolve.
 * @param lookup - Lineage lookup provider.
 * @returns Resolved `INodeExecutionData` from `targetNodeName`, or `undefined`.
 */
export function resolvePairedItem(
  currentNodeName: string,
  itemIndex: number,
  targetNodeName: string,
  lookup: ILineageLookup,
): INodeExecutionData | undefined {
  let cursorNode = currentNodeName;
  let cursorIndex = itemIndex;
  const visited = new Set<string>();

  for (let hop = 0; hop < maxLineageHops; hop++) {
    const visitKey = `${cursorNode}:${cursorIndex}`;
    if (visited.has(visitKey)) {
      return undefined;
    }
    visited.add(visitKey);

    const nodeData = lookup.getNodeData(cursorNode);
    if (!nodeData) {
      return undefined;
    }

    const currentItem = nodeData.items[cursorIndex];
    if (!currentItem) {
      return undefined;
    }

    if (cursorNode === targetNodeName) {
      return currentItem;
    }

    const paired: IPairedItemData | undefined = Array.isArray(
      currentItem.pairedItem,
    )
      ? currentItem.pairedItem[0]
      : currentItem.pairedItem;

    if (!paired) {
      return undefined;
    }

    const inputPort = paired.input ?? 0;
    const source = paired.sourceOverwrite ?? nodeData.source[inputPort];
    if (!source) {
      return undefined;
    }

    cursorNode = source.previousNode;
    cursorIndex = paired.item;
  }

  return undefined;
}
