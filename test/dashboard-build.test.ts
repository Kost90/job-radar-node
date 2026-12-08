import { describe, expect, it } from 'vitest';
import { DashboardV1Schema, MAX_RECENT_JOBS } from '../src/contracts.ts';
import {
  buildDashboard,
  buildDay,
  buildLambdas,
  buildLastRun,
  canonicalSkill,
  isCounted,
  isFailed,
} from '../src/dashboard/build.ts';
import { fromTotalItem, type LastRun, type ProcessorLine, type Run, type Total } from '../src/dashboard/rows.ts';
import { batch, crawler, crawlerRun, jobRow, processorRun, report } from './dashboard-helpers.ts';

const DATE = '2026-12-03';
const NOW = new Date('2026-12-03T08:00:00Z');

const day = (runs: Run[]) => {
  const d = buildDay(DATE, runs);
  if (!d) throw new Error('expected a DAY row');
  return d;
};

const last = (runs: Run[]): LastRun => {
  const r = buildLastRun(runs);
  if (!r) throw new Error('expected a last run');
  return r;
};

describe('which RUN rows count', () => {
  it.each<[string, Run, boolean, boolean]>([
    ['a crawler run', crawlerRun(), true, false],
    ['a failed crawler run', crawlerRun({ crawler: crawler({ ok: false }) }), true, true],
    ['the crawler smoke test (dry run)', crawlerRun({ crawler: crawler({ dryRun: true }) }), false, false],
    ['the processor smoke test (no records)', processorRun({ processor: batch({ received: 0 }) }), false, false],
    ['a line without its report yet', crawlerRun({ report: undefined }), true, false],
    ['a successful report without its line yet', crawlerRun({ crawler: undefined }), false, false],
    [
      'a timeout that logged no line',
      crawlerRun({ crawler: undefined, report: report({ status: 'timeout' }) }),
      true,
      true,
    ],
    ['a line followed by an error report', processorRun({ report: report({ status: 'error' }) }), true, true],
  ])('%s', (_, run, counted, failed) => {
    expect(isCounted(run)).toBe(counted);
    expect(isFailed(run)).toBe(failed);
  });
});

/** A batch of one run, its byRun consistent with its totals. */
const one = (over: Partial<ProcessorLine>) => {
  const b = batch(over);
  return { ...b, byRun: [{ runId: b.runIds[0] ?? 'run-1', written: b.written, aiScored: b.aiScored }] };
};

describe('buildDay', () => {
  it('sums the day from its crawler run and batches', () => {
    expect(day([crawlerRun(), processorRun()])).toEqual({
      date: DATE,
      counts: { fetched: 4200, matched: 12, enqueued: 12, written: 5, aiScored: 5, failedBoards: 2 },
      usage: { inputTokens: 12000, outputTokens: 900, costUsd: 0.00165 },
      crawler: {
        invocations: 1,
        failed: 0,
        coldStartMs: { sum: 120, count: 1, min: 120, max: 120, last: 120 },
        durationMs: { sum: 48300, count: 1, min: 48300, max: 48300, last: 48300 },
      },
      processor: {
        invocations: 1,
        failed: 0,
        coldStartMs: { sum: 850, count: 1, min: 850, max: 850, last: 850 },
        durationMs: { sum: 9400, count: 1, min: 9400, max: 9400, last: 9400 },
      },
    });
  });

  it('is undefined for a date with nothing to count', () => {
    expect(buildDay(DATE, [])).toBeUndefined();
    expect(buildDay(DATE, [crawlerRun({ crawler: crawler({ dryRun: true }) })])).toBeUndefined();
    expect(buildDay('2026-12-02', [crawlerRun(), processorRun()])).toBeUndefined();
  });

  it('gives the same row for the same rows in any order', () => {
    const runs = [
      crawlerRun(),
      processorRun(),
      processorRun({ requestId: 'p-2', processor: batch({ at: '2026-12-03T07:04:00.000Z' }) }),
    ];
    expect(day([...runs].reverse())).toEqual(day(runs));
    expect(JSON.stringify(day(runs))).toBe(JSON.stringify(day(runs)));
  });

  it('counts a failed crawl as a failed invocation, but not its numbers', () => {
    const d = day([crawlerRun({ crawler: crawler({ ok: false }) }), crawlerRun({ requestId: 'run-2' })]);
    expect(d.crawler).toMatchObject({ invocations: 2, failed: 1 });
    expect(d.counts).toMatchObject({ fetched: 4200, matched: 12, enqueued: 12, failedBoards: 2 });
  });

  it('takes timing last from the latest invocation, whatever the row order', () => {
    const d = day([
      processorRun({
        requestId: 'p-2',
        processor: batch({ at: '2026-12-03T09:00:00.000Z' }),
        report: report({ durationMs: 2000 }),
      }),
      processorRun({
        requestId: 'p-1',
        processor: batch({ at: '2026-12-03T08:00:00.000Z' }),
        report: report({ durationMs: 1000 }),
      }),
    ]);
    expect(d.processor.durationMs).toEqual({ sum: 3000, count: 2, min: 1000, max: 2000, last: 2000 });
    expect(d.processor.coldStartMs.count).toBe(0);
  });
});

describe('buildLastRun', () => {
  it('is undefined without a crawler run that is not a dry run', () => {
    expect(buildLastRun([])).toBeUndefined();
    expect(buildLastRun([processorRun(), crawlerRun({ crawler: crawler({ dryRun: true }) })])).toBeUndefined();
  });

  it('is one crawler run with the batch that processed it', () => {
    expect(last([crawlerRun(), processorRun()])).toEqual({
      runId: 'run-1',
      finishedAt: '2026-12-03T07:02:05.000Z',
      status: 'success',
      counts: { fetched: 4200, matched: 12, enqueued: 12, written: 5, aiScored: 5, failedBoards: 2 },
      usage: { inputTokens: 12000, outputTokens: 900, costUsd: 0.00165 },
    });
  });

  it('never moves finishedAt back when the line arrives after its later report', () => {
    const failed = report({ status: 'error', at: '2026-12-03T07:02:05.100Z' });
    const before = last([crawlerRun({ crawler: undefined, report: failed })]);
    const after = last([crawlerRun({ crawler: crawler({ ok: false }), report: failed })]);
    expect(before).toMatchObject({ finishedAt: '2026-12-03T07:02:05.100Z', counts: { fetched: 0 } });
    expect(after).toMatchObject({ finishedAt: '2026-12-03T07:02:05.100Z', counts: { fetched: 4200 } });
  });

  it('adds every batch of one run to its counts and usage', () => {
    const runs = [
      crawlerRun(),
      processorRun({ requestId: 'p-1', processor: one({ written: 3, aiScored: 2, inputTokens: 100, costUsd: 0.1 }) }),
      processorRun({
        requestId: 'p-2',
        processor: one({ written: 2, aiScored: 1, inputTokens: 50, costUsd: 0.2, ok: false }),
        report: report({ status: 'error', durationMs: 100 }),
      }),
      // another run's batch: not part of run-1
      processorRun({ requestId: 'p-3', processor: one({ runIds: ['run-0'], written: 7 }) }),
    ];
    const d = day(runs);
    // the failed batch adds its tokens, not its jobs: SQS delivers it again
    expect(last(runs).counts).toMatchObject({ written: 3, aiScored: 2 });
    expect(last(runs).usage).toEqual({ inputTokens: 150, outputTokens: 1800, costUsd: 0.3 });
    expect(d.counts).toMatchObject({ written: 10, aiScored: 7 });
    expect(d.processor).toMatchObject({ invocations: 3, failed: 1 });
  });

  it("gives a run only its own part of a batch that also holds another run's jobs", () => {
    // a manual run-2 shares one batch with the scheduled run-1: 3 of the 10 written jobs are run-1's
    const mixed = processorRun({
      processor: batch({
        runIds: ['run-1', 'run-2'],
        written: 10,
        aiScored: 8,
        byRun: [
          { runId: 'run-1', written: 3, aiScored: 2 },
          { runId: 'run-2', written: 7, aiScored: 6 },
        ],
        inputTokens: 8000,
        outputTokens: 801,
        costUsd: 0.004,
      }),
    });
    const d = day([crawlerRun(), mixed]);
    const run = last([crawlerRun(), mixed]);
    expect(run.counts).toMatchObject({ written: 3, aiScored: 2 });
    // tokens are logged per batch: split by the share of AI-scored jobs (2 of 8)
    expect(run.usage).toEqual({ inputTokens: 2000, outputTokens: 200, costUsd: 0.001 });
    expect(d.counts).toMatchObject({ written: 10, aiScored: 8 }); // the day counts the whole batch once
    expect(d.usage).toEqual({ inputTokens: 8000, outputTokens: 801, costUsd: 0.004 });
  });

  it('splits the usage of a mixed batch equally when it scored nothing', () => {
    const mixed = processorRun({
      processor: batch({
        runIds: ['run-1', 'run-2'],
        aiScored: 0,
        byRun: [
          { runId: 'run-1', written: 1, aiScored: 0 },
          { runId: 'run-2', written: 1, aiScored: 0 },
        ],
        inputTokens: 100, // spent on calls that failed
        outputTokens: 10,
        costUsd: 0.0002,
      }),
    });
    expect(last([crawlerRun(), mixed]).usage).toEqual({ inputTokens: 50, outputTokens: 5, costUsd: 0.0001 });
  });

  it('gives a failed mixed batch its usage share but no jobs', () => {
    const failed = processorRun({
      processor: batch({
        ok: false,
        runIds: ['run-1', 'run-2'],
        written: 0,
        aiScored: 4,
        byRun: [
          { runId: 'run-1', written: 0, aiScored: 1 },
          { runId: 'run-2', written: 0, aiScored: 3 },
        ],
        inputTokens: 400,
        outputTokens: 40,
        costUsd: 0.0008,
      }),
    });
    const run = last([crawlerRun(), failed]);
    expect(run.counts).toMatchObject({ written: 0, aiScored: 0 });
    expect(run.usage).toEqual({ inputTokens: 100, outputTokens: 10, costUsd: 0.0002 });
  });

  it('gives the whole batch to the run when a line has no byRun (logged before it existed)', () => {
    const legacy = processorRun({ processor: batch({ byRun: undefined, written: 4, aiScored: 4 }) });
    expect(last([crawlerRun(), legacy]).counts).toMatchObject({ written: 4, aiScored: 4 });
  });

  it('counts batches of the run that fall on the next date in the run', () => {
    const lateBatch = processorRun({ date: '2026-12-04', processor: batch({ at: '2026-12-04T00:00:30.000Z' }) });
    expect(last([crawlerRun(), lateBatch]).counts.written).toBe(5);
    expect(day([crawlerRun(), lateBatch]).counts.written).toBe(0); // the day's own counts hold only the day's batches
  });

  it('picks the newest real crawler run; a failed one shows its own numbers', () => {
    const runs = [
      crawlerRun({ requestId: 'run-1' }),
      crawlerRun({
        requestId: 'run-2',
        crawler: crawler({ runId: 'run-2', at: '2026-12-03T09:00:00.000Z', fetched: 10, ok: false }),
      }),
      crawlerRun({
        requestId: 'run-3',
        crawler: crawler({ runId: 'run-3', at: '2026-12-03T10:00:00.000Z', dryRun: true }),
      }),
    ];
    expect(last(runs)).toMatchObject({ runId: 'run-2', status: 'failed', counts: { fetched: 10, written: 0 } });
  });

  it('shows a crawler that crashed before its line as a failed run with no counts', () => {
    const crashed = crawlerRun({ requestId: 'req-9', crawler: undefined, report: report({ status: 'timeout' }) });
    expect(last([crashed])).toMatchObject({
      runId: 'req-9',
      finishedAt: '2026-12-03T07:02:05.000Z',
      status: 'failed',
      counts: { fetched: 0, written: 0 },
    });
  });
});

describe('canonicalSkill', () => {
  it.each([
    ['reactjs', 'react'],
    ['Next.js', 'next.js'],
    ['nextjs', 'next.js'],
    [' aws ', 'aws'],
  ])('%s → %s', (input, expected) => expect(canonicalSkill(input)).toBe(expected));
});

describe('buildLambdas', () => {
  const on = (date: string, requestId: string, durationMs: number, initDurationMs?: number) =>
    processorRun({
      requestId,
      date,
      processor: batch({ at: `${date}T07:03:10.000Z` }),
      report: report({
        at: `${date}T07:03:10.000Z`,
        durationMs,
        ...(initDurationMs !== undefined && { initDurationMs }),
      }),
    });

  it('covers today and the six days before', () => {
    const lambdas = buildLambdas([on('2026-11-26', 'p-7', 1000), on('2026-11-27', 'p-6', 2000)], NOW);
    expect(lambdas.processor).toMatchObject({ invocations: 1, durationSec: { last: 2, min: 2, max: 2, avg: 2 } });
  });

  it('averages over the invocations, not over the days', () => {
    const runs = [
      on('2026-12-02', 'p-4', 7000), // newest, warm: no cold start to replace `last` with
      on('2026-12-01', 'p-1', 500, 500),
      on('2026-12-01', 'p-2', 1000, 1000),
      on('2026-12-01', 'p-3', 1500, 1500),
    ];
    expect(buildLambdas(runs, NOW).processor).toEqual({
      invocations: 4,
      failed: 0,
      coldStartSec: { last: 1.5, min: 0.5, max: 1.5, avg: 1 },
      durationSec: { last: 7, min: 0.5, max: 7, avg: 2.5 },
    });
  });

  it('counts failed invocations and leaves out smoke tests', () => {
    const runs = [
      crawlerRun({ crawler: crawler({ ok: false }) }),
      crawlerRun({ requestId: 'smoke', crawler: crawler({ dryRun: true }) }),
    ];
    expect(buildLambdas(runs, NOW).crawler).toMatchObject({ invocations: 1, failed: 1 });
  });
});

describe('buildDashboard', () => {
  const runs = [crawlerRun(), processorRun()];
  const total: Total = {
    counts: { fetched: 90000, matched: 300, enqueued: 290, written: 120, aiScored: 110, failedBoards: 9 },
    usage: { inputTokens: 500000, outputTokens: 40000, costUsd: 0.07 },
  };
  const build = (over: Partial<Parameters<typeof buildDashboard>[0]> = {}) =>
    buildDashboard({
      total: fromTotalItem(undefined),
      lastRun: undefined,
      lambdas: buildLambdas([], NOW),
      days: [],
      jobs: [],
      now: NOW,
      ...over,
    });

  it('builds an empty but valid document from an empty table', () => {
    expect(build()).toEqual({
      contract: 'dashboard',
      version: 1,
      generatedAt: '2026-12-03T08:00:00.000Z',
      totals: { fetched: 0, matched: 0, enqueued: 0, written: 0, aiScored: 0, failedBoards: 0 },
      lastRun: null,
      lambdas: {
        crawler: {
          invocations: 0,
          failed: 0,
          coldStartSec: { last: null, min: null, max: null, avg: null },
          durationSec: { last: null, min: null, max: null, avg: null },
        },
        processor: {
          invocations: 0,
          failed: 0,
          coldStartSec: { last: null, min: null, max: null, avg: null },
          durationSec: { last: null, min: null, max: null, avg: null },
        },
      },
      ai: {
        lastRun: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
        total: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      },
      recentJobs: [],
      skills: [],
      daily: [],
    });
  });

  it('matches the contract for a real day', () => {
    const doc = build({
      total,
      lastRun: last(runs),
      lambdas: buildLambdas(runs, NOW),
      days: [day(runs)],
      jobs: [jobRow()],
    });
    expect(DashboardV1Schema.safeParse(doc).success).toBe(true);
    expect(doc.totals).toEqual(total.counts); // all time, not the sum of the days
    expect(doc.ai).toEqual({
      lastRun: { inputTokens: 12000, outputTokens: 900, costUsd: 0.00165 },
      total: total.usage,
    });
    expect(doc.lastRun).toMatchObject({ runId: 'run-1', status: 'success', counts: { written: 5 } });
    expect(doc.lambdas.crawler.durationSec).toEqual({ last: 48.3, min: 48.3, max: 48.3, avg: 48.3 });
    expect(doc.daily[0]).toMatchObject({
      date: DATE,
      counts: { written: 5 },
      processor: { durationSec: { avg: 9.4 } },
    });
    expect(doc.recentJobs[0]).toEqual({
      date: DATE,
      source: 'greenhouse',
      company: 'acme',
      title: 'Backend Engineer',
      location: 'London',
      url: 'https://jobs.example/1',
      keywordScore: 80,
      aiScore: 72,
      recommendation: 'tailor_resume',
      advice: 'Lead with AWS.',
      skills: ['typescript', 'aws'],
    });
  });

  it('lists the days oldest first', () => {
    const d = day(runs);
    const doc = build({ days: [d, { ...d, date: '2026-12-01' }, { ...d, date: '2026-12-02' }] });
    expect(doc.daily.map((x) => x.date)).toEqual(['2026-12-01', '2026-12-02', DATE]);
  });

  it('counts skills over the jobs: aliases merged, once per job, most frequent first', () => {
    const doc = build({
      jobs: [
        jobRow({ id: 'a', skills: ['Node.js', 'nodejs', 'postgres'] }),
        jobRow({ id: 'b', date: '2026-11-20', skills: ['NodeJS', 'PostgreSQL', 'REST APIs'] }),
        jobRow({ id: 'c', skills: ['postgres'] }),
      ],
    });
    expect(doc.skills).toEqual([
      { name: 'postgresql', jobs: 3 },
      { name: 'node.js', jobs: 2 },
      { name: 'rest api', jobs: 1 },
    ]);
  });

  it('lists the newest 30 jobs, with nulls for jobs without an AI verdict', () => {
    const jobs = Array.from({ length: MAX_RECENT_JOBS + 5 }, (_, i) =>
      jobRow({
        id: `j${String(i).padStart(2, '0')}`,
        writtenAt: `2026-12-03T07:${String(i).padStart(2, '0')}:00.000Z`,
      }),
    );
    jobs.push(
      jobRow({
        id: 'z-no-ai',
        writtenAt: '2026-12-03T07:59:00.000Z',
        aiScore: null,
        recommendation: null,
        advice: null,
      }),
    );
    const doc = build({ jobs });
    expect(doc.recentJobs).toHaveLength(MAX_RECENT_JOBS);
    expect(doc.recentJobs[0]).toMatchObject({ aiScore: null, recommendation: null, advice: null });
    expect(doc.recentJobs.at(-1)?.title).toBe('Backend Engineer');
  });

  it('rounds summed costs so float noise does not reach the page', () => {
    const d = day([
      processorRun({ processor: batch({ costUsd: 0.1 }) }),
      processorRun({ requestId: 'p-2', processor: batch({ costUsd: 0.2 }) }),
    ]);
    const doc = build({ total: { ...total, usage: { ...total.usage, costUsd: 0.1 + 0.2 } }, days: [d] });
    expect(doc.ai.total.costUsd).toBe(0.3);
    expect(doc.daily[0]?.usage.costUsd).toBe(0.3);
  });
});
