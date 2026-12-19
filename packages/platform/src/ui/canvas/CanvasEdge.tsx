/**
 * SVG edge renderer with n8n's `2px` square-cap bezier/loop stroke and arrow marker.
 *
 * @module @notch/platform/ui/canvas
 */

import type { ICanvasPoint } from "./AutoLayout.ts";
import { computeEdgePath } from "./EdgeGeometry.ts";

export interface ICanvasEdgeItem {
  index: number;
  source: ICanvasPoint;
  target: ICanvasPoint;
  status?: "success" | "pinned";
}

export interface ICanvasEdgeProps {
  edges: ICanvasEdgeItem[];
  draftEdge: { source: ICanvasPoint; target: ICanvasPoint } | undefined;
  hoveredIndex: number | undefined;
  onHoverEdge: (index: number | undefined) => void;
}

export function CanvasEdgeLayer({
  edges,
  draftEdge,
  onHoverEdge,
}: ICanvasEdgeProps) {
  return (
    <svg class="canvas-edges-svg" aria-hidden="true">
      <defs>
        <marker
          id="notch-arrow"
          viewBox="-10 -10 20 20"
          refX="0"
          refY="0"
          markerWidth="12.5"
          markerHeight="12.5"
          markerUnits="strokeWidth"
          orient="auto-start-reverse"
        >
          <polyline
            points="-5,-4 0,0 -5,4 -5,-4"
            stroke-width="2"
            stroke="context-stroke"
            fill="context-stroke"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </marker>
      </defs>

      {edges.map((edge) => {
        const { d } = computeEdgePath(edge.source, edge.target);
        return (
          <g
            key={edge.index}
            class="canvas-edge-group"
            onPointerEnter={() => onHoverEdge(edge.index)}
            onPointerLeave={() => onHoverEdge(undefined)}
          >
            <path class="canvas-edge-hit" d={d} />
            <path
              class={`canvas-edge-path${edge.status ? ` status-${edge.status}` : ""}`}
              d={d}
              marker-end="url(#notch-arrow)"
            />
          </g>
        );
      })}

      {draftEdge && (
        <path
          class="canvas-edge-path"
          style={{ strokeDasharray: "6,4", stroke: "var(--color-coral)" }}
          d={computeEdgePath(draftEdge.source, draftEdge.target).d}
        />
      )}
    </svg>
  );
}
