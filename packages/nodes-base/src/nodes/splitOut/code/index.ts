/**
 * `splitOut` action node — expands an array property into individual items.
 *
 * @module @notch/nodes-base/splitOut
 */

import type {
  INodeExecutionData,
  INodeType,
  JsonObject,
} from "@notch/workflow";

const splitOutNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const results: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      const field = this.getNodeParameter<string>("fieldToSplitOut", idx);
      const target = item.json[field];
      if (!Array.isArray(target)) {
        continue;
      }

      for (const entry of target) {
        const json: JsonObject =
          typeof entry === "object" && entry !== null && !Array.isArray(entry)
            ? (entry as JsonObject)
            : { value: entry };
        results.push({
          json,
          pairedItem: { item: idx },
        });
      }
    }

    return [results];
  },
};

export default splitOutNode;
