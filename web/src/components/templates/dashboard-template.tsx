"use client";
import { useEffect, useState } from "react";
import { ErrorState } from "@/components/molecules/error-state";
import { DashboardSkeleton } from "@/components/organisms/dashboard-skeleton";
import { Header } from "@/components/organisms/header";
import { LastRunStrip } from "@/components/organisms/last-run-strip";
import { useDashboard } from "@/hooks/use-dashboard";
import { useSound } from "@/hooks/use-sound";
import { DEFAULT_RANGE } from "@/lib/constants";
import type { DashboardError } from "@/lib/errors";
import type { Range } from "@/lib/types";

export function DashboardTemplate() {
  const [range, setRange] = useState<Range>(DEFAULT_RANGE);
  const { muted, toggleMute, soundProps } = useSound();
  const [replayKey, setReplayKey] = useState(0);

  const { data, error, isLoading, refetch } = useDashboard();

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
        {/* keyed by replayKey: Replay restarts the sections' animations but keeps focus in the header */}
        <div key={replayKey} className="flex flex-col gap-4">
          {data ? (
            <>
              <LastRunStrip lastRun={data.lastRun} />
              {/* TODO(owner): sections (KPI grid, activity chart, ...) go here */}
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
