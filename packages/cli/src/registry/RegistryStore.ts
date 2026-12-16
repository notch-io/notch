/**
 * Persistent JSON registry store for `~/.notch/registry.json`.
 *
 * @module @notch/cli/registry
 */

import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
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
  /** Absolute paths to custom node directories added via `notch nodes add`. */
  nodePaths: string[];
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
  readonly registryPath: string;
  readonly secretsPath: string;
  readonly tokenPath: string;

  constructor(homeDir: string = getNotchHome()) {
    this.homeDir = homeDir;
    this.registryPath = join(homeDir, "registry.json");
    this.secretsPath = join(homeDir, "secrets.yaml");
    this.tokenPath = join(homeDir, "daemon.token");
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

  /**
   * Reads `registry.json` from disk, returning an empty registry if absent.
   */
  async load(): Promise<INotchRegistryData> {
    const file = Bun.file(this.registryPath);
    if (!(await file.exists())) {
      return { workflows: {}, nodePaths: [] };
    }
    const parsed = (await file.json()) as Partial<INotchRegistryData>;
    return {
      workflows: parsed.workflows ?? {},
      nodePaths: Array.isArray(parsed.nodePaths) ? parsed.nodePaths : [],
    };
  }

  /**
   * Persists the registry state atomically to `registry.json`.
   *
   * @param data - Registry state to write.
   */
  async save(data: INotchRegistryData): Promise<void> {
    await mkdir(this.homeDir, { recursive: true });
    await Bun.write(this.registryPath, `${JSON.stringify(data, null, 2)}\n`);
  }

  /**
   * Adds or updates a workflow registration by name.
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
    const data = await this.load();
    const entry: IRegisteredWorkflowEntry = {
      name,
      path: absPath,
      addedAt: new Date().toISOString(),
    };
    data.workflows[name] = entry;
    await this.save(data);
    return entry;
  }

  /**
   * Removes a workflow registration by workflow name or absolute file path.
   *
   * @param nameOrAbsPath - Workflow name or absolute `.yaml` path.
   * @returns The removed entry, or `undefined` if not found.
   */
  async removeWorkflow(
    nameOrAbsPath: string,
  ): Promise<IRegisteredWorkflowEntry | undefined> {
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
  }

  /**
   * Adds a custom node directory path to `registry.json`.
   *
   * @param absNodeDir - Absolute path to the node directory.
   */
  async addNodePath(absNodeDir: string): Promise<void> {
    if (!isAbsolute(absNodeDir)) {
      throw new Error(`Node directory path must be absolute: "${absNodeDir}"`);
    }
    const data = await this.load();
    if (!data.nodePaths.includes(absNodeDir)) {
      data.nodePaths.push(absNodeDir);
      await this.save(data);
    }
  }
}
