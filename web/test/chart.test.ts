import { describe, expect, it } from "vitest";
import { barDensity, tooltipShift } from "../src/lib/chart";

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

describe("barDensity", () => {
  it.each([
    // bars, compact, gap, radius: narrower gaps past 10 and 20 days
    [1, false, "gap-3", "rounded-t-xs"],
    [7, false, "gap-3", "rounded-t-xs"],
    [10, false, "gap-3", "rounded-t-xs"],
    [11, false, "gap-1.5", "rounded-t-xs"],
    [14, false, "gap-1.5", "rounded-t-xs"],
    [20, false, "gap-1.5", "rounded-t-xs"],
    [21, false, "gap-0.75", "rounded-t-[3px]"],
    // compact (AI daily spend) is the same at every range
    [7, true, "gap-0.5", "rounded-t-[3px]"],
    [14, true, "gap-0.5", "rounded-t-[3px]"],
    [21, true, "gap-0.5", "rounded-t-[3px]"],
  ] as const)("%i bars, compact %s -> %s, %s", (bars, compact, gap, radius) => {
    expect(barDensity(bars, compact)).toEqual({ gap, radius });
  });

  it("defaults to the non-compact chart", () => {
    expect(barDensity(21)).toEqual(barDensity(21, false));
  });
});
