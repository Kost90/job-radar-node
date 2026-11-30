import { type DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { dynamoLlmBudget, memoryLlmBudget } from '../src/budget.ts';

/** A fake table holding one counter per key, as ADD does. */
const fakeCounter = (startAt = 0) => {
  const counters = new Map<string, number>();
  const send = vi.fn(async (command: unknown) => {
    if (!(command instanceof UpdateItemCommand)) throw new Error('unexpected command');
    const key = command.input.Key?.job_key?.S ?? '';
    const used = (counters.get(key) ?? startAt) + Number(command.input.ExpressionAttributeValues?.[':n']?.N);
    counters.set(key, used);
    return { Attributes: { used: { N: String(used) } } };
  });
  return { client: { send } as unknown as Pick<DynamoDBClient, 'send'>, send, counters };
};

const now = () => new Date('2026-11-27T07:00:00Z');

describe('dynamoLlmBudget', () => {
  it('adds to one counter row per UTC day, with a TTL set once', async () => {
    const t = fakeCounter();
    await dynamoLlmBudget({ client: t.client, tableName: 'seen', maxPerDay: 50, now }).reserve(3);

    const cmd = t.send.mock.calls[0]?.[0] as UpdateItemCommand;
    expect(cmd.input).toEqual({
      TableName: 'seen',
      Key: { job_key: { S: 'llm-budget#2026-11-27' } },
      UpdateExpression: 'ADD used :n SET expires_at = if_not_exists(expires_at, :exp)',
      ExpressionAttributeValues: {
        ':n': { N: '3' },
        ':exp': { N: String(Date.parse('2026-11-29T07:00:00Z') / 1000) }, // + 2 days
      },
      ReturnValues: 'UPDATED_NEW',
    });
  });

  it.each([
    // [used before, asked, granted]
    [0, 10, 10],
    [45, 10, 5],
    [50, 10, 0],
    [80, 10, 0],
  ])('cap 50, used %i, asked %i -> granted %i', async (usedBefore, n, granted) => {
    const t = fakeCounter(usedBefore);
    const budget = dynamoLlmBudget({ client: t.client, tableName: 'seen', maxPerDay: 50, now });
    expect(await budget.reserve(n)).toBe(granted);
  });

  it('shares the day across calls (parallel batches, redeliveries)', async () => {
    const t = fakeCounter();
    const budget = dynamoLlmBudget({ client: t.client, tableName: 'seen', maxPerDay: 50, now });
    expect(await Promise.all([budget.reserve(30), budget.reserve(30)])).toEqual([30, 20]);
    expect(await budget.reserve(1)).toBe(0);
  });

  it('asks for nothing when there is nothing to score', async () => {
    const t = fakeCounter();
    expect(await dynamoLlmBudget({ client: t.client, tableName: 'seen', maxPerDay: 50 }).reserve(0)).toBe(0);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('fails loudly when DynamoDB returns no counter', async () => {
    const send = vi.fn(async () => ({}));
    const budget = dynamoLlmBudget({
      client: { send } as unknown as Pick<DynamoDBClient, 'send'>,
      tableName: 'seen',
      maxPerDay: 50,
    });
    await expect(budget.reserve(1)).rejects.toThrow('no counter');
  });
});

describe('memoryLlmBudget', () => {
  it('grants what is left and counts every request', async () => {
    const budget = memoryLlmBudget(5);
    expect(await budget.reserve(3)).toBe(3);
    expect(await budget.reserve(3)).toBe(2);
    expect(await budget.reserve(3)).toBe(0);
    expect(budget.used()).toBe(9);
  });
});
