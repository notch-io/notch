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
      name: "webhook",
      description: "Webhook",
      kind: "webhook",
      inputs: [],
      outputs: ["main"],
      params: {},
      runs: { main: "code/index.ts" },
    },
    consumerCount: 0,
    backReferencedBy: [],
    inputCount: 0,
    outputs: [[]],
  };
}

describe("WebhookContext & TriggerContext (T-003)", () => {
  it("evaluates static expressions in webhook and trigger parameters", () => {
    const controller = new AbortController();
    const creds = { hook: { key: "real-secret-value" } };

    const webhookCtx = new WebhookContext({
      node: makeNode({
        secret: "={{ $secrets.hook.key }}",
        fallbackParam: "literal",
      }),
      body: { ok: true },
      rawBody: new TextEncoder().encode('{"ok":true}'),
      headers: {},
      query: {},
      abortSignal: controller.signal,
      creds,
    });

    expect(webhookCtx.getNodeParameter<string>("secret", "")).toBe(
      "real-secret-value",
    );
    expect(webhookCtx.getNodeParameter<string>("fallbackParam", "")).toBe(
      "literal",
    );
    expect(webhookCtx.getNodeParameter<string>("missing", "def")).toBe("def");

    const triggerCtx = new TriggerContext({
      node: makeNode({ token: "={{ $secrets.hook.key }}" }),
      abortSignal: controller.signal,
      onEmit: () => {},
      onError: () => {},
      creds,
    });
    expect(triggerCtx.getNodeParameter<string>("token", "")).toBe(
      "real-secret-value",
    );
  });

  it("verifies GitHub published HMAC-SHA256 vector and whitespace-preserving rawBody", () => {
    const controller = new AbortController();
    const githubSecret = "It's a Secret to Everybody";
    const githubBody = "Hello, World!";
    const githubSig =
      "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

    const ctx = new WebhookContext({
      node: makeNode({}),
      body: githubBody,
      rawBody: new TextEncoder().encode(githubBody),
      headers: {},
      query: {},
      abortSignal: controller.signal,
    });

    expect(
      ctx.verifyHmac(ctx.getRawBody(), githubSig, githubSecret, "sha256"),
    ).toBe(true);
    expect(ctx.verifyHmac(ctx.getRawBody(), githubSig, "", "sha256")).toBe(
      false,
    );

    const prettyJson = '{ "a": 1 }';
    const rawBytes = new TextEncoder().encode(prettyJson);
    const hasher = new Bun.CryptoHasher("sha256", "whsec");
    hasher.update(rawBytes);
    const sig = `sha256=${hasher.digest("hex")}`;

    const jsonCtx = new WebhookContext({
      node: makeNode({}),
      body: { a: 1 },
      rawBody: rawBytes,
      headers: {},
      query: {},
      abortSignal: controller.signal,
    });

    expect(
      jsonCtx.verifyHmac(jsonCtx.getRawBody(), sig, "whsec", "sha256"),
    ).toBe(true);
  });
});
