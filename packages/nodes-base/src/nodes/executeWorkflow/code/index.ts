/**
 * `executeWorkflow` action node — invokes a local sub-workflow via
 * `this.executeSubWorkflow()` with recursion and depth guards.
 *
 * @module @notch/nodes-base/executeWorkflow
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const executeWorkflowNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const mode = this.getNodeParameter<string>("mode", 0, "once");

    if (mode === "eachItem") {
      const results: INodeExecutionData[] = [];
      for (let idx = 0; idx < items.length; idx++) {
        const workflowPath = this.getNodeParameter<string>("workflowPath", idx);
        const subItems = await this.executeSubWorkflow(workflowPath, [
          items[idx]!,
        ]);
        for (const subItem of subItems) {
          results.push({
            ...subItem,
            pairedItem: { item: idx },
          });
        }
      }
      return [results];
    }

    const workflowPath = this.getNodeParameter<string>("workflowPath", 0);
    const subItems = await this.executeSubWorkflow(workflowPath, items);
    return [subItems];
  },
};

export default executeWorkflowNode;
