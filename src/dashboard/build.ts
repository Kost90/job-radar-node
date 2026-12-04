import {
  cutCodePoints,
  DASHBOARD_LIMITS,
  type DashboardCounts,
  type DashboardTiming,
  type DashboardUsage,
  type DashboardV1,
  DashboardV1Schema,
  type LambdaStats,
  MAX_RECENT_JOBS,
} from '../contracts.ts';
import type { JobRow } from './jobs.ts';
import type { DayCounts, DayRow, DayUsage, FnDay, ProcessorLine, Run, TimingAgg } from './rows.ts';

/**
 * Pure: the rules of docs/dashboard.md ("Rules for building the JSON"), no I/O. The callers pass only rows that
 * have not expired.
 */

/** Spellings of one skill in profile.json's skillKeywords: the first is the name the page shows. */
export const SKILL_ALIASES: readonly (readonly string[])[] = [
  ['node.js', 'nodejs'],
  ['postgresql', 'postgres'],
  ['react', 'reactjs'],
  ['next.js', 'nextjs'],
  ['rest api', 'rest apis'],
];
const CANONICAL = new Map(SKILL_ALIASES.flatMap((names) => names.map((n) => [n, names[0] as string] as const)));

export const canonicalSkill = (skill: string) => {
  const s = skill.trim().toLowerCase();
  return CANONICAL.get(s) ?? s;
};

const canonicalSkills = (skills: string[]) => [...new Set(skills.map(canonicalSkill).filter(Boolean))];

/** Deploy smoke tests are not runs: the crawler's `{"dryRun": true}` and the processor's `{"Records": []}`. */
export const isSmokeTest = (run: Run) => run.crawler?.dryRun === true || run.processor?.received === 0;

const line = (run: Run) => run.crawler ?? run.processor;

/**
 * An invocation counts once its summary line has arrived. Without the line it counts only if its report says it did
 * not succeed: a crash, timeout or init failure logs no line. A successful report alone waits for its line.
 */
export const isCounted = (run: Run) =>
  !isSmokeTest(run) && (line(run) !== undefined || (run.report !== undefined && run.report.status !== 'success'));

export const isFailed = (run: Run) =>
  line(run)?.ok === false || (run.report !== undefined && run.report.status !== 'success');

/** When the invocation ended, as far as the logs tell. */
const endedAt = (run: Run) => line(run)?.at ?? run.report?.at ?? '';

const ZERO_COUNTS: DayCounts = { fetched: 0, matched: 0, enqueued: 0, written: 0, aiScored: 0, failedBoards: 0 };
const ZERO_USAGE: DayUsage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };

/** Cost sums of 5-decimal values: rounded so float noise (0.30000000000000004) does not reach the page. */
const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

const addCounts = (a: DayCounts, b: Partial<DayCounts>): DayCounts => ({
  fetched: a.fetched + (b.fetched ?? 0),
  matched: a.matched + (b.matched ?? 0),
  enqueued: a.enqueued + (b.enqueued ?? 0),
  written: a.written + (b.written ?? 0),
  aiScored: a.aiScored + (b.aiScored ?? 0),
  failedBoards: a.failedBoards + (b.failedBoards ?? 0),
});

const addUsage = (a: DayUsage, b: DayUsage): DayUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  costUsd: round(a.costUsd + b.costUsd, 6),
});

/**
 * Jobs a batch wrote. A failed batch wrote none: SQS delivers it again and the retry counts them. Its AI calls are
 * made again too, so only its usage (tokens spent) counts.
 */
const batchCounts = (run: Run): Partial<DayCounts> =>
  run.processor?.ok ? { written: run.processor.written, aiScored: run.processor.aiScored } : {};

const processorUsage = (runs: Run[]) =>
  runs.reduce(
    (u, r) =>
      r.processor
        ? addUsage(u, {
            inputTokens: r.processor.inputTokens,
            outputTokens: r.processor.outputTokens,
            costUsd: r.processor.costUsd,
          })
        : u,
    ZERO_USAGE,
  );

/** Values in the order the invocations ended, so the last one is `last`. */
function timingAgg(values: number[]): TimingAgg {
  if (values.length === 0) return { sum: 0, count: 0, min: null, max: null, last: null };
  return {
    sum: values.reduce((a, b) => a + b, 0),
    count: values.length,
    min: Math.min(...values),
    max: Math.max(...values),
    last: values[values.length - 1] ?? null,
  };
}

function fnDay(runs: Run[]): FnDay {
  const ordered = [...runs].sort((a, b) => endedAt(a).localeCompare(endedAt(b)));
  return {
    invocations: ordered.length,
    failed: ordered.filter(isFailed).length,
    coldStartMs: timingAgg(
      ordered.flatMap((r) => (r.report?.initDurationMs !== undefined ? [r.report.initDurationMs] : [])),
    ),
    durationMs: timingAgg(ordered.flatMap((r) => (r.report ? [r.report.durationMs] : []))),
  };
}

/**
 * The part of one batch that belongs to crawler run `id`. A batch can hold messages of several runs (a manual run or a
 * DLQ redrive next to the scheduled one): `byRun` gives the jobs per run exactly. Tokens are not logged per job, so a
 * mixed batch's usage is split by the run's share of AI-scored jobs (equally if none were scored). Lines without
 * `byRun` give the whole batch to every run in it.
 */
function runShare(batch: ProcessorLine, id: string): { counts: Partial<DayCounts>; usage: DayUsage } {
  const whole = { inputTokens: batch.inputTokens, outputTokens: batch.outputTokens, costUsd: batch.costUsd };
  const entry = batch.byRun?.find((r) => r.runId === id);
  // a failed batch wrote nothing; SQS delivers it again and the retry counts the jobs
  const own = entry ?? (batch.byRun ? { written: 0, aiScored: 0 } : batch);
  const counts = batch.ok ? { written: own.written, aiScored: own.aiScored } : {};
  if (!batch.byRun || batch.runIds.length <= 1) return { counts, usage: whole };

  const scored = batch.byRun.reduce((n, r) => n + r.aiScored, 0);
  const share = scored > 0 ? own.aiScored / scored : 1 / batch.runIds.length;
  return {
    counts,
    usage: {
      inputTokens: Math.round(batch.inputTokens * share),
      outputTokens: Math.round(batch.outputTokens * share),
      costUsd: round(batch.costUsd * share, 6),
    },
  };
}

function lastRun(dayCrawlerRuns: Run[], allProcessorRuns: Run[]): DayRow['lastRun'] {
  const newest = [...dayCrawlerRuns].sort((a, b) => endedAt(b).localeCompare(endedAt(a)))[0];
  if (!newest) return null;
  // the crawler's run id is its request id; a crash before the summary line still has the latter
  const id = newest.crawler?.runId ?? newest.requestId;
  const shares = allProcessorRuns.flatMap((r) => (r.processor?.runIds.includes(id) ? [runShare(r.processor, id)] : []));
  const c = newest.crawler;
  const counts = addCounts(
    c
      ? { ...ZERO_COUNTS, fetched: c.fetched, matched: c.matched, enqueued: c.enqueued, failedBoards: c.failedBoards }
      : ZERO_COUNTS,
    shares.reduce((sum, sh) => addCounts(sum, sh.counts), ZERO_COUNTS),
  );
  return {
    runId: cutCodePoints(id, DASHBOARD_LIMITS.runId),
    finishedAt: endedAt(newest),
    // the crawler decides: a failed batch is retried by SQS and shows in the processor's failed count
    status: isFailed(newest) ? 'failed' : 'success',
    counts,
    usage: shares.reduce((u, sh) => addUsage(u, sh.usage), ZERO_USAGE),
  };
}

/**
 * The `DAY` row for one UTC date, recomputed from scratch: the same rows give the same `DAY` row, so a repeated log
 * delivery never counts twice. `runs` and `jobs` are all unexpired rows (a run's batches may fall on another date).
 * Undefined for a date with nothing to count.
 */
export function buildDay(date: string, runs: Run[], jobs: JobRow[]): DayRow | undefined {
  const counted = runs.filter(isCounted);
  const crawler = counted.filter((r) => r.fn === 'crawler' && r.date === date);
  const processor = counted.filter((r) => r.fn === 'processor' && r.date === date);
  const dayJobs = jobs.filter((j) => j.date === date);
  if (crawler.length === 0 && processor.length === 0 && dayJobs.length === 0) return undefined;

  let counts = ZERO_COUNTS;
  for (const r of crawler) {
    if (r.crawler) counts = addCounts(counts, r.crawler);
  }
  for (const r of processor) {
    counts = addCounts(counts, batchCounts(r));
  }

  const skills: Record<string, number> = {};
  for (const j of dayJobs) for (const s of canonicalSkills(j.skills)) skills[s] = (skills[s] ?? 0) + 1;

  return {
    date,
    counts,
    usage: processorUsage(processor),
    crawler: fnDay(crawler),
    processor: fnDay(processor),
    skills,
    lastRun: lastRun(
      crawler,
      counted.filter((r) => r.fn === 'processor'),
    ),
  };
}

// ---- merging DAY rows into the page's document ----

const seconds = (ms: number | null) => (ms === null ? null : round(ms / 1000, 3));

/** `days` oldest first: `last` is the newest day's. */
function mergeTiming(aggs: TimingAgg[]): DashboardTiming {
  const withValues = aggs.filter((a) => a.count > 0);
  if (withValues.length === 0) return { last: null, min: null, max: null, avg: null };
  const sum = withValues.reduce((s, a) => s + a.sum, 0);
  const n = withValues.reduce((s, a) => s + a.count, 0);
  return {
    last: seconds(withValues[withValues.length - 1]?.last ?? null),
    min: seconds(Math.min(...withValues.map((a) => a.min ?? Number.POSITIVE_INFINITY))),
    max: seconds(Math.max(...withValues.map((a) => a.max ?? 0))),
    avg: seconds(sum / n),
  };
}

function lambdaStats(days: FnDay[]): LambdaStats {
  return {
    invocations: days.reduce((s, d) => s + d.invocations, 0),
    failed: days.reduce((s, d) => s + d.failed, 0),
    coldStartSec: mergeTiming(days.map((d) => d.coldStartMs)),
    durationSec: mergeTiming(days.map((d) => d.durationMs)),
  };
}

const counts = (c: DayCounts): DashboardCounts => ({ ...c });
const usage = (u: DayUsage): DashboardUsage => ({ ...u });

/** Newest first; ties by key, so the order never depends on how DynamoDB returned the rows. */
const newestJobs = (jobs: JobRow[]) =>
  [...jobs]
    .sort((a, b) => b.writtenAt.localeCompare(a.writtenAt) || a.id.localeCompare(b.id))
    .slice(0, MAX_RECENT_JOBS);

/**
 * The page's document, validated against dashboard.v1: a document that breaks the contract throws here and is never
 * uploaded. `days` are every `DAY` row, already including today's and yesterday's recomputed ones.
 */
export function buildDashboard(input: { days: DayRow[]; jobs: JobRow[]; now: Date }): DashboardV1 {
  const days = [...input.days].sort((a, b) => a.date.localeCompare(b.date));
  const newestLastRun = [...days].reverse().find((d) => d.lastRun)?.lastRun ?? null;

  const skillTotals = new Map<string, number>();
  for (const d of days) {
    for (const [name, n] of Object.entries(d.skills)) {
      const key = canonicalSkill(name);
      skillTotals.set(key, (skillTotals.get(key) ?? 0) + n);
    }
  }

  const doc: DashboardV1 = {
    contract: 'dashboard',
    version: 1,
    generatedAt: input.now.toISOString(),
    totals: counts(days.reduce((c, d) => addCounts(c, d.counts), ZERO_COUNTS)),
    lastRun: newestLastRun && {
      runId: newestLastRun.runId,
      finishedAt: newestLastRun.finishedAt,
      status: newestLastRun.status,
      counts: counts(newestLastRun.counts),
    },
    lambdas: {
      crawler: lambdaStats(days.map((d) => d.crawler)),
      processor: lambdaStats(days.map((d) => d.processor)),
    },
    ai: {
      lastRun: usage(newestLastRun?.usage ?? ZERO_USAGE),
      total: usage(days.reduce((u, d) => addUsage(u, d.usage), ZERO_USAGE)),
    },
    recentJobs: newestJobs(input.jobs).map((j) => ({
      date: j.date,
      source: j.source,
      company: cutCodePoints(j.company, DASHBOARD_LIMITS.jobText),
      title: cutCodePoints(j.title, DASHBOARD_LIMITS.jobText),
      location: cutCodePoints(j.location, DASHBOARD_LIMITS.jobText),
      url: j.url,
      keywordScore: j.keywordScore,
      aiScore: j.aiScore,
      recommendation: j.recommendation,
      advice: j.advice === null ? null : cutCodePoints(j.advice, DASHBOARD_LIMITS.advice),
      skills: canonicalSkills(j.skills),
    })),
    skills: [...skillTotals]
      .filter(([, n]) => n > 0)
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([name, jobs]) => ({ name, jobs })),
    daily: days.map((d) => ({
      date: d.date,
      counts: counts(d.counts),
      usage: usage(d.usage),
      crawler: lambdaStats([d.crawler]),
      processor: lambdaStats([d.processor]),
    })),
  };
  return DashboardV1Schema.parse(doc);
}
