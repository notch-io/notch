import { afterEach, describe, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type IPlatformServerHandle,
  startPlatformServer,
} from "../server/index.ts";

let tempDir: string | undefined;
let server: IPlatformServerHandle | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

describe("PlatformServer", () => {
  it("serves plain-HTTP APIs, enforces localhost Origin guard, and masks secrets", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "notch-platform-"));
    const secretsPath = join(tempDir, "secrets.yaml");

    server = await startPlatformServer({
      port: 0,
      host: "127.0.0.1",
      runtime: {
        homeDir: tempDir,
        nodesDir: join(tempDir, "nodes"),
        customNodesDir: join(tempDir, "custom-nodes"),
        secretsPath,
        journalDir: join(tempDir, "journal"),
        loadNodesLock: async () => ({ official: {}, custom: {} }),
        loadSecrets: async () => ({ api: { token: "top-secret-123" } }),
      },
    });

    const nodesRes = await fetch(`${server.url}/api/nodes`);
    expect(nodesRes.status).toBe(200);
    const nodesJson = (await nodesRes.json()) as { nodes: unknown[] };
    expect(nodesJson.nodes).toEqual([]);

    const secretsRes = await fetch(`${server.url}/api/secrets`);
    expect(secretsRes.status).toBe(200);
    const secretsText = await secretsRes.text();
    expect(secretsText).toContain("api");
    expect(secretsText).not.toContain("top-secret-123");

    const revealRes = await fetch(`${server.url}/api/secrets/reveal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ service: "api", key: "token" }),
    });
    expect(revealRes.status).toBe(200);
    expect(await revealRes.json()).toEqual({
      ok: true,
      service: "api",
      key: "token",
      value: "top-secret-123",
    });

    const csrfRes = await fetch(`${server.url}/api/nodes`, {
      headers: { origin: "https://evil.example.com" },
    });
    expect(csrfRes.status).toBe(403);

    const stopRes = await fetch(`${server.url}/api/runs/missing-id/stop`, {
      method: "POST",
    });
    expect(stopRes.status).toBe(200);
    expect(await stopRes.json()).toEqual({ ok: false, runId: "missing-id" });

    const runsRes = await fetch(`${server.url}/api/runs`);
    expect(runsRes.status).toBe(200);
    expect(await runsRes.json()).toEqual({ runs: [] });
  });

  it("executes /api/run with pinnedOutputs and /api/run-node with mapped $json expressions", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "notch-platform-exec-"));
    const nodesDir = join(tempDir, "nodes");
    const trigDir = join(nodesDir, "testTrigger", "code");
    const actDir = join(nodesDir, "testEcho", "code");
    await mkdir(trigDir, { recursive: true });
    await mkdir(actDir, { recursive: true });

    await writeFile(
      join(nodesDir, "testTrigger", "action.yaml"),
      [
        "apiVersion: 1",
        "name: testTrigger",
        "version: 1.0.0",
        "kind: trigger",
        "inputs: []",
        "outputs: [main]",
        "params: {}",
        "runs: { main: code/index.ts }",
      ].join("\n"),
    );
    await writeFile(
      join(trigDir, "index.ts"),
      `export default { async start() { return {}; } };\n`,
    );

    await writeFile(
      join(nodesDir, "testEcho", "action.yaml"),
      [
        "apiVersion: 1",
        "name: testEcho",
        "version: 1.0.0",
        "kind: action",
        "inputs: [main]",
        "outputs: [main]",
        "params:",
        "  text: { type: string, required: true }",
        "runs: { main: code/index.ts }",
      ].join("\n"),
    );
    await writeFile(
      join(actDir, "index.ts"),
      `export default {
        async run(ctx) {
          return ctx.each(async (_item, i) => {
            const text = await ctx.param("text", i);
            return [{ json: { echoed: text } }];
          });
        }
      };\n`,
    );

    server = await startPlatformServer({
      port: 0,
      host: "127.0.0.1",
      runtime: {
        homeDir: tempDir,
        nodesDir,
        customNodesDir: join(tempDir, "custom-nodes"),
        secretsPath: join(tempDir, "secrets.yaml"),
        journalDir: join(tempDir, "journal"),
        loadNodesLock: async () => ({ official: {}, custom: {} }),
        loadSecrets: async () => ({}),
      },
    });

    const workflow = {
      notch: 1,
      name: "pin-and-exec-test",
      nodes: [
        { name: "Trigger", type: "testTrigger" },
        {
          name: "Echo",
          type: "testEcho",
          params: { text: "={{ $json.greeting }}" },
        },
      ],
      connections: [{ from: "Trigger", to: "Echo" }],
    };

    // 1. /api/run using pinnedOutputs on Trigger
    const runRes = await fetch(`${server.url}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workflow,
        pinnedOutputs: {
          Trigger: { main: [{ json: { greeting: "hello-from-pin" } }] },
        },
      }),
    });
    expect(runRes.status).toBe(200);
    const runJson = (await runRes.json()) as {
      ok: boolean;
      nodeOutputs?: Record<
        string,
        { outputs: Record<string, Array<{ json: Record<string, unknown> }>> }
      >;
    };
    expect(runJson.ok).toBe(true);
    expect(runJson.nodeOutputs?.Echo?.outputs.main?.[0]?.json.echoed).toBe(
      "hello-from-pin",
    );

    // 2. /api/run-node on Echo with inputPorts from Trigger's pinned output
    const nodeRes = await fetch(`${server.url}/api/run-node`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workflow,
        nodeName: "Echo",
        inputPorts: { main: [{ json: { greeting: "hello-single-node" } }] },
        upstreamOutputs: {
          Trigger: [{ json: { greeting: "hello-single-node" } }],
        },
      }),
    });
    expect(nodeRes.status).toBe(200);
    const nodeJson = (await nodeRes.json()) as {
      ok: boolean;
      outputs: Record<string, Array<{ json: Record<string, unknown> }>>;
    };
    expect(nodeJson.ok).toBe(true);
    expect(nodeJson.outputs.main?.[0]?.json.echoed).toBe("hello-single-node");

    // 3. /api/run-node on Trigger succeeds even when downstream Echo is unconfigured
    const partialWorkflow = {
      notch: 1,
      name: "partial-workflow",
      nodes: [
        { name: "Trigger", type: "testTrigger" },
        { name: "Echo", type: "testEcho", params: {} },
      ],
      connections: [{ from: "Trigger", to: "Echo" }],
    };
    const trigRes = await fetch(`${server.url}/api/run-node`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workflow: partialWorkflow,
        nodeName: "Trigger",
      }),
    });
    expect(trigRes.status).toBe(200);
    const trigJson = (await trigRes.json()) as {
      ok: boolean;
      outputs: Record<string, Array<{ json: Record<string, unknown> }>>;
    };
    expect(trigJson.ok).toBe(true);
    expect(trigJson.outputs.main).toEqual([{ json: {} }]);

    // 4. /api/run-node on a standalone 1-node action workflow (no trigger in workflow)
    const singleActionWf = {
      notch: 1,
      name: "single-action",
      nodes: [
        { name: "Echo", type: "testEcho", params: { text: "standalone-ok" } },
      ],
      connections: [],
    };
    const singleRes = await fetch(`${server.url}/api/run-node`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workflow: singleActionWf,
        nodeName: "Echo",
        inputPorts: { main: [{ json: {} }] },
      }),
    });
    expect(singleRes.status).toBe(200);
    const singleJson = (await singleRes.json()) as {
      ok: boolean;
      outputs: Record<string, Array<{ json: Record<string, unknown> }>>;
    };
    expect(singleJson.ok).toBe(true);
    expect(singleJson.outputs.main?.[0]?.json.echoed).toBe("standalone-ok");
  });
});
