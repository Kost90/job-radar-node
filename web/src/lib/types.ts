import type * as z from "zod/mini";
import type { RANGES } from "./constants";
import type { DashboardV1Schema } from "./schema";

export type DashboardV1 = z.infer<typeof DashboardV1Schema>;
export type DashboardJob = DashboardV1["recentJobs"][number];
export type DashboardDay = DashboardV1["daily"][number];
export type DashboardCounts = DashboardV1["totals"];
export type LambdaStats = DashboardV1["lambdas"]["crawler"];
export type Recommendation = NonNullable<DashboardJob["recommendation"]>;
export type Range = (typeof RANGES)[number];
export type LastRun = NonNullable<DashboardV1["lastRun"]>;
