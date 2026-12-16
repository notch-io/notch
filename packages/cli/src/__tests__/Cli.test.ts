import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { runCli, type ICliIo } from "../commands/index.ts";
import { DaemonServer } from "../daemon/index.ts";
import { RegistryStore } from "../registry/index.ts";

function createTestIo() {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  const io: ICliIo = {
    stdout: (line) => stdoutLines.push(line),
    stderr: (line) => stderrLines.push(line),
  };
  return { io, stdoutLines, stderrLines };
}

describe("@notch/cli", () => {
  const tempRoot = join("/tmp", `notch-cli-test-${Date.now()}`);
  const notchHome = join(tempRoot, "home");
  const workflowPath = join(tempRoot, "flow.yaml");
  const logPath = join(tempRoot, "flow.log");

  beforeEach(async () => {
    await mkdir(notchHome, { recursive: true });
    await Bun.write(
      workflowPath,
      `name: demo-flow
log: ${logPath}
nodes:
  - name: Start
    type: manual
    params:
      payload:
        user: Ada
  - name: Shape
    type: set
    params:
      values:
        greeting: "={{ 'Hello ' + $json.user }}"
connections:
  - from: Start
    to: Shape
`,
    );
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("enforces absolute paths on run, add, and nodes add", async () => {
    const store = new RegistryStore(notchHome);
    const { io, stderrLines } = createTestIo();

    expect(await runCli(["run", "relative.yaml"], io, store)).toBe(1);
    expect(stderrLines[0]).toContain("must be absolute");

    expect(await runCli(["add", "relative.yaml"], io, store)).toBe(1);
    expect(await runCli(["nodes", "add", "relative-dir"], io, store)).toBe(1);
  });

  it("supports add, run, logs, nodes, and remove with human-readable output", async () => {
    const store = new RegistryStore(notchHome);

    const addIo = createTestIo();
    expect(await runCli(["add", workflowPath], addIo.io, store)).toBe(0);
    expect(addIo.stdoutLines[0]).toContain('Added workflow "demo-flow"');

    const runIo = createTestIo();
    expect(await runCli(["run", workflowPath], runIo.io, store)).toBe(0);
    expect(runIo.stdoutLines[0]).toContain('Workflow "demo-flow" completed');
    expect(runIo.stdoutLines.join("\n")).toContain("Hello Ada");

    const logsIo = createTestIo();
    expect(await runCli(["logs", "demo-flow"], logsIo.io, store)).toBe(0);
    expect(logsIo.stdoutLines.join("\n")).toContain("[Shape]");

    const nodesIo = createTestIo();
    expect(await runCli(["nodes", "list"], nodesIo.io, store)).toBe(0);
    expect(nodesIo.stdoutLines.join("\n")).toContain("httpRequest");

    const rmIo = createTestIo();
    expect(await runCli(["remove", "demo-flow"], rmIo.io, store)).toBe(0);
    expect(rmIo.stdoutLines[0]).toContain('Removed workflow "demo-flow"');
  });

  it("starts DaemonServer on 127.0.0.1 and serves webhook routes", async () => {
    const store = new RegistryStore(notchHome);
    const hookFlowPath = join(tempRoot, "hook.yaml");
    await Bun.write(
      hookFlowPath,
      `name: hook-flow
nodes:
  - name: Hook
    type: webhook
    params:
      path: /hooks/ping
      authType: bearer
      secret: s3cr3t
connections: []
`,
    );

    await store.addWorkflow("hook-flow", hookFlowPath);
    const daemon = new DaemonServer({ port: 0, store });
    const started = await daemon.start();

    try {
      const unauth = await fetch(
        `http://127.0.0.1:${started.port}/hooks/ping`,
        { method: "POST" },
      );
      expect(unauth.status).toBe(401);

      const ok = await fetch(`http://127.0.0.1:${started.port}/hooks/ping`, {
        method: "POST",
        headers: {
          authorization: "Bearer s3cr3t",
          "content-type": "application/json",
        },
        body: JSON.stringify({ ping: true }),
      });
      expect(ok.status).toBe(200);

      const wfIo = createTestIo();
      expect(await runCli(["workflow"], wfIo.io, store)).toBe(0);
      expect(wfIo.stdoutLines.join("\n")).toContain("hook-flow");
      expect(wfIo.stdoutLines.join("\n")).toContain("webhook /hooks/ping");

      const wfInfoIo = createTestIo();
      expect(
        await runCli(["workflow", "info", "hook-flow"], wfInfoIo.io, store),
      ).toBe(0);
      expect(wfInfoIo.stdoutLines.join("\n")).toContain(
        "webhooks: /hooks/ping",
      );
    } finally {
      await daemon.stop();
    }

    const verIo = createTestIo();
    expect(await runCli(["--version"], verIo.io, store)).toBe(0);
    expect(verIo.stdoutLines[0]).toMatch(/^notch \d+\.\d+\.\d+/);

    const offlineIo = createTestIo();
    expect(await runCli(["workflow"], offlineIo.io, store)).toBe(1);
    expect(offlineIo.stderrLines[0]).toContain("daemon is not running");
  });

  it("loads secrets.yaml into $secrets/$creds and redacts secret values in logs", async () => {
    const store = new RegistryStore(notchHome);
    await Bun.write(
      store.secretsPath,
      `github:
  token: ghp_supersecretvalue999
`,
    );

    const secretFlowPath = join(tempRoot, "secret-flow.yaml");
    const secretLogPath = join(tempRoot, "secret-flow.log");
    await Bun.write(
      secretFlowPath,
      `name: secret-flow
log: ${secretLogPath}
nodes:
  - name: Start
    type: manual
  - name: CheckSecret
    type: if
    params:
      condition: "={{ $secrets.github.token === 'ghp_supersecretvalue999' && $creds.github.token === 'ghp_supersecretvalue999' }}"
connections:
  - from: Start
    to: CheckSecret
`,
    );

    const ioRes = createTestIo();
    expect(await runCli(["run", secretFlowPath], ioRes.io, store)).toBe(0);

    const logText = await Bun.file(secretLogPath).text();
    expect(logText).toContain("[CheckSecret]");
    expect(logText).not.toContain("ghp_supersecretvalue999");
  });
});
