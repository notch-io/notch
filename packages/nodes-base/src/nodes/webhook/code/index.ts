/**
 * `webhook` node — verifies incoming HTTP requests and emits request items.
 *
 * @module @notch/nodes-base/webhook
 */

import type { INodeType, JsonValue } from "@notch/workflow";

const webhookNode: INodeType = {
  async webhook() {
    const authType = this.getNodeParameter<string>("authType", "none");
    const authHeader = this.getNodeParameter<string>(
      "authHeader",
      "x-webhook-secret",
    ).toLowerCase();
    const secret = this.getNodeParameter<string>("secret", "");
    const responseStatus = this.getNodeParameter<number>("responseStatus", 200);

    const headers = this.getHeaderData();
    const query = this.getQueryData();
    const body = this.getBodyData();

    if (authType !== "none") {
      if (!secret) {
        return {
          webhookResponse: {
            status: 500,
            body: { ok: false, error: "Webhook secret is not configured" },
          },
        };
      }

      if (authType === "header" && headers[authHeader] !== secret) {
        return {
          webhookResponse: {
            status: 401,
            body: { ok: false, error: "Unauthorized" },
          },
        };
      }

      if (authType === "bearer") {
        const authValue = headers.authorization ?? "";
        if (authValue !== `Bearer ${secret}`) {
          return {
            webhookResponse: {
              status: 401,
              body: { ok: false, error: "Unauthorized" },
            },
          };
        }
      }

      if (authType === "hmac") {
        const sig = headers[authHeader] ?? "";
        const rawBody =
          typeof body === "string" ? body : JSON.stringify(body ?? {});
        if (!sig || !this.verifyHmac(rawBody, sig, secret, "sha256")) {
          return {
            webhookResponse: {
              status: 401,
              body: { ok: false, error: "Invalid HMAC signature" },
            },
          };
        }
      }
    }

    return {
      workflowData: [
        [
          {
            json: {
              headers: headers as JsonValue,
              query: query as JsonValue,
              body,
            },
          },
        ],
      ],
      webhookResponse: {
        status: responseStatus,
        body: { ok: true },
      },
    };
  },
};

export default webhookNode;
