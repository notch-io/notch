import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertPathContainment,
  generateActionJsonSchema,
  generateWorkflowJsonSchema,
  loadAndValidateActionSchema,
  parseYamlText,
  resolveNodePorts,
  validateActionSchema,
  validateNodeParams,
} from "../validation/index.ts";

describe("ActionValidator", () => {
  const tempRoot = join(tmpdir(), `notch-validator-test-${Date.now()}`);
  const insideDir = join(tempRoot, "node-pkg");
  const outsideDir = join(tempRoot, "outside");

  beforeEach(async () => {
    await mkdir(join(insideDir, "code"), { recursive: true });
    await mkdir(outsideDir, { recursive: true });
    await Bun.write(join(insideDir, "code/index.ts"), "export default {};\n");
    await Bun.write(join(outsideDir, "secret.txt"), "top-secret");
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
  });

  it("enforces path containment and rejects symlink escapes", async () => {
    const valid = await assertPathContainment(insideDir, "code/index.ts");
    expect(valid).toContain("code/index.ts");

    await expect(
      assertPathContainment(insideDir, "../outside/secret.txt"),
    ).rejects.toThrow("escapes base directory");

    const linkPath = join(insideDir, "evil-link");
    await symlink(join(outsideDir, "secret.txt"), linkPath);
    await expect(assertPathContainment(insideDir, "evil-link")).rejects.toThrow(
      "escapes base directory",
    );
  });

  it("rejects relative paths for action.yaml loading and path params", async () => {
    await expect(
      loadAndValidateActionSchema("relative/action.yaml"),
    ).rejects.toThrow("must be absolute");

    const schema = validateActionSchema({
      apiVersion: 1,
      version: "1.0.0",
      name: "readFile",
      kind: "action",
      inputs: ["main"],
      outputs: ["main"],
      params: {
        filePath: { type: "path", required: true },
        mode: { type: "enum", options: ["text", "binary"], default: "text" },
      },
      runs: { main: "code/index.ts" },
    });

    expect(() =>
      validateNodeParams(schema, { filePath: "relative/file.txt" }, "Read"),
    ).toThrow("must be an absolute path");

    const valid = validateNodeParams(
      schema,
      { filePath: "/var/data/input.txt" },
      "Read",
    );
    expect(valid).toEqual({
      filePath: "/var/data/input.txt",
      mode: "text",
    });

    // @workflow/ and @data/ prefixes are valid without .. escapes
    expect(
      validateNodeParams(schema, { filePath: "@data/input.txt" }, "Read")
        .filePath,
    ).toBe("@data/input.txt");
    expect(() =>
      validateNodeParams(schema, { filePath: "@data/../secret.txt" }, "Read"),
    ).toThrow();
  });

  it("validates dynamic ports (T-104), duplicate YAML keys, and JSON Schema generation (T-101)", () => {
    const switchSchema = validateActionSchema({
      apiVersion: 1,
      version: "1.0.0",
      name: "switch",
      kind: "action",
      inputs: ["main"],
      outputs: { fromParam: "cases", extra: ["fallback"] },
      params: {
        cases: { type: "string[]", required: true, static: true },
      },
      runs: { main: "code/index.ts" },
    });

    const resolved = resolveNodePorts(switchSchema.outputs, {
      cases: ["c1", "c2", "c3", "c4", "c5"],
    });
    expect(resolved).toEqual(["c1", "c2", "c3", "c4", "c5", "fallback"]);

    expect(() =>
      parseYamlText("notch: 1\nname: a\nname: b\n", "dup.yaml"),
    ).toThrow(/Duplicate YAML key "name"/);

    const wfSchema = generateWorkflowJsonSchema();
    const actSchema = generateActionJsonSchema();
    expect(wfSchema.title).toBe("Notch Workflow v1");
    expect(actSchema.title).toBe("Notch Action v1");
  });
});
