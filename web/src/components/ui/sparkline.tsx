import { useMemo } from "react";
import { sparkPaths } from "@/lib/kpi";
import { cn } from "@/lib/utils";

const W = 100;
const H = 32;

type Props = {
  values: number[];
  /** colour of the line and area, e.g. `text-chart-sky` */
  className?: string;
};

/** Decorative trend line (DESIGN.md 2: sparkline). The wrapper's `.spark-draw` reveals it left to right. */
export function Sparkline({ values, className }: Props) {
  const { line, area } = useMemo(() => sparkPaths(values, W, H), [values]);
  return (
    <div aria-hidden="true" className={cn("spark-draw h-[34px]", className)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block size-full overflow-visible"
        role="presentation"
      >
        <path d={area} fill="currentColor" fillOpacity={0.12} />
        <path
          d={line}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}
