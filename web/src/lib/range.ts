import { DATA_WINDOW_DAYS, DEFAULT_RANGE, RANGES } from "./constants";
import type { DashboardCounts, DashboardDay, DashboardV1, Range, RangeDay, RangeView, Usage } from "./types";

const DAY_MS = 86_400_000;
export const RANGE_PARAM = "range";

/** "14" -> 14; anything that is not exactly one of RANGES -> DEFAULT_RANGE */
export function parseRange(value: string | null | undefined): Range {
  return RANGES.find((r) => String(r) === value) ?? DEFAULT_RANGE;
}

/** `href` with `?range=` set to `range`, or without it for DEFAULT_RANGE; other params and the hash stay */
export function rangeHref(href: string, range: Range): string {
  const url = new URL(href);
  if (range === DEFAULT_RANGE) url.searchParams.delete(RANGE_PARAM);
  else url.searchParams.set(RANGE_PARAM, String(range));
  return url.href;
}

/** `days` dates (`YYYY-MM-DD`, oldest first) ending at `endDate`; UTC arithmetic, so no DST shifts */
export function windowDates(endDate: string, days: number): string[] {
  const end = Date.parse(`${endDate}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

const zeroCounts = (): DashboardCounts => ({
  fetched: 0,
  matched: 0,
  enqueued: 0,
  written: 0,
  aiScored: 0,
  failedBoards: 0,
});

const zeroUsage = (): Usage => ({ inputTokens: 0, outputTokens: 0, costUsd: 0 });

function addCounts(into: DashboardCounts, c: DashboardCounts): void {
  into.fetched += c.fetched;
  into.matched += c.matched;
  into.enqueued += c.enqueued;
  into.written += c.written;
  into.aiScored += c.aiScored;
  into.failedBoards += c.failedBoards;
}

function sumCounts(dates: string[], byDate: Map<string, DashboardDay>): DashboardCounts {
  const sum = zeroCounts();
  for (const date of dates) {
    const day = byDate.get(date);
    if (day) addCounts(sum, day.counts);
  }
  return sum;
}

/**
 * The last `range` UTC days ending at the date of `generatedAt`, not the browser's: the backend moves its window on every
 * rebuild.
 */
export function selectRange(data: DashboardV1, range: Range): RangeView {
  const to = new Date(data.generatedAt).toISOString().slice(0, 10);
  const dates = windowDates(to, range);
  const from = dates[0];
  const byDate = new Map(data.daily.map((d) => [d.date, d]));

  const counts = zeroCounts();
  const usage = zeroUsage();
  const days = dates.map((date): RangeDay => {
    const day = byDate.get(date);
    if (!day) {
      return { date, counts: zeroCounts(), usage: zeroUsage(), hasData: false, crawler: null, processor: null };
    }
    addCounts(counts, day.counts);
    usage.inputTokens += day.usage.inputTokens;
    usage.outputTokens += day.usage.outputTokens;
    // rounded like the backend (src/dashboard/build.ts) so float noise such as 0.30000000000000004 does not reach the page
    usage.costUsd = Math.round((usage.costUsd + day.usage.costUsd) * 1e6) / 1e6;
    return {
      date,
      counts: day.counts,
      usage: day.usage,
      hasData: true,
      crawler: day.crawler,
      processor: day.processor,
    };
  });

  // The previous period is comparable only when the backend still keeps all of it and was already running on its first
  // day. A gap in `daily` is a zero day, but no entry on or before the period's start means the data begins inside it.
  // Known skew: between the midnight rebuild and the day's run, the window's last day is still empty.
  const previousDates = windowDates(to, 2 * range).slice(0, range);
  const comparable = 2 * range <= DATA_WINDOW_DAYS && data.daily.some((d) => d.date <= previousDates[0]);
  const previous = comparable ? sumCounts(previousDates, byDate) : null;

  return {
    range,
    from,
    to,
    days,
    counts,
    usage,
    previous,
    recentJobs: data.recentJobs.filter((job) => job.date >= from && job.date <= to),
  };
}
