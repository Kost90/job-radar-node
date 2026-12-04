import { type AttributeValue, type DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import pLimit from 'p-limit';
import { cutCodePoints, DASHBOARD_LIMITS } from '../contracts.ts';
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
