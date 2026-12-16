"use client";
import { useEffect, useMemo, useState } from "react";
import { ErrorState } from "@/components/molecules/error-state";
import { ActivitySection } from "@/components/organisms/activity-section";
import { AiUsageCard } from "@/components/organisms/ai-usage-card";
import { DashboardSkeleton } from "@/components/organisms/dashboard-skeleton";
import { Header } from "@/components/organisms/header";
import { LambdasSection } from "@/components/organisms/lambdas-section";
import { LastRunStrip } from "@/components/organisms/last-run-strip";
import { OverviewSection } from "@/components/organisms/overview-section";
import { RecentJobsSection } from "@/components/organisms/recent-jobs-section";
import { useDashboard } from "@/hooks/use-dashboard";
import { useRange } from "@/hooks/use-range";
import { useSound } from "@/hooks/use-sound";
import { buildAiUsage } from "@/lib/ai-usage";
import { DEFAULT_ACTIVITY_METRIC } from "@/lib/constants";
import type { DashboardError } from "@/lib/errors";
import { buildKpis } from "@/lib/kpi";
import { buildLambdaCards } from "@/lib/lambdas";
import { selectRange } from "@/lib/range";
import { DEFAULT_JOB_FILTER, type JobFilter } from "@/lib/recent-jobs";
import type { ActivityMetric } from "@/lib/types";

export function DashboardTemplate() {
  const [range, setRange] = useRange();
  const { muted, toggleMute, soundProps } = useSound();
  const [replayKey, setReplayKey] = useState(0);
  // here, not in ActivitySection / RecentJobsSection: the sections below are remounted on a range change or Replay, which would reset it
  const [activityMetric, setActivityMetric] = useState<ActivityMetric>(DEFAULT_ACTIVITY_METRIC);
  const [jobFilter, setJobFilter] = useState<JobFilter>(DEFAULT_JOB_FILTER);

  const { data, error, isLoading, refetch } = useDashboard();
  // the range-dependent data (daily, sums, previous period, Lambda stats, recent jobs); totals, lastRun, skills come
  // from `data`
  const view = useMemo(() => (data ? selectRange(data, range) : null), [data, range]);
  const kpis = useMemo(() => (view ? buildKpis(view) : null), [view]);
  const lambdaCards = useMemo(() => (view ? buildLambdaCards(view) : null), [view]);
  const aiUsage = useMemo(
    () => (data && view ? buildAiUsage(view, data.ai, data.lastRun !== null) : null),
    [data, view],
  );

  // refetch() clears `error`; keep showing the last one while retrying so the focused "Try again" button stays mounted
  const [failure, setFailure] = useState<DashboardError | null>(null);
  useEffect(() => {
    if (data) setFailure(null);
    else if (error) setFailure(error);
  }, [data, error]);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto flex max-w-340 flex-col gap-4 px-4 pt-5 pb-10 sm:px-[clamp(16px,4vw,40px)] sm:pt-7 sm:pb-16">
        <Header
          range={range}
          onRangeChange={setRange}
          muted={muted}
          onToggleMute={toggleMute}
          onReplay={() => setReplayKey((k) => k + 1)}
          soundProps={soundProps}
        />
        {/* keyed by replayKey and range: Replay and a range change restart the sections' animations (DESIGN.md 3.2)
            but keep focus in the header */}
        <div key={`${replayKey}-${range}`} className="flex flex-col gap-4">
          {data && view && kpis && lambdaCards && aiUsage ? (
            <>
              <LastRunStrip lastRun={data.lastRun} />
              <OverviewSection kpis={kpis} range={view.range} hasPrevious={view.previous !== null} />
              <ActivitySection
                view={view}
                metric={activityMetric}
                onMetricChange={setActivityMetric}
                soundProps={soundProps}
              />
              {/* the AI usage card shares the grid with the Lambda cards (DESIGN.md 6.2) */}
              <LambdasSection cards={lambdaCards}>
                <AiUsageCard model={aiUsage} from={view.from} to={view.to} />
              </LambdasSection>
              <RecentJobsSection
                jobs={view.recentJobs}
                range={view.range}
                filter={jobFilter}
                onFilterChange={setJobFilter}
                soundProps={soundProps}
              />
            </>
          ) : failure ? (
            <ErrorState error={failure} onRetry={refetch} retrying={isLoading} />
          ) : (
            <DashboardSkeleton />
          )}
        </div>
      </div>
    </div>
  );
}
