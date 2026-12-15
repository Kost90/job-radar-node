import * as z from "zod/mini";
import {
  ATS_NAMES,
  DASHBOARD_LIMITS,
  MAX_RECENT_JOBS,
  RECOMMENDATIONS,
} from "./constants";

const codePoints = (s: string) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

export const text = (max: number, min: 0 | 1 = 0): z.ZodMiniString<string> => {
  return z.string().check(
    ...(min ? [z.minLength(min)] : []),
    z.refine((s) => codePoints(s) <= max, `more than ${max} code points`),
  );
};

const nonEmpty = z.string().check(z.minLength(1));
const timestamp = z.iso.datetime({ offset: true });
const httpUrl = z.string().check(z.regex(/^https?:\/\//));
const count = z.int().check(z.gte(0));
const seconds = z.nullable(z.number().check(z.gte(0)));

const CountsSchema = z.strictObject({
  fetched: count,
  matched: count,
  enqueued: count,
  written: count,
  aiScored: count,
  failedBoards: count,
});

const TimingSchema = z.strictObject({
  last: seconds,
  min: seconds,
  max: seconds,
  avg: seconds,
});

const LambdaStatsSchema = z.strictObject({
  invocations: count,
  failed: count,
  coldStartSec: TimingSchema,
  durationSec: TimingSchema,
});

const UsageSchema = z.strictObject({
  inputTokens: count,
  outputTokens: count,
  costUsd: z.number().check(z.gte(0)),
});

const JobSchema = z.strictObject({
  date: z.iso.date(),
  source: z.enum(ATS_NAMES),
  company: text(DASHBOARD_LIMITS.jobText, 1),
  title: text(DASHBOARD_LIMITS.jobText, 1),
  location: text(DASHBOARD_LIMITS.jobText),
  url: httpUrl,
  keywordScore: z.int().check(z.gte(0), z.lte(100)),
  aiScore: z.nullable(z.int().check(z.gte(0), z.lte(100))),
  recommendation: z.nullable(z.enum(RECOMMENDATIONS)),
  advice: z.nullable(text(DASHBOARD_LIMITS.advice)),
  skills: z.array(z.string()),
});

const DaySchema = z.strictObject({
  date: z.iso.date(),
  counts: CountsSchema,
  usage: UsageSchema,
  crawler: LambdaStatsSchema,
  processor: LambdaStatsSchema,
});

export const DashboardV1Schema = z.strictObject({
  contract: z.literal("dashboard"),
  version: z.literal(1),
  generatedAt: timestamp,
  totals: CountsSchema,
  lastRun: z.nullable(
    z.strictObject({
      runId: text(DASHBOARD_LIMITS.runId, 1),
      finishedAt: timestamp,
      status: z.enum(["success", "failed"]),
      counts: CountsSchema,
    }),
  ),
  lambdas: z.strictObject({
    crawler: LambdaStatsSchema,
    processor: LambdaStatsSchema,
  }),
  ai: z.strictObject({ lastRun: UsageSchema, total: UsageSchema }),
  recentJobs: z.array(JobSchema).check(z.maxLength(MAX_RECENT_JOBS)),
  skills: z.array(
    z.strictObject({ name: nonEmpty, jobs: z.int().check(z.gte(1)) }),
  ),
  daily: z.array(DaySchema),
});
