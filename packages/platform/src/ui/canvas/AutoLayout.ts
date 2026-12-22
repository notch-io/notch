/**
 * Pure in-memory centered layout helper for workflow canvas nodes.
 * Positions are never persisted to YAML; every load/reload re-centers nodes cleanly.
 *
 * @module @notch/platform/ui/canvas
 */

import type { IWorkflowDefinition } from "@notch/workflow";

/** Canvas point in world coordinates. */
export interface ICanvasPoint {
  x: number;
  y: number;
}

/** Horizontal and vertical node dimensions for canvas layout. */
export const canvasNodeSize = 104;
export const canvasHorizontalStep = 240;
export const canvasVerticalStep = 160;

/**
 * Computes an auto-arranged left-to-right row (or layered columns for branches)
 * centered around `(0, 0)` so nodes never overlap on load or reload.
 */
export function computeCenteredLayout(
  workflow: IWorkflowDefinition,
  preserveExisting: Record<string, ICanvasPoint> = {},
): Record<string, ICanvasPoint> {
  const names = workflow.nodes.map((n) => n.name);
  if (names.length === 0) return {};

  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const name of names) {
    incoming.set(name, []);
    outgoing.set(name, []);
  }
  for (const conn of workflow.connections) {
    if (incoming.has(conn.to) && outgoing.has(conn.from)) {
      incoming.get(conn.to)!.push(conn.from);
      outgoing.get(conn.from)!.push(conn.to);
    }
  }

  // Assign columns via simple BFS depth (cycle-safe)
  const colByNode = new Map<string, number>();
  const roots = names.filter((n) => (incoming.get(n)?.length ?? 0) === 0);
  const queue: string[] = roots.length > 0 ? [...roots] : [names[0]!];
  for (const r of queue) colByNode.set(r, 0);

  let head = 0;
  const maxIterations = names.length * names.length + 16;
  while (head < queue.length && head < maxIterations) {
    const current = queue[head++]!;
    const nextCol = (colByNode.get(current) ?? 0) + 1;
    for (const target of outgoing.get(current) ?? []) {
      const existingCol = colByNode.get(target);
      if (
        existingCol === undefined ||
        (nextCol > existingCol && nextCol < names.length)
      ) {
        colByNode.set(target, nextCol);
        queue.push(target);
      }
    }
  }

  for (const name of names) {
    if (!colByNode.has(name)) colByNode.set(name, 0);
  }

  const columns = new Map<number, string[]>();
  for (const name of names) {
    const col = colByNode.get(name) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(name);
    columns.set(col, list);
  }

  const maxCol = Math.max(...columns.keys());
  const totalWidth = maxCol * canvasHorizontalStep + canvasNodeSize;
  const startX = -totalWidth / 2;

  const positions: Record<string, ICanvasPoint> = {};
  for (const [col, list] of columns.entries()) {
    const colHeight = (list.length - 1) * canvasVerticalStep + canvasNodeSize;
    const startY = -colHeight / 2;
    list.forEach((name, rowIdx) => {
      positions[name] = preserveExisting[name] ?? {
        x: Math.round(startX + col * canvasHorizontalStep),
        y: Math.round(startY + rowIdx * canvasVerticalStep),
      };
    });
  }

  return positions;
}
