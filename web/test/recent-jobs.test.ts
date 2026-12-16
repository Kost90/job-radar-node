import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RANGES } from "../src/lib/constants";
import { selectRange } from "../src/lib/range";
import {
  buildRecentJobs,
  JOB_FILTERS,
  JOB_RING_LEN,
  type JobFilter,
  RECOMMENDATION_STYLES,
  scoreRingClass,
  scoreRingOffset,
} from "../src/lib/recent-jobs";
import { DashboardV1Schema } from "../src/lib/schema";
import type { DashboardJob } from "../src/lib/types";

const job = (over: Partial<DashboardJob> = {}): DashboardJob => ({
  date: "2026-12-07",
  source: "greenhouse",
  company: "Northwind Labs",
  title: "Backend Engineer",
  location: "London",
  url: "https://example.com/jobs/1",
  keywordScore: 80,
  aiScore: 72,
  recommendation: "tailor_resume",
  advice: "Move the AWS work to the top.",
  skills: ["typescript", "aws"],
  ...over,
});

// newest first, as selectRange returns them
const JOBS: DashboardJob[] = [
  job({ title: "A", recommendation: "apply_as_is", aiScore: 90 }),
  job({ title: "B", recommendation: "tailor_resume", aiScore: 60 }),
  job({ title: "C", recommendation: null, aiScore: null, advice: null }),
  job({ title: "D", recommendation: "skip", aiScore: 30, date: "2026-12-06" }),
  job({ title: "E", recommendation: "apply_as_is", aiScore: 80, date: "2026-12-05" }),
];

describe("scoreRingClass", () => {
  it.each([
    [100, "text-chart-green"],
    [75, "text-chart-green"],
    [74, "text-chart-orange"],
    [55, "text-chart-orange"],
    [54, "text-chart-pink"],
    [0, "text-chart-pink"],
  ])("%i -> %s", (score, cls) => {
    expect(scoreRingClass(score)).toBe(cls);
  });
});

describe("scoreRingOffset", () => {
  it.each([
    [null, JOB_RING_LEN],
    [0, JOB_RING_LEN],
    [50, JOB_RING_LEN / 2],
    [100, 0],
    [150, 0],
    [-5, JOB_RING_LEN],
  ])("%s -> %d", (score, offset) => {
    expect(scoreRingOffset(score)).toBeCloseTo(offset, 10);
  });
});

describe("buildRecentJobs", () => {
  it("counts every tab over all jobs; an unscored job only under All", () => {
    const { total, tabs } = buildRecentJobs(JOBS, "skip");
    expect(total).toBe(5);
    expect(tabs).toEqual([
      { key: "all", label: "All", count: 5 },
      { key: "apply_as_is", label: "Apply", count: 2 },
      { key: "tailor_resume", label: "Tailor", count: 1 },
      { key: "skip", label: "Skip", count: 1 },
    ]);
  });

  it.each<[JobFilter, string[]]>([
    ["all", ["A", "B", "C", "D", "E"]],
    ["apply_as_is", ["A", "E"]],
    ["tailor_resume", ["B"]],
    ["skip", ["D"]],
  ])("filter %s keeps %j in order", (filter, titles) => {
    expect(buildRecentJobs(JOBS, filter).rows.map((r) => r.title)).toEqual(titles);
  });

  it("keeps the position in the unfiltered list as the row id", () => {
    expect(buildRecentJobs(JOBS, "apply_as_is").rows.map((r) => r.id)).toEqual(["0", "4"]);
  });

  it("maps a scored job", () => {
    const [row] = buildRecentJobs([job()], "all").rows;
    expect(row).toEqual({
      id: "0",
      title: "Backend Engineer",
      company: "Northwind Labs",
      location: "London",
      date: "Dec 7",
      source: "greenhouse",
      keywordScore: 80,
      aiScore: 72,
      ringOffset: scoreRingOffset(72),
      ringClass: "text-chart-orange",
      recommendation: RECOMMENDATION_STYLES.tailor_resume,
      advice: "Move the AWS work to the top.",
      skills: ["typescript", "aws"],
      url: "https://example.com/jobs/1",
    });
  });

  it("shows an unscored job as an empty ring and Not scored", () => {
    const [row] = buildRecentJobs([job({ aiScore: null, recommendation: null, advice: null })], "all").rows;
    expect(row.aiScore).toBeNull();
    expect(row.ringOffset).toBe(JOB_RING_LEN);
    expect(row.ringClass).toBeNull();
    expect(row.recommendation).toEqual({ label: "Not scored", tone: "neutral" });
    expect(row.advice).toBe("No AI advice for this job.");
  });

  it("falls back to the default advice for blank advice", () => {
    expect(buildRecentJobs([job({ advice: "  " })], "all").rows[0].advice).toBe("No AI advice for this job.");
  });

  it.each(JOB_FILTERS)("is empty without jobs (filter %s)", (filter) => {
    const out = buildRecentJobs([], filter);
    expect(out.total).toBe(0);
    expect(out.rows).toEqual([]);
    expect(out.tabs.every((t) => t.count === 0)).toBe(true);
  });

  it.each(RANGES)("works on the sample dashboard.json for %i days", (range) => {
    const data = DashboardV1Schema.parse(
      JSON.parse(readFileSync(new URL("../public/data/dashboard.json", import.meta.url), "utf8")),
    );
    const view = selectRange(data, range);
    const all = buildRecentJobs(view.recentJobs, "all");
    expect(all.rows).toHaveLength(view.recentJobs.length);
    const byRecommendation = all.tabs.slice(1).reduce((sum, t) => sum + t.count, 0);
    const unscored = view.recentJobs.filter((j) => j.recommendation === null).length;
    expect(byRecommendation + unscored).toBe(all.total);
    for (const tab of all.tabs.slice(1)) {
      expect(buildRecentJobs(view.recentJobs, tab.key).rows).toHaveLength(tab.count);
    }
  });
});
