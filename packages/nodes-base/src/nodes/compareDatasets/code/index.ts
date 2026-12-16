/**
 * `compareDatasets` router node — partitions two inputs (`in0`, `in1`) into
 * `onlyInA` (0), `same` (1), `different` (2), and `onlyInB` (3).
 *
 * @module @notch/nodes-base/compareDatasets
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const compareDatasetsNode: INodeType = {
  async execute() {
    const inA = this.getInputData(0);
    const inB = this.getInputData(1);
    const matchField = this.getNodeParameter<string>("matchField", 0);

    const onlyInA: INodeExecutionData[] = [];
    const same: INodeExecutionData[] = [];
    const different: INodeExecutionData[] = [];
    const onlyInB: INodeExecutionData[] = [];

    const bMap = new Map<string, { item: INodeExecutionData; idx: number }>();
    const matchedBIndices = new Set<number>();

    for (let idx = 0; idx < inB.length; idx++) {
      const item = inB[idx]!;
      const keyVal = item.json[matchField];
      if (keyVal !== undefined) {
        bMap.set(JSON.stringify(keyVal), { item, idx });
      }
    }

    for (let idx = 0; idx < inA.length; idx++) {
      const itemA = inA[idx]!;
      const keyVal = itemA.json[matchField];
      if (keyVal === undefined) {
        onlyInA.push({ ...itemA, pairedItem: { item: idx, input: 0 } });
        continue;
      }

      const key = JSON.stringify(keyVal);
      const matchB = bMap.get(key);
      if (!matchB) {
        onlyInA.push({ ...itemA, pairedItem: { item: idx, input: 0 } });
        continue;
      }

      matchedBIndices.add(matchB.idx);
      if (JSON.stringify(itemA.json) === JSON.stringify(matchB.item.json)) {
        same.push({ ...itemA, pairedItem: { item: idx, input: 0 } });
      } else {
        different.push({
          json: {
            inputA: itemA.json,
            inputB: matchB.item.json,
          },
          pairedItem: { item: idx, input: 0 },
        });
      }
    }

    for (let idx = 0; idx < inB.length; idx++) {
      if (!matchedBIndices.has(idx)) {
        onlyInB.push({ ...inB[idx]!, pairedItem: { item: idx, input: 1 } });
      }
    }

    return [onlyInA, same, different, onlyInB];
  },
};

export default compareDatasetsNode;
