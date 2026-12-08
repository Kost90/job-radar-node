import { gunzipSync } from 'node:zlib';
import * as z from 'zod/mini';
import type { Fn, RunPatch } from './rows.ts';

/**
 * CloudWatch Logs subscription filters deliver `{"awslogs":{"data":"<base64 gzip JSON>"}}`. Each log event's
 * message is one line the function wrote: JSON in both functions (log_format = "JSON").
 * Lines are matched by their summary message and parsed; their content is never logged.
 */

const EnvelopeSchema = z.object({
  messageType: z.string(),
  logGroup: z.string(),
  logEvents: z.array(z.object({ id: z.string(), timestamp: z.number(), message: z.string() })),
});
export type LogsEnvelope = z.infer<typeof EnvelopeSchema>;
export type LogEvent = LogsEnvelope['logEvents'][number];

export function decodeAwsLogs(data: string): LogsEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(gunzipSync(Buffer.from(data, 'base64')).toString('utf8'));
  } catch {
    throw new Error('awslogs.data is not base64 gzip JSON');
  }
  return EnvelopeSchema.parse(raw);
}

const count = z.int().check(z.gte(0));
const nonEmpty = z.string().check(z.minLength(1));
const CRAWLER_MESSAGES = ['run finished', 'run failed'] as const;
const PROCESSOR_MESSAGES = ['batch finished', 'batch failed'] as const;

/** Go slog JSON from crawler/internal/run/run.go Log(); `requestId` comes from the Lambda's logger.With. */
const CrawlerLineSchema = z.object({
  msg: z.enum(CRAWLER_MESSAGES),
  requestId: nonEmpty,
  runId: nonEmpty,
  dryRun: z.boolean(),
  fetched: count,
  matched: count,
  enqueued: count,
  failed: count,
});

/** Powertools Logger JSON from src/handler.ts; `function_request_id` comes from logger.addContext. */
const ProcessorLineSchema = z.object({
  message: z.enum(PROCESSOR_MESSAGES),
  function_request_id: nonEmpty,
  received: count,
  written: count,
  aiScored: count,
  inputTokens: count,
  outputTokens: count,
  llmCostUsd: z.number().check(z.gte(0)),
  runIds: z.array(z.string()),
  /** optional: lines from before the processor logged it */
  byRun: z.optional(z.array(z.object({ runId: nonEmpty, written: count, aiScored: count }))),
});

/** Lambda's system log in JSON format. */
const ReportSchema = z.object({
  type: z.literal('platform.report'),
  record: z.object({
    requestId: nonEmpty,
    status: nonEmpty,
    metrics: z.object({
      durationMs: z.number().check(z.gte(0)),
      initDurationMs: z.optional(z.number().check(z.gte(0))),
    }),
  }),
});

export type ParsedEvent =
  | { kind: 'patch'; patch: RunPatch }
  /** not a line the dashboard reads: warnings, `company failed`, platform.start, plain text */
  | { kind: 'skipped' }
  /** a summary line or report whose shape changed: paths and issue codes only */
  | { kind: 'invalid'; error: string };

const objectOf = (s: string): Record<string, unknown> | undefined => {
  try {
    const v: unknown = JSON.parse(s);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The line as an object. If the runtime wrapped an application's JSON line in its own
 * `{"timestamp","level","requestId","message":"<line>"}`, the inner line is used.
 */
function lineObject(message: string): Record<string, unknown> | undefined {
  const outer = objectOf(message.trim());
  if (!outer) return undefined;
  const inner = typeof outer.message === 'string' && outer.message.trimStart().startsWith('{');
  return (inner && objectOf((outer.message as string).trim())) || outer;
}

const invalid = (what: string, e: z.core.$ZodError): ParsedEvent => ({
  kind: 'invalid',
  error: `${what}: ${e.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.code}`)
    .join('; ')}`,
});

export function parseLogEvent(fn: Fn, event: Pick<LogEvent, 'timestamp' | 'message'>): ParsedEvent {
  const line = lineObject(event.message);
  if (!line) return { kind: 'skipped' };
  const at = new Date(event.timestamp).toISOString();

  if (line.type === 'platform.report') {
    const r = ReportSchema.safeParse(line);
    if (!r.success) return invalid(`${fn} platform.report`, r.error);
    const { requestId, status, metrics } = r.data.record;
    return {
      kind: 'patch',
      patch: {
        fn,
        requestId,
        at,
        report: {
          at,
          status,
          durationMs: metrics.durationMs,
          ...(metrics.initDurationMs !== undefined && { initDurationMs: metrics.initDurationMs }),
        },
      },
    };
  }

  if (fn === 'crawler' && CRAWLER_MESSAGES.some((m) => m === line.msg)) {
    const r = CrawlerLineSchema.safeParse(line);
    if (!r.success) return invalid(`crawler ${String(line.msg)}`, r.error);
    const l = r.data;
    return {
      kind: 'patch',
      patch: {
        fn,
        requestId: l.requestId,
        at,
        crawler: {
          at,
          ok: l.msg === 'run finished',
          runId: l.runId,
          dryRun: l.dryRun,
          fetched: l.fetched,
          matched: l.matched,
          enqueued: l.enqueued,
          failedBoards: l.failed,
        },
      },
    };
  }

  if (fn === 'processor' && PROCESSOR_MESSAGES.some((m) => m === line.message)) {
    const r = ProcessorLineSchema.safeParse(line);
    if (!r.success) return invalid(`processor ${String(line.message)}`, r.error);
    const l = r.data;
    return {
      kind: 'patch',
      patch: {
        fn,
        requestId: l.function_request_id,
        at,
        processor: {
          at,
          ok: l.message === 'batch finished',
          received: l.received,
          written: l.written,
          aiScored: l.aiScored,
          inputTokens: l.inputTokens,
          outputTokens: l.outputTokens,
          costUsd: l.llmCostUsd,
          runIds: l.runIds,
          ...(l.byRun && { byRun: l.byRun.map(({ runId, written, aiScored }) => ({ runId, written, aiScored })) }),
        },
      },
    };
  }

  return { kind: 'skipped' };
}

export interface LogGroups {
  crawler: string;
  processor: string;
}

export interface EnvelopeResult {
  /** the function the log group belongs to; undefined for a group the dashboard does not know */
  fn: Fn | undefined;
  events: number;
  patches: RunPatch[];
  skipped: number;
  invalid: string[];
}

/** CONTROL_MESSAGE (sent when a subscription is created) and unknown log groups give no patches. */
export function patchesFromEnvelope(envelope: LogsEnvelope, groups: LogGroups): EnvelopeResult {
  const fn =
    envelope.logGroup === groups.crawler ? 'crawler' : envelope.logGroup === groups.processor ? 'processor' : undefined;
  const result: EnvelopeResult = { fn, events: envelope.logEvents.length, patches: [], skipped: 0, invalid: [] };
  if (envelope.messageType !== 'DATA_MESSAGE' || !fn) return result;
  for (const event of envelope.logEvents) {
    const parsed = parseLogEvent(fn, event);
    if (parsed.kind === 'patch') result.patches.push(parsed.patch);
    else if (parsed.kind === 'skipped') result.skipped++;
    else result.invalid.push(parsed.error);
  }
  return result;
}
