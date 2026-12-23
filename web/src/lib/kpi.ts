import { METRICS } from "./constants";
import type { RangeView } from "./types";
import { formatCount } from "./utils";

export type DeltaTone = "success" | "danger" | "neutral";

/** change against the previous period, ready to show: "↑ 12.4%", "↓ 3.0%" or "—" */
export type Delta = { text: string; tone: DeltaTone };

export type KpiItem = (typeof METRICS)[number] & {
  value: number;
  delta: Delta;
  /** one value per day of the range, oldest first (days without data are 0) */
  series: number[];
};

export type SparkPaths = { line: string; area: string };

const NO_DELTA: Delta = { text: "—", tone: "neutral" };

/**
 * - `previous` null (no comparable period, see `selectRange`) or both 0 -> "—"
 * - `previous` 0 and `current` above it: no percentage from zero, so the absolute increase, "↑ +4"
 * - otherwise "↑ 12.4%" / "↓ 3.0%"; a change that rounds to 0.0% counts as no change
 */
export function computeDelta(current: number, previous: number | null, increaseIsBad: boolean): Delta {
  if (previous === null || (previous === 0 && current === 0)) return NO_DELTA;
  if (previous === 0) {
    return { text: `↑ +${formatCount(current)}`, tone: increaseIsBad ? "danger" : "success" };
  }
  // percent with one decimal; -0 from a tiny decrease is === 0, so it counts as no change
  const pct = Math.round(((current - previous) / previous) * 1000) / 10;
  const good = increaseIsBad ? pct <= 0 : pct >= 0;
  return { text: `${pct >= 0 ? "↑" : "↓"} ${Math.abs(pct).toFixed(1)}%`, tone: good ? "success" : "danger" };
}

const fmt = (n: number) => n.toFixed(2);

/**
 * Scaled to the series' own min..max: the line shows the shape, not the absolute level. Both control points sit at the
 * horizontal midpoint, so the curve is smooth and never overshoots; `pad` keeps the stroke off the edges.
 */
export function sparkPaths(values: number[], w = 100, h = 32, pad = 3): SparkPaths {
  // a path needs two points: no data is a flat zero line, a single day a flat line at that value
  const vals = values.length === 0 ? [0, 0] : values.length === 1 ? [values[0], values[0]] : values;
  const min = Math.min(...vals);
  const span = Math.max(...vals) - min;
  // SVG y grows downwards, hence `1 - ...`: the max is at y = pad, the min at y = h - pad
  const points = vals.map((v, i): [number, number] => [
    (i / (vals.length - 1)) * w,
    span ? pad + (1 - (v - min) / span) * (h - 2 * pad) : h / 2,
  ]);

  let line = `M${fmt(points[0][0])} ${fmt(points[0][1])}`;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const cx = fmt((x0 + x1) / 2);
    line += ` C${cx} ${fmt(y0)} ${cx} ${fmt(y1)} ${fmt(x1)} ${fmt(y1)}`;
  }
  return { line, area: `${line} L${w} ${h} L0 ${h} Z` };
}

export function buildKpis(view: RangeView): KpiItem[] {
  return METRICS.map((m) => {
    const value = view.counts[m.key];
    return {
      ...m,
      value,
      series: view.days.map((d) => d.counts[m.key]),
      delta: computeDelta(value, view.previous?.[m.key] ?? null, m.increaseIsBad),
    };
  });
}
