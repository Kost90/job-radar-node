import { type DynamoDBClient, UpdateItemCommand } from '@aws-sdk/client-dynamodb';

/**
 * How many LLM calls a batch may make. The cap is per UTC day across every batch, parallel invocation
 * and SQS redelivery, so a day of retries cannot multiply the spend.
 */
export interface LlmBudget {
  /** Takes up to n calls from today's budget and returns how many were granted (0..n). */
  reserve(n: number): Promise<number>;
}

const DAY_S = 24 * 60 * 60;

const grant = (maxPerDay: number, usedBefore: number, n: number) => Math.max(0, Math.min(n, maxPerDay - usedBefore));

/**
 * One atomic counter row per day in the seen table. Its key "llm-budget#<date>" can never collide with a
 * job key (source#company#id); TTL removes it after two days. Calls reserved but not made (a per-job LLM
 * failure) still count: the error is on the side of spending less.
 */
export function dynamoLlmBudget(opts: {
  client: Pick<DynamoDBClient, 'send'>;
  tableName: string;
  maxPerDay: number;
  now?: () => Date;
}): LlmBudget {
  const { client, tableName, maxPerDay, now = () => new Date() } = opts;
  return {
    async reserve(n) {
      if (n <= 0) return 0;
      const today = now();
      const res = await client.send(
        new UpdateItemCommand({
          TableName: tableName,
          Key: { job_key: { S: `llm-budget#${today.toISOString().slice(0, 10)}` } },
          UpdateExpression: 'ADD used :n SET expires_at = if_not_exists(expires_at, :exp)',
          ExpressionAttributeValues: {
            ':n': { N: String(n) },
            ':exp': { N: String(Math.floor(today.getTime() / 1000) + 2 * DAY_S) },
          },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      const usedAfter = Number(res.Attributes?.used?.N);
      if (!Number.isFinite(usedAfter)) throw new Error('llm budget: UpdateItem returned no counter');
      return grant(maxPerDay, usedAfter - n, n);
    },
  };
}

/** In-memory budget for tests and local runs. */
export function memoryLlmBudget(maxPerDay: number): LlmBudget & { used(): number } {
  let used = 0;
  return {
    async reserve(n) {
      if (n <= 0) return 0;
      const granted = grant(maxPerDay, used, n);
      used += n;
      return granted;
    },
    used: () => used,
  };
}
