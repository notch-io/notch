/**
 * `htmlExtract` action node — extracts text or attribute values from HTML
 * using Bun's native `HTMLRewriter`.
 *
 * @module @notch/nodes-base/htmlExtract
 */

import type { INodeExecutionData, INodeType } from "@notch/workflow";

const htmlExtractNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const results: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const html = this.getNodeParameter<string>("html", idx, "");
      const selector = this.getNodeParameter<string>("selector", idx);
      const attribute = this.getNodeParameter<string>("attribute", idx, "");

      const matches: string[] = [];
      let currentText = "";
      let collecting = false;

      const rewriter = new HTMLRewriter().on(selector, {
        element(el) {
          if (attribute) {
            const attrVal = el.getAttribute(attribute);
            if (attrVal !== null) {
              matches.push(attrVal);
            }
            return;
          }
          currentText = "";
          collecting = true;
          el.onEndTag(() => {
            if (collecting) {
              matches.push(currentText.trim());
              collecting = false;
            }
          });
        },
        text(chunk) {
          if (collecting) {
            currentText += chunk.text;
          }
        },
      });

      await rewriter.transform(new Response(html)).text();

      results.push({
        json: { matches },
        pairedItem: { item: idx },
      });
    }

    return [results];
  },
};

export default htmlExtractNode;
