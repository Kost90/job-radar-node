export { cn } from "cn";

/** 999 -> "999", 4200 -> "4.2K", 12000 -> "12K", 1300000 -> "1.3M" */
export function formatCount(n: number): string {
  if (n < 1000) return String(n);
  const units = [
    { size: 1_000_000, suffix: "M" },
    { size: 1000, suffix: "K" },
  ];
  for (const { size, suffix } of units) {
    if (n >= size) {
      const v = n / size;
      const s = v < 10 ? (Math.round(v * 10) / 10).toString() : Math.round(v).toString();
      // 999_999 rounds to "1000K": show it as 1M instead
      if (s === "1000" && suffix === "K") return "1M";
      return `${s}${suffix}`;
    }
  }
  return String(n);
}

/**
 * dollars with enough decimals for a few cents a day (design's fUsd): null -> "—", 0 -> "$0", 0.00129 -> "$0.00129",
 * 0.0638 -> "$0.0638", 12.5 -> "$12.50". The precision is picked after rounding, like formatSeconds: 0.999996 is
 * "$1.00", not "$1.0000", and 0.009999 is "$0.0100". A cost too small for 5 decimals is "<$0.00001", never "$0.00000"
 */
export function formatUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return "—";
  if (usd === 0) return "$0";
  const cents = usd.toFixed(2);
  if (Number(cents) >= 1) return `$${cents}`;
  const fourth = usd.toFixed(4);
  if (Number(fourth) >= 0.01) return `$${fourth}`;
  const fifth = usd.toFixed(5);
  return Number(fifth) === 0 ? "<$0.00001" : `$${fifth}`;
}

/**
 * a share 0..1 as a percentage: null -> "—", 0 -> "0%", 0.9311 -> "93.1%", 0.0042 -> "0.42%" (2 decimals below 1%).
 * Picked after rounding (0.00999 -> "1.0%"), and a share that is neither 0 nor 1 never shows as one: "<0.01%", ">99.9%"
 */
export function formatPercent(share: number | null): string {
  if (share === null || !Number.isFinite(share)) return "—";
  if (share === 0) return "0%";
  const one = (share * 100).toFixed(1);
  if (Number(one) >= 1) return one === "100.0" && share < 1 ? ">99.9%" : `${one}%`;
  const two = (share * 100).toFixed(2);
  return Number(two) === 0 ? "<0.01%" : `${two}%`;
}

/** seconds for the Lambda cards: null -> "—", 0.121 -> "121 ms", 43.277 -> "43.3 s"; 0.9996 rounds to "1.0 s", not "1000 ms" */
export function formatSeconds(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const ms = Math.round(sec * 1000);
  if (ms < 1000) return `${ms} ms`;
  return `${sec.toFixed(1)} s`;
}

export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

/**
 * "2026-12-07" -> "Dec 7", or "Dec 7, 2026" with `year`. The date is read as UTC midnight and printed in UTC: in the
 * browser's own zone a date west of Greenwich would show as the day before.
 */
export function formatShortDate(date: string, { year = false }: { year?: boolean } = {}): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: year ? "numeric" : undefined,
    timeZone: "UTC",
  });
}

/** "Dec 7, 07:00 UTC": fixed zone, so server and browser agree */
export function formatUtcDateTime(iso: string): string {
  const s = new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${s} UTC`;
}
