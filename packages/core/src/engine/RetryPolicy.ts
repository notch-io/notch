/**
 * Structural `NodeError` recognition, retryability classification, and
 * exponential backoff with jitter (`T-204`).
 *
 * @module @notch/core/engine
 */

import type { ItemError, JsonObject } from "@notch/node-api";
import type { IRetryConfig } from "@notch/workflow";

const retryableNetworkCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
]);

/** Extracts structural `ItemError` fields from an unknown thrown value. */
export function toItemError(err: unknown, nodeName: string): ItemError {
  if (err instanceof Error) {
    const rec = err as Error & {
      code?: unknown;
      retryable?: unknown;
      details?: unknown;
    };
    const itemErr: ItemError = {
      message: err.message,
      node: nodeName,
    };
    if (typeof rec.code === "string" || typeof rec.code === "number") {
      itemErr.code = rec.code;
    }
    if (typeof rec.retryable === "boolean") {
      itemErr.retryable = rec.retryable;
    }
    if (
      typeof rec.details === "object" &&
      rec.details !== null &&
      !Array.isArray(rec.details)
    ) {
      itemErr.details = rec.details as JsonObject;
    }
    return itemErr;
  }

  return {
    message: String(err),
    node: nodeName,
  };
}

/**
 * Retry ONLY when `error.name === "NodeError"` with `retryable === true`,
 * or when `error.code` is a known transient network error code.
 * Never matches error message strings.
 */
export function isRetryableError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const rec = err as { name?: unknown; code?: unknown; retryable?: unknown };
  if (rec.name === "NodeError" && rec.retryable === true) {
    return true;
  }
  if (typeof rec.code === "string" && retryableNetworkCodes.has(rec.code)) {
    return true;
  }
  return false;
}

/** Computes clamped retry attempts (1..5) and base delay (0..60,000 ms). */
export function normalizeRetryConfig(config?: IRetryConfig): {
  maxTries: number;
  delayMs: number;
} {
  if (!config) {
    return { maxTries: 1, delayMs: 0 };
  }
  const maxTries = Math.min(5, Math.max(1, config.maxTries ?? 1));
  const delayMs = Math.min(60_000, Math.max(0, config.delayMs ?? 1000));
  return { maxTries, delayMs };
}

/** Exponential backoff with full-range jitter (50%..100%), capped at 60,000 ms. */
export function computeBackoffWithJitter(
  baseDelayMs: number,
  attempt: number,
): number {
  const exp = Math.min(60_000, baseDelayMs * 2 ** attempt);
  return Math.floor(exp * (0.5 + Math.random() * 0.5));
}

/** Sleeps for `ms` milliseconds, rejecting immediately if `signal` aborts. */
export async function sleepWithAbort(
  ms: number,
  signal: AbortSignal,
): Promise<void> {
  if (ms <= 0) return;
  if (signal.aborted) {
    throw new Error("Aborted during retry backoff");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted during retry backoff"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
