import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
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

describe("@notch/cli Registry & Security", () => {
  let tempRoot = "";
  let store: RegistryStore;

  beforeEach(async () => {
    tempRoot = join(
      tmpdir(),
      `notch-registry-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("enforces absolute paths on run, workflow add, and local nodes install", async () => {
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

  it("handles concurrent registry writes and preserves corrupt registry.json (T-301)", async () => {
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

  it("loads secrets.yaml into $secrets/$creds and redacts secret values in logs", async () => {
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
});
