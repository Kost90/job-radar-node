import { generateKeyPairSync } from 'node:crypto';
import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  PutItemCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import type { Context } from 'aws-lambda';
import { beforeAll, expect, it, vi } from 'vitest';
import { ProcessorResponseSchema } from '../src/contracts.ts';
import { BatchError } from '../src/process.ts';
import { makeMessage, record } from './helpers.ts';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

// SSM is mocked at the module level: the handler reads the secret during import (top-level await)
const getParameter = vi.hoisted(() => vi.fn());
vi.mock('@aws-lambda-powertools/parameters/ssm', () => ({ getParameter }));

const fetchMock = vi.fn<typeof fetch>(async (input) => {
  const url = String(input);
  if (url.startsWith('https://oauth2.googleapis.com/token'))
    return Response.json({ access_token: 't', expires_in: 3600 });
  if (url.startsWith('https://sheets.googleapis.com/')) return Response.json({});
  return new Response('unexpected', { status: 500 });
});

const table = new Set<string>();
const DASHBOARD_TABLE = 'job-radar-dashboard';
const send = vi.spyOn(DynamoDBClient.prototype, 'send').mockImplementation(async (command: unknown) => {
  // dashboard rows are plain overwrites; only the seen table has the claim condition
  if (command instanceof PutItemCommand && command.input.TableName !== DASHBOARD_TABLE) {
    const key = command.input.Item?.job_key?.S ?? '';
    if (table.has(key)) throw new ConditionalCheckFailedException({ message: 'exists', $metadata: {} });
    table.add(key);
  }
  return {};
});

const sheetsAppends = () => fetchMock.mock.calls.filter(([u]) => String(u).includes(':append'));
let handler: typeof import('../src/handler.ts').handler;
// remaining time at the start of an invocation ≈ the function timeout: 300 s, under the 600 s stale window
const contextWith = (remainingMs: number) =>
  ({
    functionName: 'job-radar-processor',
    awsRequestId: 'r1',
    getRemainingTimeInMillis: () => remainingMs,
  }) as unknown as Context;
const context = contextWith(300_000);

beforeAll(async () => {
  vi.stubEnv('TABLE_NAME', 'job-radar-seen');
  vi.stubEnv('DASHBOARD_TABLE_NAME', DASHBOARD_TABLE);
  vi.stubEnv('GOOGLE_KEY_PARAM', '/job-radar/google-key');
  vi.stubEnv('SPREADSHEET_ID', 'SHEET');
  vi.stubGlobal('fetch', fetchMock);
  getParameter.mockResolvedValue(
    JSON.stringify({
      client_email: 'bot@p.iam.gserviceaccount.com',
      private_key: privateKey,
    }),
  );
  ({ handler } = await import('../src/handler.ts'));
});

// first in the file: the check runs once per execution environment
it('refuses to run when the stale window is not longer than the function timeout', async () => {
  await expect(handler({ Records: [] }, contextWith(900_000))).rejects.toThrow(
    'CLAIM_STALE_SECONDS (600) must exceed the function timeout',
  );
});

it('an empty batch (the smoke test) answers the processor-response contract and writes nothing', async () => {
  const result = await handler({ Records: [] }, context);
  expect(result).toEqual({ batchItemFailures: [] });
  expect(ProcessorResponseSchema.safeParse(result).success).toBe(true);
  expect(send).not.toHaveBeenCalled();
  expect(sheetsAppends()).toHaveLength(0);
});

it('claims, appends and confirms valid messages; reports the invalid one', async () => {
  const event = {
    Records: [
      { ...record(makeMessage({ id: '1', url: 'https://jobs.example/1' }), 'ok'), eventSource: 'aws:sqs' },
      record('{"contract":"job-matched","version":99}', 'bad'),
    ],
  };
  const result = await handler(event, context);

  expect(result).toEqual({ batchItemFailures: [{ itemIdentifier: 'bad' }] });
  expect(sheetsAppends()).toHaveLength(1);
  expect(send.mock.calls.some(([c]) => c instanceof UpdateItemCommand)).toBe(true); // confirm
  const dashboardItems = send.mock.calls.flatMap(([c]) =>
    c instanceof PutItemCommand && c.input.TableName === DASHBOARD_TABLE ? [c.input.Item] : [],
  );
  expect(dashboardItems.map((item) => item?.id?.S)).toEqual(['greenhouse#acme#1']);
  expect(dashboardItems[0]?.kind).toEqual({ S: 'JOB' });
});

it('logs "batch failed" with the numbers when the sheet fails, then rethrows for a redelivery', async () => {
  // Powertools writes ERROR lines to stderr
  const out = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token'))
      return Response.json({ access_token: 't', expires_in: 3600 });
    return new Response('sheet down', { status: 503 });
  });
  try {
    const event = { Records: [record(makeMessage({ id: 'sheet-fails', url: 'https://jobs.example/sf' }), 'm1')] };
    await expect(handler(event, context)).rejects.toThrow(BatchError);

    const lines = out.mock.calls.map(([chunk]) => String(chunk)).filter((l) => l.includes('batch failed'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({
      level: 'ERROR',
      runIds: ['run-1'],
      inputTokens: 0,
      llmCostUsd: 0,
      error: expect.stringContaining('sheet append failed'),
    });
  } finally {
    out.mockRestore();
  }
});

it('rejects an event that is not from SQS', async () => {
  await expect(handler({ dryRun: true }, context)).rejects.toThrow();
});
