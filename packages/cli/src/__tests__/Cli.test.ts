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
      `name: manual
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
  async trigger() {
    const payload = this.getNodeParameter("payload", 0, {});
    this.emit([[{ json: payload }]]);
    return { closeFunction: async () => {} };
  },
};
`,
    );

    await writeFixtureNode(
      nodesDir,
      "set",
      `name: set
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
  async execute() {
    const items = this.getInputData(0);
    return [
      items.map((item, idx) => ({
        json: { ...item.json, greeting: this.getNodeParameter("greeting", idx, "") },
        pairedItem: { item: idx },
      })),
    ];
  },
};
`,
    );

    await writeFixtureNode(
      nodesDir,
      "if",
      `name: if
description: Conditional router fixture
kind: router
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
  async execute() {
    const items = this.getInputData(0);
    const t = [];
    const f = [];
    for (let idx = 0; idx < items.length; idx++) {
      if (this.getNodeParameter("condition", idx)) t.push(items[idx]);
      else f.push(items[idx]);
    }
    return [t, f];
  },
};
`,
    );

    await writeFixtureNode(
      nodesDir,
      "webhook",
      `name: webhook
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
runs:
  main: code/index.ts
`,
      `export default {
  async webhook() {
    const headers = this.getHeaderData();
    const authType = this.getNodeParameter("authType", 0, "none");
    const secret = this.getNodeParameter("secret", 0, "");
    if (authType === "bearer" && headers.authorization !== \`Bearer \${secret}\`) {
      return { webhookResponse: new Response("Unauthorized", { status: 401 }) };
    }
    const body = this.getBodyData();
    return {
      workflowData: [[{ json: body }]],
      webhookResponse: new Response(JSON.stringify({ ok: true }), { status: 200 }),
    };
  },
};
`,
    );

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
      greeting: "={{ 'Hello ' + $json.user }}"
connections:
  - from: Start
    to: Shape
`,
    );
  });

  afterEach(async () => {
    delete process.env.NOTCH_NODES_ARCHIVE_URL;
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("enforces absolute paths on run, workflow add, and local nodes install", async () => {
    const store = new RegistryStore(notchHome);
    const { io, stderrLines } = createTestIo();

    expect(await runCli(["run", "relative.yaml"], io, store)).toBe(1);
    expect(stderrLines[0]).toContain("must be absolute");

    expect(await runCli(["workflow", "add", "relative.yaml"], io, store)).toBe(
      1,
    );
    expect(await runCli(["nodes", "install", "relative-dir"], io, store)).toBe(
      1,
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
      `name: echoCustom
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
  async execute() {
    return [this.getInputData(0)];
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
      `name: pingNode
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
  async execute() {
    return [this.getInputData(0)];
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

    process.env.NOTCH_NODES_ARCHIVE_URL = `file://${tarPath}`;

    const installIo = createTestIo();
    expect(await runCli(["nodes", "install"], installIo.io, store)).toBe(0);
    expect(installIo.stdoutLines[0]).toContain("Installed 1 official node(s)");

    const updateIo = createTestIo();
    expect(await runCli(["nodes", "update"], updateIo.io, store)).toBe(0);
    expect(updateIo.stdoutLines[0]).toContain("Updated 1 official node(s)");

    const listIo = createTestIo();
    expect(await runCli(["nodes", "list"], listIo.io, store)).toBe(0);
    expect(listIo.stdoutLines.join("\n")).toContain("pingNode");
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
