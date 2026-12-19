import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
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
});
