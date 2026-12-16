/**
 * Bounded in-memory concurrency queue for workflow runs.
 *
 * @module @notch/core/queue
 */

/** Options configuring `ExecutionQueue`. */
export interface IExecutionQueueOptions {
  /** Maximum concurrent workflow runs (default `10`). */
  maxConcurrentRuns?: number;
  /** Maximum pending queued tasks before rejecting (default `100`). */
  maxQueueSize?: number;
}

interface QueuedTask<T> {
  fn: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

/**
 * Bounded FIFO concurrency queue preventing burst traffic from exhausting RAM.
 */
export class ExecutionQueue {
  private readonly maxConcurrentRuns: number;
  private readonly maxQueueSize: number;
  private readonly pending: QueuedTask<unknown>[] = [];
  private activeCount = 0;
  private draining = false;
  private drainResolvers: Array<() => void> = [];

  constructor(options: IExecutionQueueOptions = {}) {
    this.maxConcurrentRuns = Math.max(1, options.maxConcurrentRuns ?? 10);
    this.maxQueueSize = Math.max(0, options.maxQueueSize ?? 100);
  }

  /**
   * Enqueues a workflow run task, rejecting immediately if the queue is full
   * or draining.
   *
   * @param task - Async workflow run function.
   * @returns Promise resolving to the task's result.
   */
  enqueue<T>(task: () => Promise<T>): Promise<T> {
    if (this.draining) {
      return Promise.reject(new Error("ExecutionQueue is draining"));
    }

    if (
      this.activeCount >= this.maxConcurrentRuns &&
      this.pending.length >= this.maxQueueSize
    ) {
      return Promise.reject(
        new Error(
          `ExecutionQueue capacity exceeded (maxQueueSize=${this.maxQueueSize})`,
        ),
      );
    }

    return new Promise<T>((resolve, reject) => {
      this.pending.push({
        fn: task as () => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.pump();
    });
  }

  /**
   * Prevents new enqueues and resolves once all active and pending runs finish.
   */
  async drain(): Promise<void> {
    this.draining = true;
    if (this.activeCount === 0 && this.pending.length === 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.drainResolvers.push(resolve);
    });
  }

  /**
   * Returns current active and queued run counts.
   */
  getStats(): { active: number; queued: number; draining: boolean } {
    return {
      active: this.activeCount,
      queued: this.pending.length,
      draining: this.draining,
    };
  }

  private pump(): void {
    while (
      this.activeCount < this.maxConcurrentRuns &&
      this.pending.length > 0
    ) {
      const next = this.pending.shift()!;
      this.activeCount++;
      next
        .fn()
        .then(next.resolve, next.reject)
        .finally(() => {
          this.activeCount--;
          this.pump();
          if (
            this.draining &&
            this.activeCount === 0 &&
            this.pending.length === 0
          ) {
            const resolvers = this.drainResolvers.splice(0);
            for (const resolve of resolvers) {
              resolve();
            }
          }
        });
    }
  }
}
