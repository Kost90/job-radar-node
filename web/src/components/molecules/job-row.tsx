import { ChevronDown } from "lucide-react";
import { useId } from "react";
import { KeywordBar } from "@/components/ui/keyword-bar";
import { OpenPostingLink } from "@/components/ui/open-posting-link";
import { RecommendationPill } from "@/components/ui/recommendation-pill";
import { ScoreRing } from "@/components/ui/score-ring";
import { SkillChips } from "@/components/ui/skill-chips";
import { SourceTag } from "@/components/ui/source-tag";
import type { JobRow as JobRowModel } from "@/lib/recent-jobs";
import { cn } from "@/lib/utils";

/**
 * Columns of the jobs table (DESIGN.md 6.2). Tablet: Role · Source · Keyword · AI · Recommendation · chevron, the
 * location in the sub-line. lg: a Location column after Source. The header row in RecentJobsSection uses the same.
 * From sm to md the fixed tracks are narrower than the design's tablet ones (104/112/76/132/20, kept from md): with
 * those and no sideways scroll, Role was only ~35px wide at 640px. Each narrow track still fits its widest content
 * ("Greenhouse" tag, "Tailor résumé" pill, ring + "100").
 */
export const JOB_TABLE_COLS =
  "grid-cols-[minmax(0,1fr)_92px_80px_64px_116px_16px] md:grid-cols-[minmax(0,1fr)_104px_112px_76px_132px_20px] lg:grid-cols-[minmax(220px,2.4fr)_108px_minmax(100px,1fr)_128px_84px_140px_28px]";

type Props = {
  row: JobRowModel;
  open: boolean;
  onToggle: () => void;
  onPointerEnter?: () => void;
  /** when the keyword bar and score ring start drawing (DESIGN.md 3.2: table score rings / keyword bars) */
  delayMs: number;
};

/**
 * One job in the table, sm and up (DESIGN.md 2: data table). The whole row is a disclosure button; its details (AI
 * advice, skills, Open posting) are a sibling below it, so the link is never inside the button.
 */
export function JobRow({ row, open, onToggle, onPointerEnter, delayMs }: Props) {
  const detailsId = useId();
  return (
    <li className={cn("border-t", open && "bg-row-selected")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={onToggle}
        onPointerEnter={onPointerEnter}
        className={cn(
          "grid min-h-[62px] w-full cursor-pointer items-center gap-3 px-6 py-2.5 text-left transition-colors",
          // an open row keeps --row-selected under the pointer too, or its top and its details would be two colours
          !open && "hover:bg-row-hover",
          "outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
          JOB_TABLE_COLS,
        )}
      >
        <span className="block min-w-0">
          <span className="block truncate text-sm font-medium" title={row.title}>
            {row.title}
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {row.company}
            {row.location && <span className="lg:hidden"> · {row.location}</span>} · {row.date}
          </span>
        </span>
        <SourceTag className="justify-self-start">
          <span className="sr-only">Source: </span>
          {row.source}
        </SourceTag>
        <span className="hidden truncate text-[13px] lg:block" title={row.location || undefined}>
          <span className="sr-only">Location: </span>
          {row.location || (
            <>
              <span aria-hidden="true">—</span>
              <span className="sr-only">none</span>
            </>
          )}
        </span>
        <span className="flex items-center gap-2">
          <KeywordBar score={row.keywordScore} delayMs={delayMs} />
          <span className="w-6 text-right text-[13px] font-semibold tabular-nums">
            <span className="sr-only">Keyword score </span>
            {row.keywordScore}
          </span>
        </span>
        <span className="flex items-center gap-2">
          <ScoreRing offset={row.ringOffset} className={row.ringClass ?? undefined} delayMs={delayMs} />
          <span className="text-[13px] font-semibold tabular-nums">
            <span className="sr-only">AI score </span>
            {row.aiScore ?? (
              <>
                <span aria-hidden="true">—</span>
                <span className="sr-only">none</span>
              </>
            )}
          </span>
        </span>
        <RecommendationPill
          className="justify-self-start"
          label={row.recommendation.label}
          tone={row.recommendation.tone}
        />
        <ChevronDown
          aria-hidden="true"
          className={cn(
            "size-4 text-muted-foreground transition-transform duration-250 ease-spring motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div id={detailsId} className="flex flex-wrap items-end justify-between gap-4 px-6 pt-0.5 pb-5">
          <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-2.5">
            <p className="text-xs font-semibold text-primary">AI advice</p>
            <p className="max-w-[62ch] text-sm leading-[1.55] text-pretty">{row.advice}</p>
            <SkillChips skills={row.skills} />
          </div>
          <OpenPostingLink href={row.url} />
        </div>
      )}
    </li>
  );
}
