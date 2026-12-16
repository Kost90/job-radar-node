import type { DashboardV1, RangeView, Usage } from "./types";

/** circumference of the token donut (r 48, DESIGN.md 2: donut) */
export const DONUT_LEN = 2 * Math.PI * 48;
/** gap between the two donut segments, taken from the end of each (DESIGN.md 2: 2px gap) */
export const DONUT_GAP = 2;

/** one arc of the donut: `stroke-dasharray: length DONUT_LEN` and `stroke-dashoffset: offset` */
export type DonutSegment = { length: number; offset: number };

export type SpendBar = {
  date: string;
  /** the day's tokens and cost, for the tooltip */
  usage: Usage;
  /** jobs scored by the AI that day */
  aiScored: number;
  /** false for a day without a `daily` entry (no run) */
  hasData: boolean;
  /** bar height as a share of the strip, 0..1: the day's cost over the range's most expensive day */
  ratio: number;
};

export type AiUsageCard = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** input / total; null without tokens (then nothing has a share and the donut is an empty track) */
  inputShare: number | null;
  outputShare: number | null;
  /** null without tokens */
  donut: { input: DonutSegment; output: DonutSegment } | null;
  /** spend over the range */
  costUsd: number;
  /** spend over the range / jobs AI-scored in it; null when no job was scored */
  perScoredJobUsd: number | null;
  /** the newest run's spend; null when there has been no run yet */
  lastRunUsd: number | null;
  /** spend since the dashboard started counting (the `TOTAL` row, not limited to the kept 21 days) */
  allTimeUsd: number;
  /** oldest first, one per day of the range */
  bars: SpendBar[];
};

/**
 * Both arcs start at 12 o'clock (the SVG is rotated -90°): input runs from 0 to its share, output from there to the
 * end, so its offset is minus the input's length. The gap is cut only between two real segments: a lone segment is
 * the full circle.
 */
export function donutSegments(inputShare: number): { input: DonutSegment; output: DonutSegment } {
  const gap = inputShare > 0 && inputShare < 1 ? DONUT_GAP : 0;
  return {
    input: { length: Math.max(0, DONUT_LEN * inputShare - gap), offset: 0 },
    output: { length: Math.max(0, DONUT_LEN * (1 - inputShare) - gap), offset: -DONUT_LEN * inputShare },
  };
}

/** everything the AI usage card shows for the selected range; `ai` is `data.ai`, which does not follow the range */
export function buildAiUsage(view: RangeView, ai: DashboardV1["ai"], hasLastRun: boolean): AiUsageCard {
  const { inputTokens, outputTokens, costUsd } = view.usage;
  const totalTokens = inputTokens + outputTokens;
  const inputShare = totalTokens > 0 ? inputTokens / totalTokens : null;
  const scored = view.counts.aiScored;
  const maxCost = Math.max(0, ...view.days.map((d) => d.usage.costUsd));

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    inputShare,
    outputShare: inputShare === null ? null : 1 - inputShare,
    donut: inputShare === null ? null : donutSegments(inputShare),
    costUsd,
    perScoredJobUsd: scored > 0 ? costUsd / scored : null,
    lastRunUsd: hasLastRun ? ai.lastRun.costUsd : null,
    allTimeUsd: ai.total.costUsd,
    bars: view.days.map((d) => ({
      date: d.date,
      usage: d.usage,
      aiScored: d.counts.aiScored,
      hasData: d.hasData,
      ratio: maxCost > 0 ? d.usage.costUsd / maxCost : 0,
    })),
  };
}
