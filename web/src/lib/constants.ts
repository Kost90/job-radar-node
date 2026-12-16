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
// `textClass` colours SVG marks drawn with `currentColor`; `increaseIsBad` flips the delta badge's tone.
export const METRICS = [
  {
    key: "fetched",
    label: "Postings scanned",
    hint: "Postings crawled from boards",
    dotClass: "bg-chart-sky",
    textClass: "text-chart-sky",
    increaseIsBad: false,
  },
  {
    key: "matched",
    label: "Matches",
    hint: "Passed the keyword filter",
    dotClass: "bg-chart-purple",
    textClass: "text-chart-purple",
    increaseIsBad: false,
  },
  {
    key: "enqueued",
    label: "Enqueued",
    hint: "Sent to the processing queue",
    dotClass: "bg-chart-lilac",
    textClass: "text-chart-lilac",
    increaseIsBad: false,
  },
  {
    key: "written",
    label: "Written",
    hint: "New rows in the sheet",
    dotClass: "bg-chart-green",
    textClass: "text-chart-green",
    increaseIsBad: false,
  },
  {
    key: "aiScored",
    label: "AI scored",
    hint: "Scored by the AI",
    dotClass: "bg-chart-orange",
    textClass: "text-chart-orange",
    increaseIsBad: false,
  },
  {
    key: "failedBoards",
    label: "Failed boards",
    hint: "Boards that errored",
    dotClass: "bg-chart-pink",
    textClass: "text-chart-pink",
    increaseIsBad: true,
  },
] as const;
