import type * as z from "zod/mini";
import type { ACTIVITY_METRICS, RANGES } from "./constants";
import type { DashboardV1Schema } from "./schema";

export type DashboardV1 = z.infer<typeof DashboardV1Schema>;
export type DashboardJob = DashboardV1["recentJobs"][number];
export type DashboardDay = DashboardV1["daily"][number];
export type DashboardCounts = DashboardV1["totals"];
export type LambdaStats = DashboardV1["lambdas"]["crawler"];
export type Recommendation = NonNullable<DashboardJob["recommendation"]>;
export type Range = (typeof RANGES)[number];
export type ActivityMetric = (typeof ACTIVITY_METRICS)[number];
export type LastRun = NonNullable<DashboardV1["lastRun"]>;
export type Usage = DashboardDay["usage"];

export type LambdaKey = "crawler" | "processor";
export type Timing = LambdaStats["coldStartSec"];

/**
 * one day of the selected range; a date without a `daily` entry has zero counts, `hasData: false` and null Lambda
 * stats
 */
export type RangeDay = {
  date: string;
  counts: DashboardCounts;
  usage: Usage;
  hasData: boolean;
  crawler: LambdaStats | null;
  processor: LambdaStats | null;
};

/** the range-dependent part of the dashboard: the last `range` UTC days up to `generatedAt` */
export type RangeView = {
  range: Range;
  /** first and last date of the window, `YYYY-MM-DD` */
  from: string;
  to: string;
  /** exactly `range` days, oldest first */
  days: RangeDay[];
  counts: DashboardCounts;
  usage: Usage;
  /**
   * the same sums for the `range` days before `from`; null when that period is older than the data the backend keeps
   * or the data starts inside it
   */
  previous: DashboardCounts | null;
  /** newest first, only jobs dated inside the window */
  recentJobs: DashboardJob[];
};
