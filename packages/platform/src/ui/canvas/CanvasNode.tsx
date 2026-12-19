/**
 * Canvas node card matching n8n's `96×96px` anatomy (`36px 16px 16px 36px` left
 * radius for triggers, conic running ring, bottom-right status icon, top-right
 * settings icons, disabled strikethrough, centered title/subtitle below card).
 *
 * @module @notch/platform/ui/canvas
 */

import type { INodeRunSummary } from "@notch/core";
import type { IActionSchema, IWorkflowNodeDefinition } from "@notch/workflow";
import type { ICanvasPoint } from "./AutoLayout.ts";
import { CanvasHandles } from "./CanvasHandles.tsx";
import { NodeHoverToolbar } from "./NodeHoverToolbar.tsx";

export interface ICanvasNodeProps {
  node: IWorkflowNodeDefinition;
  schema: IActionSchema | undefined;
  position: ICanvasPoint;
  inputs: string[];
  outputs: string[];
  connectedOutputs: Set<string>;
  selected: boolean;
  running: boolean;
  pinned: boolean;
  status: INodeRunSummary | undefined;
  onPointerDown: (e: PointerEvent) => void;
  onDoubleClick: () => void;
  onExecute: () => void;
  onTogglePin: () => void;
  onToggleDisabled: () => void;
  onDelete: () => void;
  onStartConnect: (outputPort: string, e: PointerEvent) => void;
  onCompleteConnect: (inputPort: string, e: PointerEvent) => void;
  onPlusClick: (outputPort: string) => void;
}

function glyphForType(nodeType: string): string {
  const clean = nodeType.replace(/[^A-Za-z0-9]/g, "");
  return (clean.slice(0, 2) || "N").toUpperCase();
}

export function CanvasNode({
  node,
  schema,
  position,
  inputs,
  outputs,
  connectedOutputs,
  selected,
  running,
  pinned,
  status,
  onPointerDown,
  onDoubleClick,
  onExecute,
  onTogglePin,
  onToggleDisabled,
  onDelete,
  onStartConnect,
  onCompleteConnect,
  onPlusClick,
}: ICanvasNodeProps) {
  const isTrigger = schema?.kind === "trigger";
  const isWebhook = schema?.kind === "webhook";
  const effectiveStatus = pinned
    ? "pinned"
    : status?.status === "failed"
      ? "error"
      : status?.status === "success"
        ? "success"
        : undefined;

  const cardClasses = [
    "canvas-node-card",
    isTrigger ? "trigger" : "",
    selected ? "selected" : "",
    effectiveStatus ? `status-${effectiveStatus}` : "",
    node.disabled ? "disabled" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      class="canvas-node-wrapper"
      style={{
        left: `${position.x}px`,
        top: `${position.y}px`,
      }}
    >
      <NodeHoverToolbar
        disabled={Boolean(node.disabled)}
        pinned={pinned}
        visible={selected}
        onExecute={onExecute}
        onTogglePin={onTogglePin}
        onToggleDisabled={onToggleDisabled}
        onDelete={onDelete}
      />

      <div
        class={cardClasses}
        onPointerDown={onPointerDown}
        onDblClick={(e) => {
          e.stopPropagation();
          onDoubleClick();
        }}
      >
        {running && <div class="canvas-node-ring" />}

        <span
          class={`canvas-node-glyph${isTrigger ? " trigger" : isWebhook ? " webhook" : ""}`}
        >
          {glyphForType(node.type)}
        </span>

        {(node.retry ||
          node.onError === "continue" ||
          node.onError === "error") && (
          <div class="canvas-node-settings-icons">
            {node.retry && <span title="Retry enabled">↻</span>}
            {node.onError && node.onError !== "stop" && (
              <span title={`onError: ${node.onError}`}>!</span>
            )}
          </div>
        )}

        {effectiveStatus && (
          <div
            class="canvas-node-status-icon"
            style={{
              color:
                effectiveStatus === "success"
                  ? "var(--color-success)"
                  : effectiveStatus === "error"
                    ? "var(--color-danger)"
                    : "var(--color-pinned)",
            }}
            title={
              effectiveStatus === "pinned"
                ? "Output pinned (in-memory)"
                : `${status?.status ?? ""} (${status?.ms ?? 0}ms)`
            }
          >
            {effectiveStatus === "success"
              ? "✓"
              : effectiveStatus === "error"
                ? "!"
                : "◈"}
          </div>
        )}

        <CanvasHandles
          inputs={inputs}
          outputs={outputs}
          connectedOutputs={connectedOutputs}
          onStartConnect={onStartConnect}
          onCompleteConnect={onCompleteConnect}
          onPlusClick={onPlusClick}
        />
      </div>

      <div class="canvas-node-label-wrap">
        <div class="canvas-node-title">{node.name}</div>
        <div class="canvas-node-subtitle">{node.type}</div>
      </div>
    </div>
  );
}
