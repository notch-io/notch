/**
 * `httpRequest` action node — executes HTTP requests with per-request timeouts,
 * cooperative `AbortSignal` cancellation, transient status tagging, and inline
 * `IBinaryJson` encoding for binary responses.
 *
 * @module @notch/nodes-base/httpRequest
 */

import type {
  INodeExecutionData,
  INodeType,
  JsonObject,
  JsonValue,
} from "@notch/workflow";

interface TransientHttpError extends Error {
  code?: number | string;
  transient?: boolean;
}

const httpRequestNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const results: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const url = this.getNodeParameter<string>("url", idx);
      const method = this.getNodeParameter<string>("method", idx, "GET");
      const headersRaw = this.getNodeParameter<Record<string, JsonValue>>(
        "headers",
        idx,
        {},
      );
      const body = this.getNodeParameter<JsonValue>("body", idx);
      const timeoutMs = this.getNodeParameter<number>("timeoutMs", idx, 15000);
      const responseFormat = this.getNodeParameter<string>(
        "responseFormat",
        idx,
        "auto",
      );

      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(headersRaw)) {
        headers[k] = String(v);
      }

      const init: RequestInit = {
        method,
        headers,
        signal: AbortSignal.any([
          this.getAbortSignal(),
          AbortSignal.timeout(timeoutMs),
        ]),
      };

      if (body !== undefined && method !== "GET" && method !== "HEAD") {
        if (typeof body === "string") {
          init.body = body;
        } else {
          init.body = JSON.stringify(body);
          if (!headers["content-type"] && !headers["Content-Type"]) {
            headers["content-type"] = "application/json";
          }
        }
      }

      const response = await fetch(url, init);
      if (!response.ok) {
        const err = new Error(
          `HTTP ${response.status} ${response.statusText} for ${method} ${url}`,
        ) as TransientHttpError;
        err.code = response.status;
        err.transient = response.status === 429 || response.status >= 500;
        throw err;
      }

      const contentType =
        response.headers.get("content-type") ?? "application/octet-stream";
      const useBinary =
        responseFormat === "binary" ||
        (responseFormat === "auto" && isBinaryMime(contentType));

      let payload: JsonObject;
      if (useBinary) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        const binary = this.toBinaryJson(bytes, contentType);
        payload = {
          status: response.status,
          binary: binary as unknown as JsonValue,
        };
      } else if (
        responseFormat === "json" ||
        (responseFormat === "auto" && contentType.includes("application/json"))
      ) {
        const parsed = (await response.json()) as JsonValue;
        payload =
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed)
            ? (parsed as JsonObject)
            : { data: parsed };
      } else {
        payload = {
          status: response.status,
          body: await response.text(),
        };
      }

      results.push({
        json: payload,
        pairedItem: { item: idx },
      });
    }

    return [results];
  },
};

function isBinaryMime(contentType: string): boolean {
  const lower = contentType.toLowerCase();
  return (
    !lower.includes("json") &&
    !lower.startsWith("text/") &&
    !lower.includes("xml")
  );
}

export default httpRequestNode;
