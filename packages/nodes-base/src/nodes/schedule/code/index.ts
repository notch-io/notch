/**
 * `schedule` trigger node — emits timestamped items on a fixed interval.
 *
 * @module @notch/nodes-base/schedule
 */

import type { INodeType } from "@notch/workflow";

const scheduleNode: INodeType = {
  async trigger() {
    const intervalMs = this.getNodeParameter<number>("intervalMs", 60000);
    if (intervalMs <= 0) {
      throw new Error("schedule: intervalMs must be greater than 0");
    }

    const emitOnStart = this.getNodeParameter<boolean>("emitOnStart", false);
    const emitTick = () => {
      this.emit([[{ json: { timestamp: new Date().toISOString() } }]]);
    };

    if (emitOnStart) {
      emitTick();
    }

    const timer = setInterval(emitTick, intervalMs);
    const signal = this.getAbortSignal();
    const onAbort = () => clearInterval(timer);
    signal.addEventListener("abort", onAbort, { once: true });

    return {
      closeFunction() {
        clearInterval(timer);
        signal.removeEventListener("abort", onAbort);
      },
    };
  },
};

export default scheduleNode;
