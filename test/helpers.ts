import type { Job, JobMatchedV1, SqsRecord } from '../src/contracts.ts';

export const makeJob = (overrides: Partial<Job> = {}): Job => ({
  source: 'greenhouse',
  company: 'acme',
  id: '1',
  title: 'Backend Engineer',
  location: 'London',
  url: 'https://jobs.example/1',
  description: '',
  updatedAt: '2026-11-26T07:00:00Z',
  ...overrides,
});

/** A job-matched v1 message, as the Go crawler sends it. */
export const makeMessage = (job: Partial<Job> = {}, score = 50): JobMatchedV1 => ({
  contract: 'job-matched',
  version: 1,
  runId: 'run-1',
  crawledAt: '2026-11-27T07:00:00Z',
  job: makeJob(job),
  match: { score, reasons: ['title: backend', 'skills: typescript'] },
});

/** An SQS record whose body is the message (or any raw string). */
export const record = (body: JobMatchedV1 | string, messageId = `m-${Math.random()}`): SqsRecord => ({
  messageId,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
