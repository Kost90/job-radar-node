import { Skeleton } from "@/components/ui/skeleton";
import { LAMBDA_FUNCTIONS } from "@/lib/constants";

const KPI_COUNT = 6;

/** Same outline as the loaded page below the header. Add a block here for every new section. */
export function DashboardSkeleton() {
  return (
    <output className="flex flex-col gap-4">
      <span className="sr-only">Loading dashboard…</span>
      <Skeleton className="h-28 rounded-card sm:h-14.5" />
      <Skeleton className="mt-1.5 h-5 w-24 rounded-xs" />
      {/* cards as tall as a KpiCard (156px phone, 164px sm+), so the page does not jump when the data arrives */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3.5 xl:grid-cols-6">
        {Array.from({ length: KPI_COUNT }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholders, never reordered
          <Skeleton key={i} className="h-39 rounded-card sm:h-41" />
        ))}
      </div>
      {/* as tall as ActivitySection: 477px phone (2×2 tabs, 200px plot), 412px sm (240px plot; the description wraps up
          to ~900px), 403px lg (250px plot, one-line description) */}
      <Skeleton className="h-119.25 rounded-card sm:h-103 lg:h-100.75" />
      {/* the grid of LambdasSection, cards as tall as a LambdaCard: ~440px phone, ~444px sm (the description wraps to
          two lines), 424px lg */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(320px,1fr))]">
        {LAMBDA_FUNCTIONS.map((fn) => (
          <Skeleton key={fn.key} className="h-110 rounded-card sm:h-111 lg:h-106" />
        ))}
      </div>
    </output>
  );
}
