/**
 * Human-readable CLI command dispatcher for `notch` (`run`, `serve`,
 * `workflow`, `logs`, `nodes`).
 *
 * @module @notch/cli/commands
 */

import {
  cp,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { NodeRegistry, WorkflowExecute } from "@notch/core";
import { nodeApiDts } from "@notch/node-api";
import { compileWorkflowFromFile } from "@notch/workflow";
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
      case "serve":
        return await handleServe(args.slice(1), io, store);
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
  for (const dir of [store.nodesDir, store.customNodesDir]) {
    if (await isDirectory(dir)) {
      await registry.loadNodesDirectory(dir);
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
    if (entry.isDirectory()) {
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
    io.stderr("Usage: notch run <abs-workflow.yaml> [--node <name>]");
    return 1;
  }
  if (!isAbsolute(workflowPath)) {
    io.stderr(`Workflow path must be absolute: "${workflowPath}"`);
    return 1;
  }

  const nodeFlagIdx = args.indexOf("--node");
  const targetNode = nodeFlagIdx !== -1 ? args[nodeFlagIdx + 1] : undefined;

  const registry = await createLoadedRegistry(store);
  const creds = await store.loadSecrets();
  const compiled = await compileWorkflowFromFile(workflowPath, (type) =>
    registry.getSchema(type),
  );

  const engine = new WorkflowExecute(registry);
  const result = await engine.run(compiled, {
    creds,
    ...(targetNode !== undefined
      ? { startNode: targetNode, destinationNode: targetNode }
      : {}),
  });

  if (!result.ok) {
    io.stderr(
      `Workflow "${compiled.name}" failed at node "${result.error?.node ?? "unknown"}": ${result.error?.message ?? "Unknown error"}`,
    );
    return 1;
  }

  const items = result.data.flat();
  io.stdout(
    `Workflow "${compiled.name}" completed (${result.executedNodes.length} node(s), ${items.length} output item(s)).`,
  );
  for (const item of items) {
    io.stdout(JSON.stringify(item.json, null, 2));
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
  const portIdx = args.indexOf("--port");
  const concIdx = args.indexOf("--concurrency");
  const port = portIdx !== -1 ? Number(args[portIdx + 1]) : undefined;
  const concurrency = concIdx !== -1 ? Number(args[concIdx + 1]) : undefined;

  const daemon = new DaemonServer({
    store,
    ...(port !== undefined && !Number.isNaN(port) ? { port } : {}),
    ...(concurrency !== undefined && !Number.isNaN(concurrency)
      ? { concurrency }
      : {}),
  });

  const info = await daemon.start();
  io.stdout(
    `Notch daemon listening on http://127.0.0.1:${info.port} (${info.workflowCount} workflow(s) loaded).`,
  );

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      void daemon.stop().then(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

  return 0;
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
  if (!(await file.exists())) {
    io.stdout(`Log file is empty or does not exist yet: ${logPath}`);
    return 0;
  }

  const text = await file.text();
  const lines = text.trimEnd().split("\n");
  const tail = lines.slice(-maxLines);
  for (const line of tail) {
    io.stdout(line);
  }
  return 0;
}

async function installLocalNode(
  sourceDir: string,
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  if (!isAbsolute(sourceDir)) {
    io.stderr(`Node directory path must be absolute: "${sourceDir}"`);
    return 1;
  }

  const validator = new NodeRegistry();
  const loaded = await validator.loadNodeDirectory(sourceDir);
  const nodeName = loaded.schema.name;
  if (!nodeNamePattern.test(nodeName)) {
    io.stderr(`Invalid node name "${nodeName}" in action.yaml`);
    return 1;
  }

  await mkdir(store.customNodesDir, { recursive: true });
  const resolvedSource = await realpath(sourceDir);
  const resolvedCustomNodesDir = await realpath(store.customNodesDir);
  const targetDir = join(resolvedCustomNodesDir, nodeName);
  const resolvedTarget = resolve(targetDir);

  const isSameOrNested = (parent: string, child: string): boolean => {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };

  if (
    isSameOrNested(resolvedSource, resolvedTarget) ||
    isSameOrNested(resolvedTarget, resolvedSource)
  ) {
    io.stderr(
      `Refusing to install node from "${resolvedSource}" into "${resolvedTarget}": source and target overlap`,
    );
    return 1;
  }

  const tempTargetDir = join(
    resolvedCustomNodesDir,
    `.tmp-${nodeName}-${process.pid}-${Date.now()}`,
  );
  try {
    await cp(resolvedSource, tempTargetDir, {
      recursive: true,
      dereference: true,
    });
    const postCheck = new NodeRegistry();
    await postCheck.loadNodeDirectory(tempTargetDir);
    await rm(resolvedTarget, { recursive: true, force: true });
    await rename(tempTargetDir, resolvedTarget);
  } finally {
    await rm(tempTargetDir, { recursive: true, force: true });
  }

  const reloaded = await notifyDaemonReload(store);
  io.stdout(
    `Installed custom node "${nodeName}" into ${resolvedTarget}${reloaded ? " and reloaded daemon" : ""}.`,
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

  const stagingRoot = join(
    tmpdir(),
    `notch-nodes-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  const archivePath = join(stagingRoot, "nodes.tar.gz");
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

    await Bun.write(archivePath, archiveBytes);

    const proc = Bun.spawn(["tar", "-xzf", archivePath, "-C", extractDir], {
      stdout: "ignore",
      stderr: "pipe",
    });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const errText = await new Response(proc.stderr).text();
      throw new Error(`Failed to extract node archive: ${errText.trim()}`);
    }

    const sourceNodesDir = await resolveExtractedNodesDir(extractDir);
    if (!sourceNodesDir) {
      throw new Error(
        `Archive from ${nodesRepo} does not contain a nodes/ folder`,
      );
    }

    const entries = await readdir(sourceNodesDir, { withFileTypes: true });
    const validator = new NodeRegistry();
    let count = 0;

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const loaded = await validator.loadNodeDirectory(
        join(sourceNodesDir, entry.name),
      );
      if (loaded.schema.name !== entry.name) {
        throw new Error(
          `Node folder "${entry.name}" does not match action.yaml name "${loaded.schema.name}"`,
        );
      }
      count++;
    }

    await mkdir(store.homeDir, { recursive: true });
    await rm(store.nodesDir, { recursive: true, force: true });
    await cp(sourceNodesDir, store.nodesDir, {
      recursive: true,
      dereference: true,
    });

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
    return await installLocalNode(first, io, store);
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
    const nodeType = args[1];
    if (!nodeType) {
      io.stderr("Usage: notch nodes info <node-name>");
      return 1;
    }
    const schema = registry.getSchema(nodeType);
    if (!schema) {
      io.stderr(`Unknown node: "${nodeType}"`);
      return 1;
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

  const tokenFile = Bun.file(store.tokenPath);
  if (!(await tokenFile.exists())) {
    io.stderr("Notch daemon is not running. Start it with: notch serve");
    return 1;
  }

  let info: { port?: number; token?: string };
  try {
    info = (await tokenFile.json()) as { port?: number; token?: string };
  } catch {
    io.stderr("Notch daemon is not running. Start it with: notch serve");
    return 1;
  }

  if (!info.port || !info.token) {
    io.stderr("Notch daemon is not running. Start it with: notch serve");
    return 1;
  }

  let payload: IDaemonStatusPayload;
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/_notch/status`, {
      headers: { authorization: `Bearer ${info.token}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      io.stderr(`Daemon status request failed (HTTP ${res.status})`);
      return 1;
    }
    payload = (await res.json()) as IDaemonStatusPayload;
  } catch {
    io.stderr("Notch daemon is not running. Start it with: notch serve");
    return 1;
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
    `Daemon: http://127.0.0.1:${info.port} (active runs: ${payload.queue.active}, queued: ${payload.queue.queued})`,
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
    const tokenFile = Bun.file(store.tokenPath);
    if (!(await tokenFile.exists())) {
      return false;
    }
    const info = (await tokenFile.json()) as { port?: number; token?: string };
    if (!info.port || !info.token) {
      return false;
    }
    const res = await fetch(`http://127.0.0.1:${info.port}/_notch/reload`, {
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
