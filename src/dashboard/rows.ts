import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import * as z from 'zod/mini';
import { type DashboardLambdas, DashboardLambdasSchema } from '../contracts.ts';
import { plainItem } from '../lib/dynamo-item.ts';

/**
 * `RUN`, `DAY`, `TOTAL` and `LAST_RUN` rows of the job-radar-dashboard table (docs/dashboard.md). Only the dashboard
 * Lambda writes and reads them; every row read back is checked here, at the boundary.
 */

export const FUNCTIONS = ['crawler', 'processor'] as const;
export type Fn = (typeof FUNCTIONS)[number];

/** `RUN` rows live as long as `JOB` rows: a `DAY` row is never recomputed from rows that have partly expired. */
export const DASHBOARD_RUN_TTL_DAYS = 21;
/** Counted from the date itself: the daily chart covers the last 21 days. */
export const DASHBOARD_DAY_TTL_DAYS = 21;
const DAY_S = 24 * 60 * 60;

// ---- RUN: one per invocation, merged from its summary log line and its platform.report ----

/** The crawler's `run finished` / `run failed` line (crawler/internal/run/run.go). */
export interface CrawlerLine {
  at: string;
  ok: boolean;
  runId: string;
  dryRun: boolean;
  fetched: number;
  matched: number;
  enqueued: number;
  failedBoards: number;
}

/** The processor's `batch finished` / `batch failed` line (src/handler.ts). */
export interface ProcessorLine {
  at: string;
  ok: boolean;
  received: number;
  written: number;
  aiScored: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  runIds: string[];
  /** `written` and `aiScored` per run; absent in lines from before the processor logged it */
  byRun?: { runId: string; written: number; aiScored: number }[];
}

/** Lambda's `platform.report` for the invocation. `initDurationMs` only on a cold start. */
export interface Report {
  at: string;
  status: string;
  durationMs: number;
  initDurationMs?: number;
}

/** What one log event adds to a `RUN` row. */
export type RunPatch = { fn: Fn; requestId: string; at: string } & (
  | { crawler: CrawlerLine }
  | { processor: ProcessorLine }
  | { report: Report }
);

/** A `RUN` row: each part is there once its log line has arrived. */
export interface Run {
  fn: Fn;
  requestId: string;
  date: string;
  crawler?: CrawlerLine;
  processor?: ProcessorLine;
  report?: Report;
  /** when its line was added to `TOTAL`; absent: not yet, or it adds nothing */
  countedAt?: string;
}

export const runId = (fn: Fn, requestId: string) => `${fn}#${requestId}`;

const S = (s: string): AttributeValue => ({ S: s });
const N = (n: number): AttributeValue => ({ N: String(n) });
const B = (b: boolean): AttributeValue => ({ BOOL: b });

/**
 * The attributes one patch sets. Each part has its own names, so the line and the report can arrive in any order,
 * and a repeated delivery sets the same values again.
 */
export function patchAttributes(p: RunPatch): Record<string, AttributeValue> {
  if ('crawler' in p) {
    const c = p.crawler;
    return {
      line_at: S(c.at),
      line_ok: B(c.ok),
      run_id: S(c.runId),
      dry_run: B(c.dryRun),
      fetched: N(c.fetched),
      matched: N(c.matched),
      enqueued: N(c.enqueued),
      failed_boards: N(c.failedBoards),
    };
  }
  if ('processor' in p) {
    const b = p.processor;
    return {
      line_at: S(b.at),
      line_ok: B(b.ok),
      received: N(b.received),
      written: N(b.written),
      ai_scored: N(b.aiScored),
      input_tokens: N(b.inputTokens),
      output_tokens: N(b.outputTokens),
      cost_usd: N(b.costUsd),
      run_ids: { L: b.runIds.map(S) },
      ...(b.byRun && {
        by_run: {
          L: b.byRun.map((r) => ({ M: { run_id: S(r.runId), written: N(r.written), ai_scored: N(r.aiScored) } })),
        },
      }),
    };
  }
  const r = p.report;
  return {
    report_at: S(r.at),
    status: S(r.status),
    duration_ms: N(r.durationMs),
    ...(r.initDurationMs !== undefined && { init_duration_ms: N(r.initDurationMs) }),
  };
}

/** The attribute that dates a patch's part. */
export const patchMarker = (p: RunPatch): 'line_at' | 'report_at' => ('report' in p ? 'report_at' : 'line_at');

/** A warm report replaces a cold one: its absent cold start must not keep the older attempt's. */
export const patchRemovals = (p: RunPatch): string[] =>
  'report' in p && p.report.initDurationMs === undefined ? ['init_duration_ms'] : [];

/** Set once, by whichever patch of the invocation arrives first. */
export const runCreateAttributes = (p: RunPatch): Record<string, AttributeValue> => {
  const at = Date.parse(p.at);
  return {
    fn: S(p.fn),
    request_id: S(p.requestId),
    date: S(p.at.slice(0, 10)),
    expires_at: N(Math.floor(at / 1000) + DASHBOARD_RUN_TTL_DAYS * DAY_S),
  };
};

const count = z.int().check(z.gte(0));
const nonEmpty = z.string().check(z.minLength(1));
const timestamp = z.iso.datetime({ offset: true });

const RunBaseSchema = z.object({
  kind: z.literal('RUN'),
  fn: z.enum(FUNCTIONS),
  request_id: nonEmpty,
  date: z.iso.date(),
  counted_at: z.optional(timestamp),
});
const CrawlerAttrsSchema = z.object({
  line_at: timestamp,
  line_ok: z.boolean(),
  run_id: nonEmpty,
  dry_run: z.boolean(),
  fetched: count,
  matched: count,
  enqueued: count,
  failed_boards: count,
});
const ProcessorAttrsSchema = z.object({
  line_at: timestamp,
  line_ok: z.boolean(),
  received: count,
  written: count,
  ai_scored: count,
  input_tokens: count,
  output_tokens: count,
  cost_usd: z.number().check(z.gte(0)),
  run_ids: z.array(z.string()),
  by_run: z.optional(z.array(z.object({ run_id: nonEmpty, written: count, ai_scored: count }))),
});
const ReportAttrsSchema = z.object({
  report_at: timestamp,
  status: nonEmpty,
  duration_ms: z.number().check(z.gte(0)),
  init_duration_ms: z.optional(z.number().check(z.gte(0))),
});

const issues = (e: z.core.$ZodError) =>
  e.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.')}: ${i.code}`)
    .join('; ');

/** Parses a part only when the row has it: a part is written by one UpdateItem, so it is all there or not at all. */
function part<T>(row: Record<string, unknown>, marker: string, schema: z.ZodMiniType<T>, key: string): T | undefined {
  if (row[marker] === undefined) return undefined;
  const r = schema.safeParse(row);
  if (!r.success) throw new Error(`RUN row ${key} is invalid (${issues(r.error)})`);
  return r.data;
}

/** Throws on a row patchAttributes() could not have written: the message names the key and paths, never values. */
export function fromRunItem(item: Record<string, AttributeValue>): Run {
  const row = plainItem(item);
  const key = item.id?.S ?? '?';
  const base = RunBaseSchema.safeParse(row);
  if (!base.success) throw new Error(`RUN row ${key} is invalid (${issues(base.error)})`);
  const { fn, request_id: requestId, date, counted_at: countedAt } = base.data;
  const run: Run = { fn, requestId, date, ...(countedAt !== undefined && { countedAt }) };

  if (fn === 'crawler') {
    const c = part(row, 'line_at', CrawlerAttrsSchema, key);
    if (c) {
      run.crawler = {
        at: c.line_at,
        ok: c.line_ok,
        runId: c.run_id,
        dryRun: c.dry_run,
        fetched: c.fetched,
        matched: c.matched,
        enqueued: c.enqueued,
        failedBoards: c.failed_boards,
      };
    }
  } else {
    const b = part(row, 'line_at', ProcessorAttrsSchema, key);
    if (b) {
      run.processor = {
        at: b.line_at,
        ok: b.line_ok,
        received: b.received,
        written: b.written,
        aiScored: b.ai_scored,
        inputTokens: b.input_tokens,
        outputTokens: b.output_tokens,
        costUsd: b.cost_usd,
        runIds: b.run_ids,
        ...(b.by_run && {
          byRun: b.by_run.map((r) => ({ runId: r.run_id, written: r.written, aiScored: r.ai_scored })),
        }),
      };
    }
  }
  const r = part(row, 'report_at', ReportAttrsSchema, key);
  if (r) {
    run.report = {
      at: r.report_at,
      status: r.status,
      durationMs: r.duration_ms,
      ...(r.init_duration_ms !== undefined && { initDurationMs: r.init_duration_ms }),
    };
  }
  return run;
}

// ---- DAY: one per UTC date, sums and counts; expires like the rows it is computed from ----

const msOrNull = z.nullable(z.number().check(z.gte(0)));

/** Times in ms. `last` is the value of the latest invocation that has one. */
const TimingAggSchema = z.strictObject({
  sum: z.number().check(z.gte(0)),
  count,
  min: msOrNull,
  max: msOrNull,
  last: msOrNull,
});

const FnDaySchema = z.strictObject({
  invocations: count,
  failed: count,
  coldStartMs: TimingAggSchema,
  durationMs: TimingAggSchema,
});

const CountsSchema = z.strictObject({
  fetched: count,
  matched: count,
  enqueued: count,
  written: count,
  aiScored: count,
  failedBoards: count,
});

const UsageSchema = z.strictObject({ inputTokens: count, outputTokens: count, costUsd: z.number().check(z.gte(0)) });

export const DayRowSchema = z.strictObject({
  date: z.iso.date(),
  counts: CountsSchema,
  usage: UsageSchema,
  crawler: FnDaySchema,
  processor: FnDaySchema,
});

export type DayRow = z.infer<typeof DayRowSchema>;
export type TimingAgg = z.infer<typeof TimingAggSchema>;
export type FnDay = z.infer<typeof FnDaySchema>;
export type DayCounts = z.infer<typeof CountsSchema>;
export type DayUsage = z.infer<typeof UsageSchema>;

/** The row is one JSON attribute: under 2 KB, and checked as a whole when read. */
export const toDayItem = (day: DayRow): Record<string, AttributeValue> => ({
  kind: S('DAY'),
  id: S(day.date),
  data: S(JSON.stringify(day)),
  expires_at: N(Date.parse(day.date) / 1000 + DASHBOARD_DAY_TTL_DAYS * DAY_S),
});

/** The JSON attribute `data` of a row, checked. The error names the row and the paths, never values. */
function fromDataItem<T>(kind: string, item: Record<string, AttributeValue>, schema: z.ZodMiniType<T>): T {
  const key = item.id?.S ?? '?';
  let raw: unknown;
  try {
    raw = JSON.parse(item.data?.S ?? '');
  } catch {
    throw new Error(`${kind} row ${key} is invalid (data is not JSON)`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new Error(`${kind} row ${key} is invalid (${issues(r.error)})`);
  return r.data;
}

export const fromDayItem = (item: Record<string, AttributeValue>): DayRow => fromDataItem('DAY', item, DayRowSchema);

// ---- what a summary line adds to the statistics ----

export interface Contribution {
  /** the line's own time: a row is only counted while it still holds this line */
  at: string;
  counts: Partial<DayCounts>;
  usage?: DayUsage;
}

/**
 * What one summary line adds to its `DAY` row and to `TOTAL`: the only place with these rules, so the daily chart and
 * the totals agree. Undefined when it adds nothing:
 * - deploy smoke tests (a crawler dry run, a processor batch without records) and reports;
 * - a crawler `run failed`: Lambda retries the run under the same request id and the retry's `run finished` counts.
 *
 * A failed batch adds its usage only: the tokens are spent, the jobs count when SQS delivers the batch again.
 */
export function contribution(from: Run | RunPatch): Contribution | undefined {
  const c = 'crawler' in from ? from.crawler : undefined;
  const b = 'processor' in from ? from.processor : undefined;
  if (c) {
    if (c.dryRun || !c.ok) return undefined;
    return {
      at: c.at,
      counts: { fetched: c.fetched, matched: c.matched, enqueued: c.enqueued, failedBoards: c.failedBoards },
    };
  }
  if (!b || b.received === 0) return undefined;
  return {
    at: b.at,
    counts: b.ok ? { written: b.written, aiScored: b.aiScored } : {},
    usage: { inputTokens: b.inputTokens, outputTokens: b.outputTokens, costUsd: b.costUsd },
  };
}

// ---- TOTAL: one row, all-time counters (only ever ADDed to) and the 7-day Lambda statistics ----

export const TOTAL_KEY: Record<string, AttributeValue> = { kind: S('TOTAL'), id: S('all') };

export interface Total {
  counts: DayCounts;
  usage: DayUsage;
  /** as last stored; undefined before the first rebuild */
  lambdas?: DashboardLambdas;
}

/** The counters one line adds, by attribute name. */
export function totalAdds({ counts, usage }: Contribution): Record<string, AttributeValue> {
  const adds: Record<string, number | undefined> = {
    fetched: counts.fetched,
    matched: counts.matched,
    enqueued: counts.enqueued,
    written: counts.written,
    ai_scored: counts.aiScored,
    failed_boards: counts.failedBoards,
    input_tokens: usage?.inputTokens,
    output_tokens: usage?.outputTokens,
    cost_usd: usage?.costUsd,
  };
  return Object.fromEntries(Object.entries(adds).flatMap(([name, n]) => (n === undefined ? [] : [[name, N(n)]])));
}

/** A counter no line has added to yet is absent: the row can start with `lambdas` alone. */
const counter = z._default(count, 0);
const TotalAttrsSchema = z.object({
  fetched: counter,
  matched: counter,
  enqueued: counter,
  written: counter,
  ai_scored: counter,
  failed_boards: counter,
  input_tokens: counter,
  output_tokens: counter,
  cost_usd: z._default(z.number().check(z.gte(0)), 0),
});

/** Undefined for anything but valid statistics: they are recomputed on every rebuild, which then stores them again. */
function storedLambdas(data: string | undefined): DashboardLambdas | undefined {
  try {
    return DashboardLambdasSchema.safeParse(JSON.parse(data ?? '')).data;
  } catch {
    return undefined;
  }
}

/** No item: nothing counted yet. Invalid counters throw: they cannot be recomputed, so they must not pass as zero. */
export function fromTotalItem(item: Record<string, AttributeValue> | undefined): Total {
  const r = TotalAttrsSchema.safeParse(plainItem(item ?? {}));
  if (!r.success) throw new Error(`TOTAL row is invalid (${issues(r.error)})`);
  const t = r.data;
  const lambdas = storedLambdas(item?.lambdas?.S);
  return {
    counts: {
      fetched: t.fetched,
      matched: t.matched,
      enqueued: t.enqueued,
      written: t.written,
      aiScored: t.ai_scored,
      failedBoards: t.failed_boards,
    },
    usage: { inputTokens: t.input_tokens, outputTokens: t.output_tokens, costUsd: t.cost_usd },
    ...(lambdas && { lambdas }),
  };
}

// ---- LAST_RUN: one row, kept when the RUN rows it was computed from expire ----

export const LAST_RUN_KEY: Record<string, AttributeValue> = { kind: S('LAST_RUN'), id: S('latest') };

/** The newest crawler run that was not a dry run, with its share of the batches that processed it. */
const LastRunSchema = z.strictObject({
  runId: nonEmpty,
  finishedAt: timestamp,
  status: z.enum(['success', 'failed']),
  counts: CountsSchema,
  usage: UsageSchema,
});
export type LastRun = z.infer<typeof LastRunSchema>;

/** `finished_at` repeats what `data` holds, for the condition that keeps an older run from replacing a newer one. */
export const toLastRunItem = (run: LastRun): Record<string, AttributeValue> => ({
  ...LAST_RUN_KEY,
  finished_at: S(run.finishedAt),
  data: S(JSON.stringify(run)),
});

export const fromLastRunItem = (item: Record<string, AttributeValue>): LastRun =>
  fromDataItem('LAST_RUN', item, LastRunSchema);
