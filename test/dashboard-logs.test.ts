import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeAwsLogs, parseLogEvent, patchesFromEnvelope } from '../src/dashboard/logs.ts';
import {
  awslogsEvent,
  CRAWLER_GROUP,
  CRAWLER_REQ,
  crawlerLine,
  GROUPS,
  PROCESSOR_GROUP,
  PROCESSOR_REQ,
  processorLine,
  reportLine,
  T0,
} from './dashboard-helpers.ts';

const AT = new Date(T0).toISOString();
const event = (message: string) => ({ timestamp: T0, message });

describe('parseLogEvent', () => {
  it('reads the crawler summary line', () => {
    expect(parseLogEvent('crawler', event(crawlerLine()))).toEqual({
      kind: 'patch',
      patch: {
        fn: 'crawler',
        requestId: CRAWLER_REQ,
        at: AT,
        crawler: {
          at: AT,
          ok: true,
          runId: CRAWLER_REQ,
          dryRun: false,
          fetched: 4200,
          matched: 12,
          enqueued: 12,
          failedBoards: 2,
        },
      },
    });
  });

  it('marks run failed and batch failed as not ok', () => {
    const run = parseLogEvent('crawler', event(crawlerLine({ msg: 'run failed', level: 'ERROR', error: 'x' })));
    const batch = parseLogEvent('processor', event(processorLine({ message: 'batch failed', error: 'x' })));
    expect(run.kind === 'patch' && 'crawler' in run.patch && run.patch.crawler.ok).toBe(false);
    expect(batch.kind === 'patch' && 'processor' in batch.patch && batch.patch.processor.ok).toBe(false);
  });

  it('reads the processor summary line', () => {
    expect(parseLogEvent('processor', event(processorLine()))).toEqual({
      kind: 'patch',
      patch: {
        fn: 'processor',
        requestId: PROCESSOR_REQ,
        at: AT,
        processor: {
          at: AT,
          ok: true,
          received: 12,
          written: 5,
          aiScored: 5,
          inputTokens: 12000,
          outputTokens: 900,
          costUsd: 0.00165,
          runIds: [CRAWLER_REQ],
          byRun: [{ runId: CRAWLER_REQ, written: 5, aiScored: 5 }],
        },
      },
    });
  });

  it('reads a processor line from before byRun was logged', () => {
    const line = JSON.parse(processorLine()) as Record<string, unknown>;
    delete line.byRun;
    const r = parseLogEvent('processor', event(JSON.stringify(line)));
    expect(r.kind === 'patch' && 'processor' in r.patch && r.patch.processor).not.toHaveProperty('byRun');
  });

  it.each([
    ['a cold start', { initDurationMs: 120.5 }, { initDurationMs: 120.5 }],
    ['a warm start', {}, {}],
  ])('reads platform.report on %s', (_, metrics, expected) => {
    expect(parseLogEvent('crawler', event(reportLine(CRAWLER_REQ, metrics)))).toEqual({
      kind: 'patch',
      patch: {
        fn: 'crawler',
        requestId: CRAWLER_REQ,
        at: AT,
        report: { at: AT, status: 'success', durationMs: 48312.45, ...expected },
      },
    });
  });

  it('keeps a report status other than success', () => {
    const r = parseLogEvent('processor', event(reportLine(PROCESSOR_REQ, {}, 'timeout')));
    expect(r.kind === 'patch' && 'report' in r.patch && r.patch.report.status).toBe('timeout');
  });

  it('unwraps a line the runtime wrapped in its own JSON', () => {
    const wrapped = JSON.stringify({
      timestamp: '2026-12-03T07:02:05Z',
      level: 'INFO',
      requestId: PROCESSOR_REQ,
      message: processorLine(),
    });
    expect(parseLogEvent('processor', event(wrapped)).kind).toBe('patch');
  });

  it('tolerates the trailing newline of stdout', () => {
    expect(parseLogEvent('crawler', event(`${crawlerLine()}\n`)).kind).toBe('patch');
  });

  it.each([
    ['plain text', 'START RequestId: abc Version: $LATEST'],
    ['a JSON array', '[1,2]'],
    ['a crawler warning', JSON.stringify({ level: 'WARN', msg: 'company failed', ats: 'ashby', slug: 'x' })],
    ['platform.start', JSON.stringify({ type: 'platform.start', record: { requestId: 'r' } })],
    ['a processor warning', JSON.stringify({ level: 'WARN', message: 'dashboard: 1 of 2 writes failed' })],
    // a summary line of the other function: the log group decides which lines count
    ['the processor line in the crawler group', processorLine()],
  ])('skips %s', (_, message) => {
    expect(parseLogEvent('crawler', event(message))).toEqual({ kind: 'skipped' });
  });

  it('reports a summary line whose shape changed, with paths only', () => {
    const r = parseLogEvent('crawler', event(crawlerLine({ fetched: 'many', runId: 'secret-value' })));
    expect(r).toEqual({ kind: 'invalid', error: 'crawler run finished: fetched: invalid_type' });
  });

  it('reports a malformed platform.report', () => {
    const r = parseLogEvent('crawler', event(JSON.stringify({ type: 'platform.report', record: {} })));
    expect(r.kind).toBe('invalid');
  });
});

describe('decodeAwsLogs and patchesFromEnvelope', () => {
  it('decodes a subscription delivery and keeps the lines that count', () => {
    const { awslogs } = awslogsEvent(CRAWLER_GROUP, [
      reportLine(CRAWLER_REQ, { initDurationMs: 120 }),
      'not json',
      crawlerLine(),
      crawlerLine({ fetched: -1 }),
    ]);
    const result = patchesFromEnvelope(decodeAwsLogs(awslogs.data), GROUPS);
    expect(result).toMatchObject({ fn: 'crawler', events: 4, skipped: 1 });
    expect(result.patches.map((p) => Object.keys(p).at(-1))).toEqual(['report', 'crawler']);
    expect(result.invalid).toEqual(['crawler run finished: fetched: too_small']);
  });

  it('gives the processor group the processor parser', () => {
    const { awslogs } = awslogsEvent(PROCESSOR_GROUP, [processorLine()]);
    expect(patchesFromEnvelope(decodeAwsLogs(awslogs.data), GROUPS).patches[0]).toMatchObject({ fn: 'processor' });
  });

  it.each([
    ['a control message', CRAWLER_GROUP, 'CONTROL_MESSAGE', 'crawler'],
    ['an unknown log group', '/aws/lambda/other', 'DATA_MESSAGE', undefined],
  ])('takes nothing from %s', (_, group, messageType, fn) => {
    const { awslogs } = awslogsEvent(group, [crawlerLine()], messageType);
    expect(patchesFromEnvelope(decodeAwsLogs(awslogs.data), GROUPS)).toEqual({
      fn,
      events: 1,
      patches: [],
      skipped: 0,
      invalid: [],
    });
  });

  it.each([
    ['not base64 gzip', 'bm90IGd6aXA='],
    ['gzip that is not JSON', gzipSync('nope').toString('base64')],
  ])('rejects data that is %s', (_, data) => {
    expect(() => decodeAwsLogs(data)).toThrow('awslogs.data is not base64 gzip JSON');
  });

  it('rejects JSON that is not an envelope', () => {
    expect(() => decodeAwsLogs(gzipSync('{"logEvents":1}').toString('base64'))).toThrow();
  });
});
