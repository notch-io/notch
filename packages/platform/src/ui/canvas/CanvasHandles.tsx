/**
 * Input/output dot handles and unconnected `+` stubs on canvas nodes.
 *
 * @module @notch/platform/ui/canvas
 */

import { PlusIcon } from "../layout/index.ts";
import { canvasNodeSize } from "./AutoLayout.ts";

/** Computes vertical pixel offset for port `index` out of `count`. */
export function portOffsetY(index: number, count: number): number {
  if (count <= 1) return canvasNodeSize / 2;
  const step = canvasNodeSize / (count + 1);
  return Math.round(step * (index + 1));
}

export interface ICanvasHandlesProps {
  inputs: string[];
  outputs: string[];
  connectedOutputs: Set<string>;
  onStartConnect: (outputPort: string, e: PointerEvent) => void;
  onCompleteConnect: (inputPort: string, e: PointerEvent) => void;
  onPlusClick: (outputPort: string) => void;
}

export function CanvasHandles({
  inputs,
  outputs,
  connectedOutputs,
  onStartConnect,
  onCompleteConnect,
  onPlusClick,
}: ICanvasHandlesProps) {
  return (
    <>
      {inputs.map((port, idx) => {
        const y = portOffsetY(idx, inputs.length);
        return (
          <div key={`in-${port}`}>
            <div
              class="canvas-handle input"
              style={{ top: `${y}px` }}
              title={`Input: ${port}`}
              onPointerUp={(e) => {
                e.stopPropagation();
                onCompleteConnect(port, e);
              }}
            />
            {inputs.length > 1 && (
              <span
                class="canvas-handle-label"
                style={{
                  top: `${y - 8}px`,
                  right: "calc(100% + 12px)",
                }}
              >
                {port}
              </span>
            )}
          </div>
        );
      })}

      {outputs.map((port, idx) => {
        const y = portOffsetY(idx, outputs.length);
        const isConnected = connectedOutputs.has(port);
        return (
          <div key={`out-${port}`}>
            <div
              class="canvas-handle output"
              style={{ top: `${y}px` }}
              title={`Output: ${port} (drag to connect)`}
              onPointerDown={(e) => {
                e.stopPropagation();
                onStartConnect(port, e);
              }}
            />
            {outputs.length > 1 && (
              <span
                class="canvas-handle-label"
                style={{
                  top: `${y - 8}px`,
                  left: "calc(100% + 12px)",
                }}
              >
                {port}
              </span>
            )}
            {!isConnected && (
              <div class="canvas-plus-stub" style={{ top: `${y}px` }}>
                <div class="canvas-plus-line" />
                <button
                  type="button"
                  class="canvas-plus-btn"
                  title="Add connected node"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    onPlusClick(port);
                  }}
                >
                  <PlusIcon size={13} />
                </button>
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
