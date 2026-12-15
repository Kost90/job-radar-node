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
