"use client";
import { type CSSProperties, useMemo, useState } from "react";
import { ActivityChart } from "@/components/molecules/activity-chart";
import { MetricTab } from "@/components/molecules/metric-tab";
import type { useSound } from "@/hooks/use-sound";
import { buildActivity, DAY_DETAIL_METRICS } from "@/lib/activity";
import { ACTIVITY_METRICS, METRIC_BY_KEY } from "@/lib/constants";
import { sounds } from "@/lib/sound";
import type { ActivityMetric, RangeView } from "@/lib/types";
import { formatShortDate } from "@/lib/utils";

type Props = {
  view: RangeView;
  /** the metric the chart shows; kept by the template so it survives a range change or Replay */
  metric: ActivityMetric;
  onMetricChange: (metric: ActivityMetric) => void;
  soundProps: ReturnType<typeof useSound>["soundProps"];
};

/** shorter tab labels where the METRICS one does not fit a ~110px tab on a tablet; the tooltip keeps the full one */
const TAB_LABELS: Partial<Record<ActivityMetric, string>> = { fetched: "Scanned" };

/**
 * "Pipeline activity" card (DESIGN.md 2, 3.2, 6.2): metric tabs with the range sums, then the daily bar chart of the
 * selected metric. Hovering (or tapping) a bar shows the whole day; screen readers get the same data as a table.
 */
export function ActivitySection({ view, metric, onMetricChange, soundProps }: Props) {
  const [hovered, setHovered] = useState<number | null>(null);
  const chart = useMemo(() => buildActivity(view.days, metric), [view.days, metric]);
  const clickSound = soundProps("click");

  const hover = (index: number | null) => {
    if (index === hovered) return;
    // pitch rises with the bar's height (DESIGN.md 4: data tick)
    if (index !== null) sounds.dataTick(chart.bars[index]?.ratio ?? 0);
    setHovered(index);
  };

  return (
    <section
      aria-labelledby="activity-heading"
      style={{ "--delay": "350ms" } as CSSProperties}
      className="section-enter flex flex-col rounded-card border bg-card shadow-card"
    >
      <div className="flex flex-wrap border-b">
        <div className="flex-[1_1_200px] px-4 pt-4.5 pb-3.5 sm:px-6 sm:py-5">
          <h2 id="activity-heading" className="text-[15px] font-semibold tracking-[-0.01em]">
            Pipeline activity
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Daily volume · <span className="[@media(hover:none)]:hidden">hover</span>
            <span className="hidden [@media(hover:none)]:inline">tap</span> a bar for the full day
          </p>
        </div>

        {/* min-w-0: a fieldset is at least as wide as its content by default, which would stop the tabs shrinking */}
        <fieldset aria-label="Chart metric" className="grid min-w-0 flex-[1_1_380px] grid-cols-2 sm:flex">
          {ACTIVITY_METRICS.map((key) => (
            <MetricTab
              key={key}
              label={TAB_LABELS[key] ?? METRIC_BY_KEY[key].label}
              value={view.counts[key]}
              dotClass={METRIC_BY_KEY[key].dotClass}
              active={key === metric}
              onPointerEnter={clickSound.onPointerEnter}
              onClick={() => {
                clickSound.onClick();
                if (key === metric) return;
                setHovered(null);
                onMetricChange(key);
              }}
            />
          ))}
        </fieldset>
      </div>

      <div className="pt-4.5 pr-4 pb-3.5 pl-3 sm:pt-5.5 sm:pr-6 sm:pb-4.5 sm:pl-5">
        <ActivityChart chart={chart} metric={metric} hovered={hovered} onHover={hover} />
      </div>

      <table className="sr-only">
        <caption>
          Pipeline activity per day, {formatShortDate(view.from, { year: true })} to{" "}
          {formatShortDate(view.to, { year: true })}
        </caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            {DAY_DETAIL_METRICS.map((key) => (
              <th key={key} scope="col">
                {METRIC_BY_KEY[key].label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {chart.bars.map((bar) => (
            <tr key={bar.date}>
              <th scope="row">{formatShortDate(bar.date, { year: true })}</th>
              {DAY_DETAIL_METRICS.map((key) => (
                <td key={key}>{bar.hasData ? bar.counts[key].toLocaleString("en-US") : "No run"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
