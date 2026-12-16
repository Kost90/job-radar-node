import type { CSSProperties } from "react";
import { ChartTooltip } from "@/components/molecules/chart-tooltip";
import { type ActivityChart as ActivityChartData, DAY_DETAIL_METRICS, tooltipShift } from "@/lib/activity";
import { METRIC_BY_KEY } from "@/lib/constants";
import type { ActivityMetric } from "@/lib/types";
import { cn, formatCount, formatShortDate } from "@/lib/utils";

type Props = {
  chart: ActivityChartData;
  metric: ActivityMetric;
  /** index of the bar under the pointer (or last tapped), null for none */
  hovered: number | null;
  onHover: (index: number | null) => void;
};

/** gap between bars and their top radius: narrower bars for more days (literal classes, so Tailwind sees them) */
function density(days: number) {
  if (days > 20) return { gap: "gap-0.75", radius: "rounded-t-[3px]" };
  if (days > 10) return { gap: "gap-1.5", radius: "rounded-t-xs" };
  return { gap: "gap-3", radius: "rounded-t-xs" };
}

const SHIFT = {
  left: "-translate-x-[12%]",
  center: "-translate-x-1/2",
  right: "-translate-x-[88%]",
} as const;

/**
 * Bar chart of one metric per day (DESIGN.md 2, 3.2, 6.2): y-axis with 4 steps, bars that grow in with a stagger,
 * date labels (about 4 on a phone, 7 from sm up) and a tooltip with the whole day for the hovered or tapped bar.
 * Visual only (aria-hidden): the section renders the same numbers as a table for screen readers.
 */
export function ActivityChart({ chart, metric, hovered, onHover }: Props) {
  const { bars, ticks } = chart;
  const n = bars.length;
  const { gap, radius } = density(n);
  const colour = METRIC_BY_KEY[metric].dotClass;
  const active = hovered === null ? null : (bars[hovered] ?? null);

  return (
    <div aria-hidden="true" className="flex flex-col gap-2">
      <div
        className="relative ml-8.5 h-50 sm:ml-10 sm:h-60 lg:h-62.5"
        // a touch pointer "leaves" right after every tap: only a mouse closes the tooltip, a tap keeps it until the next
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") onHover(null);
        }}
      >
        {ticks.map((tick) => (
          <div
            key={tick.fraction}
            className={cn("absolute inset-x-0 border-t", tick.fraction > 0 && "border-dashed")}
            style={{ top: `${(1 - tick.fraction) * 100}%` }}
          >
            <span className="absolute -top-2 right-[calc(100%+8px)] text-[11px] leading-4 text-muted-foreground tabular-nums">
              {formatCount(tick.value)}
            </span>
          </div>
        ))}

        {/* keyed by metric: a new metric remounts the bars, which replays their grow-in (and only theirs) */}
        <div key={metric} className={cn("absolute inset-0 flex items-end", gap)}>
          {bars.map((bar, i) => (
            // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only hit area of a hidden chart; the data is in the table
            // biome-ignore lint/a11y/useKeyWithClickEvents: same as above, keyboard users read the table
            <div
              key={bar.date}
              className="flex h-full min-w-0 flex-1 cursor-pointer items-end"
              // hover is for a mouse only: a finger "enters" a bar as soon as it lands, before the browser knows it is a
              // scroll, so a swipe over the chart would open a tooltip nothing closes. Touch and pen go through onClick
              onPointerEnter={(e) => {
                if (e.pointerType === "mouse") onHover(i);
              }}
              onClick={() => onHover(i)}
            >
              <div
                className={cn(
                  "bar-grow min-h-0.5 w-full transition-opacity duration-180",
                  radius,
                  colour,
                  hovered !== null && hovered !== i && "opacity-30",
                )}
                style={{ height: `${bar.ratio * 100}%`, "--i": i, "--stagger": `${650 / n}ms` } as CSSProperties}
              />
            </div>
          ))}
        </div>

        {/* stays mounted while the pointer moves from bar to bar, so it glides to the next one */}
        {hovered !== null && active && (
          <div
            className={cn(
              "pointer-events-none absolute z-10 transition-[left,bottom] duration-180 ease-out",
              SHIFT[tooltipShift(hovered, n)],
            )}
            style={{ left: `${((hovered + 0.5) / n) * 100}%`, bottom: `calc(${active.ratio * 100}% + 12px)` }}
          >
            <ChartTooltip
              title={formatShortDate(active.date, { year: true })}
              note={active.hasData ? undefined : "No run this day"}
              rows={DAY_DETAIL_METRICS.map((key) => ({
                key,
                label: METRIC_BY_KEY[key].label,
                dotClass: METRIC_BY_KEY[key].dotClass,
                value: active.counts[key].toLocaleString("en-US"),
                active: key === metric,
              }))}
            />
          </div>
        )}
      </div>

      <div className={cn("ml-8.5 flex sm:ml-10", gap)}>
        {/* a label is often wider than its column (21 days on a phone): centred by position, since text-align would
            start-align text that overflows */}
        {bars.map((bar) => (
          <div key={bar.date} className="relative h-4 min-w-0 flex-1">
            <span
              className={cn(
                "absolute left-1/2 -translate-x-1/2 text-[11px] leading-4 whitespace-nowrap text-muted-foreground",
                !bar.labelPhone && "max-sm:invisible",
                !bar.labelWide && "sm:invisible",
              )}
            >
              {formatShortDate(bar.date)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
