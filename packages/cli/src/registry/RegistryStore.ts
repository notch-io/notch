/**
 * Persistent JSON registry store for `~/.notch/registry.json`.
 *
 * @module @notch/cli/registry
 */

import { mkdir, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { atomicWrite, type INodesLockData, withLock } from "@notch/core";
import { isPlainObject, type JsonValue, parseYamlFile } from "@notch/workflow";

/** Single registered workflow entry in `registry.json`. */
export interface IRegisteredWorkflowEntry {
  /** Workflow name declared in YAML. */
  name: string;
  /** Absolute path to the workflow `.yaml` file. */
  path: string;
  /** ISO timestamp when the workflow was added. */
  addedAt: string;
}

/** Root JSON schema of `~/.notch/registry.json`. */
export interface INotchRegistryData {
  /** Registered workflows keyed by workflow name. */
  workflows: Record<string, IRegisteredWorkflowEntry>;
}

/**
 * Returns the Notch state directory (`$NOTCH_HOME` or `~/.notch`).
 *
 * @returns Absolute path to the Notch state directory.
 */
export function getNotchHome(): string {
  const custom = process.env.NOTCH_HOME;
  if (custom && isAbsolute(custom)) {
    return custom;
  }
  return join(homedir(), ".notch");
}

/**
 * Manages persisted workflow and custom node registrations in `registry.json`.
 */
export class RegistryStore {
  readonly homeDir: string;
  readonly nodesDir: string;
  readonly customNodesDir: string;
  readonly registryPath: string;
  readonly secretsPath: string;
  readonly tokenPath: string;
  readonly daemonJsonPath: string;
  readonly daemonLockPath: string;
  readonly journalDir: string;
  readonly nodesLockPath: string;

  constructor(homeDir: string = getNotchHome()) {
    this.homeDir = homeDir;
    this.nodesDir = join(homeDir, "nodes");
    this.customNodesDir = join(homeDir, "custom-nodes");
    this.registryPath = join(homeDir, "registry.json");
    this.secretsPath = join(homeDir, "secrets.yaml");
    this.tokenPath = join(homeDir, "daemon.json");
    this.daemonJsonPath = this.tokenPath;
    this.daemonLockPath = join(homeDir, "daemon.lock");
    this.journalDir = join(homeDir, "journal");
    this.nodesLockPath = join(homeDir, "nodes.lock.json");
  }

  /**
   * Loads `~/.notch/secrets.yaml` if present, returning `{}` otherwise.
   */
  async loadSecrets(): Promise<Record<string, JsonValue>> {
    const file = Bun.file(this.secretsPath);
    if (!(await file.exists())) {
      return {};
    }
    const parsed = await parseYamlFile(this.secretsPath);
    if (!isPlainObject(parsed)) {
      throw new Error(`${this.secretsPath}: root must be a YAML mapping`);
    }
    return parsed as Record<string, JsonValue>;
  }

  /** Reads `nodes.lock.json` if present, returning an empty lock structure otherwise. */
  async loadNodesLock(): Promise<INodesLockData> {
    const file = Bun.file(this.nodesLockPath);
    if (!(await file.exists())) {
      return { v: 1, official: {}, custom: {} };
    }
    try {
      const parsed = (await file.json()) as Partial<INodesLockData>;
      return {
        v: 1,
        official: isPlainObject(parsed.official)
          ? (parsed.official as INodesLockData["official"])
          : {},
        custom: isPlainObject(parsed.custom)
          ? (parsed.custom as INodesLockData["custom"])
          : {},
      };
    } catch {
      return { v: 1, official: {}, custom: {} };
    }
  }

  /** Atomically updates `nodes.lock.json` under lock. */
  async saveNodesLock(lock: INodesLockData): Promise<void> {
    await withLock(`${this.nodesLockPath}.lock`, async () => {
      await atomicWrite(
        this.nodesLockPath,
        `${JSON.stringify(lock, null, 2)}\n`,
        { mode: 0o600 },
      );
    });
  }

  /**
   * Reads `registry.json` from disk, returning an empty registry if absent.
   * Preserves corrupt JSON as `registry.json.corrupt` instead of overwriting it.
   */
  async load(): Promise<INotchRegistryData> {
    const file = Bun.file(this.registryPath);
    if (!(await file.exists())) {
      return { workflows: {} };
    }
    try {
      const parsed = (await file.json()) as Partial<INotchRegistryData>;
      if (!isPlainObject(parsed)) {
        throw new Error("Root must be a JSON object");
      }
      return {
        workflows: isPlainObject(parsed.workflows)
          ? (parsed.workflows as Record<string, IRegisteredWorkflowEntry>)
          : {},
      };
    } catch (err) {
      const corruptPath = `${this.registryPath}.corrupt`;
      await rename(this.registryPath, corruptPath).catch(() => undefined);
      throw new Error(
        `Corrupt registry.json preserved at "${corruptPath}": ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Persists the registry state atomically to `registry.json`.
   *
   * @param data - Registry state to write.
   */
  async save(data: INotchRegistryData): Promise<void> {
    await mkdir(this.homeDir, { recursive: true });
    await atomicWrite(this.registryPath, `${JSON.stringify(data, null, 2)}\n`, {
      mode: 0o600,
    });
  }

  /**
   * Adds or updates a workflow registration by name under an exclusive file lock.
   *
   * @param name - Workflow name.
   * @param absPath - Absolute path to the workflow `.yaml` file.
   */
  async addWorkflow(
    name: string,
    absPath: string,
  ): Promise<IRegisteredWorkflowEntry> {
    if (!isAbsolute(absPath)) {
      throw new Error(`Workflow path must be absolute: "${absPath}"`);
    }
    return withLock(`${this.registryPath}.lock`, async () => {
      const data = await this.load();
      const entry: IRegisteredWorkflowEntry = {
        name,
        path: absPath,
        addedAt: new Date().toISOString(),
      };
      data.workflows[name] = entry;
      await this.save(data);
      return entry;
    });
  }

  /**
   * Removes a workflow registration by workflow name or absolute file path under lock.
   *
   * @param nameOrAbsPath - Workflow name or absolute `.yaml` path.
   * @returns The removed entry, or `undefined` if not found.
   */
  async removeWorkflow(
    nameOrAbsPath: string,
  ): Promise<IRegisteredWorkflowEntry | undefined> {
    return withLock(`${this.registryPath}.lock`, async () => {
      const data = await this.load();
      if (nameOrAbsPath in data.workflows) {
        const removed = data.workflows[nameOrAbsPath]!;
        delete data.workflows[nameOrAbsPath];
        await this.save(data);
        return removed;
      }

      for (const [name, entry] of Object.entries(data.workflows)) {
        if (entry.path === nameOrAbsPath) {
          delete data.workflows[name];
          await this.save(data);
          return entry;
        }
      }

      return undefined;
    });
  }
}
