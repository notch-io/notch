/**
 * `removeDuplicates` node — deduplicates items within the current input or across
 * executions using a bounded JSON state file.
 *
 * @module @notch/nodes-base/removeDuplicates
 */

import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import type {
  INodeExecutionData,
  INodeType,
  JsonObject,
} from "@notch/workflow";

const removeDuplicatesNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const operation = this.getNodeParameter<string>(
      "operation",
      0,
      "currentInput",
    );
    const compareField = this.getNodeParameter<string>("compareField", 0, "");
    const stateFile = this.getNodeParameter<string>("stateFile", 0, "");
    const historySize = Math.max(
      1,
      this.getNodeParameter<number>("historySize", 0, 10000),
    );

    if (operation === "clearHistory") {
      if (stateFile) {
        if (!isAbsolute(stateFile)) {
          throw new Error(`stateFile must be absolute: "${stateFile}"`);
        }
        await mkdir(dirname(stateFile), { recursive: true });
        await Bun.write(stateFile, "[]\n");
      }
      return [
        items.map((item, idx) => ({ ...item, pairedItem: { item: idx } })),
        [],
      ];
    }

    let seenList: string[] = [];
    if (operation === "previousExecutions" && stateFile) {
      if (!isAbsolute(stateFile)) {
        throw new Error(`stateFile must be absolute: "${stateFile}"`);
      }
      const file = Bun.file(stateFile);
      if (await file.exists()) {
        const parsed = (await file.json()) as unknown;
        if (Array.isArray(parsed)) {
          seenList = parsed.map(String);
        }
      }
    }

    const seenSet = new Set<string>(seenList);
    const kept: INodeExecutionData[] = [];
    const discarded: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      const keyValue = compareField
        ? getByDotPath(item.json, compareField)
        : item.json;
      const key = JSON.stringify(keyValue ?? null);
      const outItem: INodeExecutionData = {
        ...item,
        pairedItem: { item: idx },
      };

      if (seenSet.has(key)) {
        discarded.push(outItem);
      } else {
        seenSet.add(key);
        seenList.push(key);
        kept.push(outItem);
      }
    }

    if (operation === "previousExecutions" && stateFile) {
      const trimmed =
        seenList.length > historySize
          ? seenList.slice(seenList.length - historySize)
          : seenList;
      await mkdir(dirname(stateFile), { recursive: true });
      await Bun.write(stateFile, `${JSON.stringify(trimmed, null, 2)}\n`);
    }

    return [kept, discarded];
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

export default removeDuplicatesNode;
