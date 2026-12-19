import { afterEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IWorkflowDefinition } from "@notch/workflow";
import {
  importWorkflowFromPath,
  saveWorkflowToPath,
  serializeWorkflowYaml,
} from "../server/index.ts";

let tempDir: string | undefined;

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

describe("WorkflowYamlService", () => {
  it("strips unknown UI-only fields (x, y, pinData) when serializing notch: 1 YAML", () => {
    const dirty = {
      notch: 1,
      name: "demo",
      nodes: [
        {
          name: "Start",
          type: "manual",
          x: 120,
          y: 240,
          pinData: [{ json: {} }],
        },
      ],
      connections: [],
    } as unknown as IWorkflowDefinition;

    const yaml = serializeWorkflowYaml(dirty);
    expect(yaml).toContain("notch: 1");
    expect(yaml).toContain("name: demo");
    expect(yaml).not.toContain("x:");
    expect(yaml).not.toContain("y:");
    expect(yaml).not.toContain("pinData");
  });

  it("rejects relative and traversal save paths and round-trips absolute paths", async () => {
    const wf: IWorkflowDefinition = {
      notch: 1,
      name: "roundtrip",
      nodes: [{ name: "Start", type: "manual" }],
      connections: [],
    };

    const rel = await saveWorkflowToPath("relative.yaml", wf, () => undefined);
    expect(rel.ok).toBe(false);
    expect(rel.diagnostics[0]?.code).toBe("YAML_RELATIVE_PATH");

    const traversal = await saveWorkflowToPath(
      "/tmp/../etc/evil.yaml",
      wf,
      () => undefined,
    );
    expect(traversal.ok).toBe(false);
    expect(traversal.diagnostics[0]?.code).toBe("YAML_TRAVERSAL_PATH");

    tempDir = await mkdtemp(join(tmpdir(), "notch-yaml-"));
    const target = join(tempDir, "workflow.yaml");
    const saved = await saveWorkflowToPath(target, wf, () => undefined);
    expect(saved.ok).toBe(true);

    const imported = await importWorkflowFromPath(target, () => undefined);
    expect(imported.ok).toBe(true);
    expect(imported.workflow?.name).toBe("roundtrip");
  });
});
