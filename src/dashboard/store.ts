import {
  type AttributeValue,
  ConditionalCheckFailedException,
  DeleteItemCommand,
  type DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  TransactionCanceledException,
  TransactionConflictException,
  TransactWriteItemsCommand,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import pLimit from 'p-limit';
import type { DashboardLambdas } from '../contracts.ts';
import { sleep } from '../lib/http.ts';
import { fromJobItem, type JobRow } from './jobs.ts';
import {
  type Contribution,
  contribution,
  type DayRow,
  fromDayItem,
  fromLastRunItem,
  fromRunItem,
  fromTotalItem,
  LAST_RUN_KEY,
  type LastRun,
  patchAttributes,
  patchMarker,
  patchRemovals,
  type Run,
  type RunPatch,
  runCreateAttributes,
  runId,
  TOTAL_KEY,
  type Total,
  toDayItem,
  toLastRunItem,
  totalAdds,
} from './rows.ts';

export interface MergeResult {
  applied: number;
  /** patches the row does not take, because it holds a newer part or a final line: nothing written */
  stale: number;
  /** lines added to `TOTAL`; a repeated delivery applies again but counts nothing */
  counted: number;
}

/** The dashboard Lambda's view of the job-radar-dashboard table. Reads return unexpired rows only. */
export interface DashboardStore {
  /**
   * Merges log lines into their `RUN` rows, in any order. Two attempts can share a row: an async retry of the crawler
   * reuses its request id. The report keeps the newest one. A summary line that succeeded or was counted is final,
   * because `TOTAL` counts a row once; until there is one, the newest failed line is kept. Every applied summary line is
   * then added to `TOTAL`, once per `RUN` row. Throws if any patch could not be merged or counted; merging the same
   * patches again is safe and finishes the rest.
   */
  mergeRuns(patches: RunPatch[]): Promise<MergeResult>;
  /** strongly consistent: the rows this invocation just merged must be in the rebuild */
  runs(): Promise<Run[]>;
  /** strongly consistent, like runs() */
  jobs(): Promise<JobRow[]>;
  /** eventually consistent; rebuild() takes the dates it recomputes from daysFrom() instead */
  days(): Promise<DayRow[]>;
  /**
   * Strongly consistent, only the rows from `date` (UTC, inclusive) on: the rows rebuild() recomputes, so "unchanged"
   * is decided against what is stored, not against a replica that may not have the last write yet.
   */
  daysFrom(date: string): Promise<DayRow[]>;
  putDay(day: DayRow): Promise<void>;
  /** For a date that turned out to have nothing to count. */
  deleteDay(date: string): Promise<void>;
  /**
   * Adds lines that were merged but never counted (every attempt to count them failed) to `TOTAL`, once per `RUN` row
   * like mergeRuns(). Does not throw: what fails is tried again on the next rebuild, while the row lives.
   */
  countRuns(runs: Run[]): Promise<{ counted: number; failures: unknown[] }>;
  /** strongly consistent: includes what this invocation just counted; zeros before the first count */
  total(): Promise<Total>;
  /** Stores the 7-day statistics next to the counters, which it never touches. */
  setLambdas(lambdas: DashboardLambdas): Promise<void>;
  /** strongly consistent; undefined before the first run */
  lastRun(): Promise<LastRun | undefined>;
  /**
   * False, and nothing written, when the stored run finished later than both `run` and `replaces`, the row this rebuild
   * read: a slower rebuild never puts an older run back, but a failed attempt gives way to an earlier successful one.
   */
  putLastRun(run: LastRun, replaces?: LastRun): Promise<boolean>;
}

const CONFLICT_RETRIES = 2;
const CONFLICT_BASE_DELAY_MS = 100;
const RETRYABLE_CANCELLATIONS = new Set(['TransactionConflict', 'ThrottlingError', 'ProvisionedThroughputExceeded']);

const isConflict = (err: unknown) =>
  err instanceof TransactionConflictException ||
  (err instanceof TransactionCanceledException &&
    (err.CancellationReasons ?? []).some((r) => RETRYABLE_CANCELLATIONS.has(r.Code ?? '')));

/**
 * Overlapping invocations meet on `TOTAL` (every count updates it) and on a `RUN` row that is being counted. The SDK
 * retries neither error, so it is done here, with full jitter.
 */
async function retryConflicts<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= CONFLICT_RETRIES || !isConflict(err)) throw err;
      await sleep(Math.random() * CONFLICT_BASE_DELAY_MS * 2 ** attempt);
    }
  }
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

  const runKey = (p: Run | RunPatch) => ({ kind: { S: 'RUN' }, id: { S: runId(p.fn, p.requestId) } });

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
    // ISO strings in one format compare in time order. A repeat of the same part applies again (`<=`, `=`), so Lambda's
    // retry of a delivery also counts a line that was merged but not counted
    const marker = patchMarker(p);
    names['#m'] = marker;
    values[':m'] = part[marker] as AttributeValue;
    let condition = 'attribute_not_exists(#m) OR #m <= :m';
    if (marker === 'line_at') {
      names['#ok'] = 'line_ok';
      names['#counted'] = 'counted_at';
      values[':ok'] = part.line_ok as AttributeValue;
      values[':failed'] = { BOOL: false };
      // a failed batch is counted too (its tokens): replacing it would leave TOTAL with numbers no row has
      const replaceable = `#ok = :failed AND attribute_not_exists(#counted)${part.line_ok?.BOOL ? '' : ' AND #m < :m'}`;
      condition = `attribute_not_exists(#m) OR (#ok = :ok AND #m = :m) OR (${replaceable})`;
    }
    try {
      await retryConflicts(() =>
        client.send(
          new UpdateItemCommand({
            TableName: tableName,
            Key: runKey(p),
            UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
            ConditionExpression: condition,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values,
          }),
          signal(),
        ),
      );
      return 'applied' as const;
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) return 'stale' as const; // the row keeps the part it has
      throw err;
    }
  };

  /**
   * Adds a merged line to `TOTAL` and marks its `RUN` row, both or neither. False when the row was counted before (a
   * repeated delivery, Lambda's retry of one) or holds another line by now.
   */
  const addToTotal = async (p: Run | RunPatch, adds: Contribution): Promise<boolean> => {
    const counters = Object.entries(totalAdds(adds));
    try {
      await retryConflicts(() =>
        client.send(
          new TransactWriteItemsCommand({
            TransactItems: [
              {
                Update: {
                  TableName: tableName,
                  Key: runKey(p),
                  UpdateExpression: 'SET #counted = :now',
                  ConditionExpression: 'attribute_not_exists(#counted) AND #line = :at',
                  ExpressionAttributeNames: { '#counted': 'counted_at', '#line': 'line_at' },
                  ExpressionAttributeValues: {
                    ':now': { S: now().toISOString() },
                    ':at': { S: adds.at },
                  },
                },
              },
              {
                Update: {
                  TableName: tableName,
                  Key: TOTAL_KEY,
                  UpdateExpression: `ADD ${counters.map((_, i) => `#c${i} :c${i}`).join(', ')}`,
                  ExpressionAttributeNames: Object.fromEntries(counters.map(([name], i) => [`#c${i}`, name])),
                  ExpressionAttributeValues: Object.fromEntries(counters.map(([, value], i) => [`:c${i}`, value])),
                },
              },
            ],
          }),
          signal(),
        ),
      );
      return true;
    } catch (err) {
      // only the failed condition means "already counted": any other cancellation would lose the line for good
      if (
        err instanceof TransactionCanceledException &&
        err.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed'
      ) {
        return false;
      }
      throw err;
    }
  };

  /** One at a time: the transactions all update `TOTAL`. */
  const countLines = async (lines: (Run | RunPatch)[]) => {
    let counted = 0;
    const failures: unknown[] = [];
    for (const l of lines) {
      const adds = contribution(l);
      if (!adds) continue;
      try {
        if (await addToTotal(l, adds)) counted++;
      } catch (err) {
        failures.push(err);
      }
    }
    return { counted, failures };
  };

  const getItem = async (key: Record<string, AttributeValue>) =>
    (await client.send(new GetItemCommand({ TableName: tableName, Key: key, ConsistentRead: true }), signal())).Item;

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
      const mergeFailures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
      // after every merge: a transaction would conflict with the report's merge into the same RUN row
      const applied = patches.filter((_, i) => {
        const r = results[i];
        return r?.status === 'fulfilled' && r.value === 'applied';
      });
      const { counted, failures: countFailures } = await countLines(applied);

      const failures = [...mergeFailures, ...countFailures];
      if (failures.length > 0) {
        const first = failures[0] instanceof Error ? failures[0].message : String(failures[0]);
        throw new AggregateError(
          failures,
          mergeFailures.length > 0
            ? `RUN rows: ${mergeFailures.length} of ${patches.length} updates failed (${first})`
            : `TOTAL: ${failures.length} lines not counted (${first})`,
        );
      }
      return { applied: applied.length, stale: patches.length - applied.length, counted };
    },
    runs: async () => (await query('RUN', true)).map(fromRunItem),
    jobs: async () => (await query('JOB', true)).map(fromJobItem),
    days: async () => (await query('DAY', false)).map(fromDayItem),
    daysFrom: async (date) => (await query('DAY', true, date)).map(fromDayItem),
    async putDay(day) {
      await client.send(new PutItemCommand({ TableName: tableName, Item: toDayItem(day) }), signal());
    },
    async deleteDay(date) {
      await client.send(
        new DeleteItemCommand({ TableName: tableName, Key: { kind: { S: 'DAY' }, id: { S: date } } }),
        signal(),
      );
    },
    countRuns: (runs) => countLines(runs),
    total: async () => fromTotalItem(await getItem(TOTAL_KEY)),
    async setLambdas(lambdas) {
      // SET, never PutItem: a put would wipe the counters
      await retryConflicts(() =>
        client.send(
          new UpdateItemCommand({
            TableName: tableName,
            Key: TOTAL_KEY,
            UpdateExpression: 'SET #l = :l, #at = :at',
            ExpressionAttributeNames: { '#l': 'lambdas', '#at': 'lambdas_at' },
            ExpressionAttributeValues: { ':l': { S: JSON.stringify(lambdas) }, ':at': { S: now().toISOString() } },
          }),
          signal(),
        ),
      );
    },
    async lastRun() {
      const item = await getItem(LAST_RUN_KEY);
      return item && fromLastRunItem(item);
    },
    async putLastRun(run, replaces) {
      const notAfter = replaces && replaces.finishedAt > run.finishedAt ? replaces.finishedAt : run.finishedAt;
      try {
        await client.send(
          new PutItemCommand({
            TableName: tableName,
            Item: toLastRunItem(run),
            ConditionExpression: 'attribute_not_exists(#f) OR #f <= :f', // `<=`: the same run, with another batch added
            ExpressionAttributeNames: { '#f': 'finished_at' },
            ExpressionAttributeValues: { ':f': { S: notAfter } },
          }),
          signal(),
        );
        return true;
      } catch (err) {
        if (err instanceof ConditionalCheckFailedException) return false;
        throw err;
      }
    },
  };
}

/**
 * In memory, for tests: `patches` records what mergeRuns() received; `runs` and the counters of `total` stay as given.
 * `state` shows what was written to `TOTAL` and `LAST_RUN`.
 */
export function memoryDashboardStore(
  init: { runs?: Run[]; jobs?: JobRow[]; days?: DayRow[]; total?: Total; lastRun?: LastRun } = {},
): DashboardStore & {
  readonly dayRows: Map<string, DayRow>;
  readonly patches: RunPatch[];
  readonly state: { total: Total; lastRun: LastRun | undefined };
} {
  const days = new Map((init.days ?? []).map((d) => [d.date, d]));
  const patches: RunPatch[] = [];
  const state = { total: init.total ?? fromTotalItem(undefined), lastRun: init.lastRun };
  return {
    dayRows: days,
    patches,
    state,
    async mergeRuns(p) {
      patches.push(...p);
      return { applied: p.length, stale: 0, counted: 0 };
    },
    runs: async () => [...(init.runs ?? [])],
    jobs: async () => [...(init.jobs ?? [])],
    days: async () => [...days.values()],
    daysFrom: async (date) => [...days.values()].filter((d) => d.date >= date),
    async putDay(day) {
      days.set(day.date, day);
    },
    async deleteDay(date) {
      days.delete(date);
    },
    countRuns: async () => ({ counted: 0, failures: [] }),
    total: async () => state.total,
    async setLambdas(lambdas) {
      state.total = { ...state.total, lambdas };
    },
    lastRun: async () => state.lastRun,
    async putLastRun(run, replaces) {
      const stored = state.lastRun?.finishedAt ?? '';
      if (stored > run.finishedAt && stored > (replaces?.finishedAt ?? '')) return false;
      state.lastRun = run;
      return true;
    },
  };
}
