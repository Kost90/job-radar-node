import {
  cutCodePoints,
  DASHBOARD_LIMITS,
  type DashboardCounts,
  type DashboardLambdas,
  type DashboardTiming,
  type DashboardUsage,
  type DashboardV1,
  DashboardV1Schema,
  type LambdaStats,
  MAX_RECENT_JOBS,
} from '../contracts.ts';
import type { JobRow } from './jobs.ts';
import {
  contribution,
  type DayCounts,
  type DayRow,
  type DayUsage,
  type FnDay,
  type LastRun,
  type ProcessorLine,
  type Run,
  type TimingAgg,
  type Total,
} from './rows.ts';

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

/**
 * When the invocation ended: the later of its line and its report, so a report that arrives before its line does not
 * make the run look older once the line is there.
 */
const endedAt = (run: Run) => [line(run)?.at ?? '', run.report?.at ?? ''].sort().at(-1) ?? '';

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

/** The crawler's run id is its request id; a crash before the summary line still has the latter. */
const crawlId = (run: Run) => run.crawler?.runId ?? run.requestId;
const publicRunId = (id: string) => cutCodePoints(id, DASHBOARD_LIMITS.runId);

/**
 * The newest crawler run that was not a dry run, from every unexpired `RUN` row: its batches may fall on another date.
 * Undefined when there is no such row. A failed run shows its own numbers here, though they count in no total.
 */
export function buildLastRun(runs: Run[]): LastRun | undefined {
  const counted = runs.filter(isCounted);
  const newest = counted.filter((r) => r.fn === 'crawler').sort((a, b) => endedAt(b).localeCompare(endedAt(a)))[0];
  if (!newest) return undefined;
  const id = crawlId(newest);
  const shares = counted.flatMap((r) => (r.processor?.runIds.includes(id) ? [runShare(r.processor, id)] : []));
  const c = newest.crawler;
  const counts = addCounts(
    c
      ? { ...ZERO_COUNTS, fetched: c.fetched, matched: c.matched, enqueued: c.enqueued, failedBoards: c.failedBoards }
      : ZERO_COUNTS,
    shares.reduce((sum, sh) => addCounts(sum, sh.counts), ZERO_COUNTS),
  );
  return {
    runId: publicRunId(id),
    finishedAt: endedAt(newest),
    // the crawler decides: a failed batch is retried by SQS and shows in the processor's failed count
    status: isFailed(newest) ? 'failed' : 'success',
    counts,
    usage: shares.reduce((u, sh) => addUsage(u, sh.usage), ZERO_USAGE),
  };
}

/**
 * The last run to store and the one to show, given the stored one.
 *
 * Only a run whose summary line has arrived is stored. A failed report alone can be a crash or a smoke test whose
 * `dryRun` line is still on its way, and the run it would replace cannot be computed again once its `RUN` rows have
 * expired. So such a run is only shown, while its `RUN` row lives.
 *
 * While the stored run's line is in the rows, the rows decide: a failed attempt can give way to an earlier successful
 * one. Once its row has expired (or this read was too early to see it), it stays unless a newer run is there.
 */
export function lastRuns(
  runs: Run[],
  stored: LastRun | undefined,
): { store: LastRun | undefined; show: LastRun | undefined } {
  const logged = runs.filter((r) => r.fn !== 'crawler' || r.crawler);
  const computed = buildLastRun(logged);
  const known = logged.some((r) => r.fn === 'crawler' && publicRunId(crawlId(r)) === stored?.runId);
  const store = stored && !(computed && (known || computed.finishedAt >= stored.finishedAt)) ? stored : computed;

  const newest = buildLastRun(runs);
  const show = newest && (!store || newest.finishedAt > store.finishedAt) ? newest : store;
  return { store, show };
}

/**
 * The `DAY` row for one UTC date, recomputed from scratch: the same rows give the same `DAY` row, so a repeated log
 * delivery never counts twice. `runs` are all unexpired rows. Undefined for a date with nothing to count.
 */
export function buildDay(date: string, runs: Run[]): DayRow | undefined {
  const day = runs.filter((r) => r.date === date && isCounted(r));
  if (day.length === 0) return undefined;

  let counts = ZERO_COUNTS;
  let usage = ZERO_USAGE;
  for (const r of day) {
    const adds = contribution(r); // none for a failed crawl, which still counts as an invocation below
    if (adds) counts = addCounts(counts, adds.counts);
    if (adds?.usage) usage = addUsage(usage, adds.usage);
  }
  return {
    date,
    counts,
    usage,
    crawler: fnDay(day.filter((r) => r.fn === 'crawler')),
    processor: fnDay(day.filter((r) => r.fn === 'processor')),
  };
}

// ---- the page's document ----

const seconds = (ms: number | null) => (ms === null ? null : round(ms / 1000, 3));

const timing = (a: TimingAgg): DashboardTiming => ({
  last: seconds(a.last),
  min: seconds(a.min),
  max: seconds(a.max),
  avg: a.count === 0 ? null : seconds(a.sum / a.count),
});

const lambdaStats = (f: FnDay): LambdaStats => ({
  invocations: f.invocations,
  failed: f.failed,
  coldStartSec: timing(f.coldStartMs),
  durationSec: timing(f.durationMs),
});

const DAY_MS = 24 * 60 * 60 * 1000;
/** Today included. */
export const LAMBDAS_WINDOW_DAYS = 7;

/** Both functions over the last 7 UTC dates. */
export function buildLambdas(runs: Run[], now: Date): DashboardLambdas {
  const from = new Date(now.getTime() - (LAMBDAS_WINDOW_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  const recent = runs.filter((r) => r.date >= from && isCounted(r));
  return {
    crawler: lambdaStats(fnDay(recent.filter((r) => r.fn === 'crawler'))),
    processor: lambdaStats(fnDay(recent.filter((r) => r.fn === 'processor'))),
  };
}

/** Jobs per skill, aliases merged, a skill once per job; most frequent first. */
function skillCounts(jobs: JobRow[]): DashboardV1['skills'] {
  const totals = new Map<string, number>();
  for (const j of jobs) for (const s of canonicalSkills(j.skills)) totals.set(s, (totals.get(s) ?? 0) + 1);
  return [...totals].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([name, n]) => ({ name, jobs: n }));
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
 * uploaded. `days` and `jobs` are every unexpired row, with today's and yesterday's `DAY` rows recomputed.
 */
export function buildDashboard(input: {
  total: Total;
  lastRun: LastRun | undefined;
  lambdas: DashboardLambdas;
  days: DayRow[];
  jobs: JobRow[];
  now: Date;
}): DashboardV1 {
  const { total, lastRun, lambdas, jobs } = input;
  const days = [...input.days].sort((a, b) => a.date.localeCompare(b.date));

  const doc: DashboardV1 = {
    contract: 'dashboard',
    version: 1,
    generatedAt: input.now.toISOString(),
    totals: counts(total.counts),
    lastRun: lastRun
      ? {
          runId: lastRun.runId,
          finishedAt: lastRun.finishedAt,
          status: lastRun.status,
          counts: counts(lastRun.counts),
        }
      : null,
    lambdas,
    ai: {
      lastRun: usage(lastRun?.usage ?? ZERO_USAGE),
      total: usage({ ...total.usage, costUsd: round(total.usage.costUsd, 6) }),
    },
    recentJobs: newestJobs(jobs).map((j) => ({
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
    skills: skillCounts(jobs),
    daily: days.map((d) => ({
      date: d.date,
      counts: counts(d.counts),
      usage: usage(d.usage),
      crawler: lambdaStats(d.crawler),
      processor: lambdaStats(d.processor),
    })),
  };
  return DashboardV1Schema.parse(doc);
}
