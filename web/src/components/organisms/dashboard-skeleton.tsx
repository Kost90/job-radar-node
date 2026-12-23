import { Skeleton } from "@/components/ui/skeleton";
import { LAMBDA_FUNCTIONS } from "@/lib/constants";

const KPI_COUNT = 6;

/**
 * Same outline and heights as the loaded page, so nothing jumps when the data arrives. Add a block for every section.
 */
export function DashboardSkeleton() {
  return (
    <output className="flex flex-col gap-4">
      <span className="sr-only">Loading dashboard…</span>
      <Skeleton className="h-28 rounded-card sm:h-14.5" />
      <Skeleton className="mt-1.5 h-5 w-24 rounded-xs" />
      {/* KpiCard */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 xl:grid-cols-6">
        {Array.from({ length: KPI_COUNT }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders, never reordered
          <Skeleton key={i} className="h-39 rounded-card sm:h-41" />
        ))}
      </div>
      {/* ActivitySection */}
      <Skeleton className="h-119.25 rounded-card sm:h-103 lg:h-100.75" />
      {/* LambdasSection: from lg the three cards share a row and stretch to the tallest */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {LAMBDA_FUNCTIONS.map((fn) => (
          <Skeleton key={fn.key} className="h-110 rounded-card sm:h-111 lg:h-126.25 xl:h-111" />
        ))}
        <Skeleton className="h-107.5 rounded-card sm:col-span-full sm:h-96 lg:col-span-1 lg:h-126.25 xl:h-111" />
      </div>
      {/* RecentJobsSection: its height follows the number of jobs, but nothing below it can jump */}
      <Skeleton className="h-160 rounded-card sm:h-110" />
    </output>
  );
}
