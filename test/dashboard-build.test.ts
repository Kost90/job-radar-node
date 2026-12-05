import { describe, expect, it } from 'vitest';
import { DashboardV1Schema, MAX_RECENT_JOBS } from '../src/contracts.ts';
import { buildDashboard, buildDay, canonicalSkill, isCounted, isFailed } from '../src/dashboard/build.ts';
import type { DayRow, ProcessorLine, Run } from '../src/dashboard/rows.ts';
import { batch, crawler, crawlerRun, jobRow, processorRun, report } from './dashboard-helpers.ts';

const DATE = '2026-12-03';
const NOW = new Date('2026-12-03T08:00:00Z');

const day = (runs: Run[], jobs = [jobRow()]) => {
  const d = buildDay(DATE, runs, jobs);
  if (!d) throw new Error('expected a DAY row');
  return d;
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
      skills: { typescript: 1, aws: 1 },
      lastRun: {
        runId: 'run-1',
        finishedAt: '2026-12-03T07:02:05.000Z',
        status: 'success',
        counts: { fetched: 4200, matched: 12, enqueued: 12, written: 5, aiScored: 5, failedBoards: 2 },
        usage: { inputTokens: 12000, outputTokens: 900, costUsd: 0.00165 },
      },
    });
  });

  it('is undefined for a date with nothing to count', () => {
    expect(buildDay(DATE, [], [])).toBeUndefined();
    expect(buildDay(DATE, [crawlerRun({ crawler: crawler({ dryRun: true }) })], [])).toBeUndefined();
    expect(buildDay('2026-12-02', [crawlerRun(), processorRun()], [jobRow()])).toBeUndefined();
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

  it('adds every batch of one run to its last-run counts and usage', () => {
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
    expect(d.lastRun?.counts).toMatchObject({ written: 3, aiScored: 2 });
    expect(d.lastRun?.usage).toEqual({ inputTokens: 150, outputTokens: 1800, costUsd: 0.3 });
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
    expect(d.lastRun?.counts).toMatchObject({ written: 3, aiScored: 2 });
    // tokens are logged per batch: split by the share of AI-scored jobs (2 of 8)
    expect(d.lastRun?.usage).toEqual({ inputTokens: 2000, outputTokens: 200, costUsd: 0.001 });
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
    expect(day([crawlerRun(), mixed]).lastRun?.usage).toEqual({ inputTokens: 50, outputTokens: 5, costUsd: 0.0001 });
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
    const d = day([crawlerRun(), failed]);
    expect(d.lastRun?.counts).toMatchObject({ written: 0, aiScored: 0 });
    expect(d.lastRun?.usage).toEqual({ inputTokens: 100, outputTokens: 10, costUsd: 0.0002 });
  });

  it('gives the whole batch to the run when a line has no byRun (logged before it existed)', () => {
    const legacy = processorRun({ processor: batch({ byRun: undefined, written: 4, aiScored: 4 }) });
    expect(day([crawlerRun(), legacy]).lastRun?.counts).toMatchObject({ written: 4, aiScored: 4 });
  });

  it('counts batches of the run that fall on the next date in the run', () => {
    const lateBatch = processorRun({ date: '2026-12-04', processor: batch({ at: '2026-12-04T00:00:30.000Z' }) });
    const d = day([crawlerRun(), lateBatch]);
    expect(d.lastRun?.counts.written).toBe(5);
    expect(d.counts.written).toBe(0); // the day's own counts hold only the day's batches
  });

  it('picks the newest real crawler run of the day as its last run', () => {
    const d = day([
      crawlerRun({ requestId: 'run-1' }),
      crawlerRun({
        requestId: 'run-2',
        crawler: crawler({ runId: 'run-2', at: '2026-12-03T09:00:00.000Z', fetched: 10, ok: false }),
      }),
      crawlerRun({
        requestId: 'run-3',
        crawler: crawler({ runId: 'run-3', at: '2026-12-03T10:00:00.000Z', dryRun: true }),
      }),
    ]);
    expect(d.lastRun).toMatchObject({ runId: 'run-2', status: 'failed', counts: { fetched: 10, written: 0 } });
    expect(d.crawler).toMatchObject({ invocations: 2, failed: 1 });
  });

  it('shows a crawler that crashed before its line as a failed run with no counts', () => {
    const d = day([crawlerRun({ requestId: 'req-9', crawler: undefined, report: report({ status: 'timeout' }) })]);
    expect(d.lastRun).toMatchObject({
      runId: 'req-9',
      finishedAt: '2026-12-03T07:02:05.000Z',
      status: 'failed',
      counts: { fetched: 0, written: 0 },
    });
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

  it('merges skill aliases and counts a skill once per job', () => {
    const d = day(
      [],
      [
        jobRow({ id: 'a', skills: ['Node.js', 'nodejs', 'postgres'] }),
        jobRow({ id: 'b', skills: ['NodeJS', 'PostgreSQL', 'REST APIs'] }),
      ],
    );
    expect(d.skills).toEqual({ 'node.js': 2, postgresql: 2, 'rest api': 1 });
    expect(d.lastRun).toBeNull();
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

describe('buildDashboard', () => {
  const dayOf = (date: string, over: Partial<DayRow> = {}): DayRow => ({
    ...day([crawlerRun(), processorRun()]),
    date,
    ...over,
  });

  it('builds an empty but valid document from an empty table', () => {
    const doc = buildDashboard({ days: [], jobs: [], now: NOW });
    expect(doc).toEqual({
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
    const doc = buildDashboard({ days: [dayOf(DATE)], jobs: [jobRow()], now: NOW });
    expect(DashboardV1Schema.safeParse(doc).success).toBe(true);
    expect(doc.lambdas.crawler.durationSec).toEqual({ last: 48.3, min: 48.3, max: 48.3, avg: 48.3 });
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

  it('merges days exactly: averages are total sum / total count, not an average of averages', () => {
    const timing = (sum: number, count: number, min: number, max: number, last: number) => ({
      sum,
      count,
      min,
      max,
      last,
    });
    const a = dayOf('2026-12-01', {
      processor: {
        invocations: 3,
        failed: 0,
        coldStartMs: timing(3000, 3, 500, 1500, 1500),
        durationMs: timing(3000, 3, 500, 1500, 1500),
      },
    });
    const b = dayOf('2026-12-02', {
      processor: {
        invocations: 1,
        failed: 1,
        coldStartMs: timing(0, 0, 0, 0, 0),
        durationMs: timing(7000, 1, 7000, 7000, 7000),
      },
    });
    const doc = buildDashboard({ days: [b, a], jobs: [], now: NOW });
    expect(doc.lambdas.processor).toEqual({
      invocations: 4,
      failed: 1,
      // a day with no cold start does not pull min to 0 or replace last
      coldStartSec: { last: 1.5, min: 0.5, max: 1.5, avg: 1 },
      durationSec: { last: 7, min: 0.5, max: 7, avg: 2.5 },
    });
    expect(doc.daily.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(doc.daily[1]?.processor.durationSec.avg).toBe(7);
  });

  it('keeps the totals, skills and last run when every JOB and RUN row has expired', () => {
    const doc = buildDashboard({ days: [dayOf('2026-11-01')], jobs: [], now: NOW });
    expect(doc.totals.written).toBe(5);
    expect(doc.skills).toEqual([
      { name: 'aws', jobs: 1 },
      { name: 'typescript', jobs: 1 },
    ]);
    expect(doc.lastRun?.runId).toBe('run-1');
    expect(doc.ai.lastRun.inputTokens).toBe(12000);
    expect(doc.recentJobs).toEqual([]);
  });

  it("counts today's skills once: from today's DAY row, not again from today's JOB rows", () => {
    const today = dayOf(DATE, { skills: { typescript: 2 } });
    const doc = buildDashboard({
      days: [dayOf('2026-12-02', { skills: { typescript: 1, rust: 3 } }), today],
      jobs: [jobRow(), jobRow({ id: 'b' })],
      now: NOW,
    });
    expect(doc.skills).toEqual([
      { name: 'rust', jobs: 3 },
      { name: 'typescript', jobs: 3 },
    ]);
  });

  it('takes the last run from the newest day that has one', () => {
    const older = dayOf('2026-12-01', {
      lastRun: { ...(dayOf('x').lastRun as NonNullable<DayRow['lastRun']>), runId: 'old' },
    });
    const newer = dayOf('2026-12-02', { lastRun: null });
    expect(buildDashboard({ days: [newer, older], jobs: [], now: NOW }).lastRun?.runId).toBe('old');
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
    const doc = buildDashboard({ days: [], jobs, now: NOW });
    expect(doc.recentJobs).toHaveLength(MAX_RECENT_JOBS);
    expect(doc.recentJobs[0]).toMatchObject({ aiScore: null, recommendation: null, advice: null });
    expect(doc.recentJobs.at(-1)?.title).toBe('Backend Engineer');
  });

  it('rounds summed costs so float noise does not reach the page', () => {
    const runs = [
      crawlerRun(),
      processorRun({ processor: batch({ costUsd: 0.1 }) }),
      processorRun({ requestId: 'p-2', processor: batch({ costUsd: 0.2 }) }),
    ];
    const doc = buildDashboard({ days: [day(runs)], jobs: [], now: NOW });
    expect(doc.ai.total.costUsd).toBe(0.3);
  });
});
