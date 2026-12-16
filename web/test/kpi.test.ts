import { describe, expect, it } from "vitest";
import { METRICS } from "../src/lib/constants";
import { buildKpis, computeDelta, sparkPaths } from "../src/lib/kpi";
import type { DashboardCounts, RangeDay, RangeView } from "../src/lib/types";

describe("computeDelta", () => {
  it.each([
    // current, previous, increaseIsBad, text, tone
    [10, null, false, "—", "neutral"],
    [10, null, true, "—", "neutral"],
    [0, 0, false, "—", "neutral"],
    [0, 0, true, "—", "neutral"],
    // no percentage from zero: the absolute increase
    [10, 0, false, "↑ +10", "success"],
    [4, 0, true, "↑ +4", "danger"],
    [4200, 0, false, "↑ +4.2K", "success"],
    // a change that rounds to 0.0% is no change, whatever its sign
    [49_990, 50_000, false, "↑ 0.0%", "success"],
    [50_010, 50_000, true, "↑ 0.0%", "success"],
    [49_970, 50_000, false, "↓ 0.1%", "danger"],
    [1124, 1000, false, "↑ 12.4%", "success"],
    [900, 1000, false, "↓ 10.0%", "danger"],
    [1124, 1000, true, "↑ 12.4%", "danger"],
    [900, 1000, true, "↓ 10.0%", "success"],
    [5, 5, false, "↑ 0.0%", "success"],
    [5, 5, true, "↑ 0.0%", "success"],
    [0, 4, false, "↓ 100.0%", "danger"],
    [3, 1, false, "↑ 200.0%", "success"],
    [1, 3, false, "↓ 66.7%", "danger"],
    [2, 3, true, "↓ 33.3%", "success"],
  ] as const)("%i vs %j (increaseIsBad %j) -> %s %s", (current, previous, bad, text, tone) => {
    expect(computeDelta(current, previous, bad)).toEqual({ text, tone });
  });
});

type Point = [number, number];

/** "M x y C c1x c1y c2x c2y x y ..." -> start point and the cubic segments */
function parsePath(d: string): { start: Point; segments: { c1: Point; c2: Point; end: Point }[] } {
  const m = d.match(/^M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/);
  if (!m) throw new Error(`path does not start with M: ${d}`);
  const segments = [...d.matchAll(/C\s*([-\d.\s,]+)/g)].map((c) => {
    const n = c[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    expect(n).toHaveLength(6);
    return { c1: [n[0], n[1]] as Point, c2: [n[2], n[3]] as Point, end: [n[4], n[5]] as Point };
  });
  return { start: [Number(m[1]), Number(m[2])], segments };
}

function points(d: string): Point[] {
  const { start, segments } = parsePath(d);
  return [start, ...segments.map((s) => s.end)];
}

function expectPoints(actual: Point[], expected: Point[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach(([x, y], i) => {
    expect(x).toBeCloseTo(expected[i][0], 2);
    expect(y).toBeCloseTo(expected[i][1], 2);
  });
}

describe("sparkPaths", () => {
  it.each([
    [
      "no values",
      [],
      [
        [0, 16],
        [100, 16],
      ],
    ],
    [
      "one value",
      [7],
      [
        [0, 16],
        [100, 16],
      ],
    ],
    [
      "all equal",
      [4, 4, 4],
      [
        [0, 16],
        [50, 16],
        [100, 16],
      ],
    ],
    [
      "all zero",
      [0, 0],
      [
        [0, 16],
        [100, 16],
      ],
    ],
    [
      "max at the top, min at the bottom",
      [0, 10, 5],
      [
        [0, 29],
        [50, 3],
        [100, 16],
      ],
    ],
    [
      "rising",
      [1, 2, 3, 4, 5],
      [
        [0, 29],
        [25, 22.5],
        [50, 16],
        [75, 9.5],
        [100, 3],
      ],
    ],
  ] as [string, number[], Point[]][])("%s", (_name, values, expected) => {
    expectPoints(points(sparkPaths(values).line), expected);
  });

  it("uses the given viewBox and padding", () => {
    expectPoints(points(sparkPaths([2, 0], 200, 40, 5).line), [
      [0, 5],
      [200, 35],
    ]);
  });

  it("smooths each segment with control points at the horizontal midpoint", () => {
    const { segments } = parsePath(sparkPaths([0, 10, 5]).line);
    expect(segments).toHaveLength(2);
    const [a, b] = segments;
    expectPoints(
      [a.c1, a.c2],
      [
        [25, 29],
        [25, 3],
      ],
    );
    expectPoints(
      [b.c1, b.c2],
      [
        [75, 3],
        [75, 16],
      ],
    );
  });

  it("closes the area along the bottom edge", () => {
    const { line, area } = sparkPaths([3, 1, 2]);
    expect(area.startsWith(line)).toBe(true);
    expect(area.slice(line.length)).toMatch(/^\s*L\s*100\s+32\s*L\s*0\s+32\s*Z$/);
  });
});

const counts = (n: number, failedBoards = 0): DashboardCounts => ({
  fetched: n * 100,
  matched: n * 10,
  enqueued: n * 5,
  written: n * 4,
  aiScored: n * 3,
  failedBoards,
});

const day = (date: string, c: DashboardCounts | null): RangeDay =>
  c
    ? { date, counts: c, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, hasData: true }
    : { date, counts: counts(0), usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, hasData: false };

function view(previous: DashboardCounts | null): RangeView {
  const days = [
    day("2026-12-10", counts(1)),
    day("2026-12-11", null),
    day("2026-12-12", counts(2, 1)),
    day("2026-12-13", counts(3)),
    day("2026-12-14", null),
    day("2026-12-15", counts(1, 1)),
    day("2026-12-16", counts(1)),
  ];
  return {
    range: 7,
    from: "2026-12-10",
    to: "2026-12-16",
    days,
    counts: counts(8, 2),
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    previous,
    recentJobs: [],
  };
}

describe("buildKpis", () => {
  it("returns one item per metric, in METRICS order, with its config", () => {
    const kpis = buildKpis(view(null));
    expect(kpis.map((k) => k.key)).toEqual(METRICS.map((m) => m.key));
    kpis.forEach((k, i) => {
      expect(k).toMatchObject(METRICS[i]);
    });
  });

  it("takes the value from the range sums and the series from the days", () => {
    const kpis = buildKpis(view(null));
    const byKey = Object.fromEntries(kpis.map((k) => [k.key, k]));
    expect(byKey.fetched.value).toBe(800);
    expect(byKey.fetched.series).toEqual([100, 0, 200, 300, 0, 100, 100]);
    expect(byKey.failedBoards.value).toBe(2);
    expect(byKey.failedBoards.series).toEqual([0, 0, 1, 0, 0, 1, 0]);
  });

  it("shows no delta when there is no previous period", () => {
    for (const k of buildKpis(view(null))) {
      expect(k.delta).toEqual({ text: "—", tone: "neutral" });
    }
  });

  it("compares with the previous period, an increase of failed boards being bad", () => {
    const byKey = Object.fromEntries(buildKpis(view(counts(10, 1))).map((k) => [k.key, k.delta]));
    expect(byKey.fetched).toEqual({ text: "↓ 20.0%", tone: "danger" });
    expect(byKey.matched).toEqual({ text: "↓ 20.0%", tone: "danger" });
    expect(byKey.failedBoards).toEqual({ text: "↑ 100.0%", tone: "danger" });
  });

  it("shows the absolute increase for a metric that was 0 in the previous period", () => {
    const byKey = Object.fromEntries(buildKpis(view(counts(10, 0))).map((k) => [k.key, k.delta]));
    expect(byKey.failedBoards).toEqual({ text: "↑ +2", tone: "danger" });
  });
});
