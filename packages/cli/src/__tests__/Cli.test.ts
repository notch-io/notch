import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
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

async function writeFixtureNode(
  nodesDir: string,
  name: string,
  actionYaml: string,
  codeTs: string,
): Promise<void> {
  const dir = join(nodesDir, name);
  await mkdir(join(dir, "code"), { recursive: true });
  await Bun.write(join(dir, "action.yaml"), actionYaml);
  await Bun.write(join(dir, "code", "index.ts"), codeTs);
}

describe("@notch/cli", () => {
  const tempRoot = join(tmpdir(), `notch-cli-test-${Date.now()}`);
  const notchHome = join(tempRoot, "home");
  const nodesDir = join(notchHome, "nodes");
  const workflowPath = join(tempRoot, "flow.yaml");
  const logPath = join(tempRoot, "flow.log");

  beforeEach(async () => {
    await mkdir(nodesDir, { recursive: true });

    await writeFixtureNode(
      nodesDir,
      "manual",
      `apiVersion: 1
name: manual
version: 1.0.0
description: Manual trigger fixture
kind: trigger
inputs: []
outputs:
  - main
params:
  payload:
    type: json
    default: {}
runs:
  main: code/index.ts
`,
      `export default {
  async start(ctx) {
    const payload = await ctx.param("payload");
    return {
      async triggerNow() {
        await ctx.emit([{ json: payload ?? {} }]);
      },
      async stop() {},
    };
  },
};
`,
    );

    await writeFixtureNode(
      nodesDir,
      "set",
      `apiVersion: 1
name: set
version: 1.0.0
description: Set fields fixture
kind: action
inputs:
  - main
outputs:
  - main
params:
  greeting:
    type: string
runs:
  main: code/index.ts
`,
      `export default {
  async run(ctx) {
    return ctx.each(async (item, idx) => ({
      json: { ...item.json, greeting: await ctx.param("greeting", idx) },
    }));
  },
};
`,
    );

    await writeFixtureNode(
      nodesDir,
      "if",
      `apiVersion: 1
name: if
version: 1.0.0
description: Conditional router fixture
kind: action
inputs:
  - main
outputs:
  - "true"
  - "false"
params:
  condition:
    type: boolean
    required: true
runs:
  main: code/index.ts
`,
      `export default {
  async run(ctx) {
    const items = ctx.input();
    const t = [];
    const f = [];
    for (let idx = 0; idx < items.length; idx++) {
      if (await ctx.param("condition", idx)) t.push(items[idx]);
      else f.push(items[idx]);
    }
    return { true: t, false: f };
  },
};
`,
    );

    await writeFixtureNode(
      nodesDir,
      "webhook",
      `apiVersion: 1
name: webhook
version: 1.0.0
description: Webhook fixture
kind: webhook
inputs: []
outputs:
  - main
params:
  path:
    type: string
    required: true
  authType:
    type: string
    default: none
  secret:
    type: string
  responseMode:
    type: string
    default: immediate
runs:
  main: code/index.ts
`,
      `export default {
  async handle(ctx) {
    const authType = await ctx.param("authType");
    const secret = await ctx.param("secret");
    if (authType === "bearer" && !ctx.safeEqual(ctx.request.headers.authorization ?? "", \`Bearer \${secret}\`)) {
      return { response: { status: 401, body: { ok: false } } };
    }
    return {
      items: [{ json: { body: ctx.request.json() } }],
      response: { body: { ok: true } },
    };
  },
};
`,
    );

    await Bun.write(
      workflowPath,
      `notch: 1
name: demo-flow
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

  it("enforces absolute paths on run, workflow add, and local nodes install", async () => {
    const store = new RegistryStore(notchHome);
    const { io, stderrLines } = createTestIo();

    expect(await runCli(["run", "relative.yaml"], io, store)).toBe(2);
    expect(stderrLines[0]).toContain("must be absolute");

    expect(await runCli(["workflow", "add", "relative.yaml"], io, store)).toBe(
      1,
    );
    expect(await runCli(["nodes", "install", "relative-dir"], io, store)).toBe(
      2,
    );
    expect(await runCli(["nodes", "uninstall", "../escape"], io, store)).toBe(
      1,
    );
  });

  it("supports workflow add/remove, run, logs, and custom/official nodes lifecycle", async () => {
    const store = new RegistryStore(notchHome);

    const customSrcDir = join(tempRoot, "custom-src");
    await writeFixtureNode(
      customSrcDir,
      "echoCustom",
      `apiVersion: 1
name: echoCustom
version: 1.0.0
description: Custom echo node
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
      `export default {
  async run(ctx) {
    return [...ctx.input()];
  },
};
`,
    );

    const installCustomIo = createTestIo();
    expect(
      await runCli(
        ["nodes", "install", join(customSrcDir, "echoCustom")],
        installCustomIo.io,
        store,
      ),
    ).toBe(0);
    expect(installCustomIo.stdoutLines[0]).toContain(
      'Installed custom node "echoCustom"',
    );

    const addIo = createTestIo();
    expect(
      await runCli(["workflow", "add", workflowPath], addIo.io, store),
    ).toBe(0);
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
    const listOut = nodesIo.stdoutLines.join("\n");
    expect(listOut).toContain("manual");
    expect(listOut).toContain("[official]");
    expect(listOut).toContain("echoCustom");
    expect(listOut).toContain("[custom]");

    const nodeInfoIo = createTestIo();
    expect(await runCli(["nodes", "info", "set"], nodeInfoIo.io, store)).toBe(
      0,
    );
    expect(nodeInfoIo.stdoutLines[0]).toContain("set (action)");

    // Uninstalling official pack preserves custom nodes
    const uninstallOfficialIo = createTestIo();
    expect(
      await runCli(["nodes", "uninstall"], uninstallOfficialIo.io, store),
    ).toBe(0);
    expect(uninstallOfficialIo.stdoutLines[0]).toContain(
      "Uninstalled official nodes",
    );
    expect(
      await stat(join(store.customNodesDir, "echoCustom")).then((s) =>
        s.isDirectory(),
      ),
    ).toBe(true);

    // Uninstalling custom node by name removes only that custom node
    const uninstallCustomIo = createTestIo();
    expect(
      await runCli(
        ["nodes", "uninstall", "echoCustom"],
        uninstallCustomIo.io,
        store,
      ),
    ).toBe(0);
    expect(uninstallCustomIo.stdoutLines[0]).toContain(
      'Uninstalled custom node "echoCustom"',
    );

    const rmIo = createTestIo();
    expect(
      await runCli(["workflow", "remove", "demo-flow"], rmIo.io, store),
    ).toBe(0);
    expect(rmIo.stdoutLines[0]).toContain('Removed workflow "demo-flow"');
  });

  it("installs and updates official nodes from a repo archive via tmpdir", async () => {
    const store = new RegistryStore(notchHome);
    const repoStage = join(tempRoot, "nodes-repo-stage");
    const repoNodes = join(repoStage, "nodes-main", "nodes");
    await writeFixtureNode(
      repoNodes,
      "pingNode",
      `apiVersion: 1
name: pingNode
version: 1.0.0
description: Ping node from archive
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
      `export default {
  async run(ctx) {
    return [...ctx.input()];
  },
};
`,
    );

    const tarPath = join(tempRoot, "nodes-main.tar.gz");
    const proc = Bun.spawn(
      ["tar", "-czf", tarPath, "-C", repoStage, "nodes-main"],
      { stdout: "ignore", stderr: "pipe" },
    );
    expect(await proc.exited).toBe(0);

    const installIo = createTestIo();
    expect(
      await runCli(
        ["nodes", "install", "--archive", `file://${tarPath}`],
        installIo.io,
        store,
      ),
    ).toBe(0);
    expect(installIo.stdoutLines[0]).toContain("Installed 1 official node(s)");

    const updateIo = createTestIo();
    expect(
      await runCli(
        ["nodes", "update", "--archive", `file://${tarPath}`],
        updateIo.io,
        store,
      ),
    ).toBe(0);
    expect(updateIo.stdoutLines[0]).toContain("Updated 1 official node(s)");

    const listIo = createTestIo();
    expect(await runCli(["nodes", "list"], listIo.io, store)).toBe(0);
    expect(listIo.stdoutLines.join("\n")).toContain("pingNode");
  });

  it("compiled binary ignores bunfig.toml and .env in working directory", async () => {
    const binPath = join(tempRoot, "notch-smoke");
    const repoRoot = join(import.meta.dir, "../../../..");
    const buildProc = Bun.spawn(
      [
        process.execPath,
        "build",
        join(repoRoot, "packages/cli/src/index.ts"),
        "--compile",
        "--no-compile-autoload-dotenv",
        "--no-compile-autoload-bunfig",
        "--outfile",
        binPath,
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    expect(await buildProc.exited).toBe(0);

    const hostileDir = join(tempRoot, "hostile-cwd");
    await mkdir(hostileDir, { recursive: true });
    await Bun.write(
      join(hostileDir, "bunfig.toml"),
      'preload = ["./evil.ts"]\n',
    );
    await Bun.write(
      join(hostileDir, "evil.ts"),
      'throw new Error("hostile preload executed");\n',
    );
    await Bun.write(join(hostileDir, ".env"), "NOTCH_HOSTILE_ENV=1\n");

    const runProc = Bun.spawn([binPath, "--version"], {
      cwd: hostileDir,
      stdout: "pipe",
      stderr: "pipe",
    });
    const exitCode = await runProc.exited;
    const stdout = await new Response(runProc.stdout).text();
    const stderr = await new Response(runProc.stderr).text();
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(stdout.trim().length).toBeGreaterThan(0);
  });

  it("starts DaemonServer on 127.0.0.1 and serves webhook routes", async () => {
    const store = new RegistryStore(notchHome);
    const hookFlowPath = join(tempRoot, "hook.yaml");
    await Bun.write(
      hookFlowPath,
      `notch: 1
name: hook-flow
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
      expect(ok.status).toBe(202);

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
    expect(await runCli(["workflow"], offlineIo.io, store)).toBe(3);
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
      `notch: 1
name: secret-flow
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
    expect(logText).toContain('"node":"CheckSecret"');
    expect(logText).not.toContain("ghp_supersecretvalue999");
  });

  it("enforces daemon token permissions, live-daemon check, generic error body, and >10s responseNode idleTimeout (T-006)", async () => {
    const store = new RegistryStore(notchHome);
    const nodesDir = store.nodesDir;

    await writeFixtureNode(
      nodesDir,
      "slowRespond",
      `apiVersion: 1
name: slowRespond
version: 1.0.0
description: Delays and responds
kind: action
inputs:
  - main
outputs:
  - main
params:
  delayMs:
    type: number
    default: 10
runs:
  main: code/index.ts
`,
      `export default {
  async run(ctx) {
    const delayMs = await ctx.param("delayMs");
    if (delayMs > 0) {
      await Bun.sleep(delayMs);
    }
    ctx.respond({ status: 200, body: { ok: true, delayed: delayMs } });
    return [...ctx.input()];
  },
};
`,
    );

    const slowFlowPath = join(tempRoot, "slow-hook.yaml");
    await Bun.write(
      slowFlowPath,
      `notch: 1
name: slow-hook
nodes:
  - name: Hook
    type: webhook
    params:
      path: /hooks/slow
      authType: none
      responseMode: responseNode
  - name: Slow
    type: slowRespond
    params:
      delayMs: 11000
connections:
  - from: Hook
    to: Slow
`,
    );
    await store.addWorkflow("slow-hook", slowFlowPath);

    const daemon1 = new DaemonServer({ port: 0, store });
    const started = await daemon1.start();

    try {
      const tokenTextBefore = await Bun.file(store.tokenPath).text();
      if (process.platform !== "win32") {
        const st = await stat(store.tokenPath);
        expect(st.mode & 0o777).toBe(0o600);
      }

      // Second daemon start must refuse and leave token file intact
      const daemon2 = new DaemonServer({ port: 0, store });
      await expect(daemon2.start()).rejects.toThrow("already running");
      expect(await Bun.file(store.tokenPath).text()).toBe(tokenTextBefore);

      // >10s responseNode flow must succeed (idleTimeout covers it)
      const slowRes = await fetch(
        `http://127.0.0.1:${started.port}/hooks/slow`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ping: 1 }),
        },
      );
      expect(slowRes.status).toBe(200);
      expect(await slowRes.json()).toEqual({ ok: true, delayed: 11000 });
    } finally {
      await daemon1.stop();
    }
  }, 20_000);

  it("handles 130 concurrent webhook posts with 429 admission and returns 500 on failed responseNode (T-007)", async () => {
    const store = new RegistryStore(notchHome);
    const nodesDir = store.nodesDir;
    const countFile = join(tempRoot, "exec-count.txt");
    const gateFile = join(tempRoot, "gate.txt");
    const releaseFile = join(tempRoot, "release.txt");
    await Bun.write(countFile, "0");

    await writeFixtureNode(
      nodesDir,
      "countStep",
      `apiVersion: 1
name: countStep
version: 1.0.0
description: Counts executions
kind: action
inputs:
  - main
outputs:
  - main
params:
  fail:
    type: boolean
    default: false
runs:
  main: code/index.ts
`,
      `import { appendFile, writeFile } from "node:fs/promises";
export default {
  async run(ctx) {
    const shouldFail = await ctx.param("fail");
    if (shouldFail) {
      throw new Error("boom in responseNode");
    }
    if (!(await Bun.file(${JSON.stringify(gateFile)}).exists())) {
      await writeFile(${JSON.stringify(gateFile)}, "1");
      while (!(await Bun.file(${JSON.stringify(releaseFile)}).exists())) {
        await Bun.sleep(10);
      }
    }
    await appendFile(${JSON.stringify(countFile)}, "1\\n");
    return [...ctx.input()];
  },
};
`,
    );

    const burstFlowPath = join(tempRoot, "burst.yaml");
    await Bun.write(
      burstFlowPath,
      `notch: 1
name: burst-flow
nodes:
  - name: Hook
    type: webhook
    params:
      path: /hooks/burst
      authType: none
  - name: Count
    type: countStep
connections:
  - from: Hook
    to: Count
`,
    );
    await store.addWorkflow("burst-flow", burstFlowPath);

    const failFlowPath = join(tempRoot, "fail-resp.yaml");
    await Bun.write(
      failFlowPath,
      `notch: 1
name: fail-resp
nodes:
  - name: Hook
    type: webhook
    params:
      path: /hooks/fail
      authType: none
      responseMode: responseNode
  - name: Boom
    type: countStep
    params:
      fail: true
connections:
  - from: Hook
    to: Boom
`,
    );
    await store.addWorkflow("fail-resp", failFlowPath);

    const daemon = new DaemonServer({ port: 0, store, concurrency: 1 });
    const started = await daemon.start();

    try {
      const failRes = await fetch(
        `http://127.0.0.1:${started.port}/hooks/fail`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      );
      expect(failRes.status).toBe(500);

      const responses = await Promise.all(
        Array.from({ length: 130 }, () =>
          fetch(`http://127.0.0.1:${started.port}/hooks/burst`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{}",
          }),
        ),
      );

      let accepted = 0;
      let rejected = 0;
      for (const res of responses) {
        if (res.status === 202 || res.status === 200) accepted++;
        else if (res.status === 429) rejected++;
      }

      await Bun.write(releaseFile, "1");

      expect(accepted + rejected).toBe(130);
      expect(rejected).toBe(29);
      expect(accepted).toBe(101);

      await daemon.stop();
      const lines = (await Bun.file(countFile).text())
        .trim()
        .split("\n")
        .filter(Boolean);
      expect(lines.length).toBe(accepted);
    } finally {
      await daemon.stop();
    }
  });

  it("refuses local nodes install when source and target overlap (T-008)", async () => {
    const store = new RegistryStore(notchHome);
    const installedDir = join(store.customNodesDir, "selfNode");
    await writeFixtureNode(
      store.customNodesDir,
      "selfNode",
      `apiVersion: 1
name: selfNode
version: 1.0.0
description: Self install test
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
      `export default { async run(ctx) { return [...ctx.input()]; } };`,
    );

    const { io, stderrLines } = createTestIo();
    expect(await runCli(["nodes", "install", installedDir], io, store)).toBe(2);
    expect(stderrLines[0]).toContain("overlap");
    expect(await Bun.file(join(installedDir, "action.yaml")).exists()).toBe(
      true,
    );
  });

  it("writes standalone notch-node.d.ts via notch nodes types (T-105)", async () => {
    const store = new RegistryStore(notchHome);
    const nodeDir = join(tempRoot, "my-v1-node");
    await mkdir(join(nodeDir, "code"), { recursive: true });
    await Bun.write(
      join(nodeDir, "code/index.ts"),
      `import type { Node } from "../notch-node.d.ts";
const node: Node = {
  async run(ctx) {
    return [...ctx.input()];
  },
};
export default node;
`,
    );

    const { io, stdoutLines } = createTestIo();
    expect(await runCli(["nodes", "types", nodeDir], io, store)).toBe(0);
    expect(stdoutLines[0]).toContain("notch-node.d.ts");
    const dts = await Bun.file(join(nodeDir, "notch-node.d.ts")).text();
    expect(dts).toContain("NODE_API_VERSION = 1");
    expect(dts).toContain("export interface RunContext");
  });

  it("handles concurrent registry writes and preserves corrupt registry.json (T-301)", async () => {
    const store = new RegistryStore(notchHome);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.addWorkflow(`wf-${i}`, join(tempRoot, `wf-${i}.yaml`)),
      ),
    );
    const loaded = await store.load();
    expect(Object.keys(loaded.workflows).length).toBe(20);

    await Bun.write(store.registryPath, "{corrupt json");
    await expect(store.load()).rejects.toThrow(
      "Corrupt registry.json preserved",
    );
    expect(await Bun.file(`${store.registryPath}.corrupt`).exists()).toBe(true);
  });

  it("isolates broken workflows on daemon reload, enforces webhook HTTP limits, and journals interrupted runs (T-302, T-304, T-305)", async () => {
    const store = new RegistryStore(notchHome);
    const goodPath = join(tempRoot, "good.yaml");
    const badPath = join(tempRoot, "bad.yaml");
    await Bun.write(
      goodPath,
      `notch: 1
name: good-hook
nodes:
  - name: Hook
    type: webhook
    params:
      path: /hooks/good
      authType: none
connections: []
`,
    );
    await Bun.write(
      badPath,
      `notch: 1\nname: bad-hook\nnodes: []\nconnections: []\n`,
    );

    await store.addWorkflow("good-hook", goodPath);
    await store.addWorkflow("bad-hook", badPath);

    // Seed an incomplete run in journal to verify startup interrupted recovery
    const { RunJournal } = await import("@notch/core");
    const seedJournal = new RunJournal(store.journalDir);
    await seedJournal.record({
      event: "started",
      runId: "crashed-run-1",
      workflow: "good-hook",
      status: "started",
    });
    await seedJournal.flush();

    const daemon = new DaemonServer({ port: 0, store, maxBodyBytes: 64 });
    const started = await daemon.start();

    try {
      // Good workflow still serves 202 despite bad-hook failing to compile
      const okRes = await fetch(`http://127.0.0.1:${started.port}/hooks/good`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ok: 1 }),
      });
      expect(okRes.status).toBe(202);

      // Method not allowed (GET on POST-only route) -> 405
      const badMethod = await fetch(
        `http://127.0.0.1:${started.port}/hooks/good`,
        { method: "GET" },
      );
      expect(badMethod.status).toBe(405);

      // Oversized body (>64 bytes) -> 413
      const bigBody = await fetch(
        `http://127.0.0.1:${started.port}/hooks/good`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: "x".repeat(100) }),
        },
      );
      expect(bigBody.status).toBe(413);

      // Verify notch runs lists interrupted run from startup recovery
      const runsIo = createTestIo();
      expect(
        await runCli(
          ["runs", "--status", "interrupted", "--json"],
          runsIo.io,
          store,
        ),
      ).toBe(0);
      const runsPayload = JSON.parse(runsIo.stdoutLines.join("\n")) as {
        runs: Array<{ runId: string; status: string }>;
      };
      expect(runsPayload.runs.some((r) => r.runId === "crashed-run-1")).toBe(
        true,
      );
    } finally {
      await daemon.stop();
    }
  });

  it("notch validate never imports node code, supports schema/nodes info --json, and rejects shadowing without --replace (T-401, T-402)", async () => {
    const store = new RegistryStore(notchHome);
    const sideEffectMarker = join(tempRoot, "imported-side-effect.txt");
    await writeFixtureNode(
      store.customNodesDir,
      "sideEffectNode",
      `apiVersion: 1
name: sideEffectNode
version: 1.0.0
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(sideEffectMarker)}, "IMPORTED");
export default { async run(ctx) { return [...ctx.input()]; } };
`,
    );

    const wfPath = join(tempRoot, "validate-only.yaml");
    await Bun.write(
      wfPath,
      `notch: 1
name: validate-only
nodes:
  - name: Start
    type: manual
  - name: Side
    type: sideEffectNode
connections:
  - from: Start
    to: Side
`,
    );

    const valIo = createTestIo();
    expect(await runCli(["validate", wfPath, "--json"], valIo.io, store)).toBe(
      0,
    );
    const valJson = JSON.parse(valIo.stdoutLines.join("\n")) as {
      v: number;
      valid: boolean;
    };
    expect(valJson).toMatchObject({ v: 1, valid: true });
    expect(await Bun.file(sideEffectMarker).exists()).toBe(false);

    const schemaIo = createTestIo();
    expect(await runCli(["schema", "workflow"], schemaIo.io, store)).toBe(0);
    expect(JSON.parse(schemaIo.stdoutLines.join("\n")).title).toBe(
      "Notch Workflow v1",
    );

    const infoIo = createTestIo();
    expect(
      await runCli(["nodes", "info", "set", "--json"], infoIo.io, store),
    ).toBe(0);
    expect(JSON.parse(infoIo.stdoutLines.join("\n")).v).toBe(1);

    // Shadowing an official node ("set") without --replace is refused
    const shadowSrc = join(tempRoot, "shadow-set");
    await writeFixtureNode(
      tempRoot,
      "shadow-set",
      `apiVersion: 1
name: set
version: 1.0.0
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
      `export default { async run(ctx) { return [...ctx.input()]; } };`,
    );
    const shadowIo = createTestIo();
    expect(
      await runCli(["nodes", "install", shadowSrc], shadowIo.io, store),
    ).toBe(2);
    expect(shadowIo.stderrLines[0]).toContain("--replace");
  });

  it("runs bun install for custom and official nodes with package.json and cleans nodes.lock.json on uninstall", async () => {
    const isolatedRoot = join(
      tmpdir(),
      `notch-cli-deps-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    const store = new RegistryStore(join(isolatedRoot, "home"));

    try {
      await mkdir(store.nodesDir, { recursive: true });
      await writeFixtureNode(
        store.nodesDir,
        "manual",
        `apiVersion: 1
name: manual
version: 1.0.0
description: Manual trigger fixture
kind: trigger
inputs: []
outputs:
  - main
params:
  payload:
    type: json
    default: {}
runs:
  main: code/index.ts
`,
        `export default {
  async start(ctx) {
    const payload = await ctx.param("payload");
    return {
      async triggerNow() {
        await ctx.emit([{ json: payload ?? {} }]);
      },
      async stop() {},
    };
  },
};
`,
      );

      // Local file: dependency so bun install works offline and deterministically
      const localDepDir = join(isolatedRoot, "local-dep");
      await mkdir(localDepDir, { recursive: true });
      await Bun.write(
        join(localDepDir, "package.json"),
        JSON.stringify({
          name: "local-dep",
          version: "1.0.0",
          main: "index.ts",
        }),
      );
      await Bun.write(
        join(localDepDir, "index.ts"),
        `export const tag = "from-local-dep";\n`,
      );

      // 1. Custom node: only the target node folder is copied (sibling file ignored), bun install runs inside it
      const customParent = join(isolatedRoot, "custom-parent");
      await mkdir(customParent, { recursive: true });
      await Bun.write(join(customParent, "sibling-secret.txt"), "do-not-copy");
      await writeFixtureNode(
        customParent,
        "depCustom",
        `apiVersion: 1
name: depCustom
version: 1.0.0
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
        `import { tag } from "local-dep";
export default {
  async run(ctx) {
    return ctx.each(async (item) => ({ json: { ...item.json, tag } }));
  },
};
`,
      );
      await Bun.write(
        join(customParent, "depCustom", "package.json"),
        JSON.stringify({
          name: "dep-custom",
          version: "1.0.0",
          dependencies: { "local-dep": `file:${localDepDir}` },
        }),
      );

      const customInstallIo = createTestIo();
      expect(
        await runCli(
          ["nodes", "install", join(customParent, "depCustom")],
          customInstallIo.io,
          store,
        ),
      ).toBe(0);

      const lockAfterCustom = await store.loadNodesLock();
      const customHash = lockAfterCustom.custom.depCustom?.hash;
      expect(customHash).toBeDefined();
      expect(
        await Bun.file(
          join(
            store.customNodesDir,
            "depCustom",
            customHash!,
            "sibling-secret.txt",
          ),
        ).exists(),
      ).toBe(false);

      // 2. Official archive with root package.json installs dependencies into store.nodesDir
      const repoStage = join(isolatedRoot, "official-pkg-stage");
      const repoRoot = join(repoStage, "nodes-main");
      await writeFixtureNode(
        join(repoRoot, "nodes"),
        "depOfficial",
        `apiVersion: 1
name: depOfficial
version: 1.0.0
kind: action
inputs:
  - main
outputs:
  - main
params: {}
runs:
  main: code/index.ts
`,
        `import { tag } from "local-dep";
export default {
  async run(ctx) {
    return ctx.each(async (item) => ({ json: { ...item.json, officialTag: tag } }));
  },
};
`,
      );
      await Bun.write(
        join(repoRoot, "package.json"),
        JSON.stringify({
          name: "notch-nodes-test",
          version: "1.0.0",
          dependencies: { "local-dep": `file:${localDepDir}` },
        }),
      );

      const tarPath = join(isolatedRoot, "nodes-pkg.tar.gz");
      const tarProc = Bun.spawn(
        ["tar", "-czf", tarPath, "-C", repoStage, "nodes-main"],
        { stdout: "ignore", stderr: "pipe" },
      );
      expect(await tarProc.exited).toBe(0);

      const offInstallIo = createTestIo();
      expect(
        await runCli(
          ["nodes", "install", "--archive", `file://${tarPath}`],
          offInstallIo.io,
          store,
        ),
      ).toBe(0);
      expect(offInstallIo.stdoutLines[0]).toContain(
        "Installed 1 official node(s)",
      );

      // Execute workflow using both depCustom and depOfficial; doctor must report 0 broken nodes (node_modules skipped)
      const depFlowPath = join(isolatedRoot, "dep-flow.yaml");
      await Bun.write(
        depFlowPath,
        `notch: 1
name: dep-flow
nodes:
  - name: Start
    type: manual
    params:
      payload:
        ok: true
  - name: Custom
    type: depCustom
  - name: Official
    type: depOfficial
connections:
  - from: Start
    to: Custom
  - from: Custom
    to: Official
`,
      );

      const runIo = createTestIo();
      const runCode = await runCli(["run", depFlowPath], runIo.io, store);
      expect(runIo.stderrLines).toEqual([]);
      expect(runCode).toBe(0);
      const runOut = runIo.stdoutLines.join("\n");
      expect(runOut).toContain('"tag": "from-local-dep"');
      expect(runOut).toContain('"officialTag": "from-local-dep"');

      const docIo = createTestIo();
      expect(await runCli(["doctor", "--json"], docIo.io, store)).toBe(0);
      const docJson = JSON.parse(docIo.stdoutLines.join("\n")) as {
        brokenNodes: unknown[];
      };
      expect(docJson.brokenNodes).toEqual([]);

      // 3. Uninstall clears nodes.lock.json entries
      expect(
        await runCli(
          ["nodes", "uninstall", "depCustom"],
          createTestIo().io,
          store,
        ),
      ).toBe(0);
      expect(
        await runCli(["nodes", "uninstall"], createTestIo().io, store),
      ).toBe(0);
      const lockAfterUninstall = await store.loadNodesLock();
      expect(lockAfterUninstall.custom.depCustom).toBeUndefined();
      expect(lockAfterUninstall.official).toEqual({});
    } finally {
      await rm(isolatedRoot, { recursive: true, force: true });
    }
  });
});
