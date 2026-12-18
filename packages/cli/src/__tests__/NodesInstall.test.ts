import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ICliIo, runCli } from "../commands/index.ts";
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

describe("@notch/cli Nodes Install & Validation", () => {
  let tempRoot = "";
  let store: RegistryStore;

  beforeEach(async () => {
    tempRoot = join(
      tmpdir(),
      `notch-nodes-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    );
    store = new RegistryStore(join(tempRoot, "home"));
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

    await writeFixtureNode(
      store.nodesDir,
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
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("supports workflow add/remove, run, logs, and custom/official nodes lifecycle", async () => {
    const workflowPath = join(tempRoot, "flow.yaml");
    const logPath = join(tempRoot, "flow.log");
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

    expect(
      await runCli(["workflow", "add", workflowPath], createTestIo().io, store),
    ).toBe(0);

    const runIo = createTestIo();
    expect(await runCli(["run", workflowPath], runIo.io, store)).toBe(0);
    expect(runIo.stdoutLines.join("\n")).toContain("Hello Ada");

    const logsIo = createTestIo();
    expect(await runCli(["logs", "demo-flow"], logsIo.io, store)).toBe(0);
    expect(logsIo.stdoutLines.join("\n")).toContain("[Shape]");

    expect(await runCli(["nodes", "uninstall"], createTestIo().io, store)).toBe(
      0,
    );
    expect(
      await stat(join(store.customNodesDir, "echoCustom")).then((s) =>
        s.isDirectory(),
      ),
    ).toBe(true);

    expect(
      await runCli(
        ["nodes", "uninstall", "echoCustom"],
        createTestIo().io,
        store,
      ),
    ).toBe(0);
    expect(
      await runCli(
        ["workflow", "remove", "demo-flow"],
        createTestIo().io,
        store,
      ),
    ).toBe(0);
  });

  it("installs and updates official nodes from a repo archive via tmpdir", async () => {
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
  });

  it("refuses local nodes install when source and target overlap (T-008)", async () => {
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

  it("notch validate never imports node code and rejects shadowing without --replace (T-401, T-402)", async () => {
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
    const localDepDir = join(tempRoot, "local-dep");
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
    const customParent = join(tempRoot, "custom-parent");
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

    expect(
      await runCli(
        ["nodes", "install", join(customParent, "depCustom")],
        createTestIo().io,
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
    const repoStage = join(tempRoot, "official-pkg-stage");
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

    const tarPath = join(tempRoot, "nodes-pkg.tar.gz");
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

    const depFlowPath = join(tempRoot, "dep-flow.yaml");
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
    expect(await runCli(["nodes", "uninstall"], createTestIo().io, store)).toBe(
      0,
    );
    const lockAfterUninstall = await store.loadNodesLock();
    expect(lockAfterUninstall.custom.depCustom).toBeUndefined();
    expect(lockAfterUninstall.official).toEqual({});
  });
});
