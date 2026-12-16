import { describe, expect, it } from "vitest";
import {
  formatCount,
  formatPercent,
  formatRelativeTime,
  formatSeconds,
  formatShortDate,
  formatUsd,
  formatUtcDateTime,
} from "../src/lib/utils";

describe("formatSeconds", () => {
  it.each([
    [null, "—"],
    [Number.NaN, "—"],
    [0, "0 ms"],
    [0.121, "121 ms"],
    [0.9994, "999 ms"],
    // rounds to 1000 ms: shown in seconds
    [0.9996, "1.0 s"],
    [1, "1.0 s"],
    [43.277, "43.3 s"],
  ])("%s -> %s", (sec, expected) => {
    expect(formatSeconds(sec)).toBe(expected);
  });
});

describe("formatUsd", () => {
  it.each([
    [null, "—"],
    [Number.NaN, "—"],
    [0, "$0"],
    [0.00129, "$0.00129"],
    [0.063805, "$0.0638"],
    [0.5, "$0.5000"],
    [1, "$1.00"],
    [12.5, "$12.50"],
    // the precision is picked after rounding: values just under a threshold round up to it
    [0.999996, "$1.00"],
    [0.99494, "$0.9949"],
    [0.009999, "$0.0100"],
    [0.00994, "$0.00994"],
    // too small for 5 decimals, but not zero
    [0.000004, "<$0.00001"],
    [0.000005, "$0.00001"],
  ])("%s -> %s", (usd, expected) => {
    expect(formatUsd(usd)).toBe(expected);
  });
});

describe("formatPercent", () => {
  it.each([
    [null, "—"],
    [Number.NaN, "—"],
    [0, "0%"],
    [0.0042, "0.42%"],
    [0.01, "1.0%"],
    [0.9311, "93.1%"],
    [1, "100.0%"],
    // the precision is picked after rounding
    [0.00999, "1.0%"],
    [0.00949, "0.95%"],
    // neither 0 nor 1, so never shown as either
    [0.00004, "<0.01%"],
    [0.99996, ">99.9%"],
    [0.9994, "99.9%"],
  ])("%s -> %s", (share, expected) => {
    expect(formatPercent(share)).toBe(expected);
  });
});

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

describe("formatShortDate", () => {
  it.each([
    ["2026-12-07", false, "Dec 7"],
    ["2026-12-07", true, "Dec 7, 2026"],
    ["2027-01-01", false, "Jan 1"],
    ["2028-02-29", true, "Feb 29, 2028"],
  ])("%s (year %j) -> %s", (date, year, expected) => {
    expect(formatShortDate(date, { year })).toBe(expected);
  });

  it("defaults to no year", () => {
    expect(formatShortDate("2026-12-31")).toBe("Dec 31");
  });
});
