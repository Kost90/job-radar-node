import { type AttributeValue, type DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { describe, expect, it } from 'vitest';
import { buildDay } from '../src/dashboard/build.ts';
import { toJobItem } from '../src/dashboard/jobs.ts';
import { decodeAwsLogs, patchesFromEnvelope } from '../src/dashboard/logs.ts';
import { type DayRow, fromDayItem, fromRunItem, type RunPatch, toDayItem } from '../src/dashboard/rows.ts';
import { dynamoDashboardStore } from '../src/dashboard/store.ts';
import { fakeDynamo } from './dashboard-dynamo-fake.ts';
import {
  awslogsEvent,
  CRAWLER_GROUP,
  CRAWLER_REQ,
  crawlerLine,
  crawlerRun,
  GROUPS,
  PROCESSOR_GROUP,
  processorLine,
  processorRun,
  reportLine,
} from './dashboard-helpers.ts';
import { makeJob } from './helpers.ts';

type Item = Record<string, AttributeValue>;

const NOW = new Date('2026-12-03T08:00:00Z');
const patchesOf = (group: string, lines: string[]): RunPatch[] =>
  patchesFromEnvelope(decodeAwsLogs(awslogsEvent(group, lines).awslogs.data), GROUPS).patches;

/** The same patch, `ms` later: what a retried invocation logs. */
const later = (p: RunPatch, ms: number): RunPatch => {
  const at = new Date(Date.parse(p.at) + ms).toISOString();
  if ('crawler' in p) return { ...p, at, crawler: { ...p.crawler, at } };
  if ('processor' in p) return { ...p, at, processor: { ...p.processor, at } };
  return { ...p, at, report: { ...p.report, at } };
};

describe('RUN rows', () => {
  it('merges a line and its report in either order, and a repeated delivery changes nothing', async () => {
    const report = patchesOf(CRAWLER_GROUP, [reportLine(CRAWLER_REQ, { initDurationMs: 120 })]);
    const line = patchesOf(CRAWLER_GROUP, [crawlerLine()]);

    const a = fakeDynamo();
    const sa = dynamoDashboardStore({ client: a.client, tableName: 't', now: () => NOW });
    await sa.mergeRuns(report);
    await sa.mergeRuns(line);

    const b = fakeDynamo();
    const sb = dynamoDashboardStore({ client: b.client, tableName: 't', now: () => NOW });
    await sb.mergeRuns(line);
    await sb.mergeRuns(report);
    await sb.mergeRuns([...line, ...report]); // delivered again

    const [runA] = await sa.runs();
    expect(await sb.runs()).toEqual([runA]);
    expect(runA).toMatchObject({
      fn: 'crawler',
      requestId: CRAWLER_REQ,
      date: '2026-12-03',
      crawler: { ok: true, runId: CRAWLER_REQ, fetched: 4200, failedBoards: 2 },
      report: { status: 'success', durationMs: 48312.45, initDurationMs: 120 },
    });
  });

  it('keeps the newest attempt when the crawler is retried under the same request id', async () => {
    // attempt 1 fails on a cold start; Lambda's async retry reuses the request id and succeeds warm
    const first = patchesOf(CRAWLER_GROUP, [
      crawlerLine({ msg: 'run failed', enqueued: 3 }),
      reportLine(CRAWLER_REQ, { initDurationMs: 120 }, 'error'),
    ]);
    const second = patchesOf(CRAWLER_GROUP, [crawlerLine(), reportLine(CRAWLER_REQ, { durationMs: 50000 })]).map((p) =>
      later(p, 60_000),
    );

    const inOrder = fakeDynamo();
    const a = dynamoDashboardStore({ client: inOrder.client, tableName: 't', now: () => NOW });
    expect(await a.mergeRuns(first)).toEqual({ applied: 2, stale: 0 });
    expect(await a.mergeRuns(second)).toEqual({ applied: 2, stale: 0 });

    // the first attempt's delivery arrives late (a retried dashboard invocation): it must not win
    const late = fakeDynamo();
    const b = dynamoDashboardStore({ client: late.client, tableName: 't', now: () => NOW });
    await b.mergeRuns(second);
    expect(await b.mergeRuns(first)).toEqual({ applied: 0, stale: 2 });

    const [run] = await a.runs();
    expect(await b.runs()).toEqual([run]);
    expect(run?.crawler).toMatchObject({ ok: true, enqueued: 12 });
    expect(run?.report).toEqual({ at: '2026-12-03T07:03:05.001Z', status: 'success', durationMs: 50000 });
  });

  it('applies a repeat of the same line again, so a retried delivery still rebuilds', async () => {
    const { client } = fakeDynamo();
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    const line = patchesOf(CRAWLER_GROUP, [crawlerLine()]);
    await store.mergeRuns(line);
    expect(await store.mergeRuns(line)).toEqual({ applied: 1, stale: 0 });
  });

  it('keeps the date and expiry of the first write', async () => {
    const { client, items } = fakeDynamo();
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    const [line] = patchesOf(PROCESSOR_GROUP, [processorLine()]);
    if (!line) throw new Error('no patch');
    await store.mergeRuns([line]);
    await store.mergeRuns([{ ...line, at: '2026-12-04T00:00:01.000Z' } as RunPatch]);
    const item = [...items.values()][0];
    expect(item?.date?.S).toBe('2026-12-03');
    expect(Number(item?.expires_at?.N)).toBe(Math.floor(Date.parse(line.at) / 1000) + 21 * 24 * 3600);
  });

  it('round-trips the rows the builder reads', async () => {
    for (const run of [
      crawlerRun(),
      processorRun(),
      crawlerRun({ report: undefined }),
      crawlerRun({ crawler: undefined }),
    ]) {
      const patches: RunPatch[] = [];
      const base = { fn: run.fn, requestId: run.requestId, at: `${run.date}T07:00:00.000Z` };
      if (run.crawler) patches.push({ ...base, crawler: run.crawler });
      if (run.processor) patches.push({ ...base, processor: run.processor });
      if (run.report) patches.push({ ...base, report: run.report });
      expect(fromRunItem(await itemOf(patches))).toEqual(run);
    }
  });

  it('rejects a row that is missing part of its line', async () => {
    const item = await itemOf(patchesOf(CRAWLER_GROUP, [crawlerLine()]));
    delete item.fetched;
    expect(() => fromRunItem(item)).toThrow(/^RUN row crawler#.* is invalid \(fetched: invalid_type\)$/);
  });
});

/** The item the fake ends up with after merging the patches. */
async function itemOf(patches: RunPatch[]): Promise<Item> {
  const { client, items } = fakeDynamo();
  const store = dynamoDashboardStore({ client, tableName: 't' });
  await store.mergeRuns(patches);
  const item = [...items.values()][0];
  if (!item) throw new Error('nothing merged');
  return item;
}

describe('reads', () => {
  it('pages through a partition and drops rows whose TTL passed but are not deleted yet', async () => {
    const { client, items, calls } = fakeDynamo({ pageSize: 2 });
    const now = Math.floor(NOW.getTime() / 1000);
    for (const [id, expires] of [
      ['a', now + 10],
      ['b', now], // expires_at <= now: expired
      ['c', now - 100],
      ['d', now + 100],
      ['e', now + 1000],
    ] as const) {
      const job = toJobItem({ job: makeJob({ id }), score: 50, reasons: [] }, NOW);
      items.set(`JOB|${id}`, { ...job, id: { S: id }, expires_at: { N: String(expires) } });
    }
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    expect((await store.jobs()).map((j) => j.id)).toEqual(['a', 'd', 'e']);
    expect(calls.filter((c) => c === 'query')).toHaveLength(3);
  });

  it('reads RUN and JOB rows strongly consistent, DAY rows eventually consistent', async () => {
    const { client, queries } = fakeDynamo();
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    await Promise.all([store.runs(), store.jobs(), store.days()]);
    expect(queries.map((q) => [q.ExpressionAttributeValues?.[':kind']?.S, q.ConsistentRead])).toEqual([
      ['RUN', true],
      ['JOB', true],
      ['DAY', false],
    ]);
  });

  it('sees the RUN rows it just merged even when the replica lags', async () => {
    const { client } = fakeDynamo({ lag: true });
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    await store.mergeRuns(patchesOf(CRAWLER_GROUP, [crawlerLine()]));
    expect(await store.runs()).toHaveLength(1);
  });

  it('reads the newest DAY rows strongly consistent, from a date on', async () => {
    const { client, queries, seed } = fakeDynamo({ lag: true });
    const day = buildDay('2026-12-03', [crawlerRun()], []) as DayRow;
    for (const date of ['2026-12-01', '2026-12-02', '2026-12-03']) seed(toDayItem({ ...day, date }));
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    expect((await store.daysFrom('2026-12-02')).map((d) => d.date)).toEqual(['2026-12-02', '2026-12-03']);
    expect(queries.at(-1)).toMatchObject({
      KeyConditionExpression: '#kind = :kind AND #id >= :from',
      ConsistentRead: true,
    });
  });

  it('writes and reads DAY rows as one JSON attribute', async () => {
    const { client } = fakeDynamo();
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    const day = buildDay('2026-12-03', [crawlerRun(), processorRun()], []);
    if (!day) throw new Error('no day');
    await store.putDay(day);
    expect(await store.days()).toEqual([day]);
    expect(JSON.stringify(toDayItem(day)).length).toBeLessThan(2048);
  });

  it('rejects a DAY row that is not valid JSON or breaks the schema', () => {
    expect(() => fromDayItem({ kind: { S: 'DAY' }, id: { S: 'd' }, data: { S: '{' } })).toThrow(
      'DAY row d is invalid (data is not JSON)',
    );
    expect(() => fromDayItem({ kind: { S: 'DAY' }, id: { S: 'd' }, data: { S: '{}' } })).toThrow(
      /^DAY row d is invalid/,
    );
  });

  it('reports failed RUN merges with the first error', async () => {
    const client = { send: async () => Promise.reject(new Error('throttled')) } as unknown as Pick<
      DynamoDBClient,
      'send'
    >;
    const store = dynamoDashboardStore({ client, tableName: 't' });
    await expect(store.mergeRuns(patchesOf(CRAWLER_GROUP, [crawlerLine()]))).rejects.toThrow(
      'RUN rows: 1 of 1 updates failed (throttled)',
    );
  });
});

describe('the DynamoDB fake rejects what DynamoDB rejects', () => {
  const update = (input: Partial<UpdateItemCommand['input']>) =>
    fakeDynamo().client.send(
      new UpdateItemCommand({
        TableName: 't',
        Key: { kind: { S: 'RUN' }, id: { S: 'x' } },
        UpdateExpression: 'SET #a = :a',
        ExpressionAttributeNames: { '#a': 'a' },
        ExpressionAttributeValues: { ':a': { S: '1' } },
        ...input,
      }),
      { abortSignal: AbortSignal.timeout(1000) },
    );

  it.each<[string, Partial<UpdateItemCommand['input']>, string]>([
    ['an unused name', { ExpressionAttributeNames: { '#a': 'a', '#b': 'b' } }, 'unused expression attribute name #b'],
    [
      'an unused value',
      { ExpressionAttributeValues: { ':a': { S: '1' }, ':b': { S: '2' } } },
      'unused expression attribute value :b',
    ],
    ['an undefined name', { UpdateExpression: 'SET #a = :a, #c = :a' }, 'undefined expression attribute name #c'],
    ['SET and REMOVE on one attribute', { UpdateExpression: 'SET #a = :a REMOVE #a' }, 'two document paths overlap: a'],
    ['a key attribute in SET', { ExpressionAttributeNames: { '#a': 'id' } }, 'cannot update key attribute id'],
  ])('%s', async (_, input, message) => {
    await expect(update(input)).rejects.toThrow(message);
  });

  it('accepts a valid update', async () => {
    await expect(update({})).resolves.toEqual({});
  });
});
