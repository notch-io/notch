/**
 * Static-order execution plan helpers: entry selection, connection-ordered
 * input gathering with fan-out cloning, and skip detection (`T-201`, `T-203`).
 *
 * @module @notch/core/engine
 */

import type { Item } from "@notch/node-api";
import type { ICompiledEntryPlan, ICompiledWorkflow } from "@notch/workflow";
import { cloneItem, type ItemOrigin } from "../storage/index.ts";

/**
 * Selects the `ICompiledEntryPlan` for a run's entry node.
 */
export function selectEntryPlan(
  workflow: ICompiledWorkflow,
  entryNode?: string,
): ICompiledEntryPlan {
  const target = entryNode ?? workflow.startNodes[0];
  if (!target) {
    throw new Error(
      `Workflow "${workflow.name}" has no trigger or webhook entry node`,
    );
  }
  const plan = workflow.entryPlans.get(target);
  if (!plan) {
    throw new Error(
      `Workflow "${workflow.name}" has no compiled plan for entry node "${target}"`,
    );
  }
  return plan;
}

/**
 * Gathers input items and lineage origins for `nodeName` across all incoming
 * edges in connection order, cloning items so fan-out branches are isolated.
 */
export function gatherNodeInputs(
  workflow: ICompiledWorkflow,
  nodeName: string,
  planOrderSet: Set<string>,
  nodePortOutputs: Map<string, Record<string, Item[]>>,
): {
  inputPorts: Record<string, Item[]>;
  inputOrigins: Record<string, ItemOrigin[]>;
  totalItemsIn: number;
} {
  const compiled = workflow.nodes.get(nodeName)!;
  const inputPortNames = compiled.resolvedInputs ?? ["main"];
  const inputPorts: Record<string, Item[]> = {};
  const inputOrigins: Record<string, ItemOrigin[]> = {};
  for (const name of inputPortNames) {
    inputPorts[name] = [];
    inputOrigins[name] = [];
  }

  let totalItemsIn = 0;

  // Iterate nodes in workflow declaration/connection order so edges into the same port concatenate deterministically
  for (const [upName, upNode] of workflow.nodes.entries()) {
    if (!planOrderSet.has(upName)) continue;
    const upOutNames = upNode.resolvedOutputs ?? ["main"];
    const upPortMap = nodePortOutputs.get(upName);
    if (!upPortMap) continue;

    for (let outIdx = 0; outIdx < upNode.outputs.length; outIdx++) {
      const edges = upNode.outputs[outIdx]!;
      const outPortName = upOutNames[outIdx] ?? "main";
      const emitted = upPortMap[outPortName] ?? [];
      if (emitted.length === 0) continue;

      for (const edge of edges) {
        if (edge.targetNode !== nodeName) continue;
        const inPortName =
          inputPortNames[edge.targetInputIndex] ?? inputPortNames[0] ?? "main";
        const targetItems = inputPorts[inPortName]!;
        const targetOrigins = inputOrigins[inPortName]!;

        // Compute flat item offset of outPortName within upName's outputs for lineage origin
        let flatOffset = 0;
        for (let p = 0; p < outIdx; p++) {
          const pName = upOutNames[p] ?? "main";
          flatOffset += upPortMap[pName]?.length ?? 0;
        }

        for (let i = 0; i < emitted.length; i++) {
          targetItems.push(cloneItem(emitted[i]!));
          targetOrigins.push({ node: upName, index: flatOffset + i });
          totalItemsIn++;
        }
      }
    }
  }

  return { inputPorts, inputOrigins, totalItemsIn };
}
