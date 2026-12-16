import type { DashboardJob, Recommendation } from "./types";
import { formatShortDate } from "./utils";

/** circumference of the small AI score ring in a job row (r 11, DESIGN.md 3.2: table score rings) */
export const JOB_RING_LEN = 2 * Math.PI * 11;

/** filter tabs of the Recent jobs card, in display order */
export const JOB_FILTERS = ["all", "apply_as_is", "tailor_resume", "skip"] as const;
export type JobFilter = (typeof JOB_FILTERS)[number];
export const DEFAULT_JOB_FILTER: JobFilter = "all";

const TAB_LABELS: Record<JobFilter, string> = {
  all: "All",
  apply_as_is: "Apply",
  tailor_resume: "Tailor",
  skip: "Skip",
};

export type PillTone = "success" | "warning" | "danger" | "neutral";

/**
 * the recommendation pill (DESIGN.md 1.2: apply_as_is → success, tailor_resume → warning, skip → danger); `none` is
 * a job written without an AI score (over the daily LLM budget, or the scorer failed)
 */
export const RECOMMENDATION_STYLES: Record<Recommendation | "none", { label: string; tone: PillTone }> = {
  apply_as_is: { label: "Apply as is", tone: "success" },
  tailor_resume: { label: "Tailor résumé", tone: "warning" },
  skip: { label: "Skip", tone: "danger" },
  none: { label: "Not scored", tone: "neutral" },
};

/** colour of the AI score ring (DESIGN.md 1.2: >= 75 green, >= 55 orange, otherwise pink); literal for Tailwind */
export function scoreRingClass(score: number): string {
  if (score >= 75) return "text-chart-green";
  if (score >= 55) return "text-chart-orange";
  return "text-chart-pink";
}

/** stroke-dashoffset of the ring: JOB_RING_LEN (empty) for no score, 0 for 100 */
export function scoreRingOffset(score: number | null): number {
  if (score === null) return JOB_RING_LEN;
  const share = Math.min(100, Math.max(0, score)) / 100;
  return JOB_RING_LEN * (1 - share);
}

export type JobTab = { key: JobFilter; label: string; count: number };

export type JobRow = {
  /** position in the range's job list: stable for a given view, used for React keys and the open row */
  id: string;
  title: string;
  company: string;
  /** may be empty: some boards give none */
  location: string;
  /** "Dec 7" */
  date: string;
  source: DashboardJob["source"];
  keywordScore: number;
  aiScore: number | null;
  ringOffset: number;
  /** null without an AI score (the ring is an empty track) */
  ringClass: string | null;
  recommendation: { label: string; tone: PillTone };
  advice: string;
  skills: string[];
  url: string;
};

export type RecentJobs = {
  /** jobs in the range, whatever the filter */
  total: number;
  tabs: JobTab[];
  /** the jobs the filter keeps, newest first (the order of `jobs`) */
  rows: JobRow[];
};

const NO_ADVICE = "No AI advice for this job.";

function toRow(job: DashboardJob, index: number): JobRow {
  return {
    id: String(index),
    title: job.title,
    company: job.company,
    location: job.location,
    date: formatShortDate(job.date),
    source: job.source,
    keywordScore: job.keywordScore,
    aiScore: job.aiScore,
    ringOffset: scoreRingOffset(job.aiScore),
    ringClass: job.aiScore === null ? null : scoreRingClass(job.aiScore),
    recommendation: RECOMMENDATION_STYLES[job.recommendation ?? "none"],
    advice: job.advice?.trim() ? job.advice : NO_ADVICE,
    skills: job.skills,
    url: job.url,
  };
}

/**
 * The Recent jobs card for the range's jobs (`view.recentJobs`, newest first) and the selected filter tab. A job
 * without a recommendation counts only under "All".
 */
export function buildRecentJobs(jobs: DashboardJob[], filter: JobFilter): RecentJobs {
  const count = (key: JobFilter) =>
    key === "all" ? jobs.length : jobs.filter((job) => job.recommendation === key).length;

  return {
    total: jobs.length,
    tabs: JOB_FILTERS.map((key) => ({ key, label: TAB_LABELS[key], count: count(key) })),
    rows: jobs.flatMap((job, i) => (filter === "all" || job.recommendation === filter ? [toRow(job, i)] : [])),
  };
}
