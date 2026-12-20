/**
 * Canonical A2-Phi Golden-Ratio StarVessel origami mark.
 * Automatically adapts to Paper Light and Carbon Dark via CSS variables
 * with zero external network or asset dependencies.
 */
export interface StarVesselMarkProps {
  size?: number;
  framed?: boolean;
  className?: string;
}

export function StarVesselMark({ size = 18, framed = false, className }: StarVesselMarkProps) {
  if (framed) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="12 12 232 232"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <rect
          x="13"
          y="13"
          width="230"
          height="230"
          rx="53"
          fill="var(--sv-card)"
          stroke="var(--sv-border-strong)"
          strokeWidth="3"
        />
        <path
          d="M 67.205 165.997 A 71.692 71.692 0 0 0 193.478 157.196"
          stroke="var(--sv-border-strong)"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path
          d="M 100.616 55.992 C 101.795 69.744 104.938 72.887 118.689 74.065 C 104.938 75.244 101.795 78.387 100.616 92.139 C 99.437 78.387 96.294 75.244 82.543 74.065 C 96.294 72.887 99.437 69.744 100.616 55.992 Z"
          fill="var(--sv-amber)"
        />
        <path d="M 43.378 140 L 192.12 65 L 112 138 Z" fill="var(--sv-ink)" />
        <path d="M 78 145.494 L 110.4 144.549 L 134 188.565 Z" fill="var(--sv-amber)" />
        <path d="M 116.688 142.522 L 196.498 69.805 L 140 186 Z" fill="var(--sv-ink-muted)" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="36 50 168 146"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M 100.616 55.992 C 101.795 69.744 104.938 72.887 118.689 74.065 C 104.938 75.244 101.795 78.387 100.616 92.139 C 99.437 78.387 96.294 75.244 82.543 74.065 C 96.294 72.887 99.437 69.744 100.616 55.992 Z"
        fill="var(--sv-amber)"
      />
      <path d="M 43.378 140 L 192.12 65 L 112 138 Z" fill="var(--sv-ink)" />
      <path d="M 78 145.494 L 110.4 144.549 L 134 188.565 Z" fill="var(--sv-amber)" />
      <path d="M 116.688 142.522 L 196.498 69.805 L 140 186 Z" fill="var(--sv-ink-muted)" />
    </svg>
  );
}
