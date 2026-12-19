/**
 * In-memory tracker for active editor test runs, supporting cooperative cancellation
 * via `POST /api/runs/:runId/stop`.
 *
 * @module @notch/platform/server
 */

/** Tracks active `AbortController` instances keyed by run identifier. */
export class RunTracker {
  private readonly active = new Map<string, AbortController>();

  /** Registers a new in-flight run and returns its `AbortController`. */
  create(runId: string): AbortController {
    const controller = new AbortController();
    this.active.set(runId, controller);
    return controller;
  }

  /** Removes a completed run from tracking. */
  finish(runId: string): void {
    this.active.delete(runId);
  }

  /** Aborts an active run if present, returning `true` when found. */
  cancel(runId: string): boolean {
    const controller = this.active.get(runId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  /** Aborts all active runs (called on `Ctrl+C` shutdown). */
  cancelAll(): void {
    for (const controller of this.active.values()) {
      controller.abort();
    }
    this.active.clear();
  }

  /** Returns the number of currently active test runs. */
  get activeCount(): number {
    return this.active.size;
  }
}
