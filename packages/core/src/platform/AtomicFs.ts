/**
 * Cross-platform atomic file replacement and exclusive advisory file locks.
 *
 * @module @notch/core/platform
 */

import {
  chmod,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";

const windowsSharingRetryDelaysMs = [10, 25, 50, 100, 200];
const staleLockMs = 60_000;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

async function renameWithWindowsRetry(
  fromPath: string,
  toPath: string,
): Promise<void> {
  for (
    let attempt = 0;
    attempt <= windowsSharingRetryDelaysMs.length;
    attempt++
  ) {
    try {
      await rename(fromPath, toPath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      const retryable =
        process.platform === "win32" &&
        (code === "EPERM" || code === "EBUSY" || code === "EACCES");
      if (!retryable || attempt === windowsSharingRetryDelaysMs.length) {
        throw err;
      }
      await Bun.sleep(windowsSharingRetryDelaysMs[attempt]!);
    }
  }
}

/**
 * Atomically writes `data` to `targetPath` via a same-directory temp file,
 * flush (`datasync`), and atomic rename.
 */
export async function atomicWrite(
  targetPath: string,
  data: string | Uint8Array,
  options: { mode?: number } = {},
): Promise<void> {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(
    dir,
    `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );

  const handle = await open(tmpPath, "w", options.mode ?? 0o644);
  try {
    const bytes =
      typeof data === "string" ? new TextEncoder().encode(data) : data;
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }

  if (options.mode !== undefined && process.platform !== "win32") {
    await chmod(tmpPath, options.mode);
  }

  try {
    await renameWithWindowsRetry(tmpPath, targetPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Acquires an exclusive lock file (`wx` create) with PID + timestamp metadata,
 * runs `fn`, and releases the lock in `finally`.
 */
export async function withLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  timeoutMs = 15_000,
): Promise<T> {
  await mkdir(dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, ts: Date.now() }),
        );
      } finally {
        await handle.close();
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw err;
      }

      // Check for stale lock (dead PID or expired timestamp)
      try {
        const raw = await readFile(lockPath, "utf8");
        const parsed = JSON.parse(raw) as { pid?: number; ts?: number };
        const age = Date.now() - (parsed.ts ?? 0);
        if (
          (typeof parsed.pid === "number" && !isPidAlive(parsed.pid)) ||
          age > staleLockMs
        ) {
          await rm(lockPath, { force: true });
          continue;
        }
      } catch {
        try {
          const st = await stat(lockPath);
          if (Date.now() - st.mtimeMs > staleLockMs) {
            await rm(lockPath, { force: true });
            continue;
          }
        } catch {
          // Lock disappeared concurrently
          continue;
        }
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock "${lockPath}"`);
      }
      await Bun.sleep(20);
    }
  }

  try {
    return await fn();
  } finally {
    await rm(lockPath, { force: true }).catch(() => undefined);
  }
}
