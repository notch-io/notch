/**
 * Strictly read-only reader for Notch's existing redacted JSONL log files and
 * run journal (`~/.notch/journal/*.jsonl`). Never touches the daemon process.
 *
 * @module @notch/platform/server
 */

import { isAbsolute } from "node:path";
import { queryJournalRuns, resolveNotchPath } from "@notch/core";
import type { JsonValue } from "@notch/node-api";
import type {
  IJournalRunsResponse,
  ILogLineEntry,
  ILogsResponse,
} from "../types/index.ts";

/** Reads run summaries from `~/.notch/journal` (read-only). */
export async function readJournalRuns(
  journalDir: string,
  filter: { workflow?: string; status?: string } = {},
): Promise<IJournalRunsResponse> {
  const runs = await queryJournalRuns(journalDir, filter);
  return { runs };
}

/**
 * Reads the trailing `maxLines` entries from a Notch JSONL log file (plus `.1`
 * rotated backup if needed). Accepts absolute paths, `@data/...`, or `@workflow/...`.
 */
export async function readWorkflowLogs(
  targetPath: string,
  options: {
    workflowName?: string;
    workflowSourcePath?: string;
    homeDir: string;
    maxLines?: number;
  },
): Promise<ILogsResponse> {
  const maxLines = Math.min(Math.max(options.maxLines ?? 100, 1), 500);
  let resolvedPath: string;
  try {
    resolvedPath = isAbsolute(targetPath)
      ? targetPath
      : resolveNotchPath(targetPath, {
          workflowName: options.workflowName ?? "workflow",
          ...(options.workflowSourcePath
            ? { workflowSourcePath: options.workflowSourcePath }
            : {}),
          homeDir: options.homeDir,
        });
  } catch (err) {
    return {
      ok: false,
      lines: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const file = Bun.file(resolvedPath);
  const rotated = Bun.file(`${resolvedPath}.1`);
  if (!(await file.exists()) && !(await rotated.exists())) {
    return { ok: true, path: resolvedPath, lines: [] };
  }

  const collected: string[] = [];
  if (await file.exists()) {
    const text = await file.text();
    for (const line of text.trimEnd().split("\n")) {
      if (line) collected.push(line);
    }
  }
  if (collected.length < maxLines && (await rotated.exists())) {
    const rotText = await rotated.text();
    const rotLines = rotText.trimEnd().split("\n").filter(Boolean);
    const needed = maxLines - collected.length;
    collected.unshift(...rotLines.slice(-needed));
  }

  const tail = collected.slice(-maxLines);
  const lines: ILogLineEntry[] = tail.map((raw) => {
    try {
      const parsed = JSON.parse(raw) as {
        ts?: string;
        runId?: string;
        node?: string;
        status?: string;
        ms?: number;
        items?: number;
        error?: JsonValue;
        detail?: JsonValue;
      };
      return {
        raw,
        ...(parsed.ts ? { ts: parsed.ts } : {}),
        ...(parsed.runId ? { runId: parsed.runId } : {}),
        ...(parsed.node ? { node: parsed.node } : {}),
        ...(parsed.status ? { status: parsed.status } : {}),
        ...(parsed.ms !== undefined ? { ms: parsed.ms } : {}),
        ...(parsed.items !== undefined ? { items: parsed.items } : {}),
        ...(parsed.error !== undefined ? { error: parsed.error } : {}),
        ...(parsed.detail !== undefined ? { detail: parsed.detail } : {}),
      };
    } catch {
      return { raw };
    }
  });

  return { ok: true, path: resolvedPath, lines };
}
