"use client";
import { type CSSProperties, useState } from "react";
import { BarPlot } from "@/components/molecules/bar-plot";
import { ChartTooltip } from "@/components/molecules/chart-tooltip";
import { rowEnterMs } from "@/components/molecules/lambda-card";
import { TokenDonut } from "@/components/ui/token-donut";
import type { AiUsageCard as AiUsageModel } from "@/lib/ai-usage";
import { LAMBDA_FUNCTIONS } from "@/lib/constants";
import { sounds } from "@/lib/sound";
import { cn, formatCount, formatPercent, formatShortDate, formatUsd } from "@/lib/utils";

type Props = {
  model: AiUsageModel;
  /** first and last date of the range, for the screen-reader table's caption */
  from: string;
  to: string;
};

/**
 * Animation start times (ms) relative to the card's own entrance, as in LambdaCard: the spec's donut (350ms) and
 * spend-bar (550ms) delays are absolute, but this card only starts to fade in after the two Lambda cards.
 */
const ENTER_MS = rowEnterMs(LAMBDA_FUNCTIONS.length);
const DONUT_AFTER_MS = 200;
const BARS_AFTER_MS = 300;
/** DESIGN.md 3.2: daily spend bars grow for 800ms, the row staggered over 500ms */
const BAR_ANIMATION = { delayMs: ENTER_MS + BARS_AFTER_MS, durationMs: 800, spreadMs: 500 };

const LEGEND = [
  { key: "input", label: "Input", dotClass: "bg-chart-purple" },
  { key: "output", label: "Output", dotClass: "bg-chart-pink" },
] as const;

/** a stat in the design's style: label 12 muted, value 22/650 (`large`) or 15/600 */
function Stat({ label, value, large = false }: { label: string; value: string; large?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "tabular-nums",
          large ? "text-[22px] leading-tight font-[650] tracking-[-0.02em]" : "text-[15px] leading-snug font-semibold",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

/** the sparkle glyph of the design's icon tile */
function SparkleIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4.5"
      role="presentation"
    >
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </svg>
  );
}

/**
 * "AI usage" card, last in the Lambda row (DESIGN.md 1.2, 2, 3.2, 6.2): tokens of the range as a donut with an
 * input/output legend, spend stats, and the daily spend as a bar strip (the BarPlot of Pipeline activity) whose
 * tooltip shows the day's tokens. One column on a phone, the whole row on a tablet, one of three on a desktop.
 */
export function AiUsageCard({ model, from, to }: Props) {
  const [hovered, setHovered] = useState<number | null>(null);
  const tokens = { input: model.inputTokens, output: model.outputTokens };
  const shares = { input: model.inputShare, output: model.outputShare };

  const hover = (index: number | null) => {
    if (index === hovered) return;
    // pitch rises with the bar's height (DESIGN.md 4: data tick)
    if (index !== null) sounds.dataTick(model.bars[index]?.ratio ?? 0);
    setHovered(index);
  };

  return (
    <article
      aria-labelledby="ai-usage-heading"
      style={{ "--delay": `${ENTER_MS}ms` } as CSSProperties}
      className="section-enter flex min-w-0 flex-col gap-5 rounded-card border bg-card px-4 py-4.5 shadow-card sm:col-span-full sm:px-6 sm:py-5 lg:col-span-1"
    >
      <div className="flex items-center gap-3">
        <div
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-tile bg-primary-tint text-primary"
        >
          <SparkleIcon />
        </div>
        <div className="min-w-0 flex-1">
          <h3 id="ai-usage-heading" className="text-[15px] font-semibold tracking-[-0.01em]">
            AI usage
          </h3>
          <p className="mt-0.5 text-[13px] text-muted-foreground">Tokens and spend for the period</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-5.5">
        <TokenDonut segments={model.donut} label={formatCount(model.totalTokens)} delayMs={ENTER_MS + DONUT_AFTER_MS} />
        <dl className="flex min-w-35 flex-1 flex-col gap-2.5">
          <div className="sr-only">
            <dt>Total tokens</dt>
            <dd>{model.totalTokens.toLocaleString("en-US")}</dd>
          </div>
          {LEGEND.map(({ key, label, dotClass }) => (
            <div key={key} className="flex items-center gap-2 text-[13px]">
              {/* the square sits inside the dt: a dl group may hold only dt and dd */}
              <dt className="flex flex-1 items-center gap-2 text-muted-foreground">
                <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-[3px]", dotClass)} />
                {label}
                <span className="sr-only"> tokens</span>
              </dt>
              <dd className="font-semibold tabular-nums" title={tokens[key].toLocaleString("en-US")}>
                <span aria-hidden="true">{formatCount(tokens[key])}</span>
                <span className="sr-only">{tokens[key].toLocaleString("en-US")}</span>
              </dd>
              <dd className="w-11 text-right text-xs text-muted-foreground tabular-nums">
                {formatPercent(shares[key])}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <dl className="grid grid-cols-2 gap-x-5 gap-y-3.5 sm:grid-cols-4 lg:grid-cols-2">
        <Stat label="Spend, period" value={formatUsd(model.costUsd)} large />
        <Stat label="Per scored job" value={formatUsd(model.perScoredJobUsd)} large />
        <Stat label="Last run" value={formatUsd(model.lastRunUsd)} />
        <Stat label="All time" value={formatUsd(model.allTimeUsd)} />
      </dl>

      <div className="flex flex-col gap-1.5">
        <p aria-hidden="true" className="text-xs text-muted-foreground">
          Daily spend
        </p>
        <BarPlot
          compact
          className="h-13"
          bars={model.bars.map((bar) => ({ key: bar.date, ratio: bar.ratio }))}
          barClass="bg-chart-purple"
          hovered={hovered}
          onHover={hover}
          animation={BAR_ANIMATION}
          tooltip={(i) => {
            const bar = model.bars[i];
            return (
              <ChartTooltip
                title={`${formatShortDate(bar.date, { year: true })} · ${formatUsd(bar.usage.costUsd)}`}
                note={bar.hasData ? undefined : "No run this day"}
                rows={[
                  {
                    key: "input",
                    label: "Input tokens",
                    dotClass: "bg-chart-purple",
                    value: bar.usage.inputTokens.toLocaleString("en-US"),
                  },
                  {
                    key: "output",
                    label: "Output tokens",
                    dotClass: "bg-chart-pink",
                    value: bar.usage.outputTokens.toLocaleString("en-US"),
                  },
                  {
                    key: "scored",
                    label: "AI scored",
                    dotClass: "bg-chart-orange",
                    value: bar.aiScored.toLocaleString("en-US"),
                  },
                ]}
              />
            );
          }}
        />
      </div>

      <table className="sr-only">
        <caption>
          AI spend per day, {formatShortDate(from, { year: true })} to {formatShortDate(to, { year: true })}
        </caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Spend</th>
            <th scope="col">Input tokens</th>
            <th scope="col">Output tokens</th>
            <th scope="col">AI scored</th>
          </tr>
        </thead>
        <tbody>
          {model.bars.map((bar) => (
            <tr key={bar.date}>
              <th scope="row">{formatShortDate(bar.date, { year: true })}</th>
              {bar.hasData ? (
                <>
                  <td>{formatUsd(bar.usage.costUsd)}</td>
                  <td>{bar.usage.inputTokens.toLocaleString("en-US")}</td>
                  <td>{bar.usage.outputTokens.toLocaleString("en-US")}</td>
                  <td>{bar.aiScored.toLocaleString("en-US")}</td>
                </>
              ) : (
                <td colSpan={4}>No run</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}
