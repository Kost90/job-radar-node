import { describe, expect, it, vi } from 'vitest';
import { memoryLlmBudget } from '../src/budget.ts';
import type { DashboardJobs } from '../src/dashboard/jobs.ts';
import type { Notifier } from '../src/notify.ts';
import { BatchError, type ProcessDeps, processBatch } from '../src/process.ts';
import type { AiScorer, ScoringResult } from '../src/scoring.ts';
import { memorySeenStore, type SeenStore } from '../src/seen.ts';
import type { JobSink, ScoredJob } from '../src/sheets.ts';
import { makeMessage, record } from './helpers.ts';

const msg = (id: string, score = 50) => makeMessage({ id, url: `https://jobs.example/${id}` }, score);

const fakeSink = (): JobSink & { append: ReturnType<typeof vi.fn> } => ({
  append: vi.fn(async () => {}),
  existingIds: vi.fn(async () => new Set<string>()),
});

type ScoreFn = (jobs: ScoredJob[], call?: { maxJobs?: number }) => Promise<ScoringResult>;

/** Scores up to call.maxJobs jobs (all by default), like aiScorer does. */
const fakeScorer = (impl?: ScoreFn) => {
  const score = vi.fn<ScoreFn>(
    impl ??
      (async (jobs, call = {}) => {
        const cap = call.maxJobs ?? jobs.length;
        return {
          jobs: jobs.map((m, i) =>
            i < cap ? { ...m, ai: { score: 90, recommendation: 'apply_as_is', advice: 'ok', gaps: [] } } : m,
          ),
          usage: { inputTokens: 10, outputTokens: 5 },
          scored: Math.min(cap, jobs.length),
          failed: [],
          skipped: Math.max(0, jobs.length - cap),
        };
      }),
  );
  return { score } satisfies AiScorer;
};

const fakeNotifier = (): Notifier & { send: ReturnType<typeof vi.fn> } => ({ send: vi.fn(async () => {}) });

const deps = (overrides: Partial<ProcessDeps> = {}) => ({
  seen: memorySeenStore(),
  sink: fakeSink(),
  scorer: fakeScorer(),
  notifier: fakeNotifier(),
  ...overrides,
});

const appended = (sink: JobSink): ScoredJob[] => vi.mocked(sink.append).mock.calls[0]?.[0] ?? [];

describe('processBatch', () => {
  it('claims, scores, writes, confirms and notifies new jobs', async () => {
    const seen = memorySeenStore();
    const confirm = vi.spyOn(seen, 'confirm');
    const d = deps({ seen });
    const { summary, batchItemFailures, written } = await processBatch(d, [record(msg('1')), record(msg('2'))]);

    expect(batchItemFailures).toEqual([]);
    expect(summary).toMatchObject({
      received: 2,
      invalid: 0,
      duplicates: 0,
      written: 2,
      aiScored: 2,
      notified: true,
      warnings: [],
      runIds: ['run-1'],
      usage: { inputTokens: 10, outputTokens: 5 },
    });
    expect(written).toHaveLength(2);
    expect(d.scorer.score).toHaveBeenCalledOnce();
    expect(appended(d.sink).every((m) => m.ai?.recommendation === 'apply_as_is')).toBe(true);
    expect(confirm.mock.calls[0]?.[0].map((m) => m.job.id)).toEqual(['1', '2']);
    expect(d.notifier.send).toHaveBeenCalledOnce();
  });

  it('carries the crawler score and reasons into the job', async () => {
    const d = deps({ scorer: undefined });
    await processBatch(d, [record(msg('1', 70))]);
    expect(appended(d.sink)[0]).toMatchObject({
      score: 70,
      reasons: ['title: backend', 'skills: typescript'],
      job: { id: '1', source: 'greenhouse' },
    });
  });

  it.each([
    ['not JSON', 'not json', 'body is not JSON'],
    ['an unknown version', JSON.stringify({ ...msg('1'), version: 2 }), 'version: invalid_value'],
    ['a missing url', JSON.stringify({ ...msg('1'), job: { ...msg('1').job, url: undefined } }), 'job.url'],
    ['an extra field', JSON.stringify({ ...msg('1'), extra: true }), 'unrecognized_keys'],
  ])('reports %s as a batch item failure and goes on with the rest', async (_, body, reason) => {
    const d = deps();
    const { summary, batchItemFailures } = await processBatch(d, [record(body, 'bad'), record(msg('2'), 'good')]);

    expect(batchItemFailures).toEqual([{ itemIdentifier: 'bad' }]);
    expect(summary).toMatchObject({ received: 2, invalid: 1, written: 1 });
    expect(summary.warnings[0]).toContain('invalid message bad:');
    expect(summary.warnings[0]).toContain(reason);
    expect(appended(d.sink).map((m) => m.job.id)).toEqual(['2']);
  });

  it('never puts the message body into a warning', async () => {
    const body = JSON.stringify({ ...msg('1'), job: { ...msg('1').job, description: 'SECRET'.repeat(2000) } });
    const { summary } = await processBatch(deps(), [record(body, 'big')]);
    expect(summary.warnings.join()).not.toContain('SECRET');
  });

  it('processes a job delivered twice in one batch once', async () => {
    const d = deps();
    const { summary, batchItemFailures } = await processBatch(d, [record(msg('1'), 'a'), record(msg('1'), 'b')]);

    expect(batchItemFailures).toEqual([]);
    expect(summary).toMatchObject({ duplicates: 1, written: 1 });
    expect(appended(d.sink)).toHaveLength(1);
  });

  it('sorts by the crawler score, highest first, before scoring', async () => {
    const d = deps({ scorer: undefined });
    await processBatch(d, [record(msg('low', 50)), record(msg('high', 70)), record(msg('mid', 60))]);
    expect(appended(d.sink).map((m) => [m.job.id, m.score])).toEqual([
      ['high', 70],
      ['mid', 60],
      ['low', 50],
    ]);
  });

  it('skips jobs already seen in an earlier batch, without failing their messages', async () => {
    const seen = memorySeenStore();
    await processBatch(deps({ seen }), [record(msg('1'))]);

    const d = deps({ seen });
    const { summary, batchItemFailures } = await processBatch(d, [record(msg('1'))]);

    expect(batchItemFailures).toEqual([]);
    expect(summary).toMatchObject({ duplicates: 1, written: 0, aiScored: 0, notified: false });
    expect(d.scorer.score).not.toHaveBeenCalled();
    expect(d.sink.append).not.toHaveBeenCalled();
    expect(d.notifier.send).not.toHaveBeenCalled();
  });

  it('scores and writes only the new jobs when some were seen before', async () => {
    const seen = memorySeenStore();
    await processBatch(deps({ seen }), [record(msg('1'))]);

    const d = deps({ seen });
    const { summary } = await processBatch(d, [record(msg('1')), record(msg('2'))]);

    expect(summary).toMatchObject({ duplicates: 1, written: 1, aiScored: 1 });
    expect(vi.mocked(d.scorer.score).mock.calls[0]?.[0].map((m) => m.job.id)).toEqual(['2']);
    expect(appended(d.sink).map((m) => m.job.id)).toEqual(['2']);
  });

  it('an empty batch touches nothing', async () => {
    const seen = memorySeenStore();
    const claim = vi.spyOn(seen, 'claim');
    const d = deps({ seen });
    const { summary, batchItemFailures } = await processBatch(d, []);

    expect(batchItemFailures).toEqual([]);
    expect(summary).toMatchObject({ received: 0, written: 0, notified: false });
    expect(claim).not.toHaveBeenCalled();
    expect(d.sink.append).not.toHaveBeenCalled();
  });

  it('turns per-job scoring failures and the LLM cap into warnings', async () => {
    const scorer = fakeScorer(async (jobs) => ({
      jobs,
      usage: { inputTokens: 1, outputTokens: 1 },
      scored: 0,
      failed: [{ url: 'https://jobs.example/1', error: 'bad json' }],
      skipped: 1,
    }));
    const { summary } = await processBatch(deps({ scorer }), [record(msg('1')), record(msg('2'))]);

    expect(summary.written).toBe(2);
    expect(summary.warnings).toEqual([
      'ai score failed for https://jobs.example/1: bad json',
      '1 jobs over the per-batch LLM limit, written without AI score',
    ]);
  });

  it('writes jobs with keyword scores when the whole scorer fails', async () => {
    const scorer = fakeScorer(async () => {
      throw new Error('resume missing');
    });
    const d = deps({ scorer });
    const { summary } = await processBatch(d, [record(msg('1'))]);

    expect(summary).toMatchObject({ written: 1, aiScored: 0, warnings: ['ai scoring skipped: resume missing'] });
    expect(appended(d.sink)[0]?.ai).toBeUndefined();
  });

  it('works without a scorer and a notifier', async () => {
    const { summary } = await processBatch(deps({ scorer: undefined, notifier: undefined }), [record(msg('1'))]);
    expect(summary).toMatchObject({ written: 1, aiScored: 0, notified: false, warnings: [] });
  });

  it('throws when the claim fails, so SQS delivers the whole batch again', async () => {
    const seen: SeenStore = {
      claim: async () => {
        throw new Error('dynamo down');
      },
      release: async () => {},
      confirm: async () => {},
    };
    const d = deps({ seen });
    await expect(processBatch(d, [record(msg('1'))])).rejects.toThrow('dynamo down');
    expect(d.sink.append).not.toHaveBeenCalled();
  });

  it('releases the claims and throws when the sheet append fails, so a redelivery retries them', async () => {
    const seen = memorySeenStore();
    const release = vi.spyOn(seen, 'release');
    const confirm = vi.spyOn(seen, 'confirm');
    const sink = fakeSink();
    sink.append.mockRejectedValueOnce(new Error('sheets down'));
    const d = deps({ seen, sink });

    await expect(processBatch(d, [record(msg('1'))])).rejects.toThrow('sheets down');
    expect(release.mock.calls[0]?.[0].map((m) => m.job.id)).toEqual(['1']);
    expect(confirm).not.toHaveBeenCalled();
    expect(d.notifier.send).not.toHaveBeenCalled();

    const retry = await processBatch(deps({ seen }), [record(msg('1'))]);
    expect(retry.summary.written).toBe(1);
  });

  it('a sheet failure throws a BatchError that still carries the tokens spent', async () => {
    const sink = fakeSink();
    sink.append.mockRejectedValueOnce(new Error('sheets down'));

    const err = await processBatch(deps({ sink }), [record(msg('1'))]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BatchError);
    expect((err as BatchError).summary).toMatchObject({
      aiScored: 1,
      written: 0,
      usage: { inputTokens: 10, outputTokens: 5 },
      runIds: ['run-1'],
      // the jobs were scored but not written: the dashboard splits the tokens by this
      byRun: [{ runId: 'run-1', written: 0, aiScored: 1 }],
    });
  });

  it('counts written and AI-scored jobs per crawler run when a batch mixes runs', async () => {
    const fromRun = (runId: string, id: string, score: number) => ({ ...msg(id, score), runId });
    const records = [
      record(fromRun('run-1', '1', 90)),
      record(fromRun('run-2', '2', 80)),
      record(fromRun('run-2', '3', 70)),
      record(fromRun('run-2', '1', 90)), // the same job from the other run: kept with the first run
      record(fromRun('run-3', '4', 10)), // lowest score: the daily budget of 3 leaves it unscored
    ];
    const { summary } = await processBatch(deps({ budget: memoryLlmBudget(3) }), records);
    expect(summary.runIds).toEqual(['run-1', 'run-2', 'run-3']);
    expect(summary.byRun).toEqual([
      { runId: 'run-1', written: 1, aiScored: 1 },
      { runId: 'run-2', written: 2, aiScored: 2 },
      { runId: 'run-3', written: 1, aiScored: 0 }, // written with its keyword score
    ]);
  });

  it('wraps an AggregateError when both the append and the release fail', async () => {
    const seen: SeenStore = {
      claim: async (jobs) => jobs,
      release: async () => {
        throw new Error('dynamo down');
      },
      confirm: async () => {},
    };
    const sink = fakeSink();
    sink.append.mockRejectedValueOnce(new Error('sheets down'));

    const err = await processBatch(deps({ seen, sink }), [record(msg('1'))]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BatchError);
    const { message, cause, summary } = err as BatchError;
    expect(message).toContain('sheets down');
    expect(message).toContain('dynamo down');
    expect(cause).toBeInstanceOf(AggregateError);
    expect((cause as AggregateError).errors).toHaveLength(2);
    expect(summary.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });

  describe('daily LLM budget', () => {
    const jobs = (n: number) => Array.from({ length: n }, (_, i) => record(msg(String(i))));

    it('scores only what the budget grants and writes the rest without an AI score', async () => {
      const d = deps({ budget: memoryLlmBudget(2) });
      const { summary, written } = await processBatch(d, jobs(3));

      expect(vi.mocked(d.scorer.score).mock.calls[0]?.[1]).toEqual({ maxJobs: 2 });
      expect(summary).toMatchObject({ written: 3, aiScored: 2 });
      expect(written.filter((m) => !m.ai)).toHaveLength(1);
      expect(summary.warnings).toEqual(['daily LLM budget: 1 jobs written without AI score']);
    });

    it('a spent budget skips the LLM entirely', async () => {
      const d = deps({ budget: memoryLlmBudget(0) });
      const { summary } = await processBatch(d, jobs(2));

      expect(d.scorer.score).not.toHaveBeenCalled();
      expect(summary).toMatchObject({ written: 2, aiScored: 0 });
    });

    it('a redelivered batch spends budget again: retries cannot multiply the daily spend', async () => {
      const budget = memoryLlmBudget(3);
      const sink = fakeSink();
      sink.append.mockRejectedValueOnce(new Error('sheets down'));
      const seen = memorySeenStore();

      await expect(processBatch(deps({ budget, sink, seen }), jobs(2))).rejects.toThrow(BatchError);
      const retry = await processBatch(deps({ budget, seen }), jobs(2));

      expect(budget.used()).toBe(4);
      expect(retry.summary.aiScored).toBe(1); // 3 per day: 2 on the failed attempt, 1 left
    });

    it('an unreachable budget means no AI score, never lost jobs', async () => {
      const budget = { reserve: vi.fn(async () => Promise.reject(new Error('throttled'))) };
      const d = deps({ budget });
      const { summary } = await processBatch(d, jobs(1));

      expect(d.scorer.score).not.toHaveBeenCalled();
      expect(summary.written).toBe(1);
      // one warning: an unreachable counter is not "the daily cap was reached"
      expect(summary.warnings).toEqual(['llm budget unavailable, written without AI score: throttled']);
    });
  });

  it('a failing confirm is a warning: the jobs are already in the sheet', async () => {
    const seen = memorySeenStore();
    vi.spyOn(seen, 'confirm').mockRejectedValueOnce(new Error('throttled'));
    const d = deps({ seen });
    const { summary, batchItemFailures } = await processBatch(d, [record(msg('1'))]);

    expect(batchItemFailures).toEqual([]);
    expect(summary.written).toBe(1);
    expect(summary.warnings).toEqual(['confirm failed, the jobs may be written again if re-sent: throttled']);
    expect(d.notifier.send).toHaveBeenCalledOnce();
  });

  describe('dashboard', () => {
    const fakeDashboard = (): DashboardJobs & { record: ReturnType<typeof vi.fn> } => ({
      record: vi.fn(async () => {}),
    });

    it('gets exactly the jobs written to the sheet, with their AI verdicts', async () => {
      const dashboard = fakeDashboard();
      const seen = memorySeenStore();
      await processBatch(deps({ seen }), [record(msg('1'))]);
      const { written } = await processBatch(deps({ seen, dashboard }), [record(msg('1')), record(msg('2'))]);

      expect(dashboard.record).toHaveBeenCalledOnce();
      const recorded: ScoredJob[] = dashboard.record.mock.calls[0]?.[0] ?? [];
      expect(recorded).toEqual(written);
      expect(recorded.map((m) => m.job.id)).toEqual(['2']);
      expect(recorded[0]?.ai).toMatchObject({ score: 90, recommendation: 'apply_as_is' });
    });

    it('a failing write is a warning: the batch succeeds and Telegram still runs', async () => {
      const dashboard = fakeDashboard();
      dashboard.record.mockRejectedValueOnce(new Error('throttled'));
      const d = deps({ dashboard });
      const { summary, batchItemFailures } = await processBatch(d, [record(msg('1'))]);

      expect(batchItemFailures).toEqual([]);
      expect(summary).toMatchObject({ written: 1, notified: true, warnings: ['dashboard write failed: throttled'] });
    });

    it('runs after Telegram, so a slow write never costs the notification', async () => {
      const dashboard = fakeDashboard();
      const notifier = fakeNotifier();
      await processBatch(deps({ dashboard, notifier }), [record(msg('1'))]);

      const telegramAt = notifier.send.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY;
      const dashboardAt = dashboard.record.mock.invocationCallOrder[0] ?? Number.NEGATIVE_INFINITY;
      expect(dashboardAt).toBeGreaterThan(telegramAt);
    });

    it('is not called when the sheet append fails or nothing is new', async () => {
      const dashboard = fakeDashboard();
      const sink = fakeSink();
      sink.append.mockRejectedValueOnce(new Error('sheets down'));
      await expect(processBatch(deps({ sink, dashboard }), [record(msg('1'))])).rejects.toThrow(BatchError);

      const seen = memorySeenStore();
      await processBatch(deps({ seen }), [record(msg('2'))]);
      await processBatch(deps({ seen, dashboard }), [record(msg('2'))]);

      expect(dashboard.record).not.toHaveBeenCalled();
    });
  });

  it('does not fail the batch when Telegram fails', async () => {
    const notifier = fakeNotifier();
    notifier.send.mockRejectedValueOnce(new Error('bot blocked'));
    const d = deps({ notifier });
    const { summary } = await processBatch(d, [record(msg('1'))]);

    expect(summary).toMatchObject({ written: 1, notified: false, warnings: ['telegram failed: bot blocked'] });
    expect(d.sink.append).toHaveBeenCalledOnce();
  });
});
