/**
 * Atomic, secret-redacted, size-rotating plain-text `.log` writer.
 *
 * @module @notch/core/logging
 */

import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import type { JsonValue } from "@notch/workflow";

const sensitiveKeyPattern =
  /^(authorization|x-api-key|cookie|set-cookie|token|secret|password|api[-_]?key|access[-_]?token)$/i;

/** Single step trace written to a workflow `.log` file. */
export interface IExecutionLogStep {
  /** Execution run ID. */
  runId: string;
  /** Node name. */
  nodeName: string;
  /** Step outcome. */
  status: "success" | "error" | "skipped";
  /** Step execution duration in milliseconds. */
  durationMs: number;
  /** Total output item count emitted by the node. */
  itemCount: number;
  /** Optional sanitized output or error summary. */
  detail?: unknown;
}

/**
 * Recursively redacts sensitive keys, `$env` secret values, and inline base64
 * payloads before writing to `.log` files.
 *
 * @param value - Arbitrary data structure to sanitize.
 * @param envValues - Environment variable values to mask if matched exactly.
 * @returns Sanitized clone safe for plain-text logs.
 */
export function redactLogValue(
  value: unknown,
  envValues: readonly string[] = [],
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    for (const secret of envValues) {
      if (secret.length >= 4 && value.includes(secret)) {
        return "***REDACTED***";
      }
    }
    return value;
  }

  if (typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, envValues));
  }

  const record = value as Record<string, unknown>;
  if (
    record.data === "binary" &&
    typeof record.base64 === "string" &&
    typeof record.size === "number"
  ) {
    return {
      ...record,
      base64: `<base64: ${record.size} bytes>`,
    };
  }

  const redacted: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (sensitiveKeyPattern.test(key)) {
      redacted[key] = "***REDACTED***";
    } else {
      redacted[key] = redactLogValue(entry, envValues);
    }
  }
  return redacted;
}

/**
 * Streams step traces atomically to a workflow's `.log` file with automatic
 * secret redaction and size-based rotation.
 */
export class ExecutionLogWriter {
  private readonly envSecrets: string[];
  private writeChain: Promise<void> = Promise.resolve();

  /**
   * @param logPath - Absolute path to the `.log` file.
   * @param logMaxMB - Maximum file size in megabytes before rotating to `.log.1`.
   * @param env - Environment map used for secret value redaction.
   */
  constructor(
    private readonly logPath: string,
    private readonly logMaxMB: number = 25,
    env: Record<string, string | undefined> = process.env,
  ) {
    if (!isAbsolute(logPath)) {
      throw new Error(`Log path must be absolute: "${logPath}"`);
    }
    this.envSecrets = Object.values(env).filter(
      (v): v is string => typeof v === "string" && v.length >= 4,
    );
  }

  /**
   * Formats, redacts, and atomically appends a single execution step line.
   *
   * @param step - Step metadata to log.
   */
  appendStep(step: IExecutionLogStep): Promise<void> {
    const timestamp = new Date().toISOString();
    const detailText =
      step.detail !== undefined
        ? ` detail=${JSON.stringify(
            redactLogValue(step.detail as JsonValue, this.envSecrets),
          )}`
        : "";

    const line = `[${timestamp}] [${step.runId}] [${step.nodeName}] status=${step.status} durationMs=${step.durationMs} items=${step.itemCount}${detailText}\n`;

    this.writeChain = this.writeChain.then(async () => {
      await mkdir(dirname(this.logPath), { recursive: true });
      await this.rotateIfNeeded();
      await appendFile(this.logPath, line);
    });

    return this.writeChain;
  }

  private async rotateIfNeeded(): Promise<void> {
    const maxBytes = this.logMaxMB * 1024 * 1024;
    if (maxBytes <= 0) {
      return;
    }

    try {
      const info = await stat(this.logPath);
      if (info.size >= maxBytes) {
        await rename(this.logPath, `${this.logPath}.1`);
      }
    } catch {
      // File does not exist yet
    }
  }
}
