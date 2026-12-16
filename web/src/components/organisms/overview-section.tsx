import { KpiCard } from "@/components/molecules/kpi-card";
import type { KpiItem } from "@/lib/kpi";
import type { Range } from "@/lib/types";

type Props = {
  kpis: KpiItem[];
  range: Range;
  /** false when the previous period is older than the data the backend keeps: the deltas are all "—" */
  hasPrevious: boolean;
};

/** "Overview" heading with the range caption, then the KPI grid (DESIGN.md 1.4, 6.2) */
export function OverviewSection({ kpis, range, hasPrevious }: Props) {
  return (
    <section aria-labelledby="overview-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-0.5 pt-1.5">
        <h2 id="overview-heading" className="text-[15px] font-semibold tracking-[-0.01em]">
          Overview
        </h2>
        <p className="text-[13px] text-muted-foreground">
          Last {range} days{hasPrevious && ` · change vs previous ${range}`}
        </p>
      </div>

      {/* 6 across from xl (1280px, ~188px a card): auto-fit with minmax(190px) wraps 4+2 / 5+1 below ~1290px */}
      <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 xl:grid-cols-6">
        {kpis.map((item, i) => (
          <KpiCard key={item.key} item={item} index={i} />
        ))}
      </ul>
    </section>
  );
}
