/**
 * Human-readable CLI command dispatcher for `notch` (`run`, `add`, `remove`,
 * `serve`, `logs`, `nodes`).
 *
 * @module @notch/cli/commands
 */

import { isAbsolute } from "node:path";
import { NodeRegistry, WorkflowExecute } from "@notch/core";
import { loadBaseNodes } from "@notch/nodes-base";
import { compileWorkflowFromFile } from "@notch/workflow";
import cliPkg from "../../package.json";
import { DaemonServer } from "../daemon/index.ts";
import { RegistryStore } from "../registry/index.ts";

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
      case "add":
        return await handleAdd(args.slice(1), io, store);
      case "remove":
        return await handleRemove(args.slice(1), io, store);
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

async function createLoadedRegistry(
  store: RegistryStore,
): Promise<NodeRegistry> {
  const registry = new NodeRegistry();
  await loadBaseNodes(registry);
  const data = await store.load();
  for (const nodePath of data.nodePaths) {
    await registry.loadNodeDirectory(nodePath);
  }
  return registry;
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

async function handleAdd(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const workflowPath = args[0];
  if (!workflowPath) {
    io.stderr("Usage: notch add <abs-workflow.yaml>");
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

async function handleRemove(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const target = args[0];
  if (!target) {
    io.stderr("Usage: notch remove <workflow-name-or-abs-path>");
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

async function handleNodes(
  args: readonly string[],
  io: ICliIo,
  store: RegistryStore,
): Promise<number> {
  const sub = args[0] ?? "list";

  if (sub === "add") {
    const dirPath = args[1];
    if (!dirPath || !isAbsolute(dirPath)) {
      io.stderr("Usage: notch nodes add <abs-node-dir>");
      return 1;
    }
    const registry = await createLoadedRegistry(store);
    const loaded = await registry.loadNodeDirectory(dirPath);
    await store.addNodePath(dirPath);
    io.stdout(`Added node "${loaded.schema.name}" from ${dirPath}.`);
    return 0;
  }

  const registry = await createLoadedRegistry(store);

  if (sub === "info") {
    const nodeType = args[1];
    if (!nodeType) {
      io.stderr("Usage: notch nodes info <node-type>");
      return 1;
    }
    const schema = registry.getSchema(nodeType);
    if (!schema) {
      io.stderr(`Unknown node type: "${nodeType}"`);
      return 1;
    }
    io.stdout(`${schema.name} (${schema.kind})`);
    if (schema.description) {
      io.stdout(`  ${schema.description}`);
    }
    io.stdout(`  inputs: [${schema.inputs.join(", ")}]`);
    io.stdout(`  outputs: [${schema.outputs.join(", ")}]`);
    for (const [paramName, param] of Object.entries(schema.params)) {
      io.stdout(
        `  param ${paramName}: ${param.type}${param.required ? " (required)" : ""}`,
      );
    }
    return 0;
  }

  for (const schema of registry.listSchemas()) {
    io.stdout(
      `${schema.name.padEnd(16)} ${schema.kind.padEnd(10)} ${schema.description ?? ""}`,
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
      "  notch run <abs-workflow.yaml> [--node <name>]   Execute a workflow",
      "  notch add <abs-workflow.yaml>                   Add workflow to registry",
      "  notch remove <name-or-abs-path>                 Remove workflow from registry",
      "  notch serve [--port <n>] [--concurrency <n>]    Run background daemon on 127.0.0.1",
      "  notch workflow [status | info <name>]           Inspect workflows running on daemon",
      "  notch logs <name-or-abs-log-path> [--lines <n>] View workflow execution logs",
      "  notch nodes [list | info <type> | add <abs-dir>] Manage nodes",
      "  notch --version                                 Print CLI version",
    ].join("\n"),
  );
}
