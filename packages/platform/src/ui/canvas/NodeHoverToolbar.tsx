/**
 * Floating toolbar above each canvas node matching n8n's `CanvasNodeToolbar.vue`.
 *
 * @module @notch/platform/ui/canvas
 */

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
          ▶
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
          ◈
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
          ⏻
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
          ✕
        </button>
      </div>
    </div>
  );
}
