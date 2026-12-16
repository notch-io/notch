import { afterEach, describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { NodeRegistry, WorkflowExecute } from "@notch/core";
import { compileWorkflowDefinition } from "@notch/workflow";
import { loadBaseNodes } from "../index.ts";

describe("@notch/nodes-base utility 9", () => {
  const tempRoot = join("/tmp", `notch-util-nodes-${Date.now()}`);

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("runs filter, sort, limit, and removeDuplicates with stateFile", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);
    const engine = new WorkflowExecute(registry);
    const stateFile = join(tempRoot, "seen.json");

    const flow = compileWorkflowDefinition(
      {
        name: "filter-sort-limit-dedupe",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Filter",
            type: "filter",
            params: { condition: "={{ $json.score >= 10 }}" },
          },
          {
            name: "Dedupe",
            type: "removeDuplicates",
            params: {
              operation: "previousExecutions",
              compareField: "id",
              stateFile,
            },
          },
          {
            name: "Sort",
            type: "sort",
            params: { type: "field", fieldName: "score", order: "descending" },
          },
          {
            name: "Limit",
            type: "limit",
            params: { maxItems: 2, keep: "firstItems" },
          },
        ],
        connections: [
          { from: "Start", to: "Filter" },
          { from: "Filter", fromOutput: "kept", to: "Dedupe" },
          { from: "Dedupe", fromOutput: "kept", to: "Sort" },
          { from: "Sort", to: "Limit" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const input = [
      [
        { json: { id: "a", score: 5 } },
        { json: { id: "b", score: 20 } },
        { json: { id: "c", score: 50 } },
        { json: { id: "b", score: 20 } },
        { json: { id: "d", score: 30 } },
      ],
    ];

    const res1 = await engine.run(flow, { initialData: input });
    expect(res1.ok).toBe(true);
    expect(res1.data[0]?.map((i) => i.json.id)).toEqual(["c", "d"]);

    const res2 = await engine.run(flow, { initialData: input });
    expect(res2.ok).toBe(true);
    expect(res2.data[0]).toEqual([]);
  });

  it("runs files, crypto, compareDatasets, stopAndError, and respondToWebhook", async () => {
    const registry = new NodeRegistry();
    await loadBaseNodes(registry);
    const engine = new WorkflowExecute(registry);
    const dataPath = join(tempRoot, "data.json");

    const fileCryptoFlow = compileWorkflowDefinition(
      {
        name: "files-crypto",
        nodes: [
          { name: "Start", type: "manual", params: { payload: { msg: "hi" } } },
          {
            name: "Hash",
            type: "crypto",
            params: {
              action: "hash",
              algorithm: "sha256",
              value: "={{ $json.msg }}",
              destinationField: "digest",
            },
          },
          {
            name: "Write",
            type: "files",
            params: {
              operation: "write",
              filePath: dataPath,
              data: "={{ $json }}",
            },
          },
          {
            name: "Read",
            type: "files",
            params: {
              operation: "read",
              filePath: dataPath,
            },
          },
        ],
        connections: [
          { from: "Start", to: "Hash" },
          { from: "Hash", to: "Write" },
          { from: "Write", to: "Read" },
        ],
      },
      (t) => registry.getSchema(t),
    );

    const fileRes = await engine.run(fileCryptoFlow);
    expect(fileRes.ok).toBe(true);
    const readData = fileRes.data[0]?.[0]?.json.data as {
      msg: string;
      digest: string;
    };
    expect(readData.msg).toBe("hi");
    expect(readData.digest).toHaveLength(64);

    const stopFlow = compileWorkflowDefinition(
      {
        name: "stop-flow",
        nodes: [
          { name: "Start", type: "manual" },
          {
            name: "Stop",
            type: "stopAndError",
            params: { errorMessage: "Explicit halt", errorCode: "E_HALT" },
          },
        ],
        connections: [{ from: "Start", to: "Stop" }],
      },
      (t) => registry.getSchema(t),
    );
    const stopRes = await engine.run(stopFlow);
    expect(stopRes.ok).toBe(false);
    expect(stopRes.error?.message).toBe("Explicit halt");
    expect(stopRes.error?.code).toBe("E_HALT");

    let sentResponse: unknown;
    const replyFlow = compileWorkflowDefinition(
      {
        name: "reply-flow",
        nodes: [
          { name: "Start", type: "manual", params: { payload: { id: 7 } } },
          {
            name: "Reply",
            type: "respondToWebhook",
            params: {
              respondWith: "firstItem",
              responseCode: 201,
            },
          },
        ],
        connections: [{ from: "Start", to: "Reply" }],
      },
      (t) => registry.getSchema(t),
    );
    const replyRes = await engine.run(replyFlow, {
      onSendResponse: (res) => {
        sentResponse = res;
      },
    });
    expect(replyRes.ok).toBe(true);
    expect(sentResponse).toEqual({
      status: 201,
      headers: {},
      body: { id: 7 },
    });

    const compareEntry = registry.get("compareDatasets")!;
    const compCompiled = compileWorkflowDefinition(
      {
        name: "compare",
        nodes: [
          {
            name: "Diff",
            type: "compareDatasets",
            params: { matchField: "id" },
          },
        ],
        connections: [],
      },
      (t) => registry.getSchema(t),
    );
    const { ExecuteContext } = await import("@notch/core");
    const ctx = new ExecuteContext({
      node: compCompiled.nodes.get("Diff")!,
      executeData: {
        main: [
          [{ json: { id: 1, v: "a" } }, { json: { id: 2, v: "old" } }],
          [{ json: { id: 2, v: "new" } }, { json: { id: 3, v: "c" } }],
        ],
        source: [null, null],
      },
      runId: "r1",
      now: new Date().toISOString(),
      maxBinaryBytes: 1024 * 1024,
      abortSignal: new AbortController().signal,
      env: {},
      creds: {},
      getNodeOutput: () => undefined,
      getNodeSource: () => undefined,
    });
    const diffOut = await compareEntry.implementation.execute!.call(ctx);
    expect(diffOut?.[0]?.[0]?.json.id).toBe(1); // onlyInA
    expect(diffOut?.[2]?.[0]?.json).toEqual({
      inputA: { id: 2, v: "old" },
      inputB: { id: 2, v: "new" },
    }); // different
    expect(diffOut?.[3]?.[0]?.json.id).toBe(3); // onlyInB
  });
});
