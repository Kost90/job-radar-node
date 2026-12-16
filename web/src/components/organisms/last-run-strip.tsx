import { StatusPill } from "@/components/ui/status-pill";
import { METRICS } from "@/lib/constants";
import type { LastRun } from "@/lib/types";
import { formatCount, formatRelativeTime, formatUtcDateTime } from "@/lib/utils";

type Props = {
  lastRun: LastRun | null;
};

export function LastRunStrip({ lastRun }: Props) {
  if (!lastRun) {
    return (
      <section className="flex items-center gap-3 rounded-card border bg-card px-4 py-3.5 shadow-card sm:px-6">
        <StatusPill status="neutral">No runs yet</StatusPill>
        <span className="text-[13px] text-muted-foreground">The crawler has not finished a run.</span>
      </section>
    );
  }

  const ok = lastRun.status === "success";
  return (
    <section
      aria-label="Last run"
      className="flex flex-col gap-3.5 rounded-card border bg-card px-4 py-3.5 shadow-card sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-8 sm:px-6"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill status={ok ? "success" : "danger"}>{ok ? "Last run finished" : "Last run failed"}</StatusPill>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {formatRelativeTime(lastRun.finishedAt)} · {formatUtcDateTime(lastRun.finishedAt)}
        </span>
        <span className="max-w-48 truncate font-mono text-xs text-muted-foreground" title={lastRun.runId}>
          {lastRun.runId}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 sm:flex sm:flex-wrap sm:gap-x-6">
        {METRICS.map((m) => (
          <div key={m.key} className="flex items-center gap-2">
            <dt className="flex items-center gap-2 text-xs text-muted-foreground">
              <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${m.dotClass}`} />
              {m.label}
            </dt>
            <dd className="text-sm font-semibold tabular-nums">{formatCount(lastRun.counts[m.key])}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
