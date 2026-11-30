import {
  type AttributeValue,
  ConditionalCheckFailedException,
  DeleteItemCommand,
  type DynamoDBClient,
  PutItemCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { dynamoSeenStore, jobKey, memorySeenStore } from '../src/seen.ts';
import type { ScoredJob } from '../src/sheets.ts';
import { makeJob } from './helpers.ts';

const scored = (id: string): ScoredJob => ({ job: makeJob({ id }), score: 50, reasons: [] });

type Item = Record<string, AttributeValue>;
const ccf = () => new ConditionalCheckFailedException({ message: 'condition failed', $metadata: {} });

/**
 * A fake client that behaves like the table for the three conditions the store uses:
 * claim (new key, or a stale pending one), release (pending only), confirm (existing only).
 */
const fakeTable = (failOn?: string) => {
  const items = new Map<string, Item>();
  const send = vi.fn(async (command: unknown) => {
    if (command instanceof PutItemCommand) {
      const { Item = {}, ExpressionAttributeValues: v = {} } = command.input;
      const key = Item.job_key?.S ?? '';
      if (key === failOn) throw new Error('ProvisionedThroughputExceededException');
      const old = items.get(key);
      const stale = old?.status?.S === 'pending' && Number(old.claimed_at?.N) < Number(v[':staleBefore']?.N);
      if (old && !stale) throw ccf();
      items.set(key, Item);
    } else if (command instanceof DeleteItemCommand) {
      const key = command.input.Key?.job_key?.S ?? '';
      if (items.get(key)?.status?.S !== 'pending') throw ccf();
      items.delete(key);
    } else if (command instanceof UpdateItemCommand) {
      const key = command.input.Key?.job_key?.S ?? '';
      const old = items.get(key);
      if (!old) throw ccf();
      items.set(key, { ...old, status: { S: 'done' } });
    }
    return {};
  });
  return { client: { send } as unknown as Pick<DynamoDBClient, 'send'>, send, items };
};

const at = (iso: string) => () => new Date(iso);
const T0 = '2026-10-22T07:00:00Z';
const ids = (jobs: ScoredJob[]) => jobs.map((m) => m.job.id);

describe('dynamoSeenStore', () => {
  it('writes a pending conditional item with a TTL and returns only new jobs', async () => {
    const table = fakeTable();
    const store = dynamoSeenStore({ client: table.client, tableName: 'seen', now: at(T0) });

    expect(ids(await store.claim([scored('1'), scored('2')]))).toEqual(['1', '2']);
    expect(ids(await store.claim([scored('2'), scored('3')]))).toEqual(['3']);

    const put = table.send.mock.calls[0]?.[0] as PutItemCommand;
    expect(put.input).toMatchObject({
      TableName: 'seen',
      ConditionExpression: 'attribute_not_exists(job_key) OR (#status = :pending AND claimed_at < :staleBefore)',
      ExpressionAttributeNames: { '#status': 'status' },
      ExpressionAttributeValues: {
        ':pending': { S: 'pending' },
        ':staleBefore': { N: String(Date.parse(T0) - 600_000) }, // default stale window: 10 minutes
      },
      Item: {
        job_key: { S: 'greenhouse#acme#1' },
        first_seen: { S: '2026-10-22T07:00:00.000Z' },
        expires_at: { N: String(Date.parse('2026-12-01T07:00:00Z') / 1000) }, // + 40 days
        status: { S: 'pending' },
        claimed_at: { N: String(Date.parse(T0)) },
      },
    });
  });

  it('takes over a pending claim once it is stale, never a fresh or a done one', async () => {
    const table = fakeTable();
    const claimAt = (iso: string) =>
      dynamoSeenStore({ client: table.client, tableName: 'seen', staleAfterSeconds: 600, now: at(iso) });

    await claimAt(T0).claim([scored('crashed'), scored('done')]);
    await claimAt(T0).confirm([scored('done')]);

    // 5 minutes later the first invocation may still be running
    expect(ids(await claimAt('2026-10-22T07:05:00Z').claim([scored('crashed'), scored('done')]))).toEqual([]);
    // 11 minutes later it is gone: its job may be delivered again, the confirmed one may not
    expect(ids(await claimAt('2026-10-22T07:11:00Z').claim([scored('crashed'), scored('done')]))).toEqual(['crashed']);
  });

  it('treats a row from before pending/done (no status) as done', async () => {
    const table = fakeTable();
    table.items.set(jobKey(makeJob({ id: 'old' })), { job_key: { S: 'greenhouse#acme#old' } });
    const store = dynamoSeenStore({ client: table.client, tableName: 'seen', now: at('2027-01-01T00:00:00Z') });
    expect(await store.claim([scored('old')])).toEqual([]);
  });

  it('confirm marks the jobs done and ignores a missing one', async () => {
    const table = fakeTable();
    const store = dynamoSeenStore({ client: table.client, tableName: 'seen', now: at(T0) });
    await store.claim([scored('1')]);
    await store.confirm([scored('1'), scored('never-claimed')]);

    expect(table.items.get('greenhouse#acme#1')?.status).toEqual({ S: 'done' });
    expect(table.items.has('greenhouse#acme#never-claimed')).toBe(false);
    const update = table.send.mock.calls.find(([c]) => c instanceof UpdateItemCommand)?.[0] as UpdateItemCommand;
    expect(update.input).toMatchObject({
      UpdateExpression: 'SET #status = :done',
      ConditionExpression: 'attribute_exists(job_key)',
    });
  });

  it('release deletes pending claims but never a done job', async () => {
    const table = fakeTable();
    const store = dynamoSeenStore({ client: table.client, tableName: 'seen', now: at(T0) });
    await store.claim([scored('pending'), scored('done')]);
    await store.confirm([scored('done')]);

    await store.release([scored('pending'), scored('done')]);

    expect([...table.items.keys()]).toEqual(['greenhouse#acme#done']);
  });

  it('on an unexpected error releases what it claimed and throws', async () => {
    const table = fakeTable(jobKey(makeJob({ id: 'bad' })));
    const store = dynamoSeenStore({ client: table.client, tableName: 'seen', now: at(T0) });

    await expect(store.claim([scored('1'), scored('bad')])).rejects.toThrow('1 of 2 writes failed');
    expect(table.items.size).toBe(0);
  });

  it('a failing confirm throws with the count', async () => {
    const send = vi.fn(async () => {
      throw new Error('throttled');
    });
    const store = dynamoSeenStore({ client: { send } as unknown as Pick<DynamoDBClient, 'send'>, tableName: 'seen' });
    await expect(store.confirm([scored('1'), scored('2')])).rejects.toThrow('confirm: 2 of 2 failed');
  });
});

describe('memorySeenStore', () => {
  it('claims once, releases pending claims, keeps confirmed ones', async () => {
    const store = memorySeenStore(['greenhouse#acme#known']);
    expect(ids(await store.claim([scored('known'), scored('1'), scored('2')]))).toEqual(['1', '2']);
    await store.confirm([scored('1')]);
    await store.release([scored('1'), scored('2')]);
    expect(ids(await store.claim([scored('1'), scored('2')]))).toEqual(['2']);
  });
});
