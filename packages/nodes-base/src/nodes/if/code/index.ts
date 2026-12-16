/**
 * `if` router node — evaluates a per-item boolean condition and routes to
 * port `0` (`true`) or port `1` (`false`).
 *
 * @module @notch/nodes-base/if
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const ifNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const trueItems: INodeExecutionData[] = [];
    const falseItems: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      const matched = Boolean(this.getNodeParameter<boolean>("condition", idx));
      const outItem: INodeExecutionData = {
        ...item,
        pairedItem: { item: idx },
      };
      if (matched) {
        trueItems.push(outItem);
      } else {
        falseItems.push(outItem);
      }
    }

    return [trueItems, falseItems];
  },
};

export default ifNode;
