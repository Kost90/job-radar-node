import { LAMBDA_FUNCTIONS } from "./constants";
import type { LambdaKey, LambdaStats, RangeDay, RangeView, Timing } from "./types";
import { formatSeconds } from "./utils";

/** circumference of the success ring (r 26, DESIGN.md 2: ring) */
export const RING_LEN = 2 * Math.PI * 26;
/** the range bar's scale ends 20% above the largest value, so the max is never at the very edge */
const RANGE_HEADROOM = 1.2;
/** the min–max segment is at least this wide (in %), so a single value (min = max) still shows */
export const MIN_SEGMENT_PCT = 1.5;
/** below this success rate a function with failures is "Failing" rather than "Degraded" */
export const DEGRADED_MIN_RATE = 0.9;

export type HealthTone = "success" | "warning" | "danger" | "neutral";
export type LambdaHealth = { label: string; tone: HealthTone };

/** positions on the range bar in % of its width; null when that value is unknown */
export type RangeBarLayout = {
  segLeft: number;
  segWidth: number;
  avgLeft: number | null;
  lastLeft: number | null;
};

export type LambdaRange = {
  label: string;
  timing: Timing;
  /** null when the range has no value for it (no run, or no cold start) */
  bar: RangeBarLayout | null;
};

export type LambdaCard = (typeof LAMBDA_FUNCTIONS)[number] & {
  stats: LambdaStats;
  /** (invocations − failed) / invocations; null without invocations */
  successRate: number | null;
  /** the ring's centre: "100%", "86%" or "—"; never "100%" while something failed */
  successText: string;
  health: LambdaHealth;
  /** stroke-dashoffset of the ring: RING_LEN for an empty ring, 0 for a full one */
  ringOffset: number;
  /** cold start, then duration */
  ranges: LambdaRange[];
  /** the daily average duration of the days that have one, oldest first (a day without a run is skipped, not 0) */
  durationSeries: number[];
  /** "5.0 s – 9.7 s" over `durationSeries`, "—" when empty */
  durationRange: string;
};

const NULL_TIMING: Timing = { last: null, min: null, max: null, avg: null };

/**
 * One timing over several days: min of the mins and max of the maxes, `last` from the newest day that has one, and
 * `avg` weighted by each day's invocations. Null values are skipped field by field; all null when no day has one.
 *
 * The weighted avg is approximate, because `daily` has no count of the values behind each day's average:
 * - cold starts: a day is weighted as if every invocation had started cold;
 * - durations: close but not exact. `invocations` counts runs whose summary line has arrived, the duration average
 *   only those whose `platform.report` has (src/dashboard/build.ts), and the two can differ until the next rebuild.
 */
function aggregateTiming(stats: LambdaStats[], field: "coldStartSec" | "durationSec"): Timing {
  let min: number | null = null;
  let max: number | null = null;
  let last: number | null = null;
  let weighted = 0;
  let weights = 0;
  for (const s of stats) {
    const t = s[field];
    if (t.min !== null) min = min === null ? t.min : Math.min(min, t.min);
    if (t.max !== null) max = max === null ? t.max : Math.max(max, t.max);
    // `stats` is oldest first, so the last non-null value seen is the newest
    if (t.last !== null) last = t.last;
    if (t.avg !== null) {
      const w = s.invocations || 1;
      weighted += t.avg * w;
      weights += w;
    }
  }
  return { last, min, max, avg: weights ? weighted / weights : null };
}

/** the stats of the function `key` over the days of the range; days without data are skipped */
export function aggregateLambda(days: RangeDay[], key: LambdaKey): LambdaStats {
  const stats = days.flatMap((d) => {
    const s = d[key];
    return s ? [s] : [];
  });
  if (stats.length === 0) {
    return { invocations: 0, failed: 0, coldStartSec: NULL_TIMING, durationSec: NULL_TIMING };
  }
  return {
    invocations: stats.reduce((n, s) => n + s.invocations, 0),
    failed: stats.reduce((n, s) => n + s.failed, 0),
    coldStartSec: aggregateTiming(stats, "coldStartSec"),
    durationSec: aggregateTiming(stats, "durationSec"),
  };
}

export function successRate({ invocations, failed }: LambdaStats): number | null {
  return invocations ? Math.max(0, invocations - failed) / invocations : null;
}

/** Healthy without failures, Degraded at a success rate of 90% or more, Failing below; "No runs" without invocations */
export function lambdaHealth(stats: LambdaStats): LambdaHealth {
  const rate = successRate(stats);
  if (rate === null) return { label: "No runs", tone: "neutral" };
  if (stats.failed === 0) return { label: "Healthy", tone: "success" };
  if (rate >= DEGRADED_MIN_RATE) return { label: "Degraded", tone: "warning" };
  return { label: "Failing", tone: "danger" };
}

/** "86%"; 99.6% with a failure shows as "99%", so a function that failed never reads 100% */
export function successText(stats: LambdaStats): string {
  const rate = successRate(stats);
  if (rate === null) return "—";
  const pct = Math.round(rate * 100);
  return `${stats.failed > 0 ? Math.min(99, pct) : pct}%`;
}

/**
 * Where the marks of a range bar sit (DESIGN.md 2: range bar), in % on a scale from 0 to max × 1.2. Null without
 * min or max; a missing avg or last only hides that mark.
 */
export function rangeBar(t: Timing): RangeBarLayout | null {
  if (t.min === null || t.max === null) return null;
  // all-zero timings would divide by zero: any scale puts them at 0
  const scale = t.max * RANGE_HEADROOM || 1;
  const pos = (v: number | null) => (v === null ? null : (v / scale) * 100);
  return {
    segLeft: (t.min / scale) * 100,
    segWidth: Math.max(MIN_SEGMENT_PCT, ((t.max - t.min) / scale) * 100),
    avgLeft: pos(t.avg),
    lastLeft: pos(t.last),
  };
}

/** one card per LAMBDA_FUNCTIONS entry, in that order, from the days of the selected range */
export function buildLambdaCards(view: RangeView): LambdaCard[] {
  return LAMBDA_FUNCTIONS.map((fn) => {
    const stats = aggregateLambda(view.days, fn.key);
    const rate = successRate(stats);
    const durationSeries = view.days.flatMap((d) => {
      const avg = d[fn.key]?.durationSec.avg ?? null;
      return avg === null ? [] : [avg];
    });
    return {
      ...fn,
      stats,
      successRate: rate,
      successText: successText(stats),
      health: lambdaHealth(stats),
      ringOffset: RING_LEN * (1 - (rate ?? 0)),
      ranges: [
        { label: "Cold start", timing: stats.coldStartSec, bar: rangeBar(stats.coldStartSec) },
        { label: "Duration", timing: stats.durationSec, bar: rangeBar(stats.durationSec) },
      ],
      durationSeries,
      durationRange: durationSeries.length
        ? `${formatSeconds(Math.min(...durationSeries))} – ${formatSeconds(Math.max(...durationSeries))}`
        : "—",
    };
  });
}
