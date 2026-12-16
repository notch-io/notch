/**
 * `manual` trigger node — emits an initial JSON item only when invoked via
 * `manualTriggerFunction` (`notch run`), never automatically on `notch serve`.
 *
 * @module @notch/nodes-base/manual
 */

import type { INodeType, JsonObject } from "@notch/workflow";

const manualNode: INodeType = {
  async trigger() {
    const payload = this.getNodeParameter<JsonObject>("payload", {});
    return {
      manualTriggerFunction: () => {
        this.emit([[{ json: payload }]]);
      },
    };
  },
};

export default manualNode;
