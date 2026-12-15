export const DASHBOARD_URL = "/data/dashboard.json";
export const ATS_NAMES = ["greenhouse", "ashby", "workable"] as const;
export const DASHBOARD_LIMITS = {
  runId: 128,
  jobText: 300,
  advice: 1000,
} as const;
export const RECOMMENDATIONS = ["apply_as_is", "tailor_resume", "skip"] as const;
export const MAX_RECENT_JOBS = 30;
export const FETCH_TIMEOUT_MS = 15_000;
export const RANGES = [7, 14, 21] as const;
export const DEFAULT_RANGE = 7;
/** days of `daily` and `recentJobs` the backend keeps (docs/dashboard.md) */
export const DATA_WINDOW_DAYS = 21;
export const SOUND_STORAGE_KEY = "job-radar:muted";
// Colours are fixed per metric everywhere (DESIGN.md 1.2). Class names are literal so Tailwind sees them.
export const METRICS = [
  { key: "fetched", label: "Postings scanned", dotClass: "bg-chart-sky" },
  { key: "matched", label: "Matches", dotClass: "bg-chart-purple" },
  { key: "enqueued", label: "Enqueued", dotClass: "bg-chart-lilac" },
  { key: "written", label: "Written", dotClass: "bg-chart-green" },
  { key: "aiScored", label: "AI scored", dotClass: "bg-chart-orange" },
  { key: "failedBoards", label: "Failed boards", dotClass: "bg-chart-pink" },
] as const;
