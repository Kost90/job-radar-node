import {
  type AttributeValue,
  type DynamoDBClient,
  TransactionConflictException,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import { describe, expect, it } from 'vitest';
import { buildDay, buildLambdas, buildLastRun } from '../src/dashboard/build.ts';
import { toJobItem } from '../src/dashboard/jobs.ts';
import { decodeAwsLogs, patchesFromEnvelope } from '../src/dashboard/logs.ts';
import {
  type DayRow,
  fromDayItem,
  fromLastRunItem,
  fromRunItem,
  fromTotalItem,
  type LastRun,
  type RunPatch,
  toDayItem,
} from '../src/dashboard/rows.ts';
import { dynamoDashboardStore } from '../src/dashboard/store.ts';
import { cancelled, fakeDynamo } from './dashboard-dynamo-fake.ts';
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
    expect(await a.mergeRuns(first)).toEqual({ applied: 2, stale: 0, counted: 0 });
    expect(await a.mergeRuns(second)).toEqual({ applied: 2, stale: 0, counted: 1 });

    // the first attempt's delivery arrives late (a retried dashboard invocation): it must not win
    const late = fakeDynamo();
    const b = dynamoDashboardStore({ client: late.client, tableName: 't', now: () => NOW });
    await b.mergeRuns(second);
    expect(await b.mergeRuns(first)).toEqual({ applied: 0, stale: 2, counted: 0 });
    // the failed attempt adds nothing, the retry adds once, whichever arrives first
    expect((await a.total()).counts).toMatchObject({ fetched: 4200, matched: 12, enqueued: 12, failedBoards: 2 });
    expect(await b.total()).toEqual(await a.total());

    const [run] = await a.runs();
    expect(await b.runs()).toEqual([run]);
    expect(run?.crawler).toMatchObject({ ok: true, enqueued: 12 });
    expect(run?.report).toEqual({ at: '2026-12-03T07:03:05.001Z', status: 'success', durationMs: 50000 });
  });

  it.each<[string, Record<string, unknown>]>([
    ['finishes again with other numbers', { fetched: 4300 }],
    ['fails', { msg: 'run failed', fetched: 10 }],
  ])('keeps a successful crawl when a second attempt %s, in either order', async (_, second) => {
    // Lambda can deliver an async event twice even when the first attempt succeeded
    const [a] = patchesOf(CRAWLER_GROUP, [crawlerLine()]);
    const [b] = patchesOf(CRAWLER_GROUP, [crawlerLine(second)]).map((p) => later(p, 60_000));
    if (!a || !b) throw new Error('no patch');
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      const store = dynamoDashboardStore({ client: fakeDynamo().client, tableName: 't', now: () => NOW });
      let counted = 0;
      for (const p of order) counted += (await store.mergeRuns([p])).counted;
      expect(counted).toBe(1);
      // TOTAL and the row hold the same attempt: the first successful one to arrive
      const [run] = await store.runs();
      expect(run?.crawler?.ok).toBe(true);
      expect((await store.total()).counts).toEqual(buildDay('2026-12-03', run ? [run] : [])?.counts);
      expect((await store.total()).counts.fetched).toBe(order[0] === b && second.fetched === 4300 ? 4300 : 4200);
    }
  });

  it('keeps a failed batch that was counted, so DAY and TOTAL agree', async () => {
    const store = dynamoDashboardStore({ client: fakeDynamo().client, tableName: 't', now: () => NOW });
    const failed = patchesOf(PROCESSOR_GROUP, [processorLine({ message: 'batch failed', inputTokens: 100 })]);
    expect(await store.mergeRuns(failed)).toEqual({ applied: 1, stale: 0, counted: 1 });
    for (const fields of [{}, { message: 'batch failed' }]) {
      const next = patchesOf(PROCESSOR_GROUP, [processorLine(fields)]).map((p) => later(p, 60_000));
      expect(await store.mergeRuns(next)).toEqual({ applied: 0, stale: 1, counted: 0 });
    }
    expect(await store.mergeRuns(failed)).toEqual({ applied: 1, stale: 0, counted: 0 }); // its own repeat

    const day = buildDay('2026-12-03', await store.runs());
    const total = await store.total();
    expect(total.usage.inputTokens).toBe(100);
    expect(day).toMatchObject({ counts: total.counts, usage: total.usage });
  });

  it('applies a repeat of the same line again, so a retried delivery still counts it', async () => {
    const { client } = fakeDynamo();
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    const line = patchesOf(CRAWLER_GROUP, [crawlerLine()]);
    await store.mergeRuns(line);
    expect(await store.mergeRuns(line)).toEqual({ applied: 1, stale: 0, counted: 0 });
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
      // the lines that count are marked by the merge
      const countedAt = run.crawler || run.processor ? { countedAt: NOW.toISOString() } : {};
      expect(fromRunItem(await itemOf(patches))).toEqual({ ...run, ...countedAt });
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
  const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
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
    const day = buildDay('2026-12-03', [crawlerRun()]) as DayRow;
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
    const day = buildDay('2026-12-03', [crawlerRun(), processorRun()]);
    if (!day) throw new Error('no day');
    await store.putDay(day);
    expect(await store.days()).toEqual([day]);
    expect(JSON.stringify(toDayItem(day)).length).toBeLessThan(2048);
  });

  it('gives DAY rows an expiry 21 days after their date and drops expired ones', async () => {
    const { client, seed } = fakeDynamo();
    const day = buildDay('2026-12-03', [crawlerRun()]) as DayRow;
    expect(toDayItem(day).expires_at).toEqual({ N: String(Date.parse('2026-12-24T00:00:00Z') / 1000) });
    for (const date of ['2026-11-12', '2026-11-13', '2026-12-03']) seed(toDayItem({ ...day, date }));
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    expect((await store.days()).map((d) => d.date)).toEqual(['2026-11-13', '2026-12-03']);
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

const ZERO_TOTAL = {
  counts: { fetched: 0, matched: 0, enqueued: 0, written: 0, aiScored: 0, failedBoards: 0 },
  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
};

describe('TOTAL', () => {
  const setup = (opts?: Parameters<typeof fakeDynamo>[0]) => {
    const table = fakeDynamo(opts);
    return { ...table, store: dynamoDashboardStore({ client: table.client, tableName: 't', now: () => NOW }) };
  };
  const crawl = () => patchesOf(CRAWLER_GROUP, [crawlerLine()]);
  const conflict = () => new TransactionConflictException({ message: 'conflict', $metadata: {} });

  it('is zero before the first count', async () => {
    expect(await setup().store.total()).toEqual(ZERO_TOTAL);
  });

  it('adds each line once, however often it is delivered', async () => {
    const { store, items } = setup({ lag: true });
    const lines = [
      ...crawl(),
      ...patchesOf(PROCESSOR_GROUP, [processorLine()]),
      ...patchesOf(PROCESSOR_GROUP, [processorLine({ function_request_id: 'p-2', written: 1, aiScored: 0 })]),
    ];
    expect(await store.mergeRuns(lines)).toEqual({ applied: 3, stale: 0, counted: 3 });
    expect(await store.mergeRuns(lines)).toEqual({ applied: 3, stale: 0, counted: 0 });
    expect(await store.total()).toEqual({
      counts: { fetched: 4200, matched: 12, enqueued: 12, written: 6, aiScored: 5, failedBoards: 2 },
      usage: { inputTokens: 24000, outputTokens: 1800, costUsd: 0.0033 },
    });
    expect(items.get(`RUN|crawler#${CRAWLER_REQ}`)?.counted_at).toEqual({ S: NOW.toISOString() });
  });

  it.each<[string, RunPatch[], object]>([
    [
      'a failed batch adds its tokens and cost, not its jobs',
      patchesOf(PROCESSOR_GROUP, [processorLine({ message: 'batch failed', written: 0 })]),
      { ...ZERO_TOTAL, usage: { inputTokens: 12000, outputTokens: 900, costUsd: 0.00165 } },
    ],
    ['a failed crawl adds nothing', patchesOf(CRAWLER_GROUP, [crawlerLine({ msg: 'run failed' })]), ZERO_TOTAL],
    ['a dry run adds nothing', patchesOf(CRAWLER_GROUP, [crawlerLine({ dryRun: true })]), ZERO_TOTAL],
    ['an empty batch adds nothing', patchesOf(PROCESSOR_GROUP, [processorLine({ received: 0 })]), ZERO_TOTAL],
    ['a report adds nothing', patchesOf(CRAWLER_GROUP, [reportLine(CRAWLER_REQ)]), ZERO_TOTAL],
  ])('%s', async (_, patches, expected) => {
    const { store } = setup();
    await store.mergeRuns(patches);
    expect(await store.total()).toEqual(expected);
  });

  it('gives the same counts and usage as the DAY row of the same lines', async () => {
    const { store } = setup();
    await store.mergeRuns([
      ...crawl(),
      ...patchesOf(CRAWLER_GROUP, [crawlerLine({ msg: 'run failed', requestId: 'r-2', runId: 'r-2' })]),
      ...patchesOf(CRAWLER_GROUP, [crawlerLine({ dryRun: true, requestId: 'r-3', runId: 'r-3' })]),
      ...patchesOf(PROCESSOR_GROUP, [processorLine()]),
      ...patchesOf(PROCESSOR_GROUP, [processorLine({ message: 'batch failed', function_request_id: 'p-2' })]),
      ...patchesOf(PROCESSOR_GROUP, [processorLine({ received: 0, function_request_id: 'p-3' })]),
    ]);
    const day = buildDay('2026-12-03', await store.runs());
    expect(await store.total()).toEqual({ counts: day?.counts, usage: day?.usage });
  });

  it('retries a conflict with another invocation, on the merge and on the count', async () => {
    const { store, calls, failNext } = setup();
    failNext('update', conflict());
    failNext('transact', cancelled('None', 'TransactionConflict'));
    expect(await store.mergeRuns(crawl())).toEqual({ applied: 1, stale: 0, counted: 1 });
    expect(calls.filter((c) => c === 'update' || c === 'transact')).toEqual([
      'update',
      'update',
      'transact',
      'transact',
    ]);
    expect((await store.total()).counts.fetched).toBe(4200);
  });

  it.each([
    ['a lasting conflict', () => cancelled('None', 'TransactionConflict'), 3],
    ['any other cancellation', () => cancelled('None', 'ValidationError'), 1],
  ])('throws on %s instead of taking the line for counted; merging again counts it', async (_, error, attempts) => {
    const { store, calls, failNext } = setup();
    failNext('transact', ...Array.from({ length: attempts }, error));
    await expect(store.mergeRuns(crawl())).rejects.toThrow(/^TOTAL: 1 lines not counted \(Transaction cancelled/);
    expect(calls.filter((c) => c === 'transact')).toHaveLength(attempts);
    expect((await store.total()).counts.fetched).toBe(0);

    expect(await store.mergeRuns(crawl())).toEqual({ applied: 1, stale: 0, counted: 1 });
    expect((await store.total()).counts.fetched).toBe(4200);
  });

  it('counts missed RUN rows later, once, and reports what still fails', async () => {
    const { store, failNext } = setup();
    failNext('transact', cancelled('None', 'ValidationError'), cancelled('None', 'ValidationError'));
    await expect(store.mergeRuns(crawl())).rejects.toThrow('TOTAL: 1 lines not counted');
    const missed = await store.runs();
    expect(missed[0]?.countedAt).toBeUndefined();

    expect(await store.countRuns(missed)).toMatchObject({ counted: 0, failures: [{ name: expect.any(String) }] });
    expect(await store.countRuns(missed)).toEqual({ counted: 1, failures: [] });
    expect(await store.countRuns(missed)).toEqual({ counted: 0, failures: [] });
    expect((await store.total()).counts.fetched).toBe(4200);
    expect((await store.runs())[0]?.countedAt).toBe(NOW.toISOString());
  });

  it('counts the lines that merged even when another merge fails', async () => {
    const { store, failNext } = setup();
    failNext('update', new Error('throttled'));
    const patches = [...patchesOf(CRAWLER_GROUP, [reportLine(CRAWLER_REQ)]), ...crawl()];
    await expect(store.mergeRuns(patches)).rejects.toThrow('RUN rows: 1 of 2 updates failed (throttled)');
    expect((await store.total()).counts.fetched).toBe(4200);
  });

  it('stores the lambdas next to the counters, before or after the first count', async () => {
    const { store, calls, failNext } = setup();
    const lambdas = buildLambdas([crawlerRun()], NOW);
    await store.setLambdas(lambdas);
    expect(await store.total()).toEqual({ ...ZERO_TOTAL, lambdas });
    await store.mergeRuns(crawl());
    const next = buildLambdas([crawlerRun(), processorRun()], NOW);
    failNext('update', conflict());
    await store.setLambdas(next);
    expect(await store.total()).toMatchObject({ counts: { fetched: 4200 }, lambdas: next });
    expect(calls).not.toContain('put');
  });

  it('rejects broken counters, but takes broken lambdas for none: those are recomputed', () => {
    expect(() => fromTotalItem({ fetched: { N: '-1' } })).toThrow('TOTAL row is invalid (fetched: too_small)');
    expect(fromTotalItem({ fetched: { N: '1' }, lambdas: { S: '{' } })).not.toHaveProperty('lambdas');
    expect(fromTotalItem({ fetched: { N: '1' }, lambdas: { S: '{"crawler":{}}' } })).not.toHaveProperty('lambdas');
  });
});

describe('LAST_RUN', () => {
  const run = buildLastRun([crawlerRun(), processorRun()]) as LastRun;

  it('never replaces a newer run with an older one, and takes the same run again', async () => {
    const { client } = fakeDynamo({ lag: true });
    const store = dynamoDashboardStore({ client, tableName: 't', now: () => NOW });
    expect(await store.lastRun()).toBeUndefined();
    expect(await store.putLastRun(run)).toBe(true);
    expect(await store.putLastRun({ ...run, runId: 'older', finishedAt: '2026-12-02T07:00:00.000Z' })).toBe(false);
    expect(await store.lastRun()).toEqual(run);

    const withBatch = { ...run, counts: { ...run.counts, written: 9 } };
    expect(await store.putLastRun(withBatch)).toBe(true);
    expect(await store.lastRun()).toEqual(withBatch);
  });

  it('replaces the run it read, but not one stored since', async () => {
    const store = dynamoDashboardStore({ client: fakeDynamo().client, tableName: 't', now: () => NOW });
    const older = { ...run, runId: 'older', finishedAt: '2026-12-02T07:00:00.000Z' };
    const newer = { ...run, runId: 'newer', finishedAt: '2026-12-03T07:30:00.000Z' };
    await store.putLastRun(run);
    expect(await store.putLastRun(older, run)).toBe(true);
    expect(await store.lastRun()).toEqual(older);

    await store.putLastRun(newer);
    expect(await store.putLastRun(older, run)).toBe(false);
    expect(await store.lastRun()).toEqual(newer);
  });

  it('rejects a broken row', () => {
    expect(() => fromLastRunItem({ id: { S: 'latest' }, data: { S: '{}' } })).toThrow(
      /^LAST_RUN row latest is invalid/,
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
