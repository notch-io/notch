/**
 * `manual` trigger node — emits an initial JSON item when triggered manually.
 *
 * @module @notch/nodes-base/manual
 */

import type { INodeType, JsonObject } from "@notch/workflow";

const manualNode: INodeType = {
  async trigger() {
    const payload = this.getNodeParameter<JsonObject>("payload", {});
    this.emit([[{ json: payload }]]);
    return {};
  },
};

export default manualNode;
