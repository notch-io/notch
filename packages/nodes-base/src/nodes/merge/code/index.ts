/**
 * `merge` action node — combines items from `in0` and `in1`.
 *
 * @module @notch/nodes-base/merge
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const mergeNode: INodeType = {
  async execute() {
    const mode = this.getNodeParameter<string>("mode", 0, "append");
    const in0 = this.getInputData(0);
    const in1 = this.getInputData(1);

    if (mode === "combineByPosition") {
      const len = Math.max(in0.length, in1.length);
      const merged: INodeExecutionData[] = [];
      for (let i = 0; i < len; i++) {
        const left = in0[i]?.json ?? {};
        const right = in1[i]?.json ?? {};
        merged.push({
          json: { ...left, ...right },
          pairedItem:
            i < in0.length ? { item: i, input: 0 } : { item: i, input: 1 },
        });
      }
      return [merged];
    }

    const appended: INodeExecutionData[] = [
      ...in0.map((item, idx) => ({
        ...item,
        pairedItem: { item: idx, input: 0 },
      })),
      ...in1.map((item, idx) => ({
        ...item,
        pairedItem: { item: idx, input: 1 },
      })),
    ];
    return [appended];
  },
};

export default mergeNode;
