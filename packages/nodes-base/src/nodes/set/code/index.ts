/**
 * `set` action node — assigns or reshapes JSON properties per item,
 * supporting `={{ ... }}` expressions in nested field values.
 *
 * @module @notch/nodes-base/set
 */

import {
  evaluateExpression,
  type INodeExecutionData,
  type INodeType,
  type JsonObject,
  type JsonValue,
} from "@notch/workflow";

const setNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const keepOnlySet = this.getNodeParameter<boolean>("keepOnlySet", 0, false);
    const rawValues = this.getNodeParameter<JsonObject>("values", 0, {});

    const output: INodeExecutionData[] = items.map((item, idx) => {
      const evaluated = resolveNestedValue(
        rawValues,
        item,
        this.getRunId(),
      ) as JsonObject;
      return {
        json: keepOnlySet ? evaluated : { ...item.json, ...evaluated },
        pairedItem: { item: idx },
      };
    });

    return [output];
  },
};

function resolveNestedValue(
  value: JsonValue,
  item: INodeExecutionData,
  runId: string,
): JsonValue {
  if (typeof value === "string") {
    return evaluateExpression(value, {
      json: item.json,
      item,
      runId,
      now: new Date().toISOString(),
      env: process.env,
      creds: {},
      getNodeOutput: () => undefined,
    }) as JsonValue;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => resolveNestedValue(entry, item, runId));
  }
  if (typeof value === "object" && value !== null) {
    const result: JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      result[k] = resolveNestedValue(v, item, runId);
    }
    return result;
  }
  return value;
}

export default setNode;
