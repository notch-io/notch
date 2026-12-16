/**
 * `filter` router node — routes truthy items to `kept` (0) and falsy items to `discarded` (1).
 *
 * @module @notch/nodes-base/filter
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const filterNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const kept: INodeExecutionData[] = [];
    const discarded: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      const pass = Boolean(this.getNodeParameter<boolean>("condition", idx));
      const outItem: INodeExecutionData = {
        ...item,
        pairedItem: { item: idx },
      };
      if (pass) {
        kept.push(outItem);
      } else {
        discarded.push(outItem);
      }
    }

    return [kept, discarded];
  },
};

export default filterNode;
