import type { CSSProperties } from "react";
import { DeltaBadge } from "@/components/ui/delta-badge";
import { Sparkline } from "@/components/ui/sparkline";
import type { KpiItem } from "@/lib/kpi";
import { formatCount } from "@/lib/utils";

type Props = {
  item: KpiItem;
  /** position in the grid: staggers the entrance and the sparkline (DESIGN.md 3.2) */
  index: number;
};

/** "↑ 12.4%" -> "Up 12.4% vs previous period": what a screen reader gets instead of the arrow badges */
function deltaLabel({ text, tone }: KpiItem["delta"]): string {
  if (tone === "neutral") return "No comparison with the previous period";
  return `${text.replace("↑", "Up").replace("↓", "Down")} vs previous period`;
}

/**
 * One KPI tile. Phone: the delta sits under the sparkline with "vs prev." and the hint is hidden; sm+: delta top right
 * (as in the design reference). Both delta badges are visual only: a screen reader gets one sr-only sentence instead.
 */
export function KpiCard({ item, index }: Props) {
  const exact = item.value.toLocaleString("en-US");
  return (
    <li
      data-kpi={item.key}
      style={{ "--i": index } as CSSProperties}
      className="kpi-enter flex min-w-0 flex-col gap-2.5 rounded-card border bg-card px-3.5 pt-3.5 pb-3 shadow-card sm:px-4.5 sm:pt-4.5 sm:pb-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-muted-foreground">
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-[2px] ${item.dotClass}`} />
          <span className="truncate">{item.label}</span>
        </h3>
        <DeltaBadge delta={item.delta} aria-hidden="true" className="hidden sm:inline-flex" />
      </div>

      <p className="text-2xl leading-none font-[650] tracking-[-0.03em] tabular-nums sm:text-[30px]" title={exact}>
        <span aria-hidden="true">{formatCount(item.value)}</span>
        <span className="sr-only">{exact}</span>
      </p>
      <p className="sr-only">{deltaLabel(item.delta)}</p>

      <Sparkline values={item.series} className={item.textClass} />

      <p className="hidden text-xs text-muted-foreground sm:block">{item.hint}</p>
      <p aria-hidden="true" className="flex items-center gap-1.5 text-xs text-muted-foreground sm:hidden">
        <DeltaBadge delta={item.delta} />
        vs prev.
      </p>
    </li>
  );
}
