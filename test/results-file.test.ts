import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ndjsonFileSink, resultsFileName } from '../src/lib/results-file.ts';
import type { ScoredJob } from '../src/sheets.ts';
import { makeJob } from './helpers.ts';

describe('resultsFileName', () => {
  it.each([
    [new Date(2026, 11, 2), 'results-02-12-2026.ndjson'],
    [new Date(2026, 0, 31), 'results-31-01-2026.ndjson'],
    [new Date(2027, 9, 5, 23, 59), 'results-05-10-2027.ndjson'],
  ])('%s -> %s', (date, want) => {
    expect(resultsFileName(date)).toBe(want);
  });
});

describe('ndjsonFileSink', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'results-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const read = async (path: string) =>
    (await readFile(path, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as ScoredJob);

  const withAi: ScoredJob = {
    job: makeJob({ id: 'a' }),
    score: 70,
    reasons: ['title: backend'],
    ai: { score: 82, recommendation: 'tailor_resume', advice: 'mention Go', gaps: ['k8s'] },
  };
  const keywordOnly: ScoredJob = { job: makeJob({ id: 'b' }), score: 50, reasons: [] };

  it('writes one line per job, with and without an AI verdict', async () => {
    const path = join(dir, 'results.ndjson');
    await ndjsonFileSink(path).append([withAi, keywordOnly]);
    expect(await read(path)).toEqual([withAi, keywordOnly]);
  });

  it('replaces the file on the next append and leaves no temp files', async () => {
    const path = join(dir, 'results.ndjson');
    const sink = ndjsonFileSink(path);
    await sink.append([withAi, keywordOnly]);
    await sink.append([keywordOnly]);
    expect(await read(path)).toEqual([keywordOnly]);
    expect(await readdir(dir)).toEqual(['results.ndjson']);
  });

  it('fails for a missing directory', async () => {
    await expect(ndjsonFileSink(join(dir, 'nope', 'r.ndjson')).append([withAi])).rejects.toThrow();
  });

  it('has no existing ids', async () => {
    expect(await ndjsonFileSink(join(dir, 'r.ndjson')).existingIds()).toEqual(new Set());
  });
});
