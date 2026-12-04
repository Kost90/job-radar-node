import { DynamoDBClient, PutItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Context } from 'aws-lambda';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { type DashboardV1, DashboardV1Schema } from '../src/contracts.ts';
import { fakeDynamo } from './dashboard-dynamo-fake.ts';
import {
  awslogsEvent,
  CRAWLER_GROUP,
  CRAWLER_REQ,
  crawlerLine,
  PROCESSOR_GROUP,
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
const lastDoc = (): DashboardV1 => DashboardV1Schema.parse(JSON.parse(String(uploads.at(-1)?.input.Body)));

const crawl = () => awslogsEvent(CRAWLER_GROUP, [crawlerLine(), reportLine(CRAWLER_REQ), 'START RequestId: x']);

it('rebuilds on {} (manual runs and the deploy smoke test) and uploads a valid document', async () => {
  await handler({}, context);
  expect(commands(UpdateItemCommand)).toHaveLength(0);
  expect(uploads).toHaveLength(1);
  expect(uploads[0]?.input).toMatchObject({ Bucket: 'job-radar-web-x', Key: 'data/dashboard.json', IfNoneMatch: '*' });
  expect(lastDoc().daily).toEqual([]);
});

it('puts the lines it just merged into the document, though the replica has not caught up', async () => {
  await handler(crawl(), context);
  expect(commands(UpdateItemCommand).map((u) => u.input.Key?.id?.S)).toEqual([
    `crawler#${CRAWLER_REQ}`,
    `crawler#${CRAWLER_REQ}`,
  ]);
  const doc = lastDoc();
  expect(doc.lastRun).toMatchObject({ runId: CRAWLER_REQ, status: 'success', counts: { fetched: 4200 } });
  expect(doc.lambdas.crawler).toMatchObject({ invocations: 1, durationSec: { last: 48.312 } });
  expect(commands(PutItemCommand).map((p) => p.input.Item?.id?.S)).toEqual(['2026-12-03']);
});

it('rewrites no DAY row that did not change', async () => {
  await handler(crawl(), context);
  table.sync();
  dynamo.mockClear();
  await handler({}, context);
  expect(commands(PutItemCommand)).toHaveLength(0);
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

it('does not rebuild for a delivery older than what the RUN row holds', async () => {
  // the crawler's async retry reuses the request id; the first attempt's delivery arrives after the retry's
  const retry = awslogsEvent(CRAWLER_GROUP, [crawlerLine()]);
  const firstAttempt = awslogsEvent(CRAWLER_GROUP, [crawlerLine({ msg: 'run failed' })], 'DATA_MESSAGE', T0 - 60_000);
  await handler(retry, context);
  await handler(firstAttempt, context);
  expect(uploads).toHaveLength(1);
  expect(lastDoc().lastRun?.status).toBe('success');
});

it('rebuilds again for a repeated delivery: its first rebuild may have failed', async () => {
  await handler(crawl(), context);
  await handler(crawl(), context);
  expect(uploads).toHaveLength(2);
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
