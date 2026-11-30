import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  type DynamoDBClient,
  PutItemCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import pLimit from 'p-limit';
import type { Job } from './contracts.ts';
import type { ScoredJob } from './sheets.ts';

/**
 * Remembers which jobs were already delivered, across runs. A claim is "pending" until confirm()
 * marks it "done": a pending claim older than the stale window can be claimed again, so a run that
 * crashed or timed out between the claim and the sheet append does not lose the job for good.
 */
export interface SeenStore {
  /** Marks jobs as pending and returns only the ones nobody has claimed before (or whose claim went stale). */
  claim(jobs: ScoredJob[]): Promise<ScoredJob[]>;
  /** Forgets pending claims, e.g. when writing them to the sheet failed. Never removes a done job. */
  release(jobs: ScoredJob[]): Promise<void>;
  /** The jobs are in the sheet: they stay seen until the TTL expires. */
  confirm(jobs: ScoredJob[]): Promise<void>;
}

/** Stable identity of a job: the same posting keeps it even if its title or URL changes. */
export const jobKey = (job: Job) => `${job.source}#${job.company}#${job.id}`;

const DAY_S = 24 * 60 * 60;

const allSettledOrThrow = async (what: string, total: number, work: Promise<unknown>[]) => {
  const results = await Promise.allSettled(work);
  const failures = results.flatMap((r) =>
    r.status === 'rejected' && !(r.reason instanceof ConditionalCheckFailedException) ? [r.reason] : [],
  );
  if (failures.length > 0) {
    throw new AggregateError(failures, `${what}: ${failures.length} of ${total} failed`);
  }
};

export function dynamoSeenStore(opts: {
  client: Pick<DynamoDBClient, 'send'>;
  tableName: string;
  ttlDays?: number;
  /** A pending claim older than this is taken to belong to a run that died. Must exceed the function timeout. */
  staleAfterSeconds?: number;
  concurrency?: number;
  now?: () => Date;
}): SeenStore {
  const { client, tableName, ttlDays = 40, staleAfterSeconds = 600, concurrency = 10, now = () => new Date() } = opts;
  const limit = pLimit(concurrency);
  const key = (job: Job) => ({ job_key: { S: jobKey(job) } });
  const statusName = { '#status': 'status' }; // "status" is a DynamoDB reserved word

  const release = (jobs: ScoredJob[]) =>
    allSettledOrThrow(
      'release',
      jobs.length,
      jobs.map(({ job }) =>
        limit(() =>
          client.send(
            new DeleteItemCommand({
              TableName: tableName,
              Key: key(job),
              // a job another invocation already wrote to the sheet stays seen
              ConditionExpression: '#status = :pending',
              ExpressionAttributeNames: statusName,
              ExpressionAttributeValues: { ':pending': { S: 'pending' } },
            }),
          ),
        ),
      ),
    );

  const confirm = (jobs: ScoredJob[]) =>
    allSettledOrThrow(
      'confirm',
      jobs.length,
      jobs.map(({ job }) =>
        limit(() =>
          client.send(
            new UpdateItemCommand({
              TableName: tableName,
              Key: key(job),
              UpdateExpression: 'SET #status = :done',
              // never create an item: a missing one was released or expired
              ConditionExpression: 'attribute_exists(job_key)',
              ExpressionAttributeNames: statusName,
              ExpressionAttributeValues: { ':done': { S: 'done' } },
            }),
          ),
        ),
      ),
    );

  const claim = async (jobs: ScoredJob[]) => {
    const claimedAt = now();
    const nowMs = claimedAt.getTime();
    const expiresAt = Math.floor(nowMs / 1000) + ttlDays * DAY_S;

    const settled = await Promise.allSettled(
      jobs.map(({ job }) =>
        limit(() =>
          client.send(
            new PutItemCommand({
              TableName: tableName,
              Item: {
                ...key(job),
                url: { S: job.url },
                first_seen: { S: claimedAt.toISOString() },
                expires_at: { N: String(expiresAt) },
                status: { S: 'pending' },
                claimed_at: { N: String(nowMs) },
              },
              // check and write are one atomic step. Rows from before pending/done have no status: they count as done.
              ConditionExpression:
                'attribute_not_exists(job_key) OR (#status = :pending AND claimed_at < :staleBefore)',
              ExpressionAttributeNames: statusName,
              ExpressionAttributeValues: {
                ':pending': { S: 'pending' },
                ':staleBefore': { N: String(nowMs - staleAfterSeconds * 1000) },
              },
            }),
          ),
        ),
      ),
    );

    const fresh: ScoredJob[] = [];
    const failures: unknown[] = [];
    for (const [i, outcome] of settled.entries()) {
      const scored = jobs[i];
      if (!scored) continue;
      if (outcome.status === 'fulfilled') fresh.push(scored);
      else if (!(outcome.reason instanceof ConditionalCheckFailedException)) failures.push(outcome.reason);
    }

    if (failures.length > 0) {
      await release(fresh).catch((e) => failures.push(e));
      throw new AggregateError(failures, `DynamoDB: ${failures.length} of ${jobs.length} writes failed`);
    }
    return fresh;
  };

  return { claim, release, confirm };
}

/** In-memory store for tests and local runs. Claims never go stale here. */
export function memorySeenStore(initial: Iterable<string> = [], keyOf: (job: Job) => string = jobKey): SeenStore {
  const status = new Map<string, 'pending' | 'done'>([...initial].map((k) => [k, 'done']));
  return {
    async claim(jobs) {
      return jobs.filter(({ job }) => {
        const key = keyOf(job);
        if (status.has(key)) return false;
        status.set(key, 'pending');
        return true;
      });
    },
    async release(jobs) {
      for (const { job } of jobs) if (status.get(keyOf(job)) === 'pending') status.delete(keyOf(job));
    },
    async confirm(jobs) {
      for (const { job } of jobs) if (status.has(keyOf(job))) status.set(keyOf(job), 'done');
    },
  };
}
