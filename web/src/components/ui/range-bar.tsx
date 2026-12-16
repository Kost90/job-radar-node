import type { CSSProperties } from "react";
import type { RangeBarLayout } from "@/lib/lambdas";
import { cn } from "@/lib/utils";

type Props = {
  /** null draws the empty track */
  layout: RangeBarLayout | null;
  /** colour of the segment and the avg tick, e.g. `text-chart-sky` */
  className?: string;
  /** when the marks start moving in (DESIGN.md 3.2: range markers) */
  delayMs?: number;
};

const pct = (v: number) => `${v}%`;

/**
 * min/avg/max/last bar (DESIGN.md 2: range bar): 8px track, the min–max segment at 35% opacity, a 3×16 avg tick and a
 * 12px white "last" dot with a navy border. Decorative: the numbers are written next to it.
 */
export function RangeBar({ layout, className, delayMs = 0 }: Props) {
  return (
    <div
      aria-hidden="true"
      style={{ "--delay": `${delayMs}ms` } as CSSProperties}
      className={cn("relative h-2 rounded-pill bg-muted", className)}
    >
      {layout && (
        <>
          <div
            className="range-seg absolute inset-y-0 rounded-pill bg-current opacity-35"
            style={{ left: pct(layout.segLeft), width: pct(layout.segWidth) }}
          />
          {layout.avgLeft !== null && (
            <div
              className="range-mark absolute top-1/2 -mt-2 -ml-[1.5px] h-4 w-[3px] rounded-[2px] bg-current"
              style={{ left: pct(layout.avgLeft) }}
            />
          )}
          {layout.lastLeft !== null && (
            <div
              className="range-mark absolute top-1/2 -mt-1.5 -ml-1.5 size-3 rounded-pill border-[2.5px] border-foreground bg-card"
              style={{ left: pct(layout.lastLeft) }}
            />
          )}
        </>
      )}
    </div>
  );
}
