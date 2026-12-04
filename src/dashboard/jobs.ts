import { type AttributeValue, type DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import pLimit from 'p-limit';
import * as z from 'zod/mini';
import {
  ATS_NAMES,
  type AtsName,
  cutCodePoints,
  DASHBOARD_LIMITS,
  RECOMMENDATIONS,
  type Recommendation,
} from '../contracts.ts';
import { plainItem } from '../lib/dynamo-item.ts';
import { jobKey } from '../seen.ts';
import type { ScoredJob } from '../sheets.ts';

/**
 * `JOB` rows of the job-radar-dashboard table (docs/dashboard.md): one per job written to the sheet, read by the
 * dashboard Lambda for the recent-jobs list and the day's skill counts. They expire; the statistics live in `DAY` rows.
 */
export const DASHBOARD_JOB_TTL_DAYS = 21;

export interface DashboardJobs {
  /** Saves the jobs that were just written to the sheet. */
  record(jobs: ScoredJob[]): Promise<void>;
}

const DAY_S = 24 * 60 * 60;
const SKILLS_PREFIX = 'skills:';

/** The crawler's "skills: typescript, aws" reason (crawler/internal/filter) as a list; [] when it has none. */
export const skillsFromReasons = (reasons: string[]): string[] => {
  const entry = reasons.find((r) => r.startsWith(SKILLS_PREFIX));
  if (!entry) return [];
  return entry
    .slice(SKILLS_PREFIX.length)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
};

const S = (s: string): AttributeValue => ({ S: s });
const N = (n: number): AttributeValue => ({ N: String(n) });
const jobText = (s: string) => S(cutCodePoints(s, DASHBOARD_LIMITS.jobText));

/**
 * Only what the public page shows. Never the verdict's gaps, the description or the resume.
 * The AI attributes are absent when the job has no verdict: the page shows null.
 */
export function toJobItem({ job, score, reasons, ai }: ScoredJob, now: Date): Record<string, AttributeValue> {
  return {
    kind: S('JOB'),
    id: S(jobKey(job)),
    date: S(now.toISOString().slice(0, 10)),
    written_at: S(now.toISOString()), // orders the newest jobs within a day
    expires_at: N(Math.floor(now.getTime() / 1000) + DASHBOARD_JOB_TTL_DAYS * DAY_S),
    source: S(job.source),
    company: jobText(job.company),
    title: jobText(job.title),
    location: jobText(job.location),
    url: S(job.url),
    keyword_score: N(score),
    skills: { L: skillsFromReasons(reasons).map(S) },
    ...(ai && {
      ai_score: N(ai.score),
      recommendation: S(ai.recommendation),
      advice: S(cutCodePoints(ai.advice, DASHBOARD_LIMITS.advice)),
    }),
  };
}

/** A `JOB` row as the dashboard Lambda reads it back: the reader of what toJobItem() writes. */
const JobRowSchema = z.object({
  kind: z.literal('JOB'),
  id: z.string().check(z.minLength(1)),
  date: z.iso.date(),
  written_at: z.iso.datetime({ offset: true }),
  expires_at: z.int(),
  source: z.enum(ATS_NAMES),
  company: z.string().check(z.minLength(1)),
  title: z.string().check(z.minLength(1)),
  location: z.string(),
  url: z.string(),
  keyword_score: z.int().check(z.gte(0), z.lte(100)),
  skills: z.array(z.string()),
  ai_score: z.optional(z.int().check(z.gte(0), z.lte(100))),
  recommendation: z.optional(z.enum(RECOMMENDATIONS)),
  advice: z.optional(z.string()),
});

export interface JobRow {
  id: string;
  date: string;
  writtenAt: string;
  expiresAt: number;
  source: AtsName;
  company: string;
  title: string;
  location: string;
  url: string;
  keywordScore: number;
  skills: string[];
  aiScore: number | null;
  recommendation: Recommendation | null;
  advice: string | null;
}

/** Throws on a row toJobItem() could not have written: the message names the key and the paths, never values. */
export function fromJobItem(item: Record<string, AttributeValue>): JobRow {
  const r = JobRowSchema.safeParse(plainItem(item));
  if (!r.success) {
    const issues = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.code}`);
    throw new Error(`JOB row ${item.id?.S ?? '?'} is invalid (${issues.join('; ')})`);
  }
  const row = r.data;
  return {
    id: row.id,
    date: row.date,
    writtenAt: row.written_at,
    expiresAt: row.expires_at,
    source: row.source,
    company: row.company,
    title: row.title,
    location: row.location,
    url: row.url,
    keywordScore: row.keyword_score,
    skills: row.skills,
    aiScore: row.ai_score ?? null,
    recommendation: row.recommendation ?? null,
    advice: row.advice ?? null,
  };
}

export function dynamoDashboardJobs(opts: {
  client: Pick<DynamoDBClient, 'send'>;
  tableName: string;
  now?: () => Date;
  concurrency?: number;
  /** per PutItem, SDK retries included: the client sets no timeout of its own, and a hang must stay a warning */
  timeoutMs?: number;
}): DashboardJobs {
  const { client, tableName, now = () => new Date(), concurrency = 5, timeoutMs = 5_000 } = opts;
  const limit = pLimit(concurrency);
  return {
    async record(jobs) {
      const writtenAt = now();
      // unconditional: a job delivered again overwrites its own row (same key)
      const results = await Promise.allSettled(
        jobs.map((j) =>
          limit(() =>
            client.send(new PutItemCommand({ TableName: tableName, Item: toJobItem(j, writtenAt) }), {
              abortSignal: AbortSignal.timeout(timeoutMs), // created when the put starts, not while queued
            }),
          ),
        ),
      );
      const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
      if (failures.length > 0) {
        const first = failures[0] instanceof Error ? failures[0].message : String(failures[0]);
        throw new AggregateError(failures, `dashboard: ${failures.length} of ${jobs.length} writes failed (${first})`);
      }
    },
  };
}
