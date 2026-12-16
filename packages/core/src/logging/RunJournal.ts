/**
 * Append-only JSONL run journal (`<home>/journal/<date>-<pid>.jsonl`) tracking
 * `accepted`, `started`, `finished`, `skipped`, and `interrupted` events (`T-305`).
 *
 * @module @notch/core/logging
 */

import { appendFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { redactText } from "./ExecutionLogWriter.ts";

/** Journal event types. */
export type JournalEventType =
  "accepted" | "started" | "finished" | "skipped" | "interrupted";

/** Single JSONL record in a journal file. */
export interface IJournalRecord {
  ts: string;
  event: JournalEventType;
  runId: string;
  workflow: string;
  status?: string;
  ms?: number;
  error?: string;
  reason?: string;
}

/** Aggregated run summary returned by `queryRuns`. */
export interface IRunSummary {
  runId: string;
  workflow: string;
  status: string;
  acceptedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  ms?: number;
  error?: string;
  events: IJournalRecord[];
}

const defaultMaxJournalBytes = 100 * 1024 * 1024;

/**
 * Per-process JSONL journal writer with secret redaction and total size capping.
 */
export class RunJournal {
  private writeChain: Promise<void> = Promise.resolve();
  private warnedFailure = false;

  constructor(
    private readonly journalDir: string,
    private readonly secretValues: readonly string[] = [],
    private readonly maxJournalBytes: number = defaultMaxJournalBytes,
  ) {}

  private currentFilePath(): string {
    const date = new Date().toISOString().slice(0, 10);
    return join(this.journalDir, `${date}-${process.pid}.jsonl`);
  }

  /** Appends a redacted journal event asynchronously without failing callers. */
  record(entry: Omit<IJournalRecord, "ts">): Promise<void> {
    const sanitized: IJournalRecord = {
      ts: new Date().toISOString(),
      event: entry.event,
      runId: entry.runId,
      workflow: entry.workflow,
      ...(entry.status !== undefined ? { status: entry.status } : {}),
      ...(entry.ms !== undefined ? { ms: entry.ms } : {}),
      ...(entry.error !== undefined
        ? { error: redactText(entry.error, this.secretValues) }
        : {}),
      ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
    };
    const line = `${JSON.stringify(sanitized)}\n`;

    this.writeChain = this.writeChain
      .then(async () => {
        await mkdir(this.journalDir, { recursive: true });
        await appendFile(this.currentFilePath(), line);
        await this.pruneIfOversized();
      })
      .catch((err) => {
        if (!this.warnedFailure) {
          this.warnedFailure = true;
          console.error(
            "[notch] journal write failed:",
            err instanceof Error ? err.message : String(err),
          );
        }
      });

    return this.writeChain;
  }

  /** Flushes pending journal writes. */
  async flush(): Promise<void> {
    await this.writeChain;
  }

  /**
   * Scans existing journal files on daemon startup and records `interrupted` for
   * any run that was `accepted` or `started` without a terminal `finished`/`interrupted`/`skipped`.
   */
  async markInterruptedOnStartup(): Promise<string[]> {
    const summaries = await queryJournalRuns(this.journalDir);
    const interrupted: string[] = [];
    for (const run of summaries) {
      if (run.status === "accepted" || run.status === "started") {
        await this.record({
          event: "interrupted",
          runId: run.runId,
          workflow: run.workflow,
          status: "interrupted",
          reason: "Daemon restarted before run finished",
        });
        interrupted.push(run.runId);
      }
    }
    return interrupted;
  }

  private async pruneIfOversized(): Promise<void> {
    if (this.maxJournalBytes <= 0) return;
    let names: string[];
    try {
      names = (await readdir(this.journalDir))
        .filter((n) => n.endsWith(".jsonl"))
        .sort();
    } catch {
      return;
    }

    const stats = await Promise.all(
      names.map(async (name) => {
        const full = join(this.journalDir, name);
        const st = await stat(full).catch(() => null);
        return st ? { full, size: st.size } : null;
      }),
    );

    const files = stats.filter(
      (s): s is { full: string; size: number } => s !== null,
    );
    let total = files.reduce((sum, f) => sum + f.size, 0);
    while (total > this.maxJournalBytes && files.length > 1) {
      const oldest = files.shift()!;
      await rm(oldest.full, { force: true }).catch(() => undefined);
      total -= oldest.size;
    }
  }
}

/**
 * Reads and aggregates all journal files in `journalDir` into run summaries.
 */
export async function queryJournalRuns(
  journalDir: string,
  filter: { workflow?: string; status?: string } = {},
): Promise<IRunSummary[]> {
  let names: string[];
  try {
    names = (await readdir(journalDir))
      .filter((n) => n.endsWith(".jsonl"))
      .sort();
  } catch {
    return [];
  }

  const byRunId = new Map<string, IRunSummary>();

  for (const name of names) {
    const text = await Bun.file(join(journalDir, name))
      .text()
      .catch(() => "");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let rec: IJournalRecord;
      try {
        rec = JSON.parse(trimmed) as IJournalRecord;
      } catch {
        continue;
      }
      if (!rec.runId || !rec.event) continue;

      let summary = byRunId.get(rec.runId);
      if (!summary) {
        summary = {
          runId: rec.runId,
          workflow: rec.workflow,
          status: rec.status ?? rec.event,
          events: [],
        };
        byRunId.set(rec.runId, summary);
      }
      summary.events.push(rec);
      if (rec.event === "accepted") summary.acceptedAt = rec.ts;
      if (rec.event === "started") {
        summary.startedAt = rec.ts;
        summary.status = "started";
      }
      if (rec.event === "skipped") {
        summary.status = "skipped";
      }
      if (rec.event === "interrupted") {
        summary.status = "interrupted";
        summary.finishedAt = rec.ts;
      }
      if (rec.event === "finished") {
        summary.status = rec.status ?? "finished";
        summary.finishedAt = rec.ts;
        if (rec.ms !== undefined) summary.ms = rec.ms;
        if (rec.error !== undefined) summary.error = rec.error;
      }
    }
  }

  const results = [...byRunId.values()].reverse();
  return results.filter((r) => {
    if (filter.workflow && r.workflow !== filter.workflow) return false;
    if (filter.status && r.status !== filter.status) return false;
    return true;
  });
}
