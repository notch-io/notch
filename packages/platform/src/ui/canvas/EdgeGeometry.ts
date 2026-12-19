/**
 * SVG edge path math mirroring n8n's `CanvasEdge.vue`:
 * - Forward edges: smooth cubic bezier (`0.25` curvature).
 * - Backward edges (`sourceX - 20 > targetX`): rounded loop routing `+130px` below.
 *
 * @module @notch/platform/ui/canvas
 */

import type { ICanvasPoint } from "./AutoLayout.ts";

export interface IEdgePathResult {
  d: string;
  labelX: number;
  labelY: number;
}

const edgePaddingBottom = 130;
const edgePaddingX = 40;
const edgeBorderRadius = 16;

/**
 * Computes an SVG path string and midpoint for a connection between two ports.
 */
export function computeEdgePath(
  source: ICanvasPoint,
  target: ICanvasPoint,
): IEdgePathResult {
  const dx = target.x - source.x;
  const isBackward = source.x - 20 > target.x;

  if (!isBackward) {
    const controlOffset = Math.max(Math.abs(dx) * 0.5, 48);
    const c1x = source.x + controlOffset;
    const c1y = source.y;
    const c2x = target.x - controlOffset;
    const c2y = target.y;
    const d = `M ${source.x} ${source.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${target.x} ${target.y}`;
    return {
      d,
      labelX: (source.x + target.x) / 2,
      labelY: (source.y + target.y) / 2,
    };
  }

  // Backward loop routed cleanly below source & target
  const midY = Math.max(source.y, target.y) + edgePaddingBottom;
  const x1 = source.x + edgePaddingX;
  const x2 = target.x - edgePaddingX;
  const r = edgeBorderRadius;
  const d = [
    `M ${source.x} ${source.y}`,
    `L ${x1 - r} ${source.y}`,
    `Q ${x1} ${source.y} ${x1} ${source.y + r}`,
    `L ${x1} ${midY - r}`,
    `Q ${x1} ${midY} ${x1 - r} ${midY}`,
    `L ${x2 + r} ${midY}`,
    `Q ${x2} ${midY} ${x2} ${midY - r}`,
    `L ${x2} ${target.y + r}`,
    `Q ${x2} ${target.y} ${x2 + r} ${target.y}`,
    `L ${target.x} ${target.y}`,
  ].join(" ");

  return {
    d,
    labelX: (x1 + x2) / 2,
    labelY: midY,
  };
}
