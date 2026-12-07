import { isDeepStrictEqual } from 'node:util';
import type { DashboardV1 } from '../contracts.ts';
import { buildDashboard, buildDay, buildLambdas, lastRuns } from './build.ts';
import { ConflictError, type DashboardObjects } from './objects.ts';
import { contribution, type DayRow } from './rows.ts';
import type { DashboardStore } from './store.ts';

export interface RebuildDeps {
  store: DashboardStore;
  /** where to upload; without it nothing is written: no table rows, no upload (the local command) */
  objects?: DashboardObjects;
  now?: () => Date;
}

export interface RebuildResult {
  doc: DashboardV1;
  /** 1, or 2 when another rebuild uploaded first */
  attempts: number;
  /** the recomputed dates whose `DAY` row changed and was written */
  daysWritten: string[];
  /** the recomputed dates that have nothing to count any more: their `DAY` row was deleted */
  daysRemoved: string[];
  lastRunWritten: boolean;
  lambdasWritten: boolean;
  /** lines an earlier invocation merged but could not add to `TOTAL`, added now */
  recounted: number;
  /** why such lines could still not be added; the next rebuild tries again */
  countFailures: unknown[];
  runs: number;
  jobs: number;
  days: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 2;

/**
 * docs/dashboard.md "Rules for building the JSON", steps 1–5. Of the `DAY` rows only today's and yesterday's
 * (UTC) are recomputed; older ones are final. On a conflicting upload the whole rebuild runs once more; a second
 * conflict throws and Lambda's async retry tries again later.
 */
export async function rebuild(deps: RebuildDeps): Promise<RebuildResult> {
  const { store, objects, now = () => new Date() } = deps;
  let recounted = 0;
  for (let attempt = 1; ; attempt++) {
    const at = now();
    // 1. the ETag first: anything uploaded after this point makes the upload below fail, never lose data
    const etag = objects ? await objects.etag() : undefined;
    const dates = [new Date(at.getTime() - DAY_MS), at].map((d) => d.toISOString().slice(0, 10));
    const [runs, jobs, stored, recent, readTotal, storedLastRun] = await Promise.all([
      store.runs(),
      store.jobs(),
      store.days(),
      store.daysFrom(dates[0] as string),
      store.total(),
      store.lastRun(),
    ]);

    // lines whose counting failed in every attempt of their delivery: TOTAL would miss them for good once the RUN rows
    // expire. A failure here does not hold up the page
    const missed = objects ? runs.filter((r) => r.countedAt === undefined && contribution(r)) : [];
    const recount = missed.length > 0 ? await store.countRuns(missed) : { counted: 0, failures: [] };
    recounted += recount.counted;
    const total = missed.length > 0 ? await store.total() : readTotal;

    // the dates to recompute come only from the strongly consistent read: a lagging replica can miss a row, hold an
    // older one, or still show one that was deleted
    const older = stored.filter((d) => d.date < (dates[0] as string));
    const byDate = new Map([...older, ...recent].map((d) => [d.date, d]));

    // 2. recompute from the source rows; a row is written only when it differs from the stored one (a write is ~2 WCU)
    const changed: DayRow[] = [];
    const removed: string[] = [];
    for (const date of dates) {
      const day = buildDay(date, runs);
      if (isDeepStrictEqual(byDate.get(date), day)) continue;
      // the recomputed rows win
      if (day) {
        changed.push(day);
        byDate.set(date, day);
      } else {
        removed.push(date); // what looked like a crash was a smoke test
        byDate.delete(date);
      }
    }
    const lambdas = buildLambdas(runs, at);
    const lambdasChanged = !isDeepStrictEqual(total.lambdas, lambdas);
    const lastRun = lastRuns(runs, storedLastRun);

    let lastRunWritten = false;
    if (objects) {
      // a newer last run stored since the read is another rebuild's: the conditional upload makes one of the two run again
      [lastRunWritten] = await Promise.all([
        lastRun.store && !isDeepStrictEqual(lastRun.store, storedLastRun)
          ? store.putLastRun(lastRun.store, storedLastRun)
          : false,
        lambdasChanged ? store.setLambdas(lambdas) : undefined,
        ...changed.map((d) => store.putDay(d)),
        ...removed.map((date) => store.deleteDay(date)),
      ]);
    }

    // 3., 4. the page's document
    const doc = buildDashboard({ total, lastRun: lastRun.show, lambdas, days: [...byDate.values()], jobs, now: at });
    const result = {
      doc,
      attempts: attempt,
      daysWritten: objects ? changed.map((d) => d.date) : [],
      daysRemoved: objects ? removed : [],
      lastRunWritten,
      lambdasWritten: objects !== undefined && lambdasChanged,
      recounted,
      countFailures: recount.failures,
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
