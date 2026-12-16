/**
 * `exec` action node — executes local commands via `Bun.spawn()` with
 * absolute `cwd` validation and `AbortSignal` timeout.
 *
 * @module @notch/nodes-base/exec
 */

import { isAbsolute } from "node:path";
import type { INodeExecutionData, INodeType } from "@notch/workflow";

const execNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const results: INodeExecutionData[] = [];

    for (let idx = 0; idx < items.length; idx++) {
      const command = this.getNodeParameter<string>("command", idx);
      const args = this.getNodeParameter<string[]>("args", idx, []);
      const cwd = this.getNodeParameter<string>("cwd", idx, "");
      const timeoutMs = this.getNodeParameter<number>("timeoutMs", idx, 15000);

      if (cwd !== "" && !isAbsolute(cwd)) {
        throw new Error(`exec: cwd must be an absolute path: "${cwd}"`);
      }

      const proc = Bun.spawn([command, ...args], {
        ...(cwd !== "" ? { cwd } : {}),
        stdout: "pipe",
        stderr: "pipe",
        signal: AbortSignal.any([
          this.getAbortSignal(),
          AbortSignal.timeout(timeoutMs),
        ]),
      });

      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);

      results.push({
        json: { exitCode, stdout, stderr },
        pairedItem: { item: idx },
      });
    }

    return [results];
  },
};

export default execNode;
