import { type DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { DASHBOARD_LIMITS } from '../src/contracts.ts';
import { dynamoDashboardJobs, fromJobItem, skillsFromReasons, toJobItem } from '../src/dashboard/jobs.ts';
import type { ScoredJob } from '../src/sheets.ts';
import { makeJob } from './helpers.ts';

const NOW = new Date('2026-12-03T07:02:10Z');
const scored = (overrides: Partial<ScoredJob> = {}): ScoredJob => ({
  job: makeJob(),
  score: 80,
  reasons: ['title: backend', 'skills: typescript, aws'],
  ...overrides,
});
const verdict = { score: 72, recommendation: 'tailor_resume' as const, advice: 'Lead with AWS.', gaps: ['Kafka'] };

describe('toJobItem', () => {
  it('writes the public fields, the date and a 21-day TTL', () => {
    expect(toJobItem(scored({ ai: verdict }), NOW)).toEqual({
      kind: { S: 'JOB' },
      id: { S: 'greenhouse#acme#1' },
      date: { S: '2026-12-03' },
      written_at: { S: '2026-12-03T07:02:10.000Z' },
      expires_at: { N: String(Date.parse('2026-12-24T07:02:10Z') / 1000) },
      source: { S: 'greenhouse' },
      company: { S: 'acme' },
      title: { S: 'Backend Engineer' },
      location: { S: 'London' },
      url: { S: 'https://jobs.example/1' },
      keyword_score: { N: '80' },
      skills: { L: [{ S: 'typescript' }, { S: 'aws' }] },
      ai_score: { N: '72' },
      recommendation: { S: 'tailor_resume' },
      advice: { S: 'Lead with AWS.' },
    });
  });

  it('never stores the gaps or the description', () => {
    const item = toJobItem(scored({ job: makeJob({ description: 'secret sauce' }), ai: verdict }), NOW);
    expect(JSON.stringify(item)).not.toContain('Kafka');
    expect(JSON.stringify(item)).not.toContain('secret sauce');
  });

  it('leaves the AI attributes out when the job has no verdict', () => {
    const item = toJobItem(scored(), NOW);
    expect(item).not.toHaveProperty('ai_score');
    expect(item).not.toHaveProperty('recommendation');
    expect(item).not.toHaveProperty('advice');
  });

  it('cuts long text to the dashboard limits in code points', () => {
    const emoji = '😀'; // two UTF-16 units, one code point
    const item = toJobItem(
      scored({
        job: makeJob({ title: emoji.repeat(DASHBOARD_LIMITS.jobText + 5) }),
        ai: { ...verdict, advice: 'a'.repeat(DASHBOARD_LIMITS.advice + 1) },
      }),
      NOW,
    );
    expect(item.title?.S).toBe(emoji.repeat(DASHBOARD_LIMITS.jobText));
    expect(item.advice?.S).toHaveLength(DASHBOARD_LIMITS.advice);
  });
});

describe('skillsFromReasons', () => {
  it.each([
    [
      ['title: backend', 'skills: typescript, rest apis'],
      ['typescript', 'rest apis'],
    ],
    // defensive: the crawler rejects a job that matches no skill, so it never sends an empty entry
    [['title: backend', 'skills: '], []],
    [['title: backend'], []],
    [[], []],
  ])('%j -> %j', (reasons, expected) => {
    expect(skillsFromReasons(reasons)).toEqual(expected);
  });
});

describe('dynamoDashboardJobs', () => {
  const fakeClient = (failOn?: string) => {
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof PutItemCommand && command.input.Item?.id?.S === failOn) throw new Error('throttled');
      return {};
    });
    return { client: { send } as unknown as Pick<DynamoDBClient, 'send'>, send };
  };
  const jobs = ['1', '2', '3'].map((id) => scored({ job: makeJob({ id }) }));

  it('puts one JOB row per job into the dashboard table', async () => {
    const { client, send } = fakeClient();
    await dynamoDashboardJobs({ client, tableName: 'dash', now: () => NOW }).record(jobs);

    const puts = send.mock.calls.map(([c]) => c as PutItemCommand);
    expect(puts.every((c) => c instanceof PutItemCommand && c.input.TableName === 'dash')).toBe(true);
    expect(puts.map((c) => c.input.Item?.id?.S)).toEqual([
      'greenhouse#acme#1',
      'greenhouse#acme#2',
      'greenhouse#acme#3',
    ]);
    expect(puts[0]?.input.ConditionExpression).toBeUndefined(); // a redelivered job overwrites its own row
  });

  it('tries every job, then throws naming how many failed', async () => {
    const { client, send } = fakeClient('greenhouse#acme#2');
    const err = await dynamoDashboardJobs({ client, tableName: 'dash' })
      .record(jobs)
      .catch((e: unknown) => e);

    expect(send).toHaveBeenCalledTimes(3);
    expect(err).toBeInstanceOf(AggregateError);
    expect((err as AggregateError).message).toBe('dashboard: 1 of 3 writes failed (throttled)');
  });

  it('gives up on a put that hangs once its timeout passes', async () => {
    // a dead socket: answers only when the request is aborted, the way the SDK does
    const send = vi.fn(
      (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
        new Promise((_, reject) => {
          options?.abortSignal?.addEventListener('abort', () => reject(new Error('Request aborted')));
        }),
    );
    const client = { send } as unknown as Pick<DynamoDBClient, 'send'>;
    const err = await dynamoDashboardJobs({ client, tableName: 'dash', timeoutMs: 10 })
      .record(jobs.slice(0, 1))
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AggregateError);
    expect((err as AggregateError).message).toBe('dashboard: 1 of 1 writes failed (Request aborted)');
  });

  it('does nothing for no jobs', async () => {
    const { client, send } = fakeClient();
    await dynamoDashboardJobs({ client, tableName: 'dash' }).record([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('fromJobItem', () => {
  it('reads back what toJobItem wrote, with nulls when there is no verdict', () => {
    const withAi = fromJobItem(toJobItem(scored({ ai: verdict }), NOW));
    expect(withAi).toEqual({
      id: 'greenhouse#acme#1',
      date: '2026-12-03',
      writtenAt: '2026-12-03T07:02:10.000Z',
      expiresAt: Date.parse('2026-12-24T07:02:10Z') / 1000,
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
    });
    expect(fromJobItem(toJobItem(scored(), NOW))).toMatchObject({ aiScore: null, recommendation: null, advice: null });
  });

  it('rejects a row it could not have written, naming paths only', () => {
    const item = toJobItem(scored({ ai: verdict }), NOW);
    item.recommendation = { S: 'hire_now' };
    expect(() => fromJobItem(item)).toThrow('JOB row greenhouse#acme#1 is invalid (recommendation: invalid_value)');
  });
});
