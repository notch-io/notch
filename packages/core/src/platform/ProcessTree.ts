/**
 * Cross-platform process-tree termination helper (`core/platform`).
 *
 * @module @notch/core/platform
 */

/**
 * Terminates a spawned subprocess and its descendants.
 * On POSIX, kills the process group when `detached: true` was used, falling
 * back to `proc.kill()`. On Windows, invokes `taskkill /T /F`.
 */
export async function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }

  if (process.platform === "win32") {
    try {
      const killer = Bun.spawn(["taskkill", "/PID", String(pid), "/T", "/F"], {
        stdout: "ignore",
        stderr: "ignore",
      });
      await killer.exited;
    } catch {
      // Best-effort cleanup
    }
    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited
    }
  }
}
