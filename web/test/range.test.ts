import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RANGES } from "../src/lib/constants";
import { parseRange, rangeHref, selectRange, windowDates } from "../src/lib/range";
import { DashboardV1Schema } from "../src/lib/schema";
import type { DashboardCounts, DashboardDay, DashboardJob, DashboardV1 } from "../src/lib/types";

describe("parseRange", () => {
  it.each([
    ["7", 7],
    ["14", 14],
    ["21", 21],
    [null, 7],
    [undefined, 7],
    ["", 7],
    ["30", 7],
    ["abc", 7],
    ["7.0", 7],
    [" 14", 7],
  ])("%j -> %i", (value, expected) => {
    expect(parseRange(value)).toBe(expected);
  });
});

describe("windowDates", () => {
  it.each([
    ["2026-12-07", 1, ["2026-12-07"]],
    ["2026-12-02", 3, ["2026-11-30", "2026-12-01", "2026-12-02"]],
    ["2027-01-01", 2, ["2026-12-31", "2027-01-01"]],
    ["2028-03-01", 2, ["2028-02-29", "2028-03-01"]],
  ])("%s, %i days", (end, days, expected) => {
    expect(windowDates(end, days)).toEqual(expected);
  });
});

describe("rangeHref", () => {
  it.each([
    ["https://x.dev/", 14, "https://x.dev/?range=14"],
    ["https://x.dev/?range=14", 21, "https://x.dev/?range=21"],
    ["https://x.dev/?range=14", 7, "https://x.dev/"],
    ["https://x.dev/", 7, "https://x.dev/"],
    ["https://x.dev/?a=1&range=21#jobs", 14, "https://x.dev/?a=1&range=14#jobs"],
    ["https://x.dev/?a=1&range=21#jobs", 7, "https://x.dev/?a=1#jobs"],
  ] as const)("%s, %iD -> %s", (href, range, expected) => {
    expect(rangeHref(href, range)).toBe(expected);
  });

  it("round-trips through parseRange", () => {
    for (const range of RANGES) {
      expect(parseRange(new URL(rangeHref("https://x.dev/", range)).searchParams.get("range"))).toBe(range);
    }
  });
});

const counts = (n: number): DashboardCounts => ({
  fetched: n * 100,
  matched: n * 10,
  enqueued: n * 10,
  written: n,
  aiScored: n,
  failedBoards: 0,
});

const lambda = {
  invocations: 1,
  failed: 0,
  coldStartSec: { last: null, min: null, max: null, avg: null },
  durationSec: { last: 1, min: 1, max: 1, avg: 1 },
};

const day = (date: string, n: number): DashboardDay => ({
  date,
  counts: counts(n),
  usage: { inputTokens: n * 1000, outputTokens: n * 100, costUsd: n * 0.25 },
  crawler: lambda,
  processor: lambda,
});

const job = (date: string, title: string): DashboardJob => ({
  date,
  source: "greenhouse",
  company: "Acme",
  title,
  location: "London",
  url: "https://example.com/job",
  keywordScore: 60,
  aiScore: null,
  recommendation: null,
  advice: null,
  skills: [],
});

// 21 days 2026-11-17 .. 2026-12-07 with n = day of month, except the gaps 11-21 and 12-04
const daily = windowDates("2026-12-07", 21)
  .filter((d) => d !== "2026-11-21" && d !== "2026-12-04")
  .map((d) => day(d, Number(d.slice(8))));

const data = (overrides: Partial<DashboardV1> = {}): DashboardV1 => ({
  contract: "dashboard",
  version: 1,
  generatedAt: "2026-12-07T07:02:10Z",
  totals: counts(1000),
  lastRun: null,
  lambdas: { crawler: lambda, processor: lambda },
  ai: {
    lastRun: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    total: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  },
  recentJobs: [job("2026-12-07", "a"), job("2026-12-01", "b"), job("2026-11-30", "c"), job("2026-11-20", "d")],
  skills: [],
  daily,
  ...overrides,
});

describe("selectRange", () => {
  it("covers the last 7 UTC days up to generatedAt, zero-filling missing dates", () => {
    const view = selectRange(data(), 7);
    expect(view.from).toBe("2026-12-01");
    expect(view.to).toBe("2026-12-07");
    expect(view.days.map((d) => d.date)).toEqual(windowDates("2026-12-07", 7));
    const gap = view.days.find((d) => d.date === "2026-12-04");
    expect(gap).toEqual({
      date: "2026-12-04",
      counts: counts(0),
      usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
      hasData: false,
      crawler: null,
      processor: null,
    });
    expect(view.days.filter((d) => d.hasData)).toHaveLength(6);
  });

  it("carries each day's Lambda stats", () => {
    const view = selectRange(data(), 7);
    const day1 = view.days.find((d) => d.date === "2026-12-01");
    expect(day1?.crawler).toEqual(lambda);
    expect(day1?.processor).toEqual(lambda);
  });

  it("anchors on the UTC date of generatedAt, not its local date", () => {
    // 00:30 in +01:00 is still the previous day in UTC
    expect(selectRange(data({ generatedAt: "2026-12-08T00:30:00+01:00" }), 7).to).toBe("2026-12-07");
    expect(selectRange(data({ generatedAt: "2026-12-07T23:30:00-02:00" }), 7).to).toBe("2026-12-08");
  });

  it("sums counts and usage over the window only", () => {
    const view = selectRange(data(), 7);
    // days 1, 2, 3, 5, 6, 7 of December
    const n = 1 + 2 + 3 + 5 + 6 + 7;
    expect(view.counts).toEqual(counts(n));
    expect(view.usage.inputTokens).toBe(n * 1000);
    expect(view.usage.outputTokens).toBe(n * 100);
    expect(view.usage.costUsd).toBe(n * 0.25);
  });

  it("rounds the cost sum so float noise does not reach the page", () => {
    const withCost = (date: string, costUsd: number): DashboardDay => ({
      ...day(date, 1),
      usage: { inputTokens: 0, outputTokens: 0, costUsd },
    });
    const view = selectRange(data({ daily: [withCost("2026-12-06", 0.1), withCost("2026-12-07", 0.2)] }), 7);
    expect(view.usage.costUsd).toBe(0.3);
  });

  it("sums the previous period for 7D and leaves it null when the backend no longer keeps it", () => {
    // 2026-11-24 .. 2026-11-30
    expect(selectRange(data(), 7).previous).toEqual(counts(24 + 25 + 26 + 27 + 28 + 29 + 30));
    expect(selectRange(data(), 14).previous).toBeNull();
    expect(selectRange(data(), 21).previous).toBeNull();
  });

  it.each([
    ["data starts inside the previous period (fresh deploy)", "2026-11-27", null],
    ["data starts on the previous period's first day", "2026-11-24", counts(24 + 25 + 26 + 27 + 28 + 29 + 30)],
    ["data starts before it", "2026-11-20", counts(24 + 25 + 26 + 27 + 28 + 29 + 30)],
  ] as const)("7D previous when %s", (_name, firstDate, expected) => {
    const view = selectRange(data({ daily: daily.filter((d) => d.date >= firstDate) }), 7);
    expect(view.previous).toEqual(expected);
  });

  it("counts a gap inside the previous period as a zero day, not as missing data", () => {
    const withGap = daily.filter((d) => d.date !== "2026-11-26");
    expect(selectRange(data({ daily: withGap }), 7).previous).toEqual(counts(24 + 25 + 27 + 28 + 29 + 30));
  });

  it("has no previous period when there is no data at all", () => {
    expect(selectRange(data({ daily: [] }), 7).previous).toBeNull();
  });

  it.each([
    [7, ["a", "b"]],
    [14, ["a", "b", "c"]],
    [21, ["a", "b", "c", "d"]],
  ] as const)("keeps the recent jobs inside the %iD window", (range, titles) => {
    expect(selectRange(data(), range).recentJobs.map((j) => j.title)).toEqual(titles);
  });

  it("returns empty-but-complete days when there is no data", () => {
    const view = selectRange(data({ daily: [], recentJobs: [] }), 14);
    expect(view.days).toHaveLength(14);
    expect(view.days.every((d) => !d.hasData)).toBe(true);
    expect(view.counts).toEqual(counts(0));
    expect(view.recentJobs).toEqual([]);
  });

  it.each(RANGES)("works on the sample data in public/ for %iD", (range) => {
    const sample = DashboardV1Schema.parse(
      JSON.parse(readFileSync(new URL("../public/data/dashboard.json", import.meta.url), "utf8")),
    );
    const view = selectRange(sample, range);
    expect(view.days).toHaveLength(range);
    expect(view.to).toBe("2026-12-07");
    expect(view.recentJobs.every((j) => j.date >= view.from)).toBe(true);
  });
});
