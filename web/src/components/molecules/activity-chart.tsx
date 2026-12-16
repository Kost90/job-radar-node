import { BarPlot } from "@/components/molecules/bar-plot";
import { ChartTooltip } from "@/components/molecules/chart-tooltip";
import { type ActivityChart as ActivityChartData, DAY_DETAIL_METRICS } from "@/lib/activity";
import { barDensity } from "@/lib/chart";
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

/**
 * Bar chart of one metric per day (DESIGN.md 2, 3.2, 6.2): a y-axis with 4 steps around the shared BarPlot, date
 * labels (about 4 on a phone, 7 from sm up) and a tooltip with the whole day for the hovered or tapped bar.
 * Visual only (aria-hidden): the section renders the same numbers as a table for screen readers.
 */
export function ActivityChart({ chart, metric, hovered, onHover }: Props) {
  const { bars, ticks } = chart;
  const { gap } = barDensity(bars.length);

  return (
    <div aria-hidden="true" className="flex flex-col gap-2">
      <BarPlot
        className="ml-8.5 h-50 sm:ml-10 sm:h-60 lg:h-62.5"
        bars={bars.map((bar) => ({ key: bar.date, ratio: bar.ratio }))}
        barClass={METRIC_BY_KEY[metric].dotClass}
        hovered={hovered}
        onHover={onHover}
        // keyed by metric: a new metric replays the bars' grow-in (and only theirs)
        remountKey={metric}
        tooltip={(i) => {
          const bar = bars[i];
          return (
            <ChartTooltip
              title={formatShortDate(bar.date, { year: true })}
              note={bar.hasData ? undefined : "No run this day"}
              rows={DAY_DETAIL_METRICS.map((key) => ({
                key,
                label: METRIC_BY_KEY[key].label,
                dotClass: METRIC_BY_KEY[key].dotClass,
                value: bar.counts[key].toLocaleString("en-US"),
                active: key === metric,
              }))}
            />
          );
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
      </BarPlot>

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
