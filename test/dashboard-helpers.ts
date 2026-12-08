import { gzipSync } from 'node:zlib';
import type { JobRow } from '../src/dashboard/jobs.ts';
import type { CrawlerLine, ProcessorLine, Report, Run } from '../src/dashboard/rows.ts';

export const CRAWLER_GROUP = '/aws/lambda/job-radar-crawler';
export const PROCESSOR_GROUP = '/aws/lambda/job-radar-processor';
export const GROUPS = { crawler: CRAWLER_GROUP, processor: PROCESSOR_GROUP };

export const CRAWLER_REQ = '8f5c2a1e-0d4b-4c1e-9f3a-2b7e6d5c4a39';
export const PROCESSOR_REQ = 'c6af9ac6-7b61-11e6-9a41-93e812345678';

// Lines as the functions write them with log_format = "JSON". The crawler's is Go slog (crawler/internal/run/run.go
// Log, with requestId from cmd/lambda); the processor's is Powertools with logger.addContext (src/handler.ts).

export const crawlerLine = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    time: '2026-12-03T07:02:05.123456789Z',
    level: 'INFO',
    msg: 'run finished',
    service: 'job-radar-crawler',
    requestId: CRAWLER_REQ,
    runId: CRAWLER_REQ,
    dryRun: false,
    fetched: 4200,
    matched: 12,
    enqueued: 12,
    failed: 2,
    invalid: 0,
    ...fields,
  });

export const processorLine = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({
    level: 'INFO',
    message: 'batch finished',
    timestamp: '2026-12-03T07:03:10.456Z',
    service: 'job-radar-processor',
    cold_start: true,
    function_arn: 'arn:aws:lambda:eu-west-2:123456789012:function:job-radar-processor',
    function_memory_size: '512',
    function_name: 'job-radar-processor',
    function_request_id: PROCESSOR_REQ,
    sampling_rate: 0,
    received: 12,
    invalid: 0,
    duplicates: 0,
    written: 5,
    aiScored: 5,
    notified: 1,
    runIds: [CRAWLER_REQ],
    byRun: [{ runId: CRAWLER_REQ, written: 5, aiScored: 5 }],
    inputTokens: 12000,
    outputTokens: 900,
    llmCostUsd: 0.00165,
    ...fields,
  });

export const reportLine = (requestId: string, metrics: Record<string, number> = {}, status = 'success') =>
  JSON.stringify({
    time: '2026-12-03T07:02:05.200Z',
    type: 'platform.report',
    record: {
      requestId,
      metrics: { durationMs: 48312.45, billedDurationMs: 48313, memorySizeMB: 256, maxMemoryUsedMB: 80, ...metrics },
      status,
    },
  });

/** 2026-12-03T07:02:05Z */
export const T0 = Date.parse('2026-12-03T07:02:05Z');

/** A CloudWatch Logs subscription delivery, as the Lambda receives it. */
export const awslogsEvent = (logGroup: string, messages: string[], messageType = 'DATA_MESSAGE', start = T0) => ({
  awslogs: {
    data: gzipSync(
      JSON.stringify({
        messageType,
        owner: '123456789012',
        logGroup,
        logStream: '2026/12/03/[$LATEST]0123456789abcdef',
        subscriptionFilters: ['job-radar-dashboard'],
        logEvents: messages.map((message, i) => ({ id: String(i), timestamp: start + i, message })),
      }),
    ).toString('base64'),
  },
});

// ---- rows as the store returns them ----

export const crawler = (over: Partial<CrawlerLine> = {}): CrawlerLine => ({
  at: '2026-12-03T07:02:05.000Z',
  ok: true,
  runId: 'run-1',
  dryRun: false,
  fetched: 4200,
  matched: 12,
  enqueued: 12,
  failedBoards: 2,
  ...over,
});

export const batch = (over: Partial<ProcessorLine> = {}): ProcessorLine => ({
  at: '2026-12-03T07:03:10.000Z',
  ok: true,
  received: 12,
  written: 5,
  aiScored: 5,
  inputTokens: 12000,
  outputTokens: 900,
  costUsd: 0.00165,
  runIds: ['run-1'],
  byRun: [{ runId: 'run-1', written: 5, aiScored: 5 }],
  ...over,
});

export const report = (over: Partial<Report> = {}): Report => ({
  at: '2026-12-03T07:02:05.000Z',
  status: 'success',
  durationMs: 48300,
  ...over,
});

export const crawlerRun = (over: Partial<Run> = {}): Run => ({
  fn: 'crawler',
  requestId: 'run-1',
  date: '2026-12-03',
  crawler: crawler(),
  report: report({ initDurationMs: 120 }),
  ...over,
});

export const processorRun = (over: Partial<Run> = {}): Run => ({
  fn: 'processor',
  requestId: 'p-1',
  date: '2026-12-03',
  processor: batch(),
  report: report({ at: '2026-12-03T07:03:10.000Z', durationMs: 9400, initDurationMs: 850 }),
  ...over,
});

export const jobRow = (over: Partial<JobRow> = {}): JobRow => ({
  id: 'greenhouse#acme#1',
  date: '2026-12-03',
  writtenAt: '2026-12-03T07:03:09.000Z',
  expiresAt: Math.floor(Date.parse('2026-12-24T07:03:09Z') / 1000),
  source: 'greenhouse',
  company: 'acme',
  title: 'Backend Engineer',
  location: 'London',
  url: 'https://jobs.example/1',
  keywordScore: 80,
  skills: ['typescript', 'aws'],
  aiScore: 72,
  recommendation: 'tailor_resume',
  advice: 'Lead with AWS.',
  ...over,
});
