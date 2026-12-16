/**
 * `respondToWebhook` action node — sends a deferred HTTP response via `this.sendResponse()`.
 *
 * @module @notch/nodes-base/respondToWebhook
 */

import type { INodeType, JsonValue } from "@notch/workflow";

const respondToWebhookNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const respondWith = this.getNodeParameter<string>("respondWith", 0, "json");
    const status = this.getNodeParameter<number>("responseCode", 0, 200);
    const rawHeaders = this.getNodeParameter<Record<string, JsonValue>>(
      "responseHeaders",
      0,
      {},
    );

    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      headers[k] = String(v);
    }

    let body: JsonValue;
    switch (respondWith) {
      case "noData":
        body = null;
        break;
      case "firstItem":
        body = items[0]?.json ?? null;
        break;
      case "allItems":
        body = items.map((item) => item.json);
        break;
      case "text":
        body = String(this.getNodeParameter<JsonValue>("responseBody", 0, ""));
        break;
      case "json":
      default:
        body = this.getNodeParameter<JsonValue>("responseBody", 0, {
          ok: true,
        });
        break;
    }

    this.sendResponse({
      status,
      headers,
      body,
    });

    return [items.map((item, idx) => ({ ...item, pairedItem: { item: idx } }))];
  },
};

export default respondToWebhookNode;
