/**
 * `limit` action node — slices items to `maxItems` from start or end.
 *
 * @module @notch/nodes-base/limit
 */

import type { INodeType } from "@notch/workflow";

const limitNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const maxItems = Math.max(
      1,
      this.getNodeParameter<number>("maxItems", 0, 1),
    );
    const keep = this.getNodeParameter<string>("keep", 0, "firstItems");

    const indexed = items.map((item, idx) => ({
      ...item,
      pairedItem: { item: idx },
    }));

    if (indexed.length <= maxItems) {
      return [indexed];
    }

    const sliced =
      keep === "lastItems"
        ? indexed.slice(indexed.length - maxItems)
        : indexed.slice(0, maxItems);

    return [sliced];
  },
};

export default limitNode;
