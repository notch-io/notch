/**
 * `sort` action node — sorts items by field or shuffles randomly.
 *
 * @module @notch/nodes-base/sort
 */

import type {
  INodeExecutionData,
  INodeType,
  JsonObject,
} from "@notch/workflow";

const sortNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const type = this.getNodeParameter<string>("type", 0, "field");
    const fieldName = this.getNodeParameter<string>("fieldName", 0, "");
    const order = this.getNodeParameter<string>("order", 0, "ascending");

    const indexed = items.map((item, idx) => ({
      ...item,
      pairedItem: { item: idx },
    }));

    if (type === "random") {
      for (let i = indexed.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indexed[i]!;
        indexed[i] = indexed[j]!;
        indexed[j] = tmp;
      }
      return [indexed];
    }

    if (!fieldName) {
      throw new Error('sort: "fieldName" is required when type is "field"');
    }

    const dir = order === "descending" ? -1 : 1;
    indexed.sort((a: INodeExecutionData, b: INodeExecutionData) => {
      const av = getByDotPath(a.json, fieldName);
      const bv = getByDotPath(b.json, fieldName);
      return compareValues(av, bv) * dir;
    });

    return [indexed];
  },
};

function getByDotPath(obj: JsonObject, path: string): unknown {
  let cursor: unknown = obj;
  for (const part of path.split(".")) {
    if (
      typeof cursor !== "object" ||
      cursor === null ||
      Array.isArray(cursor)
    ) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === undefined || a === null) return -1;
  if (b === undefined || b === null) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).toLowerCase().localeCompare(String(b).toLowerCase());
}

export default sortNode;
