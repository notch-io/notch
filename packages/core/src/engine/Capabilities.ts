/**
 * Engine-owned node capabilities: size-limited streaming HTTP fetch, process-tree
 * managed command execution, isolated `BUN_BE_BUN=1` JS runner, and safe timers.
 *
 * @module @notch/core/engine
 */

import type { JsonValue, TimerHandle } from "@notch/node-api";
import { killProcessTree } from "../platform/index.ts";

const defaultMaxBytes = 10 * 1024 * 1024;
const maxTimeoutMs = 2_147_000_000;
const minEveryMs = 1000;

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  onLimitExceeded: () => void,
): Promise<Uint8Array> {
  if (!stream) {
    return new Uint8Array(0);
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        onLimitExceeded();
        await reader.cancel().catch(() => undefined);
        throw new Error(`Stream exceeded maxBytes limit (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Creates a size-limited, AbortSignal-linked `http.fetch` capability.
 */
export function createHttpCapability(parentSignal: AbortSignal) {
  return {
    async fetch(
      url: string,
      init?: RequestInit & { maxBytes?: number },
    ): Promise<Response> {
      const maxBytes = init?.maxBytes ?? defaultMaxBytes;
      const localAbort = new AbortController();
      const signal = init?.signal
        ? AbortSignal.any([parentSignal, init.signal, localAbort.signal])
        : AbortSignal.any([parentSignal, localAbort.signal]);

      const { maxBytes: _ignored, ...fetchInit } = init ?? {};
      const res = await globalThis.fetch(url, { ...fetchInit, signal });

      const contentLength = res.headers.get("content-length");
      if (contentLength !== null && Number(contentLength) > maxBytes) {
        localAbort.abort();
        throw new Error(
          `HTTP response Content-Length (${contentLength}) exceeds maxBytes (${maxBytes})`,
        );
      }

      const bodyBytes = await readStreamWithLimit(res.body, maxBytes, () =>
        localAbort.abort(),
      );

      return new Response(bodyBytes as unknown as BodyInit, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });
    },
  };
}

/**
 * Creates a process-tree managed `process.run` capability.
 */
export function createProcessCapability(parentSignal: AbortSignal) {
  return {
    async run(
      cmd: string[],
      options: {
        cwd?: string;
        stdin?: Uint8Array;
        env?: Record<string, string>;
        maxBytes?: number;
      } = {},
    ): Promise<{ exitCode: number; stdout: Uint8Array; stderr: Uint8Array }> {
      if (parentSignal.aborted) {
        throw new Error("Process execution aborted before start");
      }
      const maxBytes = options.maxBytes ?? defaultMaxBytes;
      const proc = Bun.spawn(cmd, {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.stdin ? { stdin: options.stdin } : {}),
        ...(options.env ? { env: options.env } : {}),
        stdout: "pipe",
        stderr: "pipe",
        ...(process.platform !== "win32" ? { detached: true } : {}),
      });

      const onAbort = () => {
        void killProcessTree(proc.pid);
      };
      parentSignal.addEventListener("abort", onAbort, { once: true });

      try {
        const [exitCode, stdout, stderr] = await Promise.all([
          proc.exited,
          readStreamWithLimit(
            proc.stdout,
            maxBytes,
            () => void killProcessTree(proc.pid),
          ),
          readStreamWithLimit(
            proc.stderr,
            maxBytes,
            () => void killProcessTree(proc.pid),
          ),
        ]);
        return { exitCode, stdout, stderr };
      } finally {
        parentSignal.removeEventListener("abort", onAbort);
      }
    },
  };
}

/**
 * Creates `runJavaScript(source, input)` executed inside `process.execPath` with `BUN_BE_BUN=1`.
 */
export function createRunJavaScriptCapability(parentSignal: AbortSignal) {
  const procCap = createProcessCapability(parentSignal);
  return async (source: string, input: JsonValue): Promise<JsonValue> => {
    const runner = `
      const raw = await new Response(Bun.stdin.stream()).text();
      const input = JSON.parse(raw);
      const fn = new Function("input", ${JSON.stringify(source)});
      const out = await fn(input);
      process.stdout.write(JSON.stringify(out === undefined ? null : out));
    `;
    const minimalEnv: Record<string, string> = { BUN_BE_BUN: "1" };
    for (const k of [
      "PATH",
      "Path",
      "TMPDIR",
      "TMP",
      "TEMP",
      "HOME",
      "USERPROFILE",
      "SystemRoot",
      "SYSTEMROOT",
    ]) {
      const v = process.env[k];
      if (v !== undefined) minimalEnv[k] = v;
    }

    const res = await procCap.run([process.execPath, "-e", runner], {
      stdin: new TextEncoder().encode(JSON.stringify(input)),
      env: minimalEnv,
    });

    if (res.exitCode !== 0) {
      const errText = new TextDecoder().decode(res.stderr).trim();
      throw new Error(
        `runJavaScript exited with code ${res.exitCode}${errText ? `: ${errText}` : ""}`,
      );
    }

    const outText = new TextDecoder().decode(res.stdout).trim();
    return (outText ? JSON.parse(outText) : null) as JsonValue;
  };
}

/**
 * Creates safe `at(when, fn)` and non-overlapping `every(ms, fn)` trigger timers.
 */
export function createTimerCapabilities(
  parentSignal: AbortSignal,
  onError: (err: Error) => void,
) {
  const at = (when: Date, fn: () => void | Promise<void>): TimerHandle => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const targetMs = when.getTime();

    const cleanup = () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      parentSignal.removeEventListener("abort", cleanup);
    };

    const arm = () => {
      if (cancelled || parentSignal.aborted) return;
      const remaining = targetMs - Date.now();
      if (remaining <= 0) {
        cleanup();
        Promise.resolve(fn()).catch((err) =>
          onError(err instanceof Error ? err : new Error(String(err))),
        );
        return;
      }
      timer = setTimeout(arm, Math.min(remaining, maxTimeoutMs));
    };

    parentSignal.addEventListener("abort", cleanup, { once: true });
    arm();
    return { cancel: cleanup };
  };

  const every = (ms: number, fn: () => void | Promise<void>): TimerHandle => {
    if (!Number.isFinite(ms) || ms < minEveryMs) {
      throw new Error(`every(ms) requires ms >= ${minEveryMs}`);
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      parentSignal.removeEventListener("abort", cleanup);
    };

    const scheduleNext = () => {
      if (cancelled || parentSignal.aborted) return;
      timer = setTimeout(async () => {
        if (cancelled || parentSignal.aborted) return;
        try {
          await fn();
        } catch (err) {
          onError(err instanceof Error ? err : new Error(String(err)));
        }
        scheduleNext();
      }, ms);
    };

    parentSignal.addEventListener("abort", cleanup, { once: true });
    scheduleNext();
    return { cancel: cleanup };
  };

  return { at, every };
}
