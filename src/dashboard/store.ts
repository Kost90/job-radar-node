import {
  type AttributeValue,
  ConditionalCheckFailedException,
  type DynamoDBClient,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import pLimit from 'p-limit';
import { fromJobItem, type JobRow } from './jobs.ts';
import {
  type DayRow,
  fromDayItem,
  fromRunItem,
  patchAttributes,
  patchMarker,
  patchRemovals,
  type Run,
  type RunPatch,
  runCreateAttributes,
  runId,
  toDayItem,
} from './rows.ts';

/** The dashboard Lambda's view of the job-radar-dashboard table. Reads return unexpired rows only. */
export interface DashboardStore {
  /**
   * Merges log lines into their `RUN` rows, in any order. Each part (summary line, report) keeps the newest one: an
   * async retry of the crawler reuses its request id, and a repeated or late delivery of the first attempt must not
   * overwrite the retry. `stale` counts patches strictly older than what the row holds (nothing written).
   */
  mergeRuns(patches: RunPatch[]): Promise<{ applied: number; stale: number }>;
  /** strongly consistent: the rows this invocation just merged must be in the rebuild */
  runs(): Promise<Run[]>;
  /** strongly consistent, like runs() */
  jobs(): Promise<JobRow[]>;
  /** eventually consistent: the largest partition; rebuild() overlays the rows it recomputes */
  days(): Promise<DayRow[]>;
  /**
   * Strongly consistent, only the rows from `date` (UTC, inclusive) on: the rows rebuild() recomputes, so "unchanged"
   * is decided against what is stored, not against a replica that may not have the last write yet.
   */
  daysFrom(date: string): Promise<DayRow[]>;
  putDay(day: DayRow): Promise<void>;
}

export function dynamoDashboardStore(opts: {
  client: Pick<DynamoDBClient, 'send'>;
  tableName: string;
  now?: () => Date;
  concurrency?: number;
  /** per request, SDK retries included: the client sets no timeout of its own */
  timeoutMs?: number;
}): DashboardStore {
  const { client, tableName, now = () => new Date(), concurrency = 5, timeoutMs = 5_000 } = opts;
  const limit = pLimit(concurrency);
  const signal = () => ({ abortSignal: AbortSignal.timeout(timeoutMs) });

  const merge = async (p: RunPatch) => {
    // every name goes through ExpressionAttributeNames: date, status and others are reserved words
    const names: Record<string, string> = {};
    const values: Record<string, AttributeValue> = {};
    const sets: string[] = [];
    let i = 0;
    const add = (name: string, value: AttributeValue, onlyOnCreate: boolean) => {
      names[`#a${i}`] = name;
      values[`:v${i}`] = value;
      sets.push(onlyOnCreate ? `#a${i} = if_not_exists(#a${i}, :v${i})` : `#a${i} = :v${i}`);
      i++;
    };
    const part = patchAttributes(p);
    for (const [name, value] of Object.entries(runCreateAttributes(p))) add(name, value, true);
    for (const [name, value] of Object.entries(part)) add(name, value, false);
    const removes = patchRemovals(p).map((name) => {
      names[`#r${i}`] = name;
      return `#r${i++}`;
    });
    // the part's own timestamp decides (ISO strings in one format compare in time order). `<=`, not `<`: a repeat of the
    // same line applies again, so Lambda's retry of a delivery whose rebuild failed still rebuilds
    const marker = patchMarker(p);
    names['#m'] = marker;
    values[':m'] = part[marker] as AttributeValue;
    try {
      await client.send(
        new UpdateItemCommand({
          TableName: tableName,
          Key: { kind: { S: 'RUN' }, id: { S: runId(p.fn, p.requestId) } },
          UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
          ConditionExpression: 'attribute_not_exists(#m) OR #m <= :m',
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
        }),
        signal(),
      );
      return 'applied' as const;
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return 'stale' as const; // the row holds a newer part
      throw err;
    }
  };

  /** The whole partition (or its ids from `fromId` on), page by page; TTL deletes lag, so expired rows are dropped here. */
  const query = async (
    kind: string,
    consistent: boolean,
    fromId?: string,
  ): Promise<Record<string, AttributeValue>[]> => {
    const nowS = Math.floor(now().getTime() / 1000);
    const items: Record<string, AttributeValue>[] = [];
    let startKey: Record<string, AttributeValue> | undefined;
    do {
      const page = await client.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: fromId === undefined ? '#kind = :kind' : '#kind = :kind AND #id >= :from',
          ExpressionAttributeNames: { '#kind': 'kind', ...(fromId !== undefined && { '#id': 'id' }) },
          ExpressionAttributeValues: { ':kind': { S: kind }, ...(fromId !== undefined && { ':from': { S: fromId } }) },
          ExclusiveStartKey: startKey,
          ConsistentRead: consistent,
        }),
        signal(),
      );
      items.push(...(page.Items ?? []));
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    return items.filter((item) => item.expires_at?.N === undefined || Number(item.expires_at.N) > nowS);
  };

  return {
    async mergeRuns(patches) {
      const results = await Promise.allSettled(patches.map((p) => limit(() => merge(p))));
      const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
      if (failures.length > 0) {
        const first = failures[0] instanceof Error ? failures[0].message : String(failures[0]);
        throw new AggregateError(
          failures,
          `RUN rows: ${failures.length} of ${patches.length} updates failed (${first})`,
        );
      }
      const stale = results.filter((r) => r.status === 'fulfilled' && r.value === 'stale').length;
      return { applied: patches.length - stale, stale };
    },
    runs: async () => (await query('RUN', true)).map(fromRunItem),
    jobs: async () => (await query('JOB', true)).map(fromJobItem),
    days: async () => (await query('DAY', false)).map(fromDayItem),
    daysFrom: async (date) => (await query('DAY', true, date)).map(fromDayItem),
    async putDay(day) {
      await client.send(new PutItemCommand({ TableName: tableName, Item: toDayItem(day) }), signal());
    },
  };
}

/** In memory, for tests: `patches` records what mergeRuns() received; `runs` stay as given. */
export function memoryDashboardStore(
  init: { runs?: Run[]; jobs?: JobRow[]; days?: DayRow[] } = {},
): DashboardStore & { readonly dayRows: Map<string, DayRow>; readonly patches: RunPatch[] } {
  const days = new Map((init.days ?? []).map((d) => [d.date, d]));
  const patches: RunPatch[] = [];
  return {
    dayRows: days,
    patches,
    async mergeRuns(p) {
      patches.push(...p);
      return { applied: p.length, stale: 0 };
    },
    runs: async () => [...(init.runs ?? [])],
    jobs: async () => [...(init.jobs ?? [])],
    days: async () => [...days.values()],
    daysFrom: async (date) => [...days.values()].filter((d) => d.date >= date),
    async putDay(day) {
      days.set(day.date, day);
    },
  };
}
