import { describe, expect, it, vi } from 'vitest';
import { DashboardV1Schema } from '../src/contracts.ts';
import { buildDay } from '../src/dashboard/build.ts';
import { ConflictError, type DashboardObjects } from '../src/dashboard/objects.ts';
import { rebuild } from '../src/dashboard/rebuild.ts';
import type { DayRow } from '../src/dashboard/rows.ts';
import { memoryDashboardStore } from '../src/dashboard/store.ts';
import { crawler, crawlerRun, jobRow, processorRun } from './dashboard-helpers.ts';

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

describe('rebuild', () => {
  it('writes the DAY rows of today and yesterday, then uploads a valid document', async () => {
    const store = memoryDashboardStore({ runs, jobs: [jobRow()] });
    const s3 = fakeObjects();
    const result = await rebuild({ store, objects: s3.objects, now: () => NOW });

    expect(result).toMatchObject({ attempts: 1, daysWritten: ['2026-12-02', '2026-12-03'], runs: 3, jobs: 1, days: 2 });
    expect([...store.dayRows.keys()].sort()).toEqual(['2026-12-02', '2026-12-03']);
    expect(s3.puts).toEqual([{ etag: undefined }]); // first upload: If-None-Match
    const uploaded = DashboardV1Schema.parse(JSON.parse(s3.body() ?? ''));
    expect(uploaded).toEqual(result.doc);
    expect(uploaded.lastRun?.runId).toBe('run-1');
    expect(uploaded.totals.fetched).toBe(8400);
  });

  it('sends the ETag it read on later uploads', async () => {
    const s3 = fakeObjects('{"old":true}');
    await rebuild({ store: memoryDashboardStore({ runs }), objects: s3.objects, now: () => NOW });
    expect(s3.puts).toEqual([{ etag: '"v1"' }]);
  });

  it('leaves older DAY rows as they are and still counts them', async () => {
    const old = buildDay('2026-12-03', [crawlerRun()], []) as DayRow;
    const frozen: DayRow = { ...old, date: '2026-11-20', counts: { ...old.counts, fetched: 1 } };
    const store = memoryDashboardStore({ runs, days: [frozen] });
    const { doc } = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(store.dayRows.get('2026-11-20')).toBe(frozen);
    expect(doc.daily.map((d) => d.date)).toEqual(['2026-11-20', '2026-12-02', '2026-12-03']);
    expect(doc.totals.fetched).toBe(8401);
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

  it('writes a DAY row only when it changed', async () => {
    const store = memoryDashboardStore({ runs, jobs: [jobRow()] });
    await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    const putDay = vi.spyOn(store, 'putDay');
    const result = await rebuild({ store, objects: fakeObjects().objects, now: () => NOW });
    expect(putDay).not.toHaveBeenCalled();
    expect(result.daysWritten).toEqual([]);
    expect(result.doc.daily).toHaveLength(2); // still in the document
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
    expect(result.daysWritten).toEqual([]);
    expect(result.doc.daily.map((d) => d.date)).toEqual(['2026-12-02', '2026-12-03']);
  });

  it('builds a valid empty document from an empty table', async () => {
    const s3 = fakeObjects();
    const result = await rebuild({ store: memoryDashboardStore(), objects: s3.objects, now: () => NOW });
    expect(result.daysWritten).toEqual([]);
    expect(DashboardV1Schema.parse(JSON.parse(s3.body() ?? '')).daily).toEqual([]);
  });
});
