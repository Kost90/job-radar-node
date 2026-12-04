import { isDeepStrictEqual } from 'node:util';
import type { DashboardV1 } from '../contracts.ts';
import { buildDashboard, buildDay } from './build.ts';
import { ConflictError, type DashboardObjects } from './objects.ts';
import type { DayRow } from './rows.ts';
import type { DashboardStore } from './store.ts';

export interface RebuildDeps {
  store: DashboardStore;
  /** where to upload; without it nothing is written: no `DAY` rows, no upload (the local command) */
  objects?: DashboardObjects;
  now?: () => Date;
}

export interface RebuildResult {
  doc: DashboardV1;
  /** 1, or 2 when another rebuild uploaded first */
  attempts: number;
  /** the recomputed dates whose `DAY` row changed and was written */
  daysWritten: string[];
  runs: number;
  jobs: number;
  days: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 2;

/**
 * docs/dashboard.md "Rules for building the JSON", steps 1–5. Only today and yesterday (UTC) are recomputed; older
 * `DAY` rows are final. On a conflicting upload the whole rebuild runs once more; a second conflict throws and Lambda's
 * async retry tries again later.
 */
export async function rebuild(deps: RebuildDeps): Promise<RebuildResult> {
  const { store, objects, now = () => new Date() } = deps;
  for (let attempt = 1; ; attempt++) {
    const at = now();
    // 1. the ETag first: anything uploaded after this point makes the upload below fail, never lose data
    const etag = objects ? await objects.etag() : undefined;
    const dates = [new Date(at.getTime() - DAY_MS), at].map((d) => d.toISOString().slice(0, 10));
    const [runs, jobs, stored, recent] = await Promise.all([
      store.runs(),
      store.jobs(),
      store.days(),
      store.daysFrom(dates[0] as string),
    ]);
    // the eventually consistent read of every row, corrected by the strongly consistent read of the two newest
    const byDate = new Map(stored.map((d) => [d.date, d]));
    for (const d of recent) byDate.set(d.date, d);

    // 2. today and yesterday from the source rows; a row is written only when it differs from the stored one (a
    // write is ~2 WCU). Compared with the consistent read: a lagging replica could hide an older row and skip its fix.
    const changed: DayRow[] = [];
    for (const date of dates) {
      const day = buildDay(date, runs, jobs);
      if (!day) continue;
      if (!isDeepStrictEqual(byDate.get(date), day)) changed.push(day); // a consistent value for these dates
      // 3. the recomputed rows win
      byDate.set(date, day);
    }
    if (objects) await Promise.all(changed.map((d) => store.putDay(d)));

    // 4. every DAY row and the newest jobs
    const doc = buildDashboard({ days: [...byDate.values()], jobs, now: at });
    const result = {
      doc,
      attempts: attempt,
      daysWritten: objects ? changed.map((d) => d.date) : [],
      runs: runs.length,
      jobs: jobs.length,
      days: byDate.size,
    };
    if (!objects) return result;

    // 5. conditional upload
    try {
      await objects.put(JSON.stringify(doc), etag);
      return result;
    } catch (err) {
      if (!(err instanceof ConflictError) || attempt >= MAX_ATTEMPTS) throw err;
    }
  }
}
