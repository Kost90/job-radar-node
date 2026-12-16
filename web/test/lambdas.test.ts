import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LAMBDA_FUNCTIONS, RANGES } from "../src/lib/constants";
import {
  aggregateLambda,
  buildLambdaCards,
  lambdaHealth,
  MIN_SEGMENT_PCT,
  RING_LEN,
  rangeBar,
  successText,
} from "../src/lib/lambdas";
import { selectRange } from "../src/lib/range";
import { DashboardV1Schema } from "../src/lib/schema";
import type { DashboardCounts, LambdaStats, RangeDay, RangeView, Timing } from "../src/lib/types";

const NULL_TIMING: Timing = { last: null, min: null, max: null, avg: null };
const counts: DashboardCounts = { fetched: 0, matched: 0, enqueued: 0, written: 0, aiScored: 0, failedBoards: 0 };

/** a timing whose min, max, last and avg are the given numbers */
const timing = (min: number, max: number, last: number, avg: number): Timing => ({ min, max, last, avg });

const stats = (
  invocations: number,
  failed: number,
  durationSec: Timing = NULL_TIMING,
  coldStartSec: Timing = NULL_TIMING,
): LambdaStats => ({ invocations, failed, coldStartSec, durationSec });

const day = (date: string, crawler: LambdaStats | null, processor: LambdaStats | null = null): RangeDay => ({
  date,
  counts,
  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  hasData: crawler !== null || processor !== null,
  crawler,
  processor,
});

const viewOf = (days: RangeDay[]): RangeView => ({
  range: 7,
  from: days[0]?.date ?? "2026-12-01",
  to: days.at(-1)?.date ?? "2026-12-07",
  days,
  counts,
  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  previous: null,
  recentJobs: [],
});

describe("aggregateLambda", () => {
  it("is zero and all null without days that have data", () => {
    const empty = stats(0, 0);
    expect(aggregateLambda([], "crawler")).toEqual(empty);
    expect(aggregateLambda([day("2026-12-01", null), day("2026-12-02", null)], "crawler")).toEqual(empty);
  });

  it("reads only the requested function", () => {
    const days = [day("2026-12-01", stats(1, 0), stats(5, 2))];
    expect(aggregateLambda(days, "crawler")).toMatchObject({ invocations: 1, failed: 0 });
    expect(aggregateLambda(days, "processor")).toMatchObject({ invocations: 5, failed: 2 });
  });

  it("sums invocations and failures, takes min of mins and max of maxes", () => {
    const days = [
      day("2026-12-01", stats(1, 0, timing(40, 40, 40, 40))),
      day("2026-12-02", null),
      day("2026-12-03", stats(2, 1, timing(30, 50, 45, 40))),
    ];
    const s = aggregateLambda(days, "crawler");
    expect(s.invocations).toBe(3);
    expect(s.failed).toBe(1);
    expect(s.durationSec.min).toBe(30);
    expect(s.durationSec.max).toBe(50);
  });

  it("weights the average by each day's invocations", () => {
    const days = [
      day("2026-12-01", stats(1, 0, timing(10, 10, 10, 10))),
      day("2026-12-02", stats(3, 0, timing(20, 20, 20, 20))),
    ];
    // (10 × 1 + 20 × 3) / 4
    expect(aggregateLambda(days, "crawler").durationSec.avg).toBe(17.5);
  });

  it("weights a day without invocations as 1 rather than dropping its average", () => {
    const days = [
      day("2026-12-01", stats(0, 0, timing(10, 10, 10, 10))),
      day("2026-12-02", stats(1, 0, timing(20, 20, 20, 20))),
    ];
    expect(aggregateLambda(days, "crawler").durationSec.avg).toBe(15);
  });

  it("takes `last` from the newest day that has one and skips null days field by field", () => {
    const days = [
      day("2026-12-01", stats(1, 0, timing(5, 5, 5, 5), timing(0.2, 0.2, 0.2, 0.2))),
      day("2026-12-02", stats(1, 0, timing(6, 6, 6, 6), timing(0.3, 0.3, 0.3, 0.3))),
      // warm start: a duration but no cold start
      day("2026-12-03", stats(1, 0, timing(7, 7, 7, 7), NULL_TIMING)),
    ];
    const s = aggregateLambda(days, "crawler");
    expect(s.durationSec.last).toBe(7);
    expect(s.coldStartSec).toEqual({ min: 0.2, max: 0.3, last: 0.3, avg: 0.25 });
  });

  it("leaves a timing null when no day has it", () => {
    const s = aggregateLambda([day("2026-12-01", stats(2, 0, timing(1, 2, 2, 1.5)))], "crawler");
    expect(s.coldStartSec).toEqual(NULL_TIMING);
  });
});

describe("lambdaHealth", () => {
  it.each([
    ["no invocations", 0, 0, "No runs", "neutral"],
    ["no failures", 7, 0, "Healthy", "success"],
    ["exactly 90% success", 10, 1, "Degraded", "warning"],
    ["just below 90%", 9, 1, "Failing", "danger"],
    ["every run failed", 3, 3, "Failing", "danger"],
  ] as const)("%s -> %s", (_name, invocations, failed, label, tone) => {
    expect(lambdaHealth(stats(invocations, failed))).toEqual({ label, tone });
  });
});

describe("successText", () => {
  it.each([
    [0, 0, "—"],
    [7, 0, "100%"],
    [7, 1, "86%"],
    [3, 3, "0%"],
    // 99.6% would round to 100% while something failed
    [250, 1, "99%"],
  ] as const)("%i invocations, %i failed -> %s", (invocations, failed, text) => {
    expect(successText(stats(invocations, failed))).toBe(text);
  });
});

describe("rangeBar", () => {
  it("places the marks on a scale of max × 1.2", () => {
    // scale 60: min 15 -> 25%, max 50 -> 83.3%, avg 30 -> 50%, last 45 -> 75%
    const bar = rangeBar(timing(15, 50, 45, 30));
    expect(bar?.segLeft).toBeCloseTo(25);
    expect(bar?.segWidth).toBeCloseTo(58.333);
    expect(bar?.avgLeft).toBeCloseTo(50);
    expect(bar?.lastLeft).toBeCloseTo(75);
  });

  it("keeps a single value (min = max) visible with the minimum segment width", () => {
    const bar = rangeBar(timing(40, 40, 40, 40));
    expect(bar?.segWidth).toBe(MIN_SEGMENT_PCT);
    expect(bar?.segLeft).toBeCloseTo(100 / 1.2);
  });

  it("puts all-zero timings at 0 instead of dividing by zero", () => {
    expect(rangeBar(timing(0, 0, 0, 0))).toEqual({ segLeft: 0, segWidth: MIN_SEGMENT_PCT, avgLeft: 0, lastLeft: 0 });
  });

  it("is null without min or max, and hides only a missing avg or last", () => {
    expect(rangeBar(NULL_TIMING)).toBeNull();
    expect(rangeBar({ min: 1, max: 2, last: null, avg: null })).toMatchObject({ avgLeft: null, lastLeft: null });
  });
});

describe("buildLambdaCards", () => {
  it("one card per function, in LAMBDA_FUNCTIONS order", () => {
    const cards = buildLambdaCards(viewOf([day("2026-12-01", stats(1, 0), stats(2, 0))]));
    expect(cards.map((c) => c.key)).toEqual(LAMBDA_FUNCTIONS.map((f) => f.key));
    expect(cards.map((c) => c.stats.invocations)).toEqual([1, 2]);
  });

  it("builds the duration series from days with data only", () => {
    const days = [
      day("2026-12-01", stats(1, 0, timing(5, 5, 5, 5))),
      day("2026-12-02", null),
      day("2026-12-03", stats(1, 0, timing(9.7, 9.7, 9.7, 9.7))),
    ];
    const [crawler, processor] = buildLambdaCards(viewOf(days));
    expect(crawler.durationSeries).toEqual([5, 9.7]);
    expect(crawler.durationRange).toBe("5.0 s – 9.7 s");
    expect(processor.durationSeries).toEqual([]);
    expect(processor.durationRange).toBe("—");
  });

  it("fills the ring by the success rate and leaves it empty without runs", () => {
    const [crawler, processor] = buildLambdaCards(viewOf([day("2026-12-01", stats(4, 1), stats(0, 0))]));
    expect(crawler.successRate).toBe(0.75);
    expect(crawler.ringOffset).toBeCloseTo(RING_LEN * 0.25);
    expect(processor.successRate).toBeNull();
    expect(processor.ringOffset).toBe(RING_LEN);
  });

  it.each([
    // per day (invocations, failed) -> range total -> health and ring text from the total, not from any one day
    [
      "one bad day among good ones",
      [
        [3, 0],
        [1, 1],
        [6, 0],
      ],
      "Degraded",
      "90%",
    ],
    [
      "failures spread over days",
      [
        [2, 1],
        [2, 0],
        [2, 1],
      ],
      "Failing",
      "67%",
    ],
    ["a day without data in between", [[1, 0], null, [9, 0]], "Healthy", "100%"],
  ] as const)("health and success text over several days: %s", (_name, perDay, label, text) => {
    const days = perDay.map((d, i) => day(`2026-12-0${i + 1}`, d ? stats(d[0], d[1]) : null));
    const [crawler] = buildLambdaCards(viewOf(days));
    expect(crawler.health.label).toBe(label);
    expect(crawler.successText).toBe(text);
  });

  it("writes a sub-second duration range in ms", () => {
    const days = [
      day("2026-12-01", stats(1, 0, timing(0.25, 0.25, 0.25, 0.25))),
      day("2026-12-02", stats(1, 0, timing(0.8, 0.8, 0.8, 0.8))),
    ];
    expect(buildLambdaCards(viewOf(days))[0].durationRange).toBe("250 ms – 800 ms");
  });

  it("has a cold start range and a duration range", () => {
    const [crawler] = buildLambdaCards(viewOf([day("2026-12-01", stats(1, 0, timing(1, 2, 2, 1.5)))]));
    expect(crawler.ranges.map((r) => r.label)).toEqual(["Cold start", "Duration"]);
    expect(crawler.ranges[0].bar).toBeNull();
    expect(crawler.ranges[1].bar).not.toBeNull();
  });

  it.each(RANGES)("works on the sample data in public/ for %iD", (range) => {
    const sample = DashboardV1Schema.parse(
      JSON.parse(readFileSync(new URL("../public/data/dashboard.json", import.meta.url), "utf8")),
    );
    for (const card of buildLambdaCards(selectRange(sample, range))) {
      expect(card.stats.invocations).toBeGreaterThan(0);
      expect(card.durationSeries.length).toBeGreaterThan(0);
      for (const r of card.ranges) {
        if (!r.bar) continue;
        // the backend writes a timing whole or not at all, so a bar with min and max also has avg and last
        expect(r.bar.avgLeft).not.toBeNull();
        expect(r.bar.lastLeft).not.toBeNull();
        for (const v of [r.bar.segLeft, r.bar.segLeft + r.bar.segWidth, r.bar.avgLeft ?? 0, r.bar.lastLeft ?? 0]) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(100);
        }
      }
    }
  });
});
