import type { CSSProperties } from "react";
import { DONUT_LEN, type DonutSegment } from "@/lib/ai-usage";
import { cn } from "@/lib/utils";

type Props = {
  /** input and output arcs; null draws only the track (no tokens in the range) */
  segments: { input: DonutSegment; output: DonutSegment } | null;
  /** the text in the centre, e.g. "12K" */
  label: string;
  /** when the arcs start drawing (DESIGN.md 3.2: donut segments) */
  delayMs?: number;
  className?: string;
};

const ARCS = [
  { key: "input", className: "stroke-chart-purple" },
  { key: "output", className: "stroke-chart-pink" },
] as const;

/**
 * 120px token donut (DESIGN.md 1.2, 2: donut): r 48, stroke 14, butt caps, input purple then output pink from 12
 * o'clock, total in the centre. Decorative: the card's legend gives screen readers the numbers.
 */
export function TokenDonut({ segments, label, delayMs = 0, className }: Props) {
  return (
    <div aria-hidden="true" className={cn("relative size-30 shrink-0", className)}>
      <svg viewBox="0 0 120 120" className="block size-full -rotate-90" role="presentation">
        <circle cx="60" cy="60" r="48" fill="none" strokeWidth={14} className="stroke-muted" />
        {segments &&
          ARCS.map(({ key, className: stroke }) => {
            const { length, offset } = segments[key];
            // a zero-length arc still paints nothing, but skip it so no animation runs for it
            if (length <= 0) return null;
            return (
              <circle
                key={key}
                cx="60"
                cy="60"
                r="48"
                fill="none"
                strokeWidth={14}
                strokeDasharray={`${length} ${DONUT_LEN}`}
                strokeDashoffset={offset}
                style={{ "--donut-len": `${DONUT_LEN}px`, "--delay": `${delayMs}ms` } as CSSProperties}
                className={cn("donut-draw", stroke)}
              />
            );
          })}
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-xl leading-tight font-[650] tracking-[-0.02em] text-foreground tabular-nums">
          {label}
        </span>
        <span className="text-[11px] text-muted-foreground">tokens</span>
      </span>
    </div>
  );
}
