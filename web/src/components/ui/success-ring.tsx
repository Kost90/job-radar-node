import type { CSSProperties } from "react";
import { RING_LEN } from "@/lib/lambdas";
import { cn } from "@/lib/utils";

type Props = {
  /** stroke-dashoffset: RING_LEN for an empty ring, 0 for a full one */
  offset: number;
  /** the text in the centre, e.g. "86%" */
  label: string;
  /** colour of the arc, e.g. `text-chart-sky` */
  className?: string;
  /** when the arc starts drawing (DESIGN.md 3.2: success rings) */
  delayMs?: number;
};

/**
 * 64px success ring (DESIGN.md 2: ring): r 26, stroke 7, round caps, starts at 12 o'clock. Decorative: the card gives
 * screen readers the rate as text.
 */
export function SuccessRing({ offset, label, className, delayMs = 0 }: Props) {
  return (
    <div aria-hidden="true" className={cn("relative size-16 shrink-0", className)}>
      <svg viewBox="0 0 64 64" className="block size-full -rotate-90" role="presentation">
        <circle cx="32" cy="32" r="26" fill="none" strokeWidth={7} className="stroke-muted" />
        <circle
          cx="32"
          cy="32"
          r="26"
          fill="none"
          stroke="currentColor"
          strokeWidth={7}
          strokeLinecap="round"
          strokeDasharray={RING_LEN}
          strokeDashoffset={offset}
          // an empty ring still draws a dot with round caps: hide the arc instead
          strokeOpacity={offset >= RING_LEN ? 0 : 1}
          style={{ "--ring-len": `${RING_LEN}px`, "--delay": `${delayMs}ms` } as CSSProperties}
          className="ring-draw"
        />
      </svg>
      <span className="absolute inset-0 grid place-items-center text-[13px] font-[650] text-foreground tabular-nums">
        {label}
      </span>
    </div>
  );
}
