import type { CSSProperties } from "react";
import { JOB_RING_LEN } from "@/lib/recent-jobs";
import { cn } from "@/lib/utils";

type Props = {
  /** stroke-dashoffset: JOB_RING_LEN for an empty ring, 0 for a full one */
  offset: number;
  /** colour of the arc, e.g. `text-chart-green`, and the size, e.g. `size-7` */
  className?: string;
  /** when the arc starts drawing (DESIGN.md 3.2: table score rings) */
  delayMs?: number;
};

/** DESIGN.md 3.2: table score rings draw for 1100ms */
const DRAW_MS = 1100;

/**
 * The small AI score ring of a job row (r 11, stroke 4, round caps, starts at 12 o'clock). Decorative: the row shows
 * the score as text next to it.
 */
export function ScoreRing({ offset, className, delayMs = 0 }: Props) {
  return (
    <svg
      viewBox="0 0 28 28"
      aria-hidden="true"
      role="presentation"
      className={cn("block size-7 shrink-0 -rotate-90", className)}
    >
      <circle cx="14" cy="14" r="11" fill="none" strokeWidth={4} className="stroke-muted" />
      <circle
        cx="14"
        cy="14"
        r="11"
        fill="none"
        stroke="currentColor"
        strokeWidth={4}
        strokeLinecap="round"
        strokeDasharray={JOB_RING_LEN}
        strokeDashoffset={offset}
        // an empty ring still draws a dot with round caps: hide the arc instead
        strokeOpacity={offset >= JOB_RING_LEN ? 0 : 1}
        style={
          {
            "--ring-len": `${JOB_RING_LEN}px`,
            "--ring-duration": `${DRAW_MS}ms`,
            "--delay": `${delayMs}ms`,
          } as CSSProperties
        }
        className="ring-draw"
      />
    </svg>
  );
}
