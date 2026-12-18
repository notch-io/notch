import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunJournal } from "@notch/core";
import { type ICliIo, runCli } from "../commands/index.ts";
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

describe("@notch/cli DaemonServer", () => {
  let tempRoot = "";
  let store: RegistryStore;

  beforeEach(async () => {
    tempRoot = join(
      tmpdir(),
      `notch-daemon-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    store = new RegistryStore(join(tempRoot, "home"));
    await mkdir(store.nodesDir, { recursive: true });

    await writeFixtureNode(
      store.nodesDir,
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
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("starts DaemonServer on 127.0.0.1 and serves webhook routes", async () => {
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

    const offlineIo = createTestIo();
    expect(await runCli(["workflow"], offlineIo.io, store)).toBe(3);
    expect(offlineIo.stderrLines[0]).toContain("daemon is not running");
  });

  it("enforces daemon token permissions, live-daemon check, and >10s responseNode idleTimeout (T-006)", async () => {
    await writeFixtureNode(
      store.nodesDir,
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

      const daemon2 = new DaemonServer({ port: 0, store });
      await expect(daemon2.start()).rejects.toThrow("already running");
      expect(await Bun.file(store.tokenPath).text()).toBe(tokenTextBefore);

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
    const countFile = join(tempRoot, "exec-count.txt");
    const gateFile = join(tempRoot, "gate.txt");
    const releaseFile = join(tempRoot, "release.txt");
    await Bun.write(countFile, "0");

    await writeFixtureNode(
      store.nodesDir,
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

  it("isolates broken workflows on daemon reload, enforces webhook HTTP limits, and journals interrupted runs (T-302, T-304, T-305)", async () => {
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
      const okRes = await fetch(`http://127.0.0.1:${started.port}/hooks/good`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ok: 1 }),
      });
      expect(okRes.status).toBe(202);

      const badMethod = await fetch(
        `http://127.0.0.1:${started.port}/hooks/good`,
        { method: "GET" },
      );
      expect(badMethod.status).toBe(405);

      const bigBody = await fetch(
        `http://127.0.0.1:${started.port}/hooks/good`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ data: "x".repeat(100) }),
        },
      );
      expect(bigBody.status).toBe(413);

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
});
