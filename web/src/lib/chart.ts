/** shifted inwards near the plot's edges so the tooltip is never clipped */
export type TooltipShift = "left" | "center" | "right";

/** the outer 20% of the plot on each side shifts the tooltip */
export function tooltipShift(index: number, bars: number): TooltipShift {
  const centre = (index + 0.5) / bars;
  if (centre < 0.2) return "left";
  if (centre > 0.8) return "right";
  return "center";
}

export type BarDensity = { gap: string; radius: string };

/**
 * Literal classes, so Tailwind sees them. Rows that line up with the bars, such as the date labels, must use the same gap.
 */
export function barDensity(bars: number, compact = false): BarDensity {
  if (compact) return { gap: "gap-0.5", radius: "rounded-t-[3px]" };
  if (bars > 20) return { gap: "gap-0.75", radius: "rounded-t-[3px]" };
  if (bars > 10) return { gap: "gap-1.5", radius: "rounded-t-xs" };
  return { gap: "gap-3", radius: "rounded-t-xs" };
}
