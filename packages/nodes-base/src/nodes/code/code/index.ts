/**
 * `code` action node — executes user JavaScript inside an isolated `Bun.spawn()`
 * subprocess with `AbortSignal.timeout(timeoutMs)` so infinite loops can be
 * hard-killed without affecting the host daemon.
 *
 * @module @notch/nodes-base/code
 */

import type {
  INodeExecutionData,
  INodeType,
  JsonObject,
} from "@notch/workflow";

const codeNode: INodeType = {
  async execute() {
    const items = this.getInputData(0);
    const jsCode = this.getNodeParameter<string>("jsCode", 0);
    const timeoutMs = this.getNodeParameter<number>("timeoutMs", 0, 5000);

    const runnerScript = `
      const inputText = await new Response(Bun.stdin.stream()).text();
      const items = JSON.parse(inputText);
      const fn = new Function("items", ${JSON.stringify(jsCode)});
      const result = await fn(items);
      process.stdout.write(JSON.stringify(result ?? []));
    `;

    const proc = Bun.spawn(["bun", "-e", runnerScript], {
      stdin: new TextEncoder().encode(JSON.stringify(items)),
      stdout: "pipe",
      stderr: "pipe",
      signal: AbortSignal.any([
        this.getAbortSignal(),
        AbortSignal.timeout(timeoutMs),
      ]),
    });

    const [exitCode, stdoutText, stderrText] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    if (exitCode !== 0) {
      throw new Error(
        `code subprocess exited with ${exitCode}: ${stderrText.trim() || "execution failed or timed out"}`,
      );
    }

    const parsed = JSON.parse(stdoutText || "[]") as unknown;
    if (!Array.isArray(parsed)) {
      throw new Error("code node must return an array of items or objects");
    }

    const normalized: INodeExecutionData[] = parsed.map((entry, idx) => {
      if (
        typeof entry === "object" &&
        entry !== null &&
        "json" in entry &&
        typeof (entry as { json: unknown }).json === "object"
      ) {
        return entry as INodeExecutionData;
      }
      return {
        json:
          typeof entry === "object" && entry !== null && !Array.isArray(entry)
            ? (entry as JsonObject)
            : { value: entry as JsonObject[string] },
        pairedItem: { item: Math.min(idx, Math.max(0, items.length - 1)) },
      };
    });

    return [normalized];
  },
};

export default codeNode;
