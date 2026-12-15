import { Skeleton } from "@/components/ui/skeleton";

const KPI_COUNT = 6;

/** Same outline as the loaded page below the header. Add a block here for every new section. */
export function DashboardSkeleton() {
  return (
    <output className="flex flex-col gap-4">
      <span className="sr-only">Loading dashboard…</span>
      <Skeleton className="h-28 rounded-card sm:h-[58px]" />
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 lg:grid-cols-6">
        {Array.from({ length: KPI_COUNT }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders, never reordered
          <Skeleton key={i} className="h-[118px] rounded-card" />
        ))}
      </div>
    </output>
  );
}
