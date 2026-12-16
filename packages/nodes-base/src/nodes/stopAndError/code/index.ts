/**
 * `stopAndError` action node — throws a structured error to halt the workflow.
 *
 * @module @notch/nodes-base/stopAndError
 */

import type { INodeType } from "@notch/workflow";

const stopAndErrorNode: INodeType = {
  async execute() {
    const message = this.getNodeParameter<string>(
      "errorMessage",
      0,
      "Workflow stopped by stopAndError node",
    );
    const code = this.getNodeParameter<string>("errorCode", 0, "");
    const err = new Error(message) as Error & { code?: string };
    if (code) {
      err.code = code;
    }
    throw err;
  },
};

export default stopAndErrorNode;
