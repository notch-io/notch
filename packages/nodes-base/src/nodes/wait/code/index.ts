/**
 * `wait` action node — delays execution while cooperating with `AbortSignal`.
 *
 * @module @notch/nodes-base/wait
 */

import type { INodeType } from "@notch/workflow";

const waitNode: INodeType = {
  async execute() {
    const durationMs = this.getNodeParameter<number>("durationMs", 0, 0);
    const items = this.getInputData(0);
    const signal = this.getAbortSignal();

    if (durationMs > 0) {
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("Wait aborted"));
          return;
        }
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, durationMs);
        const onAbort = () => {
          clearTimeout(timer);
          reject(new Error("Wait aborted"));
        };
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }

    return [items.map((item, idx) => ({ ...item, pairedItem: { item: idx } }))];
  },
};

export default waitNode;
