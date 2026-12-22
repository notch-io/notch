/**
 * Canvas node card (`104×104px` card, rounded trigger left radius, conic running
 * ring, bottom-right status icon, top-right settings icons, disabled
 * strikethrough, and centered title/subtitle below card).
 *
 * @module @notch/platform/ui/canvas
 */

import type { INodeRunSummary } from "@notch/core";
import type { IActionSchema, IWorkflowNodeDefinition } from "@notch/workflow";
import {
  ActionKindIcon,
  AlertIcon,
  CheckIcon,
  PinIcon,
  RetryIcon,
  TriggerKindIcon,
  WebhookKindIcon,
} from "../layout/index.ts";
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
          {isTrigger ? (
            <TriggerKindIcon size={32} />
          ) : isWebhook ? (
            <WebhookKindIcon size={32} />
          ) : (
            <ActionKindIcon size={32} />
          )}
        </span>

        {(node.retry ||
          node.onError === "continue" ||
          node.onError === "error") && (
          <div class="canvas-node-settings-icons">
            {node.retry && (
              <span title="Retry enabled">
                <RetryIcon size={12} />
              </span>
            )}
            {node.onError && node.onError !== "stop" && (
              <span title={`onError: ${node.onError}`}>
                <AlertIcon size={12} />
              </span>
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
            {effectiveStatus === "success" ? (
              <CheckIcon size={13} />
            ) : effectiveStatus === "error" ? (
              <AlertIcon size={13} />
            ) : (
              <PinIcon size={12} />
            )}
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
