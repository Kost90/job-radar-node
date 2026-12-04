import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import * as z from 'zod/mini';
import { plainItem } from '../lib/dynamo-item.ts';

/**
 * `RUN` and `DAY` rows of the job-radar-dashboard table (docs/dashboard.md). Only the dashboard Lambda writes
 * and reads them; every row read back is checked here, at the boundary.
 */

export const FUNCTIONS = ['crawler', 'processor'] as const;
export type Fn = (typeof FUNCTIONS)[number];

/** `RUN` rows live as long as `JOB` rows: a `DAY` row is never recomputed from rows that have partly expired. */
export const DASHBOARD_RUN_TTL_DAYS = 21;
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

/** The attribute that dates a patch's part: a part is only replaced by a newer one. */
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
  const { fn, request_id: requestId, date } = base.data;
  const run: Run = { fn, requestId, date };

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

// ---- DAY: one per UTC date, kept forever; sums and counts, never averages, so days merge exactly ----

const msOrNull = z.nullable(z.number().check(z.gte(0)));

/** Times in ms. `last` is the value of the day's latest invocation that has one. */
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
  /** jobs written that day per skill, aliases merged */
  skills: z.record(nonEmpty, z.int().check(z.gte(1))),
  /** the day's last crawler run that was not a dry run, with the batches that processed it */
  lastRun: z.nullable(
    z.strictObject({
      runId: nonEmpty,
      finishedAt: timestamp,
      status: z.enum(['success', 'failed']),
      counts: CountsSchema,
      usage: UsageSchema,
    }),
  ),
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
});

export function fromDayItem(item: Record<string, AttributeValue>): DayRow {
  const key = item.id?.S ?? '?';
  let raw: unknown;
  try {
    raw = JSON.parse(item.data?.S ?? '');
  } catch {
    throw new Error(`DAY row ${key} is invalid (data is not JSON)`);
  }
  const r = DayRowSchema.safeParse(raw);
  if (!r.success) throw new Error(`DAY row ${key} is invalid (${issues(r.error)})`);
  return r.data;
}
