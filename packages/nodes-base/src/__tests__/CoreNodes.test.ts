import { describe, expect, it } from "bun:test";
import {
  NodeRegistry,
  TriggerContext,
  WebhookContext,
  WorkflowExecute,
} from "@notch/core";
import { compileWorkflowDefinition } from "@notch/workflow";
import { loadBaseNodes } from "../index.ts";
import {
  getNextCronDate,
  parseCronExpression,
} from "../nodes/schedule/code/index.ts";

describe("@notch/nodes-base core 6", () => {
  it("loads all 25 base nodes via NodeRegistry and runs if + set", async () => {
    const registry = new NodeRegistry();
    const count = await loadBaseNodes(registry);
    expect(count).toBe(25);

    const compiled = compileWorkflowDefinition(
      {
        name: "if-set-flow",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "IsAdult",
            type: "if",
            params: { condition: "={{ $json.age >= 18 }}" },
          },
          {
            name: "TagAdult",
            type: "set",
            params: {
              keepOnlySet: true,
              values: { name: "={{ $json.name }}", adult: true },
            },
          },
        ],
        connections: [
          { from: "Start", to: "IsAdult" },
          { from: "IsAdult", fromOutput: "true", to: "TagAdult" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const engine = new WorkflowExecute(registry);
    const res = await engine.run(compiled, {
      initialData: [
        [
          { json: { name: "Ada", age: 25 } },
          { json: { name: "Bob", age: 12 } },
        ],
      ],
    });

    expect(res.ok).toBe(true);
    expect(res.data[0]).toHaveLength(1);
    expect(res.data[0]?.[0]?.json).toEqual({ name: "Ada", adult: true });
  });

  it("verifies webhook bearer and hmac authentication", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);

    const webhookEntry = registry.get("webhook")!;
    const compiled = compileWorkflowDefinition(
      {
        name: "hook-flow",
        nodes: [
          {
            name: "Hook",
            type: "webhook",
            params: {
              path: "/hooks/test",
              authType: "hmac",
              authHeader: "x-sig",
              secret: "topsecret",
            },
          },
        ],
        connections: [],
      },
      (t) => registry.getSchema(t),
    );

    const hookNode = compiled.nodes.get("Hook")!;
    const rawBody = JSON.stringify({ event: "ping" });
    const validSig = new Bun.CryptoHasher("sha256", "topsecret")
      .update(rawBody)
      .digest("hex");

    const badCtx = new WebhookContext({
      node: hookNode,
      body: { event: "ping" },
      headers: { "x-sig": "invalid" },
      query: {},
      abortSignal: new AbortController().signal,
    });
    const badRes = await webhookEntry.implementation.webhook!.call(badCtx);
    expect(badRes.webhookResponse?.status).toBe(401);
    expect(badRes.workflowData).toBeUndefined();

    const goodCtx = new WebhookContext({
      node: hookNode,
      body: { event: "ping" },
      headers: { "x-sig": `sha256=${validSig}` },
      query: {},
      abortSignal: new AbortController().signal,
    });
    const goodRes = await webhookEntry.implementation.webhook!.call(goodCtx);
    expect(goodRes.webhookResponse?.status).toBe(200);
    expect(goodRes.workflowData?.[0]?.[0]?.json.body).toEqual({
      event: "ping",
    });
  });

  it("runs schedule trigger and cleans up on closeFunction", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);

    const scheduleEntry = registry.get("schedule")!;
    const compiled = compileWorkflowDefinition(
      {
        name: "sched-flow",
        nodes: [
          {
            name: "Tick",
            type: "schedule",
            params: { intervalMs: 10, emitOnStart: true },
          },
        ],
        connections: [],
      },
      (t) => registry.getSchema(t),
    );

    let emits = 0;
    const ctx = new TriggerContext({
      node: compiled.nodes.get("Tick")!,
      onEmit: () => {
        emits++;
      },
      onError: () => undefined,
      abortSignal: new AbortController().signal,
    });

    const handle = await scheduleEntry.implementation.trigger!.call(ctx);
    await Bun.sleep(25);
    await handle.closeFunction?.();
    const countAtClose = emits;
    await Bun.sleep(25);
    expect(countAtClose).toBeGreaterThanOrEqual(2);
    expect(emits).toBe(countAtClose);
  });

  it("keeps manual silent in daemon trigger mode and parses 5-field cron expressions", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);

    const manualEntry = registry.get("manual")!;
    const compiledManual = compileWorkflowDefinition(
      {
        name: "manual-mode-test",
        nodes: [
          { name: "Start", type: "manual", params: { payload: { ok: 1 } } },
        ],
        connections: [],
      },
      (t) => registry.getSchema(t),
    );

    let emitted = 0;
    const daemonCtx = new TriggerContext({
      node: compiledManual.nodes.get("Start")!,
      mode: "trigger",
      onEmit: () => {
        emitted++;
      },
      onError: () => undefined,
      abortSignal: new AbortController().signal,
    });
    const daemonHandle =
      await manualEntry.implementation.trigger!.call(daemonCtx);
    expect(emitted).toBe(0);
    await daemonHandle.manualTriggerFunction?.();
    expect(emitted).toBe(1);

    const parsed = parseCronExpression("30 9 * * 1-5");
    const next = getNextCronDate(parsed, new Date("2026-12-16T08:00:00"));
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(30);
    expect(() => parseCronExpression("bad cron")).toThrow("invalid cron");
  });

  it("executes httpRequest for JSON, binary IBinaryJson, and transient 503 retries", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);

    let calls = 0;
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === "/json") {
          calls++;
          if (calls === 1) {
            return new Response("busy", { status: 503 });
          }
          return Response.json({ ok: true, calls });
        }
        if (url.pathname === "/bin") {
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            headers: { "content-type": "application/octet-stream" },
          });
        }
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const compiled = compileWorkflowDefinition(
        {
          name: "http-flow",
          nodes: [
            { name: "Start", type: "manual" },
            {
              name: "FetchJson",
              type: "httpRequest",
              params: { url: `${baseUrl}/json` },
              retry: { retryOnFail: true, maxTries: 2, waitBetweenTries: 1 },
            },
            {
              name: "FetchBin",
              type: "httpRequest",
              params: { url: `${baseUrl}/bin`, responseFormat: "binary" },
            },
          ],
          connections: [
            { from: "Start", to: "FetchJson" },
            { from: "FetchJson", to: "FetchBin" },
          ],
        },
        (t) => registry.getSchema(t),
      );

      const engine = new WorkflowExecute(registry);
      const res = await engine.run(compiled);
      expect(res.ok).toBe(true);
      expect(calls).toBe(2);
      const binPayload = res.data[0]?.[0]?.json.binary as {
        data: string;
        size: number;
      };
      expect(binPayload.data).toBe("binary");
      expect(binPayload.size).toBe(4);
    } finally {
      server.stop(true);
    }
  });
});
