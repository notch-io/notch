/**
 * Human-readable CLI command dispatcher for `notch` (`run`, `serve`,
 * `workflow`, `logs`, `nodes`).
 *
 * @module @notch/cli/commands
 */

import {
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  buildSecretList,
  gcUnusedNodeHashes,
  NodeRegistry,
  queryJournalRuns,
  redactLogValue,
  redactText,
  WorkflowExecutor,
} from "@notch/core";
import { type Item, nodeApiDts } from "@notch/node-api";
import {
  compileWorkflowFromFile,
  generateActionJsonSchema,
  generateWorkflowJsonSchema,
  NotchDiagnosticError,
} from "@notch/workflow";
import cliPkg from "../../package.json";
import { DaemonServer } from "../daemon/index.ts";
import { RegistryStore } from "../registry/index.ts";

const nodesRepo = "notch-io/nodes";
const nodeNamePattern = /^[a-zA-Z0-9_-]+$/;
const gitRefPattern = /^[a-zA-Z0-9._/-]+$/;

/** Writer interface injected for testable CLI output. */
export interface ICliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const defaultIo: ICliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
};

/**
 * Executes a `notch` CLI command and returns an exit code (`0` or `1`).
 *
 * @param args - CLI arguments excluding binary and script path.
 * @param io - Optional stdout/stderr writers.
 * @param store - Optional `RegistryStore` override.
 * @returns Process exit code.
 */
export async function runCli(
  args: readonly string[],
  io: ICliIo = defaultIo,
  store: RegistryStore = new RegistryStore(),
): Promise<number> {
  const command = args[0];

  if (
    !command ||
    command === "help" ||
    command === "--help" ||
    command === "-h"
  ) {
    printHelp(io);
    return 0;
  }

  if (command === "--version" || command === "-v" || command === "version") {
    io.stdout(`notch ${cliPkg.version}`);
    return 0;
  }

  try {
    switch (command) {
      case "run":
        return await handleRun(args.slice(1), io, store);
      case "validate":
        return await handleValidate(args.slice(1), io, store);
      case "schema":
        return handleSchema(args.slice(1), io);
      case "doctor":
        return await handleDoctor(args.slice(1), io, store);
      case "serve":
        return await handleServe(args.slice(1), io, store);
      case "stop":
        return await handleStop(io, store);
      case "runs":
        return await handleRuns(args.slice(1), io, store);
      case "workflow":
        return await handleWorkflow(args.slice(1), io, store);
      case "logs":
        return await handleLogs(args.slice(1), io, store);
      case "nodes":
        return await handleNodes(args.slice(1), io, store);
      default:
        io.stderr(`Unknown command: "${command}"`);
        printHelp(io);
        return 1;
    }
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

async function createLoadedRegistry(
  store: RegistryStore,
): Promise<NodeRegistry> {
  const registry = new NodeRegistry();
  const lock = await store.loadNodesLock();
  for (const [dir, entries] of [
    [store.nodesDir, lock.official],
    [store.customNodesDir, lock.custom],
  ] as const) {
    if (await isDirectory(dir)) {
      await registry.loadSchemasDirectory(dir, entries);
    }
  }
  return registry;
}

async function listNodeDirNames(dirPath: string): Promise<Set<string>> {
  const names = new Set<string>();
  if (!(await isDirectory(dirPath))) {
    return names;
  }
  const entries = await readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      entry.name !== "node_modules"
    ) {
      names.add(entry.name);
    }
  }
  return names;
}

async function handleRun(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const workflowPath = args[0];
  if (!workflowPath) {
    io.stderr(
      "Usage: notch run <abs-workflow.yaml> [--from <node>] [--input <abs-file.json>] [--timeout <ms>]",
    );
    return 2;
  }
  if (!isAbsolute(workflowPath)) {
    io.stderr(`Workflow path must be absolute: "${workflowPath}"`);
    return 2;
  }

  const fromIdx = args.indexOf("--from");
  const legacyNodeIdx = args.indexOf("--node");
  const targetNode =
    fromIdx !== -1
      ? args[fromIdx + 1]
      : legacyNodeIdx !== -1
        ? args[legacyNodeIdx + 1]
        : undefined;

  const inputIdx = args.indexOf("--input");
  let initialData: Item[][] | undefined;
  if (inputIdx !== -1) {
    const inputPath = args[inputIdx + 1];
    if (!inputPath || !isAbsolute(inputPath)) {
      io.stderr(`--input path must be absolute: "${inputPath ?? ""}"`);
      return 2;
    }
    const parsedInput = (await Bun.file(inputPath).json()) as unknown;
    const arr = Array.isArray(parsedInput) ? parsedInput : [parsedInput];
    initialData = [
      arr.map((entry) =>
        typeof entry === "object" && entry !== null && "json" in entry
          ? (entry as Item)
          : {
              json:
                typeof entry === "object" &&
                entry !== null &&
                !Array.isArray(entry)
                  ? (entry as Item["json"])
                  : { value: entry as Item["json"][string] },
            },
      ),
    ];
  }

  const timeoutIdx = args.indexOf("--timeout");
  const timeoutMs =
    timeoutIdx !== -1 ? Number(args[timeoutIdx + 1]) : undefined;
  if (
    timeoutIdx !== -1 &&
    (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0)
  ) {
    io.stderr("--timeout must be a positive number of milliseconds");
    return 2;
  }

  const registry = await createLoadedRegistry(store);
  const creds = await store.loadSecrets();
  const secretList = buildSecretList(process.env, creds);
  let compiled;
  try {
    compiled = await compileWorkflowFromFile(workflowPath, (type) =>
      registry.getSchema(type),
    );
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : String(err));
    return 2;
  }

  const controller = new AbortController();
  const onSigInt = () => controller.abort();
  process.once("SIGINT", onSigInt);
  const signal =
    timeoutMs !== undefined
      ? AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)])
      : controller.signal;

  try {
    const engine = new WorkflowExecutor(registry);
    const result = await engine.run(compiled, {
      creds,
      homeDir: store.homeDir,
      abortSignal: signal,
      ...(targetNode !== undefined ? { startNode: targetNode } : {}),
      ...(initialData !== undefined ? { initialData } : {}),
    });

    if (!result.ok) {
      io.stderr(
        redactText(
          `Workflow "${compiled.name}" failed at node "${result.error?.node ?? "unknown"}": ${result.error?.message ?? "Unknown error"}`,
          secretList,
        ),
      );
      return 1;
    }

    const items = result.outputs.flat();
    io.stdout(
      `Workflow "${compiled.name}" completed (${result.executedNodes.length} node(s), ${items.length} output item(s)).`,
    );
    for (const item of items) {
      io.stdout(JSON.stringify(redactLogValue(item.json, secretList), null, 2));
    }
    return 0;
  } finally {
    process.off("SIGINT", onSigInt);
  }
}

async function handleValidate(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const jsonFlag = args.includes("--json");
  const workflowPath = args.find((a) => !a.startsWith("--"));
  if (!workflowPath) {
    io.stderr("Usage: notch validate <abs-workflow.yaml> [--json]");
    return 2;
  }
  if (!isAbsolute(workflowPath)) {
    const msg = `Workflow path must be absolute: "${workflowPath}"`;
    if (jsonFlag) {
      io.stdout(
        JSON.stringify({
          v: 1,
          valid: false,
          errors: [{ code: "WF_RELATIVE_PATH", message: msg }],
        }),
      );
    } else {
      io.stderr(msg);
    }
    return 2;
  }

  const registry = await createLoadedRegistry(store);
  try {
    const compiled = await compileWorkflowFromFile(workflowPath, (t) =>
      registry.getSchema(t),
    );
    if (jsonFlag) {
      io.stdout(
        JSON.stringify({
          v: 1,
          valid: true,
          workflow: compiled.name,
          nodes: compiled.nodes.size,
          startNodes: compiled.startNodes,
        }),
      );
    } else {
      io.stdout(
        `Valid workflow "${compiled.name}" (${compiled.nodes.size} node(s)).`,
      );
    }
    return 0;
  } catch (err) {
    if (err instanceof NotchDiagnosticError) {
      if (jsonFlag) {
        io.stdout(
          JSON.stringify({
            v: 1,
            valid: false,
            errors: err.errors,
          }),
        );
      } else {
        io.stderr(err.message);
      }
      return 2;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (jsonFlag) {
      io.stdout(
        JSON.stringify({
          v: 1,
          valid: false,
          errors: [{ code: "WF_VALIDATION_ERROR", message: msg }],
        }),
      );
    } else {
      io.stderr(msg);
    }
    return 2;
  }
}

function handleSchema(args: readonly string[], io: ICliIo): number {
  const target = args[0];
  if (target === "workflow") {
    io.stdout(JSON.stringify(generateWorkflowJsonSchema(), null, 2));
    return 0;
  }
  if (target === "action") {
    io.stdout(JSON.stringify(generateActionJsonSchema(), null, 2));
    return 0;
  }
  io.stderr("Usage: notch schema <workflow | action>");
  return 2;
}

async function handleDoctor(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const jsonFlag = args.includes("--json");
  const warnings: string[] = [];
  const checks: Record<string, unknown> = { homeDir: store.homeDir };

  if (process.platform !== "win32") {
    for (const [label, p, expectedMax] of [
      ["homeDir", store.homeDir, 0o700],
      ["secretsPath", store.secretsPath, 0o600],
    ] as const) {
      try {
        const st = await stat(p);
        const mode = st.mode & 0o777;
        if ((mode & ~expectedMax) !== 0) {
          warnings.push(
            `${label} (${p}) has permissive mode ${mode.toString(8)}; expected <= ${expectedMax.toString(8)}`,
          );
        }
      } catch {
        // Absent is ok
      }
    }
  }

  const registry = await createLoadedRegistry(store);
  const broken = [...registry.getBrokenNodes().entries()].map(
    ([name, error]) => ({ name, error }),
  );
  if (broken.length > 0) {
    warnings.push(`${broken.length} broken node(s) isolated`);
  }

  const daemonInfo = await readDaemonInfo(store);
  let daemonAlive = false;
  if (daemonInfo) {
    const cPort = daemonInfo.controlPort ?? daemonInfo.port!;
    try {
      const res = await fetch(`http://127.0.0.1:${cPort}/_notch/status`, {
        headers: { authorization: `Bearer ${daemonInfo.token}` },
        signal: AbortSignal.timeout(1000),
      });
      daemonAlive = res.ok;
    } catch {
      daemonAlive = false;
    }
  }

  checks.loadedNodes = registry.listSchemas().length;
  checks.brokenNodes = broken;
  checks.daemonRunning = daemonAlive;
  checks.warnings = warnings;

  if (jsonFlag) {
    io.stdout(
      JSON.stringify({ v: 1, ok: warnings.length === 0, ...checks }, null, 2),
    );
  } else {
    io.stdout(`Notch home: ${store.homeDir}`);
    io.stdout(`Loaded nodes: ${registry.listSchemas().length}`);
    io.stdout(`Daemon running: ${daemonAlive ? "yes" : "no"}`);
    for (const w of warnings) {
      io.stdout(`  WARN: ${w}`);
    }
  }
  return 0;
}

async function handleWorkflowAdd(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const workflowPath = args[0];
  if (!workflowPath) {
    io.stderr("Usage: notch workflow add <abs-workflow.yaml>");
    return 1;
  }
  if (!isAbsolute(workflowPath)) {
    io.stderr(`Workflow path must be absolute: "${workflowPath}"`);
    return 1;
  }

  const registry = await createLoadedRegistry(store);
  const compiled = await compileWorkflowFromFile(workflowPath, (type) =>
    registry.getSchema(type),
  );

  await store.addWorkflow(compiled.name, workflowPath);
  const reloaded = await notifyDaemonReload(store);

  io.stdout(
    `Added workflow "${compiled.name}" (${workflowPath})${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function handleWorkflowRemove(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const target = args[0];
  if (!target) {
    io.stderr("Usage: notch workflow remove <workflow-name-or-abs-path>");
    return 1;
  }

  const removed = await store.removeWorkflow(target);
  if (!removed) {
    io.stderr(`Workflow not found in registry: "${target}"`);
    return 1;
  }

  const reloaded = await notifyDaemonReload(store);
  io.stdout(
    `Removed workflow "${removed.name}"${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function handleServe(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const hostIdx = args.indexOf("--host");
  const portIdx = args.indexOf("--port");
  const concIdx = args.indexOf("--concurrency");
  const drainIdx = args.indexOf("--drain-timeout");
  const host = hostIdx !== -1 ? args[hostIdx + 1] : undefined;
  const port = portIdx !== -1 ? Number(args[portIdx + 1]) : undefined;
  const concurrency = concIdx !== -1 ? Number(args[concIdx + 1]) : undefined;
  const drainTimeoutMs =
    drainIdx !== -1 ? Number(args[drainIdx + 1]) : undefined;

  let resolveServe!: (code: number) => void;
  const serveDone = new Promise<number>((resolve) => {
    resolveServe = resolve;
  });

  const daemon = new DaemonServer({
    store,
    ...(host ? { host } : {}),
    ...(port !== undefined && !Number.isNaN(port) ? { port } : {}),
    ...(concurrency !== undefined && !Number.isNaN(concurrency)
      ? { concurrency }
      : {}),
    ...(drainTimeoutMs !== undefined && !Number.isNaN(drainTimeoutMs)
      ? { drainTimeoutMs }
      : {}),
    onStopRequested: () => {
      void daemon.stop().then(() => resolveServe(0));
    },
  });

  const info = await daemon.start();
  io.stdout(
    `Notch daemon listening on http://${host ?? "127.0.0.1"}:${info.port} (control: 127.0.0.1:${info.controlPort}, ${info.workflowCount} workflow(s) loaded).`,
  );

  let stopping = false;
  const gracefulExit = (code: number) => {
    if (stopping) return;
    stopping = true;
    void daemon.stop().then(() => resolveServe(code));
  };

  const onSig = () => gracefulExit(0);
  const onUnhandledRejection = (reason: unknown) => {
    console.error("[notch] unhandledRejection in daemon:", reason);
  };
  const onUncaughtException = (err: Error) => {
    console.error("[notch] uncaughtException in daemon:", err);
    gracefulExit(1);
  };

  for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] as const) {
    try {
      process.once(sig as NodeJS.Signals, onSig);
    } catch {
      // Signal unsupported on this OS
    }
  }
  process.on("unhandledRejection", onUnhandledRejection);
  process.once("uncaughtException", onUncaughtException);

  try {
    return await serveDone;
  } finally {
    process.off("unhandledRejection", onUnhandledRejection);
    process.off("uncaughtException", onUncaughtException);
  }
}

async function handleStop(io: ICliIo, store: RegistryStore): Promise<number> {
  const info = await readDaemonInfo(store);
  if (!info) {
    io.stderr("Notch daemon is not running.");
    return 1;
  }
  const controlPort = info.controlPort ?? info.port;
  try {
    const res = await fetch(`http://127.0.0.1:${controlPort}/_notch/stop`, {
      method: "POST",
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) {
      io.stderr(`Failed to stop daemon (HTTP ${res.status})`);
      return 1;
    }
    io.stdout("Notch daemon stopping.");
    return 0;
  } catch {
    io.stderr("Notch daemon is not running.");
    return 1;
  }
}

async function handleRuns(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const jsonFlag = args.includes("--json");
  if (args[0] === "show") {
    const runId = args[1];
    if (!runId) {
      io.stderr("Usage: notch runs show <runId> [--json]");
      return 1;
    }
    const runs = await queryJournalRuns(store.journalDir);
    const match = runs.find(
      (r) => r.runId === runId || r.runId.startsWith(runId),
    );
    if (!match) {
      io.stderr(`Run "${runId}" not found in journal.`);
      return 1;
    }
    if (jsonFlag) {
      io.stdout(JSON.stringify(match, null, 2));
      return 0;
    }
    io.stdout(
      `Run ${match.runId} (${match.workflow}) status=${match.status}${match.ms !== undefined ? ` ms=${match.ms}` : ""}`,
    );
    if (match.error) io.stdout(`  error: ${match.error}`);
    for (const ev of match.events) {
      io.stdout(`  ${ev.ts}  ${ev.event}${ev.reason ? ` (${ev.reason})` : ""}`);
    }
    return 0;
  }

  const wfIdx = args.indexOf("--workflow");
  const stIdx = args.indexOf("--status");
  const workflow = wfIdx !== -1 ? args[wfIdx + 1] : undefined;
  const status = stIdx !== -1 ? args[stIdx + 1] : undefined;

  const runs = await queryJournalRuns(store.journalDir, {
    ...(workflow ? { workflow } : {}),
    ...(status ? { status } : {}),
  });

  if (jsonFlag) {
    io.stdout(JSON.stringify({ v: 1, runs }, null, 2));
    return 0;
  }
  if (runs.length === 0) {
    io.stdout("No runs recorded in journal.");
    return 0;
  }
  for (const r of runs) {
    io.stdout(
      `${r.runId}  ${r.workflow.padEnd(20)}  ${r.status.padEnd(12)}  ${r.startedAt ?? r.acceptedAt ?? ""}`,
    );
  }
  return 0;
}

async function readDaemonInfo(
  store: RegistryStore,
): Promise<{ port?: number; controlPort?: number; token: string } | undefined> {
  const file = Bun.file(store.daemonJsonPath);
  if (!(await file.exists())) return undefined;
  try {
    const info = (await file.json()) as {
      port?: number;
      controlPort?: number;
      token?: string;
    };
    if (!info.token || (!info.controlPort && !info.port)) return undefined;
    return { ...info, token: info.token };
  } catch {
    return undefined;
  }
}

async function handleLogs(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const target = args[0];
  if (!target) {
    io.stderr(
      "Usage: notch logs <workflow-name-or-abs-log-path> [--lines <n>]",
    );
    return 1;
  }

  const linesIdx = args.indexOf("--lines");
  const maxLines = linesIdx !== -1 ? Number(args[linesIdx + 1]) || 50 : 50;
  const rawJson = args.includes("--json");

  let logPath: string | undefined;
  if (isAbsolute(target)) {
    logPath = target;
  } else {
    const data = await store.load();
    const entry = data.workflows[target];
    if (!entry) {
      io.stderr(`Workflow "${target}" not found in registry`);
      return 1;
    }
    const registry = await createLoadedRegistry(store);
    const compiled = await compileWorkflowFromFile(entry.path, (type) =>
      registry.getSchema(type),
    );
    logPath = compiled.log;
  }

  if (!logPath) {
    io.stderr(`No log file configured for "${target}"`);
    return 1;
  }

  const file = Bun.file(logPath);
  const rotatedFile = Bun.file(`${logPath}.1`);
  if (!(await file.exists()) && !(await rotatedFile.exists())) {
    io.stdout(`Log file is empty or does not exist yet: ${logPath}`);
    return 0;
  }

  const collected: string[] = [];
  if (await file.exists()) {
    const text = await file.text();
    for (const l of text.trimEnd().split("\n")) {
      if (l) collected.push(l);
    }
  }
  if (collected.length < maxLines && (await rotatedFile.exists())) {
    const rotText = await rotatedFile.text();
    const rotLines = rotText.trimEnd().split("\n").filter(Boolean);
    const needed = maxLines - collected.length;
    collected.unshift(...rotLines.slice(-needed));
  }

  const tail = collected.slice(-maxLines);
  for (const line of tail) {
    if (rawJson) {
      io.stdout(line);
      continue;
    }
    try {
      const parsed = JSON.parse(line) as {
        ts?: string;
        runId?: string;
        node?: string;
        status?: string;
        ms?: number;
        items?: number;
        error?: unknown;
      };
      if (parsed.ts && parsed.runId && parsed.node) {
        const errPart = parsed.error
          ? ` error=${JSON.stringify(parsed.error)}`
          : "";
        io.stdout(
          `[${parsed.ts}] [${parsed.runId}] [${parsed.node}] status=${parsed.status ?? "unknown"} ms=${parsed.ms ?? 0} items=${parsed.items ?? 0}${errPart}`,
        );
        continue;
      }
    } catch {
      // Legacy plain-text line
    }
    io.stdout(line);
  }
  return 0;
}

async function runBunInstall(targetDir: string): Promise<void> {
  if (!(await Bun.file(join(targetDir, "package.json")).exists())) {
    return;
  }
  const bunBin = Bun.which("bun");
  if (!bunBin) {
    throw new Error(
      'Cannot install node dependencies: "bun" executable not found in PATH',
    );
  }
  const proc = Bun.spawn([bunBin, "install"], {
    cwd: targetDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    const stderr = (await new Response(proc.stderr).text()).trim();
    throw new Error(
      `bun install failed in "${targetDir}" (exit ${exitCode})${stderr ? `: ${stderr}` : ""}`,
    );
  }
}

async function hashAndCopyNodeDir(
  sourceDir: string,
  targetDir: string,
): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  const files: string[] = [];

  const walk = async (dir: string): Promise<void> => {
    const entries = (await readdir(dir)).sort();
    for (const name of entries) {
      if (name === ".git" || name === "node_modules") continue;
      const full = join(dir, name);
      const st = await lstat(full);
      if (st.isSymbolicLink()) {
        throw new Error(
          `Refusing to install node containing symlink "${relative(sourceDir, full)}"`,
        );
      }
      if (st.isDirectory()) {
        await walk(full);
      } else if (st.isFile()) {
        files.push(relative(sourceDir, full));
      }
    }
  };

  await walk(sourceDir);
  files.sort();
  await mkdir(targetDir, { recursive: true });

  for (const rel of files) {
    const srcFile = join(sourceDir, rel);
    const dstFile = join(targetDir, rel);
    const bytes = await Bun.file(srcFile).bytes();
    hasher.update(rel);
    hasher.update("\0");
    hasher.update(bytes);
    await mkdir(dirname(dstFile), { recursive: true });
    await Bun.write(dstFile, bytes);
  }

  return hasher.digest("hex");
}

async function installLocalNode(
  sourceDir: string,
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  if (!isAbsolute(sourceDir)) {
    io.stderr(`Node directory path must be absolute: "${sourceDir}"`);
    return 2;
  }

  const replaceFlag = args.includes("--replace");
  const validator = new NodeRegistry();
  const loaded = await validator.loadSchemaDirectory(sourceDir);
  const nodeName = loaded.schema.name;
  if (!nodeNamePattern.test(nodeName)) {
    io.stderr(`Invalid node name "${nodeName}" in action.yaml`);
    return 2;
  }

  const lock = await store.loadNodesLock();
  if (
    !replaceFlag &&
    (lock.official[nodeName] ||
      (await isDirectory(join(store.nodesDir, nodeName))))
  ) {
    io.stderr(
      `Refusing to shadow official node "${nodeName}"; pass --replace to override`,
    );
    return 2;
  }

  await mkdir(store.customNodesDir, { recursive: true });
  const resolvedSource = await realpath(sourceDir);
  const resolvedCustomNodesDir = await realpath(store.customNodesDir);
  const nodeRootDir = join(resolvedCustomNodesDir, nodeName);
  const resolvedNodeRoot = resolve(nodeRootDir);

  const isSameOrNested = (parent: string, child: string): boolean => {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };

  if (
    isSameOrNested(resolvedSource, resolvedNodeRoot) ||
    isSameOrNested(resolvedNodeRoot, resolvedSource)
  ) {
    io.stderr(
      `Refusing to install node from "${resolvedSource}" into "${resolvedNodeRoot}": source and target overlap`,
    );
    return 2;
  }

  await mkdir(resolvedNodeRoot, { recursive: true });
  const tempTargetDir = join(
    resolvedNodeRoot,
    `.tmp-${process.pid}-${Date.now()}`,
  );
  let contentHash = "";
  try {
    contentHash = await hashAndCopyNodeDir(resolvedSource, tempTargetDir);
    const postCheck = new NodeRegistry();
    await postCheck.loadSchemaDirectory(tempTargetDir);
    const finalDir = join(resolvedNodeRoot, contentHash);
    if (await isDirectory(finalDir)) {
      await rm(tempTargetDir, { recursive: true, force: true });
      if (!(await isDirectory(join(finalDir, "node_modules")))) {
        await runBunInstall(finalDir);
      }
    } else {
      await runBunInstall(tempTargetDir);
      await rename(tempTargetDir, finalDir);
    }
    lock.custom[nodeName] = {
      hash: contentHash,
      version: loaded.schema.version ?? "1.0.0",
      ...(replaceFlag ? { replace: true } : {}),
    };
    await store.saveNodesLock(lock);
    await gcUnusedNodeHashes(resolvedCustomNodesDir, lock.custom);
  } finally {
    await rm(tempTargetDir, { recursive: true, force: true });
  }

  const reloaded = await notifyDaemonReload(store);
  io.stdout(
    `Installed custom node "${nodeName}" (${contentHash.slice(0, 12)}) into ${resolvedNodeRoot}${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function resolveExtractedNodesDir(
  extractDir: string,
): Promise<string | undefined> {
  const directNodes = join(extractDir, "nodes");
  if (await isDirectory(directNodes)) {
    return directNodes;
  }
  const entries = await readdir(extractDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const nested = join(extractDir, entry.name, "nodes");
    if (await isDirectory(nested)) {
      return nested;
    }
  }
  return undefined;
}

async function installOfficialNodes(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
  verb: "Installed" | "Updated",
): Promise<number> {
  const refIdx = args.indexOf("--ref");
  const ref = refIdx !== -1 ? args[refIdx + 1] : "main";
  if (!ref || !gitRefPattern.test(ref)) {
    io.stderr(`Invalid git ref: "${ref ?? ""}"`);
    return 1;
  }

  const archiveIdx = args.indexOf("--archive");
  let archiveUrl: string;
  if (archiveIdx !== -1) {
    const archiveArg = args[archiveIdx + 1];
    if (!archiveArg) {
      io.stderr("Missing value for --archive");
      return 1;
    }
    if (
      archiveArg.startsWith("https://") ||
      archiveArg.startsWith("http://") ||
      archiveArg.startsWith("file://")
    ) {
      archiveUrl = archiveArg;
    } else if (isAbsolute(archiveArg)) {
      archiveUrl = Bun.pathToFileURL(archiveArg).href;
    } else {
      io.stderr(
        `Archive path must be an absolute path or URL: "${archiveArg}"`,
      );
      return 1;
    }
  } else {
    archiveUrl = `https://github.com/${nodesRepo}/archive/refs/heads/${encodeURIComponent(ref)}.tar.gz`;
  }

  const shaIdx = args.indexOf("--sha256");
  const expectedSha =
    shaIdx !== -1 ? args[shaIdx + 1]?.toLowerCase() : undefined;

  const stagingRoot = join(
    tmpdir(),
    `notch-nodes-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  const extractDir = join(stagingRoot, "extracted");
  await mkdir(extractDir, { recursive: true });

  try {
    let archiveBytes: ArrayBuffer;
    if (archiveUrl.startsWith("file://")) {
      archiveBytes = await Bun.file(new URL(archiveUrl)).arrayBuffer();
    } else {
      const res = await fetch(archiveUrl, {
        headers: { "user-agent": `notch-cli/${cliPkg.version}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        io.stderr(
          `Failed to download ${nodesRepo} archive at ref "${ref}" (HTTP ${res.status})`,
        );
        return 1;
      }
      archiveBytes = await res.arrayBuffer();
    }

    if (expectedSha) {
      const actualSha = new Bun.CryptoHasher("sha256")
        .update(new Uint8Array(archiveBytes))
        .digest("hex");
      if (actualSha !== expectedSha) {
        throw new Error(
          `Archive SHA-256 mismatch: expected ${expectedSha}, got ${actualSha}`,
        );
      }
    }

    const archive = new Bun.Archive(new Uint8Array(archiveBytes));
    const entriesMap = await archive.files();
    for (const [entryPath, fileObj] of entriesMap.entries()) {
      if (
        !entryPath ||
        entryPath.startsWith("/") ||
        entryPath.includes("\\") ||
        entryPath.split("/").includes("..")
      ) {
        throw new Error(`Unsafe archive entry path rejected: "${entryPath}"`);
      }
      const dest = join(extractDir, entryPath);
      const rel = relative(extractDir, dest);
      if (rel.startsWith("..") || isAbsolute(rel)) {
        throw new Error(`Archive entry escapes staging dir: "${entryPath}"`);
      }
      await mkdir(dirname(dest), { recursive: true });
      await Bun.write(dest, fileObj);
    }

    const sourceNodesDir = await resolveExtractedNodesDir(extractDir);
    if (!sourceNodesDir) {
      throw new Error(
        `Archive from ${nodesRepo} does not contain a nodes/ folder`,
      );
    }

    const entries = await readdir(sourceNodesDir, { withFileTypes: true });
    const validator = new NodeRegistry();
    const lock = await store.loadNodesLock();
    let count = 0;

    await mkdir(store.nodesDir, { recursive: true });
    const nextOfficial: Record<string, { hash: string; version: string }> = {};

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) {
        continue;
      }
      const srcNodeDir = join(sourceNodesDir, entry.name);
      const loaded = await validator.loadSchemaDirectory(srcNodeDir);
      if (loaded.schema.name !== entry.name) {
        throw new Error(
          `Node folder "${entry.name}" does not match action.yaml name "${loaded.schema.name}"`,
        );
      }
      const nodeRoot = join(store.nodesDir, entry.name);
      await mkdir(nodeRoot, { recursive: true });
      const tmpDest = join(nodeRoot, `.tmp-${process.pid}-${Date.now()}`);
      const contentHash = await hashAndCopyNodeDir(srcNodeDir, tmpDest);
      const finalDest = join(nodeRoot, contentHash);
      if (await isDirectory(finalDest)) {
        await rm(tmpDest, { recursive: true, force: true });
      } else {
        await rename(tmpDest, finalDest);
      }
      nextOfficial[entry.name] = {
        hash: contentHash,
        version: loaded.schema.version ?? "1.0.0",
      };
      count++;
    }

    const archiveRootDir = dirname(sourceNodesDir);
    const rootPkgFile = Bun.file(join(archiveRootDir, "package.json"));
    if (await rootPkgFile.exists()) {
      await Bun.write(
        join(store.nodesDir, "package.json"),
        await rootPkgFile.bytes(),
      );
      const rootLockFile = Bun.file(join(archiveRootDir, "bun.lock"));
      if (await rootLockFile.exists()) {
        await Bun.write(
          join(store.nodesDir, "bun.lock"),
          await rootLockFile.bytes(),
        );
      }
      await runBunInstall(store.nodesDir);
    }

    lock.official = nextOfficial;
    await store.saveNodesLock(lock);
    await gcUnusedNodeHashes(store.nodesDir, lock.official);

    const reloaded = await notifyDaemonReload(store);
    io.stdout(
      `${verb} ${count} official node(s) into ${store.nodesDir}${reloaded ? " and reloaded daemon" : ""}.`,
    );
    return 0;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

async function handleNodesInstall(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const first = args[0];
  if (first && !first.startsWith("--")) {
    return await installLocalNode(first, args.slice(1), io, store);
  }
  return await installOfficialNodes(args, io, store, "Installed");
}

async function handleNodesUninstall(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const nodeName = args[0];
  if (!nodeName) {
    if (!(await isDirectory(store.nodesDir))) {
      io.stdout(`No official nodes installed in ${store.nodesDir}.`);
      return 0;
    }
    await rm(store.nodesDir, { recursive: true, force: true });
    const lock = await store.loadNodesLock();
    if (Object.keys(lock.official).length > 0) {
      lock.official = {};
      await store.saveNodesLock(lock);
    }
    const reloaded = await notifyDaemonReload(store);
    io.stdout(
      `Uninstalled official nodes from ${store.nodesDir}${reloaded ? " and reloaded daemon" : ""}.`,
    );
    return 0;
  }

  if (!nodeNamePattern.test(nodeName)) {
    io.stderr("Usage: notch nodes uninstall [<custom-node-name>]");
    return 1;
  }

  const targetDir = join(store.customNodesDir, nodeName);
  if (!(await isDirectory(targetDir))) {
    io.stderr(
      `Custom node "${nodeName}" is not installed in ${store.customNodesDir}`,
    );
    return 1;
  }

  await rm(targetDir, { recursive: true, force: true });
  const lock = await store.loadNodesLock();
  if (nodeName in lock.custom) {
    delete lock.custom[nodeName];
    await store.saveNodesLock(lock);
  }
  const reloaded = await notifyDaemonReload(store);
  io.stdout(
    `Uninstalled custom node "${nodeName}" from ${store.customNodesDir}${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function handleNodes(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const sub = args[0] ?? "list";

  if (sub === "install") {
    return await handleNodesInstall(args.slice(1), io, store);
  }

  if (sub === "update") {
    return await installOfficialNodes(args.slice(1), io, store, "Updated");
  }

  if (sub === "uninstall" || sub === "remove") {
    return await handleNodesUninstall(args.slice(1), io, store);
  }

  if (sub === "types") {
    const targetDir = args[1];
    if (!targetDir) {
      io.stderr("Usage: notch nodes types <abs-node-dir>");
      return 1;
    }
    if (!isAbsolute(targetDir)) {
      io.stderr(`Node directory path must be absolute: "${targetDir}"`);
      return 1;
    }
    if (!(await isDirectory(targetDir))) {
      io.stderr(`Node directory does not exist: "${targetDir}"`);
      return 1;
    }
    const dtsPath = join(targetDir, "notch-node.d.ts");
    await Bun.write(dtsPath, nodeApiDts);
    io.stdout(`Wrote ${dtsPath}`);
    return 0;
  }

  const registry = await createLoadedRegistry(store);

  if (sub === "info") {
    const jsonFlag = args.includes("--json");
    const nodeType = args.slice(1).find((a) => !a.startsWith("--"));
    if (!nodeType) {
      io.stderr("Usage: notch nodes info <node-name> [--json]");
      return 2;
    }
    const schema = registry.getSchema(nodeType);
    if (!schema) {
      io.stderr(`Unknown node: "${nodeType}"`);
      return 2;
    }
    if (jsonFlag) {
      io.stdout(JSON.stringify({ v: 1, schema }, null, 2));
      return 0;
    }
    io.stdout(`${schema.name} (${schema.kind})`);
    if (schema.description) {
      io.stdout(`  ${schema.description}`);
    }
    const formatPorts = (
      ports: string[] | { fromParam: string; extra?: string[] },
    ): string =>
      Array.isArray(ports)
        ? ports.join(", ")
        : `fromParam:${ports.fromParam}${ports.extra?.length ? `, ${ports.extra.join(", ")}` : ""}`;
    io.stdout(`  inputs: [${formatPorts(schema.inputs)}]`);
    io.stdout(`  outputs: [${formatPorts(schema.outputs)}]`);
    for (const [paramName, param] of Object.entries(schema.params)) {
      io.stdout(
        `  param ${paramName}: ${param.type}${param.required ? " (required)" : ""}`,
      );
    }
    return 0;
  }

  const schemas = registry.listSchemas();
  if (schemas.length === 0) {
    io.stdout(
      `No nodes installed. Run "notch nodes install" to install from ${nodesRepo}.`,
    );
    return 0;
  }

  const customNames = await listNodeDirNames(store.customNodesDir);
  for (const schema of schemas) {
    const sourceTag = customNames.has(schema.name) ? "[custom]" : "[official]";
    io.stdout(
      `${schema.name.padEnd(18)} ${schema.kind.padEnd(9)} ${sourceTag.padEnd(11)} ${schema.description ?? ""}`,
    );
  }
  return 0;
}

interface IDaemonWorkflowSummary {
  name: string;
  nodeCount: number;
  triggers: string[];
  webhooks: string[];
  log?: string;
}

interface IDaemonStatusPayload {
  ok: boolean;
  workflows: IDaemonWorkflowSummary[];
  webhooks: string[];
  queue: { active: number; queued: number; draining: boolean };
}

async function handleWorkflow(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const sub = args[0] ?? "status";

  if (sub === "add") {
    return await handleWorkflowAdd(args.slice(1), io, store);
  }

  if (sub === "remove") {
    return await handleWorkflowRemove(args.slice(1), io, store);
  }

  const info = await readDaemonInfo(store);
  if (!info) {
    io.stderr("Notch daemon is not running. Start it with: notch serve");
    return 3;
  }
  const controlPort = info.controlPort ?? info.port!;

  let payload: IDaemonStatusPayload;
  try {
    const res = await fetch(`http://127.0.0.1:${controlPort}/_notch/status`, {
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      io.stderr(`Daemon status request failed (HTTP ${res.status})`);
      return 3;
    }
    payload = (await res.json()) as IDaemonStatusPayload;
  } catch {
    io.stderr("Notch daemon is not running. Start it with: notch serve");
    return 3;
  }

  if (sub === "info") {
    const targetName = args[1];
    if (!targetName) {
      io.stderr("Usage: notch workflow info <workflow-name>");
      return 1;
    }
    const wf = payload.workflows.find((w) => w.name === targetName);
    if (!wf) {
      io.stderr(`Workflow "${targetName}" is not loaded on the daemon`);
      return 1;
    }
    io.stdout(`${wf.name} (${wf.nodeCount} node(s))`);
    if (wf.triggers.length > 0) {
      io.stdout(`  triggers: ${wf.triggers.join(", ")}`);
    }
    if (wf.webhooks.length > 0) {
      io.stdout(`  webhooks: ${wf.webhooks.join(", ")}`);
    }
    if (wf.log) {
      io.stdout(`  log: ${wf.log}`);
    }
    return 0;
  }

  io.stdout(
    `Daemon: http://127.0.0.1:${info.port ?? controlPort} (active runs: ${payload.queue.active}, queued: ${payload.queue.queued})`,
  );
  if (payload.workflows.length === 0) {
    io.stdout("No workflows loaded on daemon.");
    return 0;
  }

  for (const wf of payload.workflows) {
    const endpoints = [
      ...wf.triggers,
      ...wf.webhooks.map((w) => `webhook ${w}`),
    ].join(", ");
    io.stdout(
      `  ${wf.name.padEnd(22)} ${wf.nodeCount} node(s)${endpoints ? ` [${endpoints}]` : ""}`,
    );
  }
  return 0;
}

async function notifyDaemonReload(store: RegistryStore): Promise<boolean> {
  try {
    const info = await readDaemonInfo(store);
    if (!info) return false;
    const controlPort = info.controlPort ?? info.port!;
    const res = await fetch(`http://127.0.0.1:${controlPort}/_notch/reload`, {
      method: "POST",
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(1000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function printHelp(io: ICliIo): void {
  io.stdout(
    [
      "Notch — Headless Bun Workflow Engine",
      "",
      "Commands:",
      "  notch run <abs-workflow.yaml> [--node <name>]                      Execute a workflow",
      "  notch serve [--port <n>] [--concurrency <n>]                       Run background daemon on 127.0.0.1",
      "  notch workflow [status | info <name> | add <abs> | remove]         Manage & inspect workflows",
      "  notch logs <name-or-abs-log-path> [--lines <n>]                    View workflow execution logs",
      "  notch nodes [list | info <name> | install [<dir>] | update | uninstall [<name>]]",
      "                                                                     Manage official & custom nodes",
      "  notch --version                                                    Print CLI version",
    ].join("\n"),
  );
}
