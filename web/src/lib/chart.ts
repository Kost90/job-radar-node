/** where a bar chart's tooltip sits relative to its bar: shifted inwards near the plot's edges so it is never clipped */
export type TooltipShift = "left" | "center" | "right";

/** the bar's centre in the left 20% of the plot -> "left", in the right 20% -> "right" (DESIGN.md 6.5) */
export function tooltipShift(index: number, bars: number): TooltipShift {
  const centre = (index + 0.5) / bars;
  if (centre < 0.2) return "left";
  if (centre > 0.8) return "right";
  return "center";
}

export type BarDensity = { gap: string; radius: string };

/**
 * gap between bars and their top radius: narrower bars for more days (literal classes, so Tailwind sees them). Rows
 * that line up with the bars, such as the date labels under the activity chart, must use the same gap. `compact` is
 * the small strip without axes (AI daily spend): a fixed 2px gap and 3px radius whatever the number of bars.
 */
export function barDensity(bars: number, compact = false): BarDensity {
  if (compact) return { gap: "gap-0.5", radius: "rounded-t-[3px]" };
  if (bars > 20) return { gap: "gap-0.75", radius: "rounded-t-[3px]" };
  if (bars > 10) return { gap: "gap-1.5", radius: "rounded-t-xs" };
  return { gap: "gap-3", radius: "rounded-t-xs" };
}
