import { describe, expect, it } from "vitest";
import { formatCount, formatRelativeTime, formatUtcDateTime } from "../src/lib/utils";

describe("formatCount", () => {
  it.each([
    [0, "0"],
    [999, "999"],
    [1000, "1K"],
    [4200, "4.2K"],
    [12_000, "12K"],
    [9950, "10K"],
    [999_499, "999K"],
    [999_999, "1M"],
    [1_300_000, "1.3M"],
  ])("%i -> %s", (n, expected) => {
    expect(formatCount(n)).toBe(expected);
  });
});

describe("formatRelativeTime", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");
  it.each([
    ["2026-12-07T09:59:40Z", "just now"],
    ["2026-12-07T09:45:00Z", "15 min ago"],
    ["2026-12-07T07:00:00Z", "3 h ago"],
    ["2026-12-04T10:00:00Z", "3 d ago"],
  ])("%s -> %s", (iso, expected) => {
    expect(formatRelativeTime(iso, now)).toBe(expected);
  });
});

describe("formatUtcDateTime", () => {
  it("uses UTC and 24-hour time", () => {
    expect(formatUtcDateTime("2026-12-07T07:00:39Z")).toBe("Dec 7, 07:00 UTC");
    expect(formatUtcDateTime("2026-12-07T00:05:00Z")).toBe("Dec 7, 00:05 UTC");
  });
});
