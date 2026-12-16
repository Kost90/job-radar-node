import { ACTIVITY_METRICS } from "./constants";
import type { ActivityMetric, DashboardCounts, RangeDay } from "./types";

/** what the tooltip and the screen-reader table list for one day: the chart's metrics, then failed boards */
export const DAY_DETAIL_METRICS = [...ACTIVITY_METRICS, "failedBoards"] as const;

/** the y-axis has this many equal steps: ticks at 0, 1/4, 1/2, 3/4 and the top */
export const AXIS_STEPS = 4;
/** the tallest bar ends at most at 1/1.08 of the plot, so it never touches the top grid line */
const HEADROOM = 1.08;
/** "nice" mantissas for one step; times 10^k they give 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15, 20, 25, ... */
const NICE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/** most x-axis date labels that fit: phone (< 640px) and wider */
export const PHONE_LABELS = 4;
export const WIDE_LABELS = 7;

export type AxisTick = {
  value: number;
  /** height above the baseline as a share of the plot, 0..1 */
  fraction: number;
};

/** where the tooltip sits relative to its bar: shifted inwards near the plot's edges so it is never clipped */
export type TooltipShift = "left" | "center" | "right";

export type ActivityBar = {
  date: string;
  /** the selected metric on that day */
  value: number;
  /** bar height as a share of the plot, 0..1 */
  ratio: number;
  /** false for a day without a `daily` entry (no run): every count is 0 */
  hasData: boolean;
  /** every count of the day, for the tooltip */
  counts: DashboardCounts;
  /** whether the date label under the bar is shown on a phone / from sm up */
  labelPhone: boolean;
  labelWide: boolean;
};

export type ActivityChart = {
  /** value at the top of the y-axis */
  max: number;
  /** top to bottom */
  ticks: AxisTick[];
  /** oldest first, one per day of the range */
  bars: ActivityBar[];
};

/**
 * Top of the y-axis for a series whose largest value is `maxValue`.
 * The step is the smallest *integer* nice number >= maxValue * 1.08 / 4 (at least 1), and max = 4 * step,
 * so every tick is a whole count: 14 -> 16 (4, 8, 12, 16), 4104 -> 6000 (1.5K, 3K, 4.5K, 6K), 0 or 1 -> 4 (1, 2, 3, 4).
 */
export function axisMax(maxValue: number): { max: number; step: number } {
  const raw = (Math.max(0, maxValue) * HEADROOM) / AXIS_STEPS;
  let step = 1;
  if (raw > 1) {
    const power = 10 ** Math.floor(Math.log10(raw));
    // 1.5 and 2.5 only from 10 up: 1.5 or 2.5 boards cannot happen
    step = NICE_STEPS.map((s) => s * power).find((v) => v >= raw && Number.isInteger(v)) ?? 10 * power;
  }
  return { max: step * AXIS_STEPS, step };
}

/** the 5 ticks for an axis from 0 to `max`, top first */
export function axisTicks(max: number): AxisTick[] {
  return Array.from({ length: AXIS_STEPS + 1 }, (_, i) => {
    const fraction = (AXIS_STEPS - i) / AXIS_STEPS;
    return { value: Math.round(max * fraction), fraction };
  });
}

/** label every n-th day so that at most `maxLabels` labels show */
export function labelEvery(days: number, maxLabels: number): number {
  return Math.max(1, Math.ceil(days / maxLabels));
}

/** counted from the last day, so the newest date always has a label */
export function showLabel(index: number, days: number, every: number): boolean {
  return (days - 1 - index) % every === 0;
}

/** the bar's centre in the left 20% of the plot -> "left", in the right 20% -> "right" (DESIGN.md 6.5) */
export function tooltipShift(index: number, days: number): TooltipShift {
  const centre = (index + 0.5) / days;
  if (centre < 0.2) return "left";
  if (centre > 0.8) return "right";
  return "center";
}

/** everything the activity chart draws for `metric` over the days of the range */
export function buildActivity(days: RangeDay[], metric: ActivityMetric): ActivityChart {
  const values = days.map((d) => d.counts[metric]);
  const { max } = axisMax(Math.max(0, ...values));
  const n = days.length;
  const everyPhone = labelEvery(n, PHONE_LABELS);
  const everyWide = labelEvery(n, WIDE_LABELS);

  return {
    max,
    ticks: axisTicks(max),
    bars: days.map((d, i) => ({
      date: d.date,
      value: values[i],
      ratio: values[i] / max,
      hasData: d.hasData,
      counts: d.counts,
      labelPhone: showLabel(i, n, everyPhone),
      labelWide: showLabel(i, n, everyWide),
    })),
  };
}
