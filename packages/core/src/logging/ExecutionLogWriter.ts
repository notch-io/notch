/**
 * Atomic, secret-redacted, size-rotating JSONL log writer and shared redactor.
 *
 * @module @notch/core/logging
 */

import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import type { JsonValue } from "@notch/workflow";

const sensitiveKeyPattern =
  /^(authorization|x-api-key|cookie|set-cookie|token|secret|password|api[-_]?key|access[-_]?token|client[-_]?secret|refresh[-_]?token|private[-_]?key)$/i;

const ignoredCommonLiterals = new Set(["true", "false", "null", "undefined"]);

/** Single step trace written to a workflow log file. */
export interface IExecutionLogStep {
  /** Execution run ID. */
  runId: string;
  /** Workflow name. */
  workflow?: string;
  /** Node name. */
  nodeName: string;
  /** Event type (defaults to `"step"`). */
  event?: string;
  /** Log level (defaults to `"info"` or `"error"`). */
  level?: "info" | "warn" | "error";
  /** Step outcome. */
  status: "success" | "error" | "skipped" | "failed" | "canceled";
  /** Step execution duration in milliseconds. */
  durationMs: number;
  /** Total output item count emitted by the node. */
  itemCount: number;
  /** Optional sanitized output or error summary. */
  detail?: unknown;
}

/**
 * Expands raw secret strings into raw + URL-encoded + base64 variants for redaction,
 * filtering out trivial values (length < 4 or common boolean/null literals).
 */
export function buildSecretList(
  env: Record<string, string | undefined> = {},
  secrets: Record<string, unknown> = {},
  extraSecrets: readonly string[] = [],
): string[] {
  const raw = new Set<string>();

  const add = (val: string) => {
    if (val.length < 4 || ignoredCommonLiterals.has(val.toLowerCase())) {
      return;
    }
    raw.add(val);
    const urlEncoded = encodeURIComponent(val);
    if (urlEncoded !== val && urlEncoded.length >= 4) {
      raw.add(urlEncoded);
    }
    const b64 = Buffer.from(val, "utf8").toString("base64");
    if (b64.length >= 6) {
      raw.add(b64);
    }
  };

  for (const v of Object.values(env)) {
    if (typeof v === "string") add(v);
  }
  for (const v of collectSecretStrings(secrets)) {
    add(v);
  }
  for (const v of extraSecrets) {
    add(v);
  }

  return [...raw].sort((a, b) => b.length - a.length);
}

/** Redacts secret substrings from plain text. */
export function redactText(
  text: string,
  secretValues: readonly string[],
): string {
  let out = text;
  for (const secret of secretValues) {
    if (out.includes(secret)) {
      out = out.split(secret).join("***REDACTED***");
    }
  }
  return out;
}

/**
 * Recursively redacts sensitive keys, secret values (raw/URL/base64), and inline
 * base64 payloads before writing to any log, console, journal, or HTTP sink.
 */
export function redactLogValue(
  value: unknown,
  secretValues: readonly string[] = [],
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return redactText(value, secretValues);
  }

  if (typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, secretValues));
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
      redacted[key] = redactLogValue(entry, secretValues);
    }
  }
  return redacted;
}

/**
 * Streams JSONL events atomically to a workflow's log file with automatic
 * secret redaction, per-path writer sharing, and size-based rotation.
 */
export class ExecutionLogWriter {
  private static readonly writers = new Map<string, ExecutionLogWriter>();

  private secretValues: string[];
  private writeChain: Promise<void> = Promise.resolve();
  private warnedWriteFailure = false;

  /**
   * Returns a shared `ExecutionLogWriter` per resolved file path in this process.
   */
  static forPath(
    logPath: string,
    logMaxMB = 25,
    env: Record<string, string | undefined> = {},
    secrets: Record<string, unknown> = {},
    extraSecrets: readonly string[] = [],
  ): ExecutionLogWriter {
    const key = resolve(logPath);
    const existing = ExecutionLogWriter.writers.get(key);
    if (existing) {
      existing.mergeSecrets(env, secrets, extraSecrets);
      return existing;
    }
    const writer = new ExecutionLogWriter(
      key,
      logMaxMB,
      env,
      secrets,
      extraSecrets,
    );
    ExecutionLogWriter.writers.set(key, writer);
    return writer;
  }

  constructor(
    private readonly logPath: string,
    private readonly logMaxMB: number = 25,
    env: Record<string, string | undefined> = process.env,
    secrets: Record<string, unknown> = {},
    extraSecrets: readonly string[] = [],
  ) {
    if (!isAbsolute(logPath)) {
      throw new Error(`Log path must be absolute: "${logPath}"`);
    }
    this.secretValues = buildSecretList(env, secrets, extraSecrets);
  }

  private mergeSecrets(
    env: Record<string, string | undefined>,
    secrets: Record<string, unknown>,
    extraSecrets: readonly string[],
  ): void {
    const next = buildSecretList(env, secrets, extraSecrets);
    this.secretValues = [...new Set([...this.secretValues, ...next])].sort(
      (a, b) => b.length - a.length,
    );
  }

  /**
   * Formats, redacts, and atomically appends a single JSONL execution event.
   * Logging failures warn once and never fail a workflow run.
   */
  appendStep(step: IExecutionLogStep): Promise<void> {
    const redactedDetail =
      step.detail !== undefined
        ? redactLogValue(step.detail as JsonValue, this.secretValues)
        : undefined;

    const record: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level:
        step.level ??
        (step.status === "error" || step.status === "failed"
          ? "error"
          : "info"),
      event: step.event ?? "step",
      workflow: step.workflow ?? null,
      runId: step.runId,
      node: step.nodeName,
      status: step.status,
      ms: step.durationMs,
      items: step.itemCount,
      error:
        step.status === "error" || step.status === "failed"
          ? (redactedDetail ?? null)
          : null,
    };
    if (
      redactedDetail !== undefined &&
      step.status !== "error" &&
      step.status !== "failed"
    ) {
      record.detail = redactedDetail;
    }

    const line = `${JSON.stringify(record)}\n`;

    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(dirname(this.logPath), { recursive: true });
        await this.rotateIfNeeded();
        await appendFile(this.logPath, line);
      })
      .catch((err) => {
        if (!this.warnedWriteFailure) {
          this.warnedWriteFailure = true;
          console.error(
            `[notch] log write failed for "${this.logPath}":`,
            err instanceof Error ? err.message : String(err),
          );
        }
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

function collectSecretStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (value.length >= 4) {
      out.push(value);
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSecretStrings(item, out);
    }
    return out;
  }
  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) {
      collectSecretStrings(entry, out);
    }
  }
  return out;
}
