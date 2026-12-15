import type * as z from "zod/mini";
import { DashboardV1Schema } from "./schema";

export type Dashboard = z.infer<typeof DashboardV1Schema>;
export type DashboardJob = Dashboard["recentJobs"][number];
export type DashboardDay = Dashboard["daily"][number];
export type DashboardCounts = Dashboard["totals"];
export type LambdaStats = Dashboard["lambdas"]["crawler"];
export type Recommendation = NonNullable<DashboardJob["recommendation"]>;