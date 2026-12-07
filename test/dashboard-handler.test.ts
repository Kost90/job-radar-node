import { DynamoDBClient, PutItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Context } from 'aws-lambda';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type DashboardV1, DashboardV1Schema } from '../src/contracts.ts';
import { fromDayItem } from '../src/dashboard/rows.ts';
import { fakeDynamo } from './dashboard-dynamo-fake.ts';
import {
  awslogsEvent,
  CRAWLER_GROUP,
  CRAWLER_REQ,
  crawlerLine,
  PROCESSOR_GROUP,
  processorLine,
  reportLine,
  T0,
} from './dashboard-helpers.ts';

// the handler creates its clients at import (init phase), so both are stubbed on the prototype. DynamoDB is a fake
// whose eventually consistent reads lag behind every write: a rebuild that relied on them would miss the delivery.
let table = fakeDynamo({ lag: true });
const dynamo = vi
  .spyOn(DynamoDBClient.prototype, 'send')
  .mockImplementation(async (command: unknown, options?: unknown) =>
    table.client.send(command as never, options as never),
  );
const uploads: PutObjectCommand[] = [];
const s3 = vi.spyOn(S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
  if (command instanceof HeadObjectCommand) {
    throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
  }
  if (command instanceof PutObjectCommand) uploads.push(command);
  return {};
});

const context = { functionName: 'job-radar-dashboard', awsRequestId: 'd1' } as unknown as Context;
let handler: typeof import('../src/dashboard/handler.ts').handler;

beforeAll(async () => {
  // the sample log lines are from 2026-12-03: "today" for the rebuild
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-03T08:00:00Z'));
  vi.stubEnv('DASHBOARD_TABLE_NAME', 'job-radar-dashboard');
  vi.stubEnv('BUCKET_NAME', 'job-radar-web-x');
  vi.stubEnv('CRAWLER_LOG_GROUP', CRAWLER_GROUP);
  vi.stubEnv('PROCESSOR_LOG_GROUP', PROCESSOR_GROUP);
  ({ handler } = await import('../src/dashboard/handler.ts'));
});

afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  table = fakeDynamo({ lag: true });
  dynamo.mockClear();
  s3.mockClear();
  uploads.length = 0;
});

const commands = <T>(type: new (...args: never[]) => T) =>
  dynamo.mock.calls.map(([c]): unknown => c).filter((c): c is T => c instanceof type);
/** The merges into RUN rows; the rebuild also sends an UpdateItem, for TOTAL's lambdas. */
const runUpdates = () => commands(UpdateItemCommand).filter((u) => u.input.Key?.kind?.S === 'RUN');
const lastDoc = (): DashboardV1 => DashboardV1Schema.parse(JSON.parse(String(uploads.at(-1)?.input.Body)));

const crawl = () => awslogsEvent(CRAWLER_GROUP, [crawlerLine(), reportLine(CRAWLER_REQ), 'START RequestId: x']);

it('rebuilds on {} (manual runs and the deploy smoke test) and uploads a valid document', async () => {
  await handler({}, context);
  expect(runUpdates()).toHaveLength(0);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]?.input).toMatchObject({ Bucket: 'job-radar-web-x', Key: 'data/dashboard.json', IfNoneMatch: '*' });
  expect(lastDoc().daily).toEqual([]);
});

it('puts the lines it just merged into the document, though the replica has not caught up', async () => {
  await handler(crawl(), context);
  expect(runUpdates().map((u) => u.input.Key?.id?.S)).toEqual([`crawler#${CRAWLER_REQ}`, `crawler#${CRAWLER_REQ}`]);
  const doc = lastDoc();
  expect(doc.lastRun).toMatchObject({ runId: CRAWLER_REQ, status: 'success', counts: { fetched: 4200 } });
  expect(doc.lambdas.crawler).toMatchObject({ invocations: 1, durationSec: { last: 48.312 } });
  expect(doc.totals).toMatchObject({ fetched: 4200, matched: 12, enqueued: 12, failedBoards: 2 });
  expect(
    commands(PutItemCommand)
      .map((p) => p.input.Item?.id?.S)
      .sort(),
  ).toEqual(['2026-12-03', 'latest']);
});

it('rewrites no row that did not change', async () => {
  await handler(crawl(), context);
  table.sync();
  dynamo.mockClear();
  await handler({}, context);
  expect(commands(PutItemCommand)).toHaveLength(0);
  expect(commands(UpdateItemCommand)).toHaveLength(0);
  expect(uploads).toHaveLength(2);
});

it.each([
  [
    'only lines the dashboard does not read',
    awslogsEvent(CRAWLER_GROUP, ['START RequestId: x', '{"msg":"company failed"}']),
  ],
  ['an unknown log group', awslogsEvent('/aws/lambda/other', [crawlerLine()])],
  ['a control message', awslogsEvent(CRAWLER_GROUP, [crawlerLine()], 'CONTROL_MESSAGE')],
])('does not rebuild for a delivery with %s', async (_, event) => {
  await handler(event, context);
  expect(commands(QueryCommand)).toHaveLength(0);
  expect(commands(PutItemCommand)).toHaveLength(0);
  expect(uploads).toHaveLength(0);
});

it("repairs the day on Lambda's retry, though the RUN row has newer lines by then", async () => {
  // the crawler's async retry reuses the request id, so both attempts share a RUN row
  const firstAttempt = awslogsEvent(CRAWLER_GROUP, [crawlerLine({ msg: 'run failed' })], 'DATA_MESSAGE', T0 - 60_000);
  const retry = awslogsEvent(CRAWLER_GROUP, [crawlerLine()]);
  const storedDay = () => fromDayItem(table.items.get('DAY|2026-12-03') ?? {});

  // the first attempt's delivery is slow: the retry's is handled completely before it writes its DAY row
  let overtaken = false;
  dynamo.mockImplementation(async (command: unknown, options?: unknown) => {
    if (!overtaken && command instanceof PutItemCommand && command.input.Item?.kind?.S === 'DAY') {
      overtaken = true;
      await handler(retry, context);
      s3.mockImplementationOnce(async () => Promise.reject(new Error('S3 is down'))); // the slow one's upload
    }
    return table.client.send(command as never, options as never);
  });
  await expect(handler(firstAttempt, context)).rejects.toThrow('S3 is down');
  expect(overtaken).toBe(true);
  expect(storedDay().counts.fetched).toBe(0); // older numbers over the newer ones

  await handler(firstAttempt, context); // Lambda's retry: every line is stale now
  expect(storedDay()).toMatchObject({ counts: { fetched: 4200 }, crawler: { invocations: 1, failed: 0 } });
  expect(lastDoc()).toMatchObject({ lastRun: { status: 'success' }, totals: { fetched: 4200 } });
});

it('rebuilds again for a repeated delivery: its first rebuild may have failed', async () => {
  await handler(crawl(), context);
  await handler(crawl(), context);
  expect(uploads).toHaveLength(2);
  expect(lastDoc().totals.fetched).toBe(4200); // counted once
});

it('adds the batch of a later delivery to the totals and the last run', async () => {
  await handler(crawl(), context);
  await handler(awslogsEvent(PROCESSOR_GROUP, [processorLine()], 'DATA_MESSAGE', T0 + 65_000), context);
  const doc = lastDoc();
  expect(doc.totals).toEqual({ fetched: 4200, matched: 12, enqueued: 12, written: 5, aiScored: 5, failedBoards: 2 });
  expect(doc.lastRun?.counts).toEqual(doc.totals);
  expect(doc.ai.total).toEqual({ inputTokens: 12000, outputTokens: 900, costUsd: 0.00165 });
});

it.each([
  ['not an object', 'hello'],
  ['broken awslogs data', { awslogs: { data: 'xx' } }],
])('fails loudly on an event that is %s', async (_, event) => {
  await expect(handler(event, context)).rejects.toThrow();
  expect(uploads).toHaveLength(0);
});

it('fails when the RUN rows cannot be written, without uploading', async () => {
  dynamo.mockImplementationOnce(async () => Promise.reject(new Error('throttled')));
  await expect(handler(awslogsEvent(CRAWLER_GROUP, [crawlerLine()]), context)).rejects.toThrow('throttled');
  expect(uploads).toHaveLength(0);
});

// last in the file: it re-imports the module
it('fails the cold start when an env variable is missing', async () => {
  vi.resetModules();
  vi.stubEnv('BUCKET_NAME', '');
  await expect(import('../src/dashboard/handler.ts')).rejects.toThrow(/BUCKET_NAME/);
});
