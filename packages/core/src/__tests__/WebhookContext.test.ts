import { describe, expect, it } from "bun:test";
import type { ICompiledNode } from "@notch/workflow";
import { TriggerContext, WebhookContext } from "../context/index.ts";

function makeNode(params: Record<string, unknown>): ICompiledNode {
  return {
    definition: {
      name: "Hook",
      type: "webhook",
      params: params as Record<string, never>,
    },
    schema: {
      apiVersion: 1,
      version: "1.0.0",
      name: "webhook",
      description: "Webhook",
      kind: "webhook",
      inputs: [],
      outputs: ["main"],
      params: {
        secret: { type: "string" },
        fallbackParam: { type: "string" },
        missing: { type: "string", default: "def" },
        token: { type: "string" },
      },
      runs: { main: "code/index.ts" },
    },
    consumerCount: 0,
    backReferencedBy: [],
    inputCount: 0,
    outputs: [[]],
  };
}

describe("WebhookContext & TriggerContext (T-003, T-202)", () => {
  it("evaluates and validates static expressions in webhook and trigger parameters", async () => {
    const controller = new AbortController();
    const creds = { hook: { key: "real-secret-value" } };

    const webhookCtx = new WebhookContext({
      node: makeNode({
        secret: "={{ $secrets.hook.key }}",
        fallbackParam: "literal",
      }),
      method: "POST",
      body: { ok: true },
      rawBody: new TextEncoder().encode('{"ok":true}'),
      headers: {},
      query: {},
      signal: controller.signal,
      creds,
    });

    expect(await webhookCtx.param<string>("secret")).toBe("real-secret-value");
    expect(await webhookCtx.param<string>("fallbackParam")).toBe("literal");
    expect(await webhookCtx.param<string>("missing")).toBe("def");

    const triggerCtx = new TriggerContext({
      node: makeNode({ token: "={{ $secrets.hook.key }}" }),
      signal: controller.signal,
      onEmit: async () => ({ accepted: true }),
      onFail: () => {},
      creds,
    });
    expect(await triggerCtx.param<string>("token")).toBe("real-secret-value");
  });

  it("verifies GitHub published HMAC-SHA256 vector and whitespace-preserving rawBody", () => {
    const controller = new AbortController();
    const githubSecret = "It's a Secret to Everybody";
    const githubBody = "Hello, World!";
    const githubSig =
      "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

    const ctx = new WebhookContext({
      node: makeNode({}),
      method: "POST",
      body: githubBody,
      rawBody: new TextEncoder().encode(githubBody),
      headers: {},
      query: {},
      signal: controller.signal,
    });

    const digestHex = Array.from(
      ctx.hmac("sha256", githubSecret, ctx.request.rawBody),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    expect(ctx.safeEqual(`sha256=${digestHex}`, githubSig)).toBe(true);
    expect(ctx.hmac("sha256", "", ctx.request.rawBody).byteLength).toBe(0);

    const prettyJson = '{ "a": 1 }';
    const rawBytes = new TextEncoder().encode(prettyJson);
    const hasher = new Bun.CryptoHasher("sha256", "whsec");
    hasher.update(rawBytes);
    const sig = `sha256=${hasher.digest("hex")}`;

    const jsonCtx = new WebhookContext({
      node: makeNode({}),
      method: "POST",
      body: { a: 1 },
      rawBody: rawBytes,
      headers: {},
      query: {},
      signal: controller.signal,
    });

    const jsonDigestHex = Array.from(
      jsonCtx.hmac("sha256", "whsec", jsonCtx.request.rawBody),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
    expect(jsonCtx.safeEqual(`sha256=${jsonDigestHex}`, sig)).toBe(true);
  });
});
