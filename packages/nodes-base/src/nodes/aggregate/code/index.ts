/**
 * `aggregate` action node — combines all incoming items into a single array item.
 *
 * @module @notch/nodes-base/aggregate
 */

import type { INodeType } from "@notch/workflow";

const aggregateNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const fieldName = this.getNodeParameter<string>(
      "destinationFieldName",
      0,
      "data",
    );

    if (items.length === 0) {
      return [[]];
    }

    return [
      [
        {
          json: {
            [fieldName]: items.map((item) => item.json),
          },
          pairedItem: { item: 0 },
        },
      ],
    ];
  },
};

export default aggregateNode;
