import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildAiUsage, DONUT_GAP, DONUT_LEN, donutSegments } from "../src/lib/ai-usage";
import { RANGES } from "../src/lib/constants";
import { selectRange } from "../src/lib/range";
import { DashboardV1Schema } from "../src/lib/schema";
import type { DashboardCounts, DashboardV1, RangeDay, RangeView, Usage } from "../src/lib/types";

const counts = (aiScored = 0): DashboardCounts => ({
  fetched: 0,
  matched: 0,
  enqueued: 0,
  written: 0,
  aiScored,
  failedBoards: 0,
});

const usage = (inputTokens: number, outputTokens: number, costUsd: number): Usage => ({
  inputTokens,
  outputTokens,
  costUsd,
});

const ZERO = usage(0, 0, 0);

const day = (date: string, u: Usage | null, aiScored = 0): RangeDay => ({
  date,
  counts: counts(aiScored),
  usage: u ?? ZERO,
  hasData: u !== null,
  crawler: null,
  processor: null,
});

/** a view whose sums are the sums of `days`, as selectRange builds them */
const viewOf = (days: RangeDay[]): RangeView => ({
  range: 7,
  from: days[0]?.date ?? "2026-12-01",
  to: days.at(-1)?.date ?? "2026-12-07",
  days,
  counts: counts(days.reduce((s, d) => s + d.counts.aiScored, 0)),
  usage: days.reduce(
    (s, d) =>
      usage(s.inputTokens + d.usage.inputTokens, s.outputTokens + d.usage.outputTokens, s.costUsd + d.usage.costUsd),
    ZERO,
  ),
  previous: null,
  recentJobs: [],
});

const AI: DashboardV1["ai"] = { lastRun: usage(900, 70, 0.0013), total: usage(465_156, 34_556, 0.063805) };

describe("donutSegments", () => {
  it("splits the circle at the input share, with a gap at the end of each segment", () => {
    const { input, output } = donutSegments(0.75);
    expect(input.offset).toBe(0);
    expect(input.length).toBeCloseTo(DONUT_LEN * 0.75 - DONUT_GAP);
    expect(output.offset).toBeCloseTo(-DONUT_LEN * 0.75);
    expect(output.length).toBeCloseTo(DONUT_LEN * 0.25 - DONUT_GAP);
  });

  it.each([
    // share, input length, output length: a lone segment is the whole circle, without a gap
    [1, DONUT_LEN, 0],
    [0, 0, DONUT_LEN],
  ])("share %d -> input %d, output %d", (share, inputLength, outputLength) => {
    const { input, output } = donutSegments(share);
    expect(input.length).toBeCloseTo(inputLength);
    expect(output.length).toBeCloseTo(outputLength);
  });

  it("never draws a negative length for a sliver smaller than the gap", () => {
    const { input, output } = donutSegments(0.001);
    expect(input.length).toBe(0);
    expect(output.length).toBeCloseTo(DONUT_LEN * 0.999 - DONUT_GAP);
  });
});

describe("buildAiUsage", () => {
  const days = [
    day("2026-12-01", usage(8000, 600, 0.001), 4),
    day("2026-12-02", null),
    day("2026-12-03", usage(2000, 400, 0.002), 1),
  ];

  it("sums the range's tokens and splits them into shares", () => {
    const card = buildAiUsage(viewOf(days), AI, true);
    expect(card).toMatchObject({ inputTokens: 10_000, outputTokens: 1000, totalTokens: 11_000 });
    expect(card.inputShare).toBeCloseTo(10 / 11);
    expect(card.outputShare).toBeCloseTo(1 / 11);
    expect(card.donut).toEqual(donutSegments(10 / 11));
  });

  it("divides the range's spend by the jobs scored in it", () => {
    const card = buildAiUsage(viewOf(days), AI, true);
    expect(card.costUsd).toBeCloseTo(0.003);
    expect(card.perScoredJobUsd).toBeCloseTo(0.0006);
  });

  it("has no per-job spend when no job was scored", () => {
    const card = buildAiUsage(viewOf([day("2026-12-01", usage(100, 10, 0.0001), 0)]), AI, true);
    expect(card.perScoredJobUsd).toBeNull();
  });

  it("reads last run and all time from data.ai, whatever the range", () => {
    expect(buildAiUsage(viewOf(days), AI, true)).toMatchObject({ lastRunUsd: 0.0013, allTimeUsd: 0.063805 });
  });

  it("has no last-run spend before the first run", () => {
    expect(buildAiUsage(viewOf(days), AI, false).lastRunUsd).toBeNull();
  });

  it("has no shares and no donut without tokens", () => {
    const card = buildAiUsage(viewOf([day("2026-12-01", null), day("2026-12-02", ZERO)]), AI, true);
    expect(card).toMatchObject({ totalTokens: 0, inputShare: null, outputShare: null, donut: null });
  });

  it("scales the spend bars to the most expensive day; a no-run day is a zero bar", () => {
    const { bars } = buildAiUsage(viewOf(days), AI, true);
    expect(bars.map((b) => b.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(bars.map((b) => b.ratio)).toEqual([0.5, 0, 1]);
    expect(bars.map((b) => b.hasData)).toEqual([true, false, true]);
    expect(bars[0]).toMatchObject({ usage: usage(8000, 600, 0.001), aiScored: 4 });
  });

  it("draws every bar at 0, not NaN, when nothing cost anything", () => {
    const { bars } = buildAiUsage(viewOf([day("2026-12-01", ZERO), day("2026-12-02", null)]), AI, true);
    expect(bars.map((b) => b.ratio)).toEqual([0, 0]);
  });

  it.each(RANGES)("works on the sample dashboard.json for %i days", (range) => {
    const data = DashboardV1Schema.parse(
      JSON.parse(readFileSync(new URL("../public/data/dashboard.json", import.meta.url), "utf8")),
    );
    const view = selectRange(data, range);
    const card = buildAiUsage(view, data.ai, data.lastRun !== null);
    expect(card.bars).toHaveLength(range);
    expect(card.totalTokens).toBe(view.usage.inputTokens + view.usage.outputTokens);
    expect(Math.max(...card.bars.map((b) => b.ratio))).toBe(card.costUsd > 0 ? 1 : 0);
    for (const bar of card.bars) expect(bar.ratio).toBeGreaterThanOrEqual(0);
  });
});
