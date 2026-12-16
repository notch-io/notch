import { describe, expect, it } from "bun:test";
import { ExecutionQueue } from "../queue/index.ts";

describe("ExecutionQueue", () => {
  it("enforces maxConcurrentRuns, maxQueueSize, and drains cleanly", async () => {
    const queue = new ExecutionQueue({
      maxConcurrentRuns: 2,
      maxQueueSize: 1,
    });

    let activePeak = 0;
    let activeNow = 0;

    const makeTask = (val: number) => async () => {
      activeNow++;
      activePeak = Math.max(activePeak, activeNow);
      await Bun.sleep(15);
      activeNow--;
      return val;
    };

    const p1 = queue.enqueue(makeTask(1));
    const p2 = queue.enqueue(makeTask(2));
    const p3 = queue.enqueue(makeTask(3));

    await expect(queue.enqueue(makeTask(4))).rejects.toThrow(
      "capacity exceeded",
    );

    const drainPromise = queue.drain();
    await expect(queue.enqueue(makeTask(5))).rejects.toThrow("draining");

    const results = await Promise.all([p1, p2, p3]);
    await drainPromise;

    expect(results).toEqual([1, 2, 3]);
    expect(activePeak).toBe(2);
    expect(queue.getStats()).toEqual({ active: 0, queued: 0, draining: true });
  });
});
