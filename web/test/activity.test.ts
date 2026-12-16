import { describe, expect, it } from "vitest";
import {
  AXIS_STEPS,
  axisMax,
  axisTicks,
  buildActivity,
  labelEvery,
  PHONE_LABELS,
  showLabel,
  tooltipShift,
  WIDE_LABELS,
} from "../src/lib/activity";
import type { DashboardCounts, RangeDay } from "../src/lib/types";

describe("axisMax", () => {
  it.each([
    // largest value, step, max
    [0, 1, 4],
    [1, 1, 4],
    [3, 1, 4],
    // 4 * 1.08 / 4 = 1.08: 1.5 is not a whole count, so 2
    [4, 2, 8],
    [14, 4, 16],
    // 37 * 1.08 / 4 = 9.99 -> 10; one more and it is the next power of ten
    [37, 10, 40],
    [38, 15, 60],
    [99, 30, 120],
    [4104, 1500, 6000],
    [1_000_000, 300_000, 1_200_000],
  ])("%i -> step %i, max %i", (value, step, max) => {
    expect(axisMax(value)).toEqual({ step, max });
  });

  it("a negative value counts as 0", () => {
    expect(axisMax(-5)).toEqual({ step: 1, max: 4 });
  });

  it("for every value up to 20000: whole step, 4 steps, at least 8% headroom", () => {
    for (let v = 0; v <= 20_000; v++) {
      const { step, max } = axisMax(v);
      expect(Number.isInteger(step)).toBe(true);
      expect(max).toBe(step * AXIS_STEPS);
      expect(max).toBeGreaterThanOrEqual(v * 1.08);
    }
  });
});

describe("axisTicks", () => {
  it("5 ticks from the top down to 0, all whole", () => {
    expect(axisTicks(16)).toEqual([
      { value: 16, fraction: 1 },
      { value: 12, fraction: 0.75 },
      { value: 8, fraction: 0.5 },
      { value: 4, fraction: 0.25 },
      { value: 0, fraction: 0 },
    ]);
  });
});

describe("labelEvery / showLabel", () => {
  const shown = (days: number, maxLabels: number) => {
    const every = labelEvery(days, maxLabels);
    return Array.from({ length: days }, (_, i) => i).filter((i) => showLabel(i, days, every));
  };

  it.each([
    // days, max labels, labelled indices (the last day always)
    [7, PHONE_LABELS, [0, 2, 4, 6]],
    [14, PHONE_LABELS, [1, 5, 9, 13]],
    [21, PHONE_LABELS, [2, 8, 14, 20]],
    [7, WIDE_LABELS, [0, 1, 2, 3, 4, 5, 6]],
    [14, WIDE_LABELS, [1, 3, 5, 7, 9, 11, 13]],
    [21, WIDE_LABELS, [2, 5, 8, 11, 14, 17, 20]],
    [1, PHONE_LABELS, [0]],
  ])("%i days, at most %i labels -> %j", (days, maxLabels, expected) => {
    expect(shown(days, maxLabels)).toEqual(expected);
  });
});

describe("tooltipShift", () => {
  it.each([
    // index, days, shift: the bar's centre in the outer 20% moves the tooltip inwards
    [0, 7, "left"],
    [1, 7, "center"],
    [5, 7, "center"],
    [6, 7, "right"],
    [3, 21, "left"],
    [4, 21, "center"],
    [16, 21, "center"],
    [17, 21, "right"],
    [0, 1, "center"],
  ] as const)("bar %i of %i -> %s", (index, days, shift) => {
    expect(tooltipShift(index, days)).toBe(shift);
  });
});

describe("buildActivity", () => {
  const counts = (matched: number, fetched = 0): DashboardCounts => ({
    fetched,
    matched,
    enqueued: matched,
    written: 0,
    aiScored: 0,
    failedBoards: 0,
  });
  const day = (date: string, c: DashboardCounts | null): RangeDay => ({
    date,
    counts: c ?? counts(0),
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    hasData: c !== null,
    crawler: null,
    processor: null,
  });
  const days = [
    day("2026-12-01", counts(4, 3000)),
    day("2026-12-02", null),
    day("2026-12-03", counts(14, 4104)),
    day("2026-12-04", counts(8, 2500)),
    day("2026-12-05", counts(0, 2000)),
    day("2026-12-06", counts(2, 3500)),
    day("2026-12-07", counts(6, 3900)),
  ];

  it("scales the bars of the metric to the axis", () => {
    const chart = buildActivity(days, "matched");
    expect(chart.max).toBe(16);
    expect(chart.ticks.map((t) => t.value)).toEqual([16, 12, 8, 4, 0]);
    expect(chart.bars.map((b) => b.value)).toEqual([4, 0, 14, 8, 0, 2, 6]);
    expect(chart.bars.map((b) => b.ratio)).toEqual([0.25, 0, 0.875, 0.5, 0, 0.125, 0.375]);
  });

  it("another metric gets its own axis", () => {
    const chart = buildActivity(days, "fetched");
    expect(chart.max).toBe(6000);
    expect(chart.bars[2]).toMatchObject({ value: 4104, ratio: 0.684 });
  });

  it("keeps the date, the whole day and whether it had a run", () => {
    const chart = buildActivity(days, "matched");
    expect(chart.bars[0]).toMatchObject({ date: "2026-12-01", hasData: true, counts: counts(4, 3000) });
    expect(chart.bars[1]).toMatchObject({ date: "2026-12-02", hasData: false, value: 0, ratio: 0 });
  });

  it("marks the date labels for a phone and for wider screens", () => {
    const chart = buildActivity(days, "matched");
    expect(chart.bars.map((b) => b.labelPhone)).toEqual([true, false, true, false, true, false, true]);
    expect(chart.bars.every((b) => b.labelWide)).toBe(true);
  });

  it("no days: an empty chart on the smallest axis", () => {
    expect(buildActivity([], "matched")).toEqual({ max: 4, ticks: axisTicks(4), bars: [] });
  });

  it("all zero: bars at 0 on the smallest axis", () => {
    const chart = buildActivity([day("2026-12-01", counts(0)), day("2026-12-02", null)], "written");
    expect(chart.max).toBe(4);
    expect(chart.bars.map((b) => b.ratio)).toEqual([0, 0]);
  });
});
