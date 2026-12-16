import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { NodeRegistry, WorkflowExecute } from "@notch/core";
import { compileWorkflowFromFile } from "@notch/workflow";
import { loadBaseNodes } from "../index.ts";

describe("executeWorkflow & recursion guards", () => {
  const tempRoot = join("/tmp", `notch-subflow-test-${Date.now()}`);
  const parentPath = join(tempRoot, "parent.yaml");
  const childPath = join(tempRoot, "child.yaml");
  const selfCyclePath = join(tempRoot, "self-cycle.yaml");
  const mutualAPath = join(tempRoot, "mutual-a.yaml");
  const mutualBPath = join(tempRoot, "mutual-b.yaml");

  beforeEach(async () => {
    await mkdir(tempRoot, { recursive: true });
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("executes a child sub-workflow and returns transformed items", async () => {
    await Bun.write(
      childPath,
      `name: child-flow
nodes:
  - name: Start
    type: manual
  - name: Tag
    type: set
    params:
      values:
        fromChild: true
        doubled: "={{ $json.n * 2 }}"
connections:
  - from: Start
    to: Tag
`,
    );

    await Bun.write(
      parentPath,
      `name: parent-flow
nodes:
  - name: Start
    type: manual
    params:
      payload:
        n: 21
  - name: Sub
    type: executeWorkflow
    params:
      workflowPath: ${childPath}
      mode: once
connections:
  - from: Start
    to: Sub
`,
    );

    const registry = new NodeRegistry();
    await loadBaseNodes(registry);
    const compiled = await compileWorkflowFromFile(parentPath, (t) =>
      registry.getSchema(t),
    );

    const engine = new WorkflowExecute(registry);
    const res = await engine.run(compiled);
    expect(res.ok).toBe(true);
    expect(res.data[0]?.[0]?.json).toEqual({
      n: 21,
      fromChild: true,
      doubled: 42,
    });
  });

  it("rejects direct self-recursion and mutual A -> B -> A recursion", async () => {
    await Bun.write(
      selfCyclePath,
      `name: self-cycle
nodes:
  - name: Start
    type: manual
  - name: Loop
    type: executeWorkflow
    params:
      workflowPath: ${selfCyclePath}
connections:
  - from: Start
    to: Loop
`,
    );

    await Bun.write(
      mutualAPath,
      `name: mutual-a
nodes:
  - name: Start
    type: manual
  - name: CallB
    type: executeWorkflow
    params:
      workflowPath: ${mutualBPath}
connections:
  - from: Start
    to: CallB
`,
    );

    await Bun.write(
      mutualBPath,
      `name: mutual-b
nodes:
  - name: Start
    type: manual
  - name: CallA
    type: executeWorkflow
    params:
      workflowPath: ${mutualAPath}
connections:
  - from: Start
    to: CallA
`,
    );

    const registry = new NodeRegistry();
    await loadBaseNodes(registry);
    const engine = new WorkflowExecute(registry);

    const selfCompiled = await compileWorkflowFromFile(selfCyclePath, (t) =>
      registry.getSchema(t),
    );
    const selfRes = await engine.run(selfCompiled);
    expect(selfRes.ok).toBe(false);
    expect(selfRes.error?.message).toContain("Sub-workflow recursion detected");

    const mutualCompiled = await compileWorkflowFromFile(mutualAPath, (t) =>
      registry.getSchema(t),
    );
    const mutualRes = await engine.run(mutualCompiled);
    expect(mutualRes.ok).toBe(false);
    expect(mutualRes.error?.message).toContain(
      "Sub-workflow recursion detected",
    );
  });
});
