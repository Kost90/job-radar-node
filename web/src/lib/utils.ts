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
