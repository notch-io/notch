/**
 * Floating action toolbar above each canvas node.
 *
 * @module @notch/platform/ui/canvas
 */

import { PinIcon, PlayIcon, PowerIcon, TrashIcon } from "../layout/index.ts";

export interface INodeHoverToolbarProps {
  disabled: boolean;
  pinned: boolean;
  visible: boolean;
  onExecute: () => void;
  onTogglePin: () => void;
  onToggleDisabled: () => void;
  onDelete: () => void;
}

export function NodeHoverToolbar({
  disabled,
  pinned,
  visible,
  onExecute,
  onTogglePin,
  onToggleDisabled,
  onDelete,
}: INodeHoverToolbarProps) {
  return (
    <div
      class={`node-hover-toolbar${visible ? " visible" : ""}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div class="node-hover-pill">
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          title="Execute this node"
          onClick={(e) => {
            e.stopPropagation();
            onExecute();
          }}
        >
          <PlayIcon size={13} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          title={pinned ? "Unpin output" : "Open to pin output"}
          style={{ color: pinned ? "var(--color-pinned)" : undefined }}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePin();
          }}
        >
          <PinIcon size={13} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          title={disabled ? "Enable node" : "Disable node"}
          onClick={(e) => {
            e.stopPropagation();
            onToggleDisabled();
          }}
        >
          <PowerIcon size={13} />
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-icon"
          title="Delete node"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          <TrashIcon size={13} />
        </button>
      </div>
    </div>
  );
}
