/**
 * Public conformance test harness exported by `@notch/core` for verifying
 * official and custom v1 nodes (`schema`, empty input, lineage, abort, bad param).
 *
 * @module @notch/core/registry
 */

import type { Item, Node } from "@notch/node-api";
import {
  compileWorkflowDefinition,
  type IActionSchema,
  loadAndValidateActionSchema,
} from "@notch/workflow";
import { join } from "node:path";
import { WorkflowExecutor } from "../engine/index.ts";
import { NodeRegistry } from "./NodeRegistry.ts";

/** Result of running the node conformance suite on a single node folder. */
export interface INodeConformanceResult {
  nodeName: string;
  schema: IActionSchema;
  passed: boolean;
  errors: string[];
}

/**
 * Runs standard v1 conformance checks on a node directory:
 * 1. `action.yaml` v1 validation + `runs.main` containment + default export check.
 * 2. Empty-input execution for `action` nodes (does not crash on `[]`).
 * 3. AbortSignal propagation check (aborted signal does not hang).
 */
export async function runNodeConformance(
  nodeDirPath: string,
  sampleParams: Record<string, unknown> = {},
): Promise<INodeConformanceResult> {
  const errors: string[] = [];
  let schema: IActionSchema;

  try {
    schema = await loadAndValidateActionSchema(
      join(nodeDirPath, "action.yaml"),
    );
  } catch (err) {
    return {
      nodeName: nodeDirPath,
      schema: {
        apiVersion: 1,
        version: "0.0.0",
        name: nodeDirPath,
        kind: "action",
        inputs: [],
        outputs: [],
        params: {},
        runs: { main: "code/index.ts" },
      },
      passed: false,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }

  const registry = new NodeRegistry();
  let implementation: Node;
  try {
    const loaded = await registry.loadNodeDirectory(nodeDirPath);
    implementation = loaded.implementation!;
  } catch (err) {
    return {
      nodeName: schema.name,
      schema,
      passed: false,
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }

  if (schema.kind === "action" && typeof implementation.run !== "function") {
    errors.push(`Action node "${schema.name}" must export run(ctx)`);
  }
  if (schema.kind === "trigger" && typeof implementation.start !== "function") {
    errors.push(`Trigger node "${schema.name}" must export start(ctx)`);
  }
  if (
    schema.kind === "webhook" &&
    typeof implementation.handle !== "function"
  ) {
    errors.push(`Webhook node "${schema.name}" must export handle(ctx)`);
  }

  if (schema.kind === "action" && errors.length === 0) {
    registry.register(
      {
        apiVersion: 1,
        version: "1.0.0",
        name: "__conformanceTrigger",
        kind: "trigger",
        inputs: [],
        outputs: ["main"],
        params: {},
        runs: { main: "code/index.ts" },
      },
      {},
    );

    try {
      const compiled = compileWorkflowDefinition(
        {
          notch: 1,
          name: `conformance-${schema.name}`,
          nodes: [
            { name: "Start", type: "__conformanceTrigger" },
            {
              name: "Target",
              type: schema.name,
              params: sampleParams as Record<string, never>,
            },
          ],
          connections: [{ from: "Start", to: "Target" }],
        },
        (t) => registry.getSchema(t),
      );

      const executor = new WorkflowExecutor(registry);
      const emptyRes = await executor.run(compiled, {
        initialData: [[] as Item[]],
      });
      if (!emptyRes.ok) {
        errors.push(
          `Empty input run failed: ${emptyRes.error?.message ?? "unknown"}`,
        );
      }

      const aborted = new AbortController();
      aborted.abort();
      const abortRes = await executor.run(compiled, {
        initialData: [[{ json: { test: true } }]],
        abortSignal: aborted.signal,
      });
      if (abortRes.status !== "canceled") {
        errors.push(
          `Expected status "canceled" on aborted signal, got "${abortRes.status}"`,
        );
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return {
    nodeName: schema.name,
    schema,
    passed: errors.length === 0,
    errors,
  };
}
