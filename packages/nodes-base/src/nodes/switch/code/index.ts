/**
 * `switch` router node — routes items to `case0`, `case1`, `case2`, or `fallback`.
 *
 * @module @notch/nodes-base/switch
 */

import type { INodeExecutionData, INodeType, JsonValue } from "@notch/workflow";

const switchNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const ports: [
      INodeExecutionData[],
      INodeExecutionData[],
      INodeExecutionData[],
      INodeExecutionData[],
    ] = [[], [], [], []];

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx]!;
      const value = this.getNodeParameter<JsonValue>("value", idx);
      const cases = this.getNodeParameter<JsonValue[]>("cases", idx, []);

      let matchedIndex = -1;
      for (let c = 0; c < Math.min(3, cases.length); c++) {
        if (cases[c] === value) {
          matchedIndex = c;
          break;
        }
      }

      const outItem: INodeExecutionData = {
        ...item,
        pairedItem: { item: idx },
      };

      if (matchedIndex >= 0) {
        ports[matchedIndex]!.push(outItem);
      } else {
        ports[3].push(outItem);
      }
    }

    return ports;
  },
};

export default switchNode;
