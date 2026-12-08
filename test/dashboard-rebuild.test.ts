import { describe, expect, it, vi } from 'vitest';
import { DashboardV1Schema } from '../src/contracts.ts';
import { buildDay, buildLastRun } from '../src/dashboard/build.ts';
import { ConflictError, type DashboardObjects } from '../src/dashboard/objects.ts';
import { rebuild } from '../src/dashboard/rebuild.ts';
import type { DayRow, LastRun, Total } from '../src/dashboard/rows.ts';
import { dynamoDashboardStore, memoryDashboardStore } from '../src/dashboard/store.ts';
import { cancelled, fakeDynamo } from './dashboard-dynamo-fake.ts';
import { crawler, crawlerRun, jobRow, processorRun, report } from './dashboard-helpers.ts';

const NOW = new Date('2026-12-03T08:00:00Z');

/** An S3 object with ETags; `conflicts` uploads fail first as if another rebuild had won. */
function fakeObjects(initial?: string, conflicts = 0) {
  let body = initial;
  let version = initial ? 1 : 0;
  let left = conflicts;
  const puts: { etag: string | undefined }[] = [];
  const objects: DashboardObjects = {
    etag: async () => (body === undefined ? undefined : `"v${version}"`),
    async put(next, etag) {
      puts.push({ etag });
      if (left-- > 0) {
        body = '{"from":"another rebuild"}'; // the other writer's upload
        version++;
        throw new ConflictError('changed');
      }
      if (etag !== (body === undefined ? undefined : `"v${version}"`)) throw new Error('stale ETag sent');
      body = next;
      version++;
    },
  };
  return { objects, puts, body: () => body };
}

const runs = [
  crawlerRun(),
  processorRun(),
  // yesterday: recomputed too
  crawlerRun({
    requestId: 'run-0',
    date: '2026-12-02',
    crawler: crawler({ runId: 'run-0', at: '2026-12-02T07:02:05.000Z' }),
  }),
];

const total: Total = {
  counts: { fetched: 90000, matched: 300, enqueued: 290, written: 120, aiScored: 110, failedBoards: 9 },
  usage: { inputTokens: 500000, outputTokens: 40000, costUsd: 0.07 },
};

describe('rebuild', () => {
  it('writes the recomputed rows, then uploads a valid document', async () => {
    const store = memoryDashboardStore({ runs, jobs: [jobRow()], total });
    const s3 = fakeObjects();
    const result = await rebuild({ store, objects: s3.objects, now: () => NOW });

    expect(result).toMatchObject({
      attempts: 1,
      daysWritten: ['2026-12-02', '2026-12-03'],
      lastRunWritten: true,
      lambdasWritten: true,
      runs: 3,
      jobs: 1,
      days: 2,
    });
    expect([...store.dayRows.keys()].sort()).toEqual(['2026-12-02', '2026-12-03']);
    expect(s3.puts).toEqual([{ etag: undefined }]); // first upload: If-None-Match
    const uploaded = DashboardV1Schema.parse(JSON.parse(s3.body() ?? ''));
    expect(uploaded).toEqual(result.doc);
    expect(uploaded.lastRun?.runId).toBe('run-1');
    expect(uploaded.totals).toEqual(total.counts);
    expect(store.state.lastRun).toEqual(buildLastRun(runs));
    expect(store.state.total).toEqual({ ...total, lambdas: uploaded.lambdas });
  });

  it('sends the ETag it read on later uploads', async () => {
    const s3 = fakeObjects('{"old":true}');
    await rebuild({ store: memoryDashboardStore({ runs }), objects: s3.objects, now: () => NOW });
    expect(s3.puts).toEqual([{ etag: '"v1"' }]);
  });

  it('leaves older DAY rows as they are and still lists them', async () => {
    const old = buildDay('2026-12-03', [crawlerRun()]) as DayRow;
    const frozen: DayRow = { ...old, date: '2026-11-20', counts: { ...old.counts, fetched: 1 } };
    const store = memoryDashboardStore({ runs, days: [frozen] });
    const { doc } = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(store.dayRows.get('2026-11-20')).toBe(frozen);
    expect(doc.daily.map((d) => d.date)).toEqual(['2026-11-20', '2026-12-02', '2026-12-03']);
  });

  it('uses the recomputed day even if the query does not return it yet', async () => {
    const store = memoryDashboardStore({ runs });
    store.days = async () => []; // an eventually consistent read that missed the PutItem
    const { doc } = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(doc.daily).toHaveLength(2);
  });

  it('runs again once when another rebuild uploaded first', async () => {
    const s3 = fakeObjects(undefined, 1);
    const store = memoryDashboardStore({ runs });
    const runsSpy = vi.spyOn(store, 'runs');
    const result = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(result.attempts).toBe(2);
    expect(runsSpy).toHaveBeenCalledTimes(2); // re-read, not a retry of the stale document
    expect(s3.puts).toEqual([{ etag: undefined }, { etag: '"v1"' }]);
    expect(s3.body()).toBe(JSON.stringify(result.doc));
  });

  it('throws on a second conflict', async () => {
    const s3 = fakeObjects(undefined, 2);
    await expect(
      rebuild({ store: memoryDashboardStore({ runs }), objects: s3.objects, now: () => NOW }),
    ).rejects.toThrow(ConflictError);
    expect(s3.puts).toHaveLength(2);
  });

  it('writes a row only when it changed', async () => {
    const store = memoryDashboardStore({ runs, jobs: [jobRow()] });
    await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    const putDay = vi.spyOn(store, 'putDay');
    const putLastRun = vi.spyOn(store, 'putLastRun');
    const setLambdas = vi.spyOn(store, 'setLambdas');
    const result = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(putDay).not.toHaveBeenCalled();
    expect(putLastRun).not.toHaveBeenCalled();
    expect(setLambdas).not.toHaveBeenCalled();
    expect(result).toMatchObject({ daysWritten: [], lastRunWritten: false, lambdasWritten: false });
    expect(result.doc.daily).toHaveLength(2); // still in the document
    expect(result.doc.lastRun?.runId).toBe('run-1');
  });

  it('keeps the totals and the last run when every RUN, JOB and DAY row has expired', async () => {
    const lastRun = buildLastRun(runs) as LastRun;
    const store = memoryDashboardStore({ total, lastRun });
    const { doc, lastRunWritten } = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(doc.totals).toEqual(total.counts);
    expect(doc.ai).toEqual({ lastRun: lastRun.usage, total: total.usage });
    expect(doc.lastRun?.runId).toBe('run-1');
    expect(doc.lambdas.crawler).toMatchObject({ invocations: 0, durationSec: { last: null } });
    expect(lastRunWritten).toBe(false);
  });

  it('shows the stored last run when the RUN rows hold only older ones', async () => {
    const newer = { ...(buildLastRun(runs) as LastRun), runId: 'run-9', finishedAt: '2026-12-03T07:59:00.000Z' };
    const store = memoryDashboardStore({ runs, lastRun: newer });
    const { doc } = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(doc.lastRun?.runId).toBe('run-9');
    expect(store.state.lastRun).toBe(newer);
  });

  it('finishes when another rebuild stores a newer last run in between', async () => {
    const store = memoryDashboardStore({ runs });
    store.putLastRun = async () => false;
    const result = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(result).toMatchObject({ attempts: 1, lastRunWritten: false });
  });

  describe('a failed smoke test whose report arrives before its dry-run line', () => {
    const at = '2026-12-03T07:10:00.100Z';
    const smoke = { fn: 'crawler', requestId: 'smoke' } as const;
    const line = crawler({ runId: 'smoke', at: '2026-12-03T07:10:00.000Z', dryRun: true, ok: false });
    const setup = () => {
      const store = dynamoDashboardStore({ client: fakeDynamo({ lag: true }).client, tableName: 't', now: () => NOW });
      const s3 = fakeObjects();
      return { store, build: () => rebuild({ store, objects: s3.objects, now: () => NOW }) };
    };

    it('leaves no last run and no day when there is nothing else', async () => {
      const { store, build } = setup();
      await store.mergeRuns([{ ...smoke, at, report: report({ at, status: 'error' }) }]);
      expect((await build()).doc.lastRun?.runId).toBe('smoke'); // looks like a crash so far
      expect(await store.lastRun()).toBeUndefined(); // shown, not stored

      await store.mergeRuns([{ ...smoke, at: line.at, crawler: line }]);
      const result = await build();
      expect(result).toMatchObject({ daysWritten: [], daysRemoved: ['2026-12-03'], lastRunWritten: false });
      expect(result.doc).toMatchObject({ lastRun: null, daily: [] });
      expect(await store.lastRun()).toBeUndefined();
      expect(await store.daysFrom('2026-12-01')).toEqual([]);
    });

    it('brings the previous real run back', async () => {
      const { store, build } = setup();
      const real = crawler();
      await store.mergeRuns([{ fn: 'crawler', requestId: 'run-1', at: real.at, crawler: real }]);
      await store.mergeRuns([{ ...smoke, at, report: report({ at, status: 'error' }) }]);
      expect((await build()).doc.lastRun?.runId).toBe('smoke');

      await store.mergeRuns([{ ...smoke, at: line.at, crawler: line }]);
      const { doc } = await build();
      expect(doc.lastRun).toMatchObject({ runId: 'run-1', status: 'success' });
      expect(doc.daily[0]?.crawler).toMatchObject({ invocations: 1, failed: 0 });
      expect((await store.lastRun())?.runId).toBe('run-1');
    });

    it('brings the previous real run back even when its RUN row has expired', async () => {
      const { store, build } = setup();
      const real = { ...(buildLastRun(runs) as LastRun), runId: 'old', finishedAt: '2026-11-01T07:02:05.000Z' };
      await store.putLastRun(real);
      await store.mergeRuns([{ ...smoke, at, report: report({ at, status: 'error' }) }]);
      expect((await build()).doc.lastRun?.runId).toBe('smoke');

      await store.mergeRuns([{ ...smoke, at: line.at, crawler: line }]);
      expect((await build()).doc.lastRun?.runId).toBe('old');
      expect(await store.lastRun()).toEqual(real);
    });
  });

  it('replaces a stored failed attempt with an earlier successful one of the same run', async () => {
    const store = dynamoDashboardStore({ client: fakeDynamo({ lag: true }).client, tableName: 't', now: () => NOW });
    const s3 = fakeObjects();
    const base = { fn: 'crawler', requestId: 'run-1' } as const;
    const failed = crawler({ ok: false, fetched: 10, at: '2026-12-03T07:04:05.000Z' });
    await store.mergeRuns([{ ...base, at: failed.at, crawler: failed }]);
    await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect((await store.lastRun())?.status).toBe('failed');

    const real = crawler();
    await store.mergeRuns([{ ...base, at: real.at, crawler: real }]);
    const { doc } = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(doc.lastRun).toMatchObject({ status: 'success', finishedAt: real.at, counts: { fetched: 4200 } });
    expect(await store.lastRun()).toMatchObject({ status: 'success', finishedAt: real.at });
  });

  it('adds a line to the totals that no earlier invocation could count', async () => {
    const table = fakeDynamo({ lag: true });
    const store = dynamoDashboardStore({ client: table.client, tableName: 't', now: () => NOW });
    const s3 = fakeObjects();
    const real = crawler();
    const error = () => cancelled('None', 'ValidationError');
    table.failNext('transact', error(), error());
    await expect(store.mergeRuns([{ fn: 'crawler', requestId: 'run-1', at: real.at, crawler: real }])).rejects.toThrow(
      'not counted',
    );

    // the local command does not write, and a failing count does not hold up the page
    expect((await rebuild({ store, now: () => NOW })).recounted).toBe(0);
    const failing = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(failing).toMatchObject({ recounted: 0, doc: { totals: { fetched: 0 }, lastRun: { runId: 'run-1' } } });
    expect(failing.countFailures).toHaveLength(1);

    const counted = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(counted).toMatchObject({ recounted: 1, countFailures: [], doc: { totals: { fetched: 4200 } } });
    const again = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(again).toMatchObject({ recounted: 0, doc: { totals: { fetched: 4200 } } });
  });

  it("takes over a failed run's numbers when its line arrives after its report", async () => {
    const store = dynamoDashboardStore({ client: fakeDynamo({ lag: true }).client, tableName: 't', now: () => NOW });
    const at = '2026-12-03T07:02:05.100Z';
    const base = { fn: 'crawler', requestId: 'run-1' } as const;
    const s3 = fakeObjects();

    await store.mergeRuns([{ ...base, at, report: report({ at, status: 'error' }) }]);
    const first = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(first.doc.lastRun).toMatchObject({ status: 'failed', counts: { fetched: 0 } });

    const line = crawler({ ok: false }); // logged 100 ms before the report
    await store.mergeRuns([{ ...base, at: line.at, crawler: line }]);
    const second = await rebuild({ store, objects: s3.objects, now: () => NOW });
    expect(second.lastRunWritten).toBe(true);
    expect((await store.lastRun())?.counts.fetched).toBe(4200);
    expect(second.doc.lastRun).toMatchObject({ status: 'failed', counts: { fetched: 4200 } });
    expect(second.doc.totals.fetched).toBe(0); // a failed run counts in no total
  });

  it('fixes a stored DAY row that a lagging replica shows as already correct', async () => {
    const store = memoryDashboardStore({ runs });
    await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    const correct = store.dayRows.get('2026-12-03') as DayRow;
    // a concurrent rebuild wrote an older row over it; the eventually consistent read still shows the correct one
    store.dayRows.set(correct.date, { ...correct, counts: { ...correct.counts, fetched: 1 } });
    store.days = async () => [...store.dayRows.values()].map((d) => (d.date === correct.date ? correct : d));

    const putDay = vi.spyOn(store, 'putDay');
    const result = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(putDay).toHaveBeenCalledWith(correct);
    expect(result.daysWritten).toEqual(['2026-12-03']);
    expect(store.dayRows.get(correct.date)).toEqual(correct);
  });

  it('writes a deleted DAY row again though a lagging replica still shows it', async () => {
    const store = memoryDashboardStore({ runs });
    await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    const replica = [...store.dayRows.values()];
    store.dayRows.delete('2026-12-03'); // by a concurrent rebuild that had not seen the run yet
    store.days = async () => replica;

    const result = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(result.daysWritten).toEqual(['2026-12-03']);
    expect([...store.dayRows.keys()].sort()).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('does not retry other upload errors', async () => {
    const objects: DashboardObjects = {
      etag: async () => undefined,
      put: vi.fn(async () => Promise.reject(new Error('denied'))),
    };
    await expect(rebuild({ store: memoryDashboardStore({ runs }), objects, now: () => NOW })).rejects.toThrow('denied');
    expect(objects.put).toHaveBeenCalledTimes(1);
  });

  it('writes nothing without an upload target (the local command)', async () => {
    const store = memoryDashboardStore({ runs, jobs: [jobRow()] });
    const putDay = vi.spyOn(store, 'putDay');
    const result = await rebuild({ store, now: () => NOW });
    expect(putDay).not.toHaveBeenCalled();
    expect(store.state.lastRun).toBeUndefined();
    expect(store.state.total.lambdas).toBeUndefined();
    expect(result).toMatchObject({ daysWritten: [], lastRunWritten: false, lambdasWritten: false });
    expect(result.doc.lastRun?.runId).toBe('run-1');
    expect(result.doc.daily.map((d) => d.date)).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('builds a valid empty document from an empty table', async () => {
    const s3 = fakeObjects();
    const result = await rebuild({ store: memoryDashboardStore(), objects: s3.objects, now: () => NOW });
    expect(result.daysWritten).toEqual([]);
    expect(DashboardV1Schema.parse(JSON.parse(s3.body() ?? '')).daily).toEqual([]);
  });
});
