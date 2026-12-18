/**
 * Official and custom node management CLI commands (`nodes list|info|install|update|uninstall|types`).
 *
 * @module @notch/cli/commands
 */

import { lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { gcUnusedNodeHashes, NodeRegistry } from "@notch/core";
import { nodeApiDts } from "@notch/node-api";
import type { Command } from "commander";
import cliPkg from "../../package.json";
import {
  createLoadedRegistry,
  type ICliContext,
  isDirectory,
  listNodeDirNames,
} from "./CliContext.ts";
import { notifyDaemonReload } from "./DaemonCommands.ts";

const nodesRepo = "notch-io/nodes";
const nodeNamePattern = /^[a-zA-Z0-9_-]+$/;
const gitRefPattern = /^[a-zA-Z0-9._/-]+$/;

interface IInstallOptions {
  replace?: boolean;
  ref?: string;
  archive?: string;
  sha256?: string;
}

/** Registers `nodes` and its subcommands on `program`. */
export function registerNodesCommands(
  program: Command,
  ctx: ICliContext,
): void {
  const nodesCmd = program
    .command("nodes")
    .description("Manage official and custom Notch nodes")
    .action(async () => {
      const code = await executeNodesList(ctx);
      ctx.setExitCode(code);
    });

  nodesCmd
    .command("list")
    .description("List installed official and custom nodes")
    .action(async () => {
      const code = await executeNodesList(ctx);
      ctx.setExitCode(code);
    });

  nodesCmd
    .command("info")
    .description("Show node schema, ports, and parameters")
    .argument("<node-name>", "Node type name")
    .option("--json", "Output machine-readable JSON")
    .action(async (nodeType: string, opts: { json?: boolean }) => {
      const code = await executeNodesInfo(nodeType, Boolean(opts.json), ctx);
      ctx.setExitCode(code);
    });

  nodesCmd
    .command("install")
    .description("Install official nodes or a local custom node directory")
    .argument("[dir]", "Absolute path to a local custom node directory")
    .option("--replace", "Allow overriding an official node of the same name")
    .option("--ref <ref>", "Git branch/tag ref in notch-io/nodes", "main")
    .option("--archive <path-or-url>", "Local .tar.gz path or URL")
    .option("--sha256 <hash>", "Expected SHA-256 hex digest for archive")
    .action(async (dir: string | undefined, opts: IInstallOptions) => {
      const code = dir
        ? await installLocalNode(dir, Boolean(opts.replace), ctx)
        : await installOfficialNodes(opts, ctx, "Installed");
      ctx.setExitCode(code);
    });

  nodesCmd
    .command("update")
    .description("Update official nodes from notch-io/nodes")
    .option("--ref <ref>", "Git branch/tag ref in notch-io/nodes", "main")
    .option("--archive <path-or-url>", "Local .tar.gz path or URL")
    .option("--sha256 <hash>", "Expected SHA-256 hex digest for archive")
    .action(async (opts: IInstallOptions) => {
      const code = await installOfficialNodes(opts, ctx, "Updated");
      ctx.setExitCode(code);
    });

  nodesCmd
    .command("uninstall")
    .alias("remove")
    .description("Uninstall all official nodes or a named custom node")
    .argument("[custom-node-name]", "Custom node name to uninstall")
    .action(async (nodeName: string | undefined) => {
      const code = await executeNodesUninstall(nodeName, ctx);
      ctx.setExitCode(code);
    });

  nodesCmd
    .command("types")
    .description("Write standalone notch-node.d.ts into a node directory")
    .argument("<abs-node-dir>", "Absolute path to node directory")
    .action(async (targetDir: string) => {
      const code = await executeNodesTypes(targetDir, ctx);
      ctx.setExitCode(code);
    });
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
  replaceFlag: boolean,
  ctx: ICliContext,
): Promise<number> {
  if (!isAbsolute(sourceDir)) {
    ctx.io.stderr(`Node directory path must be absolute: "${sourceDir}"`);
    return 2;
  }

  const validator = new NodeRegistry();
  const loaded = await validator.loadSchemaDirectory(sourceDir);
  const nodeName = loaded.schema.name;
  if (!nodeNamePattern.test(nodeName)) {
    ctx.io.stderr(`Invalid node name "${nodeName}" in action.yaml`);
    return 2;
  }

  const lock = await ctx.store.loadNodesLock();
  if (
    !replaceFlag &&
    (lock.official[nodeName] ||
      (await isDirectory(join(ctx.store.nodesDir, nodeName))))
  ) {
    ctx.io.stderr(
      `Refusing to shadow official node "${nodeName}"; pass --replace to override`,
    );
    return 2;
  }

  await mkdir(ctx.store.customNodesDir, { recursive: true });
  const resolvedSource = await realpath(sourceDir);
  const resolvedCustomNodesDir = await realpath(ctx.store.customNodesDir);
  const resolvedNodeRoot = resolve(join(resolvedCustomNodesDir, nodeName));

  const isSameOrNested = (parent: string, child: string): boolean => {
    const rel = relative(parent, child);
    return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  };

  if (
    isSameOrNested(resolvedSource, resolvedNodeRoot) ||
    isSameOrNested(resolvedNodeRoot, resolvedSource)
  ) {
    ctx.io.stderr(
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
    await ctx.store.saveNodesLock(lock);
    await gcUnusedNodeHashes(resolvedCustomNodesDir, lock.custom);
  } finally {
    await rm(tempTargetDir, { recursive: true, force: true });
  }

  const reloaded = await notifyDaemonReload(ctx.store);
  ctx.io.stdout(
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
  opts: IInstallOptions,
  ctx: ICliContext,
  verb: "Installed" | "Updated",
): Promise<number> {
  const ref = opts.ref ?? "main";
  if (!ref || !gitRefPattern.test(ref)) {
    ctx.io.stderr(`Invalid git ref: "${ref}"`);
    return 1;
  }

  let archiveUrl: string;
  if (opts.archive !== undefined) {
    if (
      opts.archive.startsWith("https://") ||
      opts.archive.startsWith("http://") ||
      opts.archive.startsWith("file://")
    ) {
      archiveUrl = opts.archive;
    } else if (isAbsolute(opts.archive)) {
      archiveUrl = Bun.pathToFileURL(opts.archive).href;
    } else {
      ctx.io.stderr(
        `Archive path must be an absolute path or URL: "${opts.archive}"`,
      );
      return 1;
    }
  } else {
    archiveUrl = `https://github.com/${nodesRepo}/archive/refs/heads/${encodeURIComponent(ref)}.tar.gz`;
  }

  const expectedSha = opts.sha256?.toLowerCase();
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
        ctx.io.stderr(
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
    const lock = await ctx.store.loadNodesLock();
    let count = 0;

    await mkdir(ctx.store.nodesDir, { recursive: true });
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
      const nodeRoot = join(ctx.store.nodesDir, entry.name);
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
        join(ctx.store.nodesDir, "package.json"),
        await rootPkgFile.bytes(),
      );
      const rootLockFile = Bun.file(join(archiveRootDir, "bun.lock"));
      if (await rootLockFile.exists()) {
        await Bun.write(
          join(ctx.store.nodesDir, "bun.lock"),
          await rootLockFile.bytes(),
        );
      }
      await runBunInstall(ctx.store.nodesDir);
    }

    lock.official = nextOfficial;
    await ctx.store.saveNodesLock(lock);
    await gcUnusedNodeHashes(ctx.store.nodesDir, lock.official);

    const reloaded = await notifyDaemonReload(ctx.store);
    ctx.io.stdout(
      `${verb} ${count} official node(s) into ${ctx.store.nodesDir}${reloaded ? " and reloaded daemon" : ""}.`,
    );
    return 0;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

async function executeNodesUninstall(
  nodeName: string | undefined,
  ctx: ICliContext,
): Promise<number> {
  if (!nodeName) {
    if (!(await isDirectory(ctx.store.nodesDir))) {
      ctx.io.stdout(`No official nodes installed in ${ctx.store.nodesDir}.`);
      return 0;
    }
    await rm(ctx.store.nodesDir, { recursive: true, force: true });
    const lock = await ctx.store.loadNodesLock();
    if (Object.keys(lock.official).length > 0) {
      lock.official = {};
      await ctx.store.saveNodesLock(lock);
    }
    const reloaded = await notifyDaemonReload(ctx.store);
    ctx.io.stdout(
      `Uninstalled official nodes from ${ctx.store.nodesDir}${reloaded ? " and reloaded daemon" : ""}.`,
    );
    return 0;
  }

  if (!nodeNamePattern.test(nodeName)) {
    ctx.io.stderr("Usage: notch nodes uninstall [<custom-node-name>]");
    return 1;
  }

  const targetDir = join(ctx.store.customNodesDir, nodeName);
  if (!(await isDirectory(targetDir))) {
    ctx.io.stderr(
      `Custom node "${nodeName}" is not installed in ${ctx.store.customNodesDir}`,
    );
    return 1;
  }

  await rm(targetDir, { recursive: true, force: true });
  const lock = await ctx.store.loadNodesLock();
  if (nodeName in lock.custom) {
    delete lock.custom[nodeName];
    await ctx.store.saveNodesLock(lock);
  }
  const reloaded = await notifyDaemonReload(ctx.store);
  ctx.io.stdout(
    `Uninstalled custom node "${nodeName}" from ${ctx.store.customNodesDir}${reloaded ? " and reloaded daemon" : ""}.`,
  );
  return 0;
}

async function executeNodesTypes(
  targetDir: string,
  ctx: ICliContext,
): Promise<number> {
  if (!isAbsolute(targetDir)) {
    ctx.io.stderr(`Node directory path must be absolute: "${targetDir}"`);
    return 1;
  }
  if (!(await isDirectory(targetDir))) {
    ctx.io.stderr(`Node directory does not exist: "${targetDir}"`);
    return 1;
  }
  const dtsPath = join(targetDir, "notch-node.d.ts");
  await Bun.write(dtsPath, nodeApiDts);
  ctx.io.stdout(`Wrote ${dtsPath}`);
  return 0;
}

async function executeNodesInfo(
  nodeType: string,
  jsonFlag: boolean,
  ctx: ICliContext,
): Promise<number> {
  const registry = await createLoadedRegistry(ctx.store);
  const schema = registry.getSchema(nodeType);
  if (!schema) {
    ctx.io.stderr(`Unknown node: "${nodeType}"`);
    return 2;
  }
  if (jsonFlag) {
    ctx.io.stdout(JSON.stringify({ v: 1, schema }, null, 2));
    return 0;
  }
  ctx.io.stdout(`${schema.name} (${schema.kind})`);
  if (schema.description) {
    ctx.io.stdout(`  ${schema.description}`);
  }
  const formatPorts = (
    ports: string[] | { fromParam: string; extra?: string[] },
  ): string =>
    Array.isArray(ports)
      ? ports.join(", ")
      : `fromParam:${ports.fromParam}${ports.extra?.length ? `, ${ports.extra.join(", ")}` : ""}`;
  ctx.io.stdout(`  inputs: [${formatPorts(schema.inputs)}]`);
  ctx.io.stdout(`  outputs: [${formatPorts(schema.outputs)}]`);
  for (const [paramName, param] of Object.entries(schema.params)) {
    ctx.io.stdout(
      `  param ${paramName}: ${param.type}${param.required ? " (required)" : ""}`,
    );
  }
  return 0;
}

async function executeNodesList(ctx: ICliContext): Promise<number> {
  const registry = await createLoadedRegistry(ctx.store);
  const schemas = registry.listSchemas();
  if (schemas.length === 0) {
    ctx.io.stdout(
      `No nodes installed. Run "notch nodes install" to install from ${nodesRepo}.`,
    );
    return 0;
  }

  const customNames = await listNodeDirNames(ctx.store.customNodesDir);
  for (const schema of schemas) {
    const sourceTag = customNames.has(schema.name) ? "[custom]" : "[official]";
    ctx.io.stdout(
      `${schema.name.padEnd(18)} ${schema.kind.padEnd(9)} ${sourceTag.padEnd(11)} ${schema.description ?? ""}`,
    );
  }
  return 0;
}
