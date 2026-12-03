// Local runs only (src/local.ts): the dry-run "sheet" is an NDJSON file. Never imported by the Lambda handler.
import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { JobSink, ScoredJob } from '../sheets.ts';

const pad = (n: number) => String(n).padStart(2, '0');

/** results-dd-mm-yyyy.ndjson, by the local date */
export const resultsFileName = (now: Date): string =>
  `results-${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}.ndjson`;

/**
 * Writes the scored jobs as NDJSON, one `{ job, score, reasons, ai }` per line. Each append replaces the file
 * (temp file + rename): every dry run starts with an empty in-memory seen store, so appending would only
 * duplicate a same-day rerun.
 */
export function ndjsonFileSink(path: string): JobSink {
  return {
    existingIds: async () => new Set(),
    async append(jobs: ScoredJob[]) {
      const tmp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
      try {
        await writeFile(tmp, jobs.map((j) => `${JSON.stringify(j)}\n`).join(''), 'utf8');
        await rename(tmp, path);
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
    },
  };
}
