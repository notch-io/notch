/**
 * Compact inline SVG icons and Notch brand mark (`#1E1F1E`/`#FAFAFA` ring + `#F67C9D` dot).
 *
 * @module @notch/platform/ui/layout
 */

export interface IIconProps {
  size?: number;
}

const strokeProps = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

export function NotchLogo({ size = 24 }: IIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, display: "block" }}
    >
      <circle
        cx="16"
        cy="16"
        r="11.2"
        stroke="currentColor"
        strokeWidth="4.6"
      />
      <circle cx="14" cy="19.2" r="3.4" fill="var(--color-brand)" />
    </svg>
  );
}

export function PlayIcon({ size = 14 }: IIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M7 5.25v13.5a.75.75 0 0 0 1.14.64l11-6.75a.75.75 0 0 0 0-1.28l-11-6.75A.75.75 0 0 0 7 5.25Z" />
    </svg>
  );
}

export function StopIcon({ size = 13 }: IIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

export function PinIcon({ size = 14 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function PowerIcon({ size = 14 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M12 2v10M18.4 6.6a9 9 0 1 1-12.77.04" />
    </svg>
  );
}

export function TrashIcon({ size = 14 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M19 6v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6" />
    </svg>
  );
}

export function PlusIcon({ size = 15 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function MinusIcon({ size = 14 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M5 12h14" />
    </svg>
  );
}

export function CloseIcon({ size = 13 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

export function FitViewIcon({ size = 14 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
    </svg>
  );
}

export function TidyIcon({ size = 14 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <rect x="3" y="4" width="6" height="6" rx="1.5" />
      <rect x="15" y="4" width="6" height="6" rx="1.5" />
      <rect x="9" y="14" width="6" height="6" rx="1.5" />
      <path d="M6 10v2a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

export function CheckIcon({ size = 12 }: IIconProps) {
  return (
    <svg {...strokeProps(size)} strokeWidth={2.5}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function AlertIcon({ size = 12 }: IIconProps) {
  return (
    <svg {...strokeProps(size)} strokeWidth={2.4}>
      <path d="M12 8v5M12 16.5h.01" />
    </svg>
  );
}

export function RetryIcon({ size = 11 }: IIconProps) {
  return (
    <svg {...strokeProps(size)} strokeWidth={2.2}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
    </svg>
  );
}

export function SunIcon({ size = 15 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  );
}

export function MoonIcon({ size = 15 }: IIconProps) {
  return (
    <svg {...strokeProps(size)}>
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  );
}

export function ChevronIcon({
  size = 14,
  direction = "right",
}: IIconProps & { direction?: "right" | "down" }) {
  return (
    <svg
      {...strokeProps(size)}
      style={{
        transform: direction === "down" ? "rotate(90deg)" : undefined,
        transition: "transform 120ms ease",
      }}
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

export function TriggerKindIcon({ size = 28 }: IIconProps) {
  return (
    <svg {...strokeProps(size)} strokeWidth={1.8}>
      <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z" />
    </svg>
  );
}

export function WebhookKindIcon({ size = 28 }: IIconProps) {
  return (
    <svg {...strokeProps(size)} strokeWidth={1.8}>
      <path d="M18 16.98h-5.99c-1.1 0-1.95.94-2.48 1.9A4 4 0 0 1 2 17c.01-.7.2-1.4.57-2" />
      <path d="m6 17 3.13-5.78c.53-.97.1-2.18-.5-3.1a4 4 0 1 1 6.89-4.06" />
      <path d="m12 6 3.13 5.73C15.66 12.7 16.9 13 18 13a4 4 0 0 1 0 8" />
    </svg>
  );
}

export function ActionKindIcon({ size = 28 }: IIconProps) {
  return (
    <svg {...strokeProps(size)} strokeWidth={1.8}>
      <path d="M12 2 2 7l10 5 10-5-10-5Z" />
      <path d="m2 17 10 5 10-5M2 12l10 5 10-5" />
    </svg>
  );
}
