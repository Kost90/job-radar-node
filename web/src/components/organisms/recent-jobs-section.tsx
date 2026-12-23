"use client";
import { type CSSProperties, useMemo, useState } from "react";
import { JobCard } from "@/components/molecules/job-card";
import { JobFilterTabs } from "@/components/molecules/job-filter-tabs";
import { JOB_TABLE_COLS, JobRow } from "@/components/molecules/job-row";
import { rowEnterMs } from "@/components/molecules/lambda-card";
import type { useSound } from "@/hooks/use-sound";
import { LAMBDA_FUNCTIONS } from "@/lib/constants";
import { buildRecentJobs, type JobFilter } from "@/lib/recent-jobs";
import { sounds } from "@/lib/sound";
import type { DashboardJob, Range } from "@/lib/types";
import { cn } from "@/lib/utils";

type Props = {
  jobs: DashboardJob[];
  range: Range;
  /** the selected tab; kept by the template so it survives a range change or Replay */
  filter: JobFilter;
  onFilterChange: (filter: JobFilter) => void;
  soundProps: ReturnType<typeof useSound>["soundProps"];
};

const ENTER_MS = rowEnterMs(LAMBDA_FUNCTIONS.length + 1);
const MARKS_AFTER_MS = 200;
const ROW_STAGGER_MS = 60;
const markDelay = (index: number) => ENTER_MS + MARKS_AFTER_MS + index * ROW_STAGGER_MS;

function EmptyLine({ children }: { children: string }) {
  return <p className="border-t px-4 py-6 text-center text-[13px] text-muted-foreground sm:px-6">{children}</p>;
}

export function RecentJobsSection({ jobs, range, filter, onFilterChange, soundProps }: Props) {
  const [openId, setOpenId] = useState<string | null>(null);
  const model = useMemo(() => buildRecentJobs(jobs, filter), [jobs, filter]);
  const clickSound = soundProps("click");

  const toggle = (id: string) => {
    clickSound.onClick();
    setOpenId((current) => (current === id ? null : id));
  };

  const caption =
    model.total === 0 ? (
      `No matches in the last ${range} days`
    ) : (
      <>
        {model.total} latest {model.total === 1 ? "match" : "matches"} ·{" "}
        <span className="[@media(hover:none)]:hidden">click</span>
        <span className="hidden [@media(hover:none)]:inline">tap</span> a row for AI advice
      </>
    );

  return (
    <section
      aria-labelledby="jobs-heading"
      style={{ "--delay": `${ENTER_MS}ms` } as CSSProperties}
      className="section-enter flex flex-col overflow-hidden rounded-card border bg-card shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4.5 pb-3.5 sm:px-6 sm:pt-5 sm:pb-4">
        <div>
          <h2 id="jobs-heading" className="text-[15px] font-semibold tracking-[-0.01em]">
            Recent jobs
          </h2>
          <p className="mt-1 text-[13px] text-muted-foreground">{caption}</p>
        </div>
        {model.total > 0 && (
          <JobFilterTabs
            tabs={model.tabs}
            value={filter}
            itemProps={clickSound}
            onChange={(next) => {
              if (next === filter) return;
              setOpenId(null);
              onFilterChange(next);
            }}
          />
        )}
      </div>

      {model.total > 0 && model.rows.length === 0 && (
        <EmptyLine>{`No jobs with this recommendation in the last ${range} days`}</EmptyLine>
      )}

      {model.rows.length > 0 && (
        <>
          {/* sm and up: a table that scrolls sideways on a narrow desktop */}
          <div className="hidden overflow-x-auto sm:block">
            <div className="lg:min-w-205">
              <div
                aria-hidden="true"
                className={cn(
                  "grid h-10 items-center gap-3 border-t bg-table-head px-6 text-xs font-medium text-muted-foreground",
                  JOB_TABLE_COLS,
                )}
              >
                <span>Role</span>
                <span>Source</span>
                <span className="hidden lg:block">Location</span>
                <span>Keyword</span>
                <span>AI score</span>
                <span>Recommendation</span>
                <span />
              </div>
              <ul aria-label="Recent jobs">
                {model.rows.map((row, i) => (
                  <JobRow
                    key={row.id}
                    row={row}
                    open={openId === row.id}
                    onToggle={() => toggle(row.id)}
                    onPointerEnter={sounds.rowTick}
                    delayMs={markDelay(i)}
                  />
                ))}
              </ul>
            </div>
          </div>

          {/* phone: a card per job */}
          <ul aria-label="Recent jobs" className="sm:hidden">
            {model.rows.map((row, i) => (
              <JobCard
                key={row.id}
                row={row}
                open={openId === row.id}
                onToggle={() => toggle(row.id)}
                delayMs={markDelay(i)}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
