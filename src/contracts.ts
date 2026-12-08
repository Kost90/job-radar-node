import * as z from 'zod/mini';

// The Node side of /contracts. The JSON Schemas there are the source of truth;
// test/contracts.test.ts checks these schemas against them and against the shared fixtures.

export const ATS_NAMES = ['greenhouse', 'ashby', 'workable'] as const;
export type AtsName = (typeof ATS_NAMES)[number];

/**
 * In code points, as JSON Schema's maxLength counts: not string.length, which counts UTF-16 units
 * and would reject an emoji-heavy description the schema accepts. The crawler cuts descriptions to fit.
 */
export const MAX_DESCRIPTION = 8000;
const codePoints = (s: string) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

/** The first `max` code points of `s`: counts the way the limits above do and never splits a surrogate pair. */
export const cutCodePoints = (s: string, max: number) => (codePoints(s) <= max ? s : [...s].slice(0, max).join(''));

/**
 * A string of `min` to `max` code points. The refine does the counting; the registered maxLength is only
 * what z.toJSONSchema prints, so the drift check in test/contracts.test.ts can compare the limit.
 * Both come from the same `max`. (`min` is 0 or 1, where UTF-16 units and code points agree.)
 */
const text = (max: number, min: 0 | 1 = 0) =>
  z
    .string()
    .check(
      ...(min ? [z.minLength(min)] : []),
      z.refine((s) => codePoints(s) <= max, `more than ${max} code points`),
    )
    .register(z.globalRegistry, { maxLength: max });

/** The AI verdict's recommendation: the scorer's structured output and the dashboard both use it. */
export const RECOMMENDATIONS = ['apply_as_is', 'tailor_resume', 'skip'] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];

const nonEmpty = z.string().check(z.minLength(1));
/**
 * RFC 3339 with seconds, but no lower-case t/z and no leap second. dashboard.v1's timestamp pattern says
 * the same; job-matched.v1's plain format "date-time" accepts those two, which the Go crawler never writes.
 */
const timestamp = z.iso.datetime({ offset: true });
const httpUrl = z.string().check(z.regex(/^https?:\/\//));

export const JobSchema = z.strictObject({
  source: z.enum(ATS_NAMES),
  company: nonEmpty,
  id: nonEmpty,
  title: nonEmpty,
  location: z.string(),
  url: httpUrl,
  description: text(MAX_DESCRIPTION),
  updatedAt: timestamp,
});

/** contracts/job-matched.v1.schema.json: the body of every SQS message the processor reads. */
export const JobMatchedV1Schema = z.strictObject({
  contract: z.literal('job-matched'),
  version: z.literal(1),
  runId: z.string().check(z.minLength(1), z.maxLength(128)),
  crawledAt: timestamp,
  job: JobSchema,
  match: z.strictObject({
    score: z.int().check(z.gte(0), z.lte(100)),
    reasons: z.array(z.string()).check(z.maxLength(10)),
  }),
});

export type Job = z.infer<typeof JobSchema>;
export type JobMatchedV1 = z.infer<typeof JobMatchedV1Schema>;

/** contracts/processor-response.v1.schema.json (AWS SQSBatchResponse). */
export const ProcessorResponseSchema = z.strictObject({
  batchItemFailures: z.array(z.strictObject({ itemIdentifier: nonEmpty })),
});
export type ProcessorResponse = z.infer<typeof ProcessorResponseSchema>;

// contracts/dashboard.v1.schema.json: S3 data/dashboard.json, read by the public page.
// Each const below mirrors one of the schema's $defs.

/** Limits on public text, in code points: the producer cuts values to fit (e.g. with a code-point-safe slice). */
export const DASHBOARD_LIMITS = { runId: 128, jobText: 300, advice: 1000 } as const;

/** z.int() stops at Number.MAX_SAFE_INTEGER; the schema's count says the same with "maximum". */
const count = z.int().check(z.gte(0));
/** null: no value yet (no invocation, or no cold start) */
const seconds = z.nullable(z.number().check(z.gte(0)));

const CountsSchema = z.strictObject({
  fetched: count,
  matched: count,
  enqueued: count,
  written: count,
  aiScored: count,
  failedBoards: count,
});

const TimingSchema = z.strictObject({ last: seconds, min: seconds, max: seconds, avg: seconds });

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

/** Both functions over the last 7 days. */
export const DashboardLambdasSchema = z.strictObject({ crawler: LambdaStatsSchema, processor: LambdaStatsSchema });

/** Public: never add the verdict's gaps, the resume or the sheet URL here. */
const DashboardJobSchema = z.strictObject({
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

const DashboardDaySchema = z.strictObject({
  date: z.iso.date(),
  counts: CountsSchema,
  usage: UsageSchema,
  crawler: LambdaStatsSchema,
  processor: LambdaStatsSchema,
});

export const MAX_RECENT_JOBS = 30;

export const DashboardV1Schema = z.strictObject({
  contract: z.literal('dashboard'),
  version: z.literal(1),
  generatedAt: timestamp,
  totals: CountsSchema,
  lastRun: z.nullable(
    z.strictObject({
      runId: text(DASHBOARD_LIMITS.runId, 1),
      finishedAt: timestamp,
      status: z.enum(['success', 'failed']),
      counts: CountsSchema,
    }),
  ),
  lambdas: DashboardLambdasSchema,
  ai: z.strictObject({ lastRun: UsageSchema, total: UsageSchema }),
  recentJobs: z.array(DashboardJobSchema).check(z.maxLength(MAX_RECENT_JOBS)),
  /** jobs written in the last 21 days per skill, most frequent first */
  skills: z.array(z.strictObject({ name: nonEmpty, jobs: z.int().check(z.gte(1)) })),
  /** the last 21 days, oldest first */
  daily: z.array(DashboardDaySchema),
});

export type DashboardV1 = z.infer<typeof DashboardV1Schema>;
export type DashboardCounts = z.infer<typeof CountsSchema>;
export type DashboardTiming = z.infer<typeof TimingSchema>;
export type LambdaStats = z.infer<typeof LambdaStatsSchema>;
export type DashboardLambdas = z.infer<typeof DashboardLambdasSchema>;
export type DashboardUsage = z.infer<typeof UsageSchema>;
export type DashboardJob = z.infer<typeof DashboardJobSchema>;
export type DashboardDay = z.infer<typeof DashboardDaySchema>;

/** The part of the AWS SQSEvent the processor reads. Not strict: AWS adds attributes over time. */
export const SqsEventSchema = z.object({
  Records: z.array(z.object({ messageId: nonEmpty, body: z.string() })),
});
export type SqsRecord = z.infer<typeof SqsEventSchema>['Records'][number];

export type ParsedMessage = { ok: true; message: JobMatchedV1 } | { ok: false; error: string };

/**
 * Parses one SQS message body. The error names only paths and issue codes, never values:
 * a job posting is untrusted text and does not belong in the logs.
 */
export function parseJobMatched(body: string): ParsedMessage {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { ok: false, error: 'body is not JSON' };
  }
  const r = JobMatchedV1Schema.safeParse(raw);
  if (r.success) return { ok: true, message: r.data };
  const issues = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.code}`);
  return { ok: false, error: issues.join('; ') };
}
