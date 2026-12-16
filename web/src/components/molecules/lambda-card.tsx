import type { CSSProperties } from "react";
import { HealthBadge } from "@/components/ui/health-badge";
import { RangeBar } from "@/components/ui/range-bar";
import { Sparkline } from "@/components/ui/sparkline";
import { SuccessRing } from "@/components/ui/success-ring";
import type { LambdaCard as LambdaCardModel } from "@/lib/lambdas";
import { cn, formatCount, formatSeconds } from "@/lib/utils";

type Props = {
  card: LambdaCardModel;
  /** position in the grid: staggers the entrance, ring, range bars and sparkline (DESIGN.md 3.2) */
  index: number;
};

/** a big stat with a small label, as in the design: label 12 muted, value 22/650 */
function Stat({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  const exact = value.toLocaleString("en-US");
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        title={exact}
        className={cn(
          "text-[22px] leading-tight font-[650] tracking-[-0.02em] tabular-nums",
          danger && "text-danger-fg",
        )}
      >
        <span aria-hidden="true">{formatCount(value)}</span>
        <span className="sr-only">{exact}</span>
      </dd>
    </div>
  );
}

/**
 * Animation start times (ms) relative to page load, Replay or a range change (DESIGN.md 3.2). The spec's ring,
 * range-marker and sparkline delays are absolute, but this row only starts to fade in at ENTER_MS: with those delays
 * most of the drawing happened while the card was still transparent. So every draw starts at a fixed offset after
 * the card's own entrance instead, keeping the spec's per-card and per-bar stagger.
 */
const ENTER_MS = 400;
const ENTER_STAGGER_MS = 80;
const RING_AFTER_MS = 200;
const RANGE_AFTER_MS = 300;
const RANGE_STAGGER_MS = 140;
const SPARK_AFTER_MS = 400;

/** when the card at `index` of the Lambda row starts to fade in; the AI usage card, last in the row, uses it too */
export const rowEnterMs = (index: number) => ENTER_MS + index * ENTER_STAGGER_MS;

/**
 * One Lambda function over the selected range (DESIGN.md 1.2, 2, 6.2): health, success ring with invocations and
 * failures, cold-start and duration range bars, and the daily average duration as a sparkline. An `article`, not a
 * `section`: a labelled section is a region landmark, and one per card would crowd the landmark list.
 */
export function LambdaCard({ card, index }: Props) {
  const headingId = `lambda-${card.key}-heading`;
  const enter = rowEnterMs(index);
  return (
    <article
      aria-labelledby={headingId}
      style={
        {
          "--delay": `${enter}ms`,
          "--spark-delay": `${enter + SPARK_AFTER_MS}ms`,
        } as CSSProperties
      }
      className="section-enter flex min-w-0 flex-col gap-5 rounded-card border bg-card px-4 py-4.5 shadow-card sm:px-6 sm:py-5"
    >
      <div className="flex items-center gap-3">
        <div
          aria-hidden="true"
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-tile font-mono text-lg font-bold",
            card.tintClass,
            card.textClass,
          )}
        >
          λ
        </div>
        <div className="min-w-0 flex-1">
          <h3 id={headingId} className="text-[15px] font-semibold tracking-[-0.01em]">
            {card.name}
          </h3>
          <p className="mt-0.5 text-[13px] text-muted-foreground">{card.description}</p>
        </div>
        <HealthBadge health={card.health} />
      </div>

      <div className="flex items-center gap-5">
        <SuccessRing
          offset={card.ringOffset}
          label={card.successText}
          className={card.textClass}
          delayMs={enter + RING_AFTER_MS}
        />
        <p className="sr-only">
          Success rate {card.successRate === null ? "not available, no runs" : card.successText}
        </p>
        <dl className="grid flex-1 grid-cols-2 gap-x-6 gap-y-1">
          <Stat label="Invocations" value={card.stats.invocations} />
          <Stat label="Failed" value={card.stats.failed} danger={card.stats.failed > 0} />
        </dl>
      </div>

      {card.ranges.map((r, j) => {
        // no value in the range (no run, or no cold start): the dashes are visual only, a screen reader gets a sentence
        const empty = r.bar === null;
        return (
          <div key={r.label} className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2 text-[13px]">
              <h4 className="font-medium">{r.label}</h4>
              <p aria-hidden={empty || undefined} className="text-xs text-muted-foreground tabular-nums">
                avg <strong className="font-semibold text-foreground">{formatSeconds(r.timing.avg)}</strong> · last{" "}
                <strong className="font-semibold text-foreground">{formatSeconds(r.timing.last)}</strong>
              </p>
            </div>
            <RangeBar
              layout={r.bar}
              className={card.textClass}
              delayMs={enter + RANGE_AFTER_MS + j * RANGE_STAGGER_MS}
            />
            <p
              aria-hidden={empty || undefined}
              className="flex justify-between text-[11px] text-muted-foreground tabular-nums"
            >
              <span>min {formatSeconds(r.timing.min)}</span>
              <span>max {formatSeconds(r.timing.max)}</span>
            </p>
            {empty && <p className="sr-only">No data in this range</p>}
          </div>
        );
      })}

      <div className="flex flex-col gap-1.5">
        <p className="flex justify-between gap-2 text-xs text-muted-foreground">
          <span>Avg duration per day</span>
          {card.durationSeries.length > 0 ? (
            <span className="tabular-nums">{card.durationRange}</span>
          ) : (
            <>
              <span aria-hidden="true">{card.durationRange}</span>
              <span className="sr-only">: no runs in this range</span>
            </>
          )}
        </p>
        {/* no run in the range: keep the height, but draw no flat line that would read as a measured value */}
        {card.durationSeries.length > 0 ? (
          <Sparkline values={card.durationSeries} className={cn("h-13", card.textClass)} />
        ) : (
          <div aria-hidden="true" className="h-13" />
        )}
      </div>
    </article>
  );
}
