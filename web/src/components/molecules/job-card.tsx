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

type Props = {
  row: JobRowModel;
  open: boolean;
  onToggle: () => void;
  /** when the keyword bar and score ring start drawing (DESIGN.md 3.2) */
  delayMs: number;
};

/**
 * One job on a phone (DESIGN.md 6.3): title and recommendation, company · location · date, then the keyword bar, the
 * AI ring and a chevron. Tapping opens the AI advice, source, skills and a full-width Open posting link below.
 */
export function JobCard({ row, open, onToggle, delayMs }: Props) {
  const detailsId = useId();
  const sub = [row.company, row.location, row.date].filter(Boolean).join(" · ");
  return (
    <li className={cn("border-t", open && "bg-row-selected")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={onToggle}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-3 px-4 py-3.5 text-left",
          "outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
        )}
      >
        <span className="flex items-start gap-3">
          <span className="block min-w-0 flex-1">
            <span className="block text-[15px] leading-[1.3] font-semibold tracking-[-0.01em] text-pretty">
              {row.title}
            </span>
            <span className="mt-[3px] block text-xs text-muted-foreground">{sub}</span>
          </span>
          <RecommendationPill className="flex-none" label={row.recommendation.label} tone={row.recommendation.tone} />
        </span>
        <span className="flex items-center gap-3.5">
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="text-xs text-muted-foreground">
              Keyword<span className="sr-only"> score</span>
            </span>
            <KeywordBar score={row.keywordScore} delayMs={delayMs} />
            <span className="text-[13px] font-semibold tabular-nums">{row.keywordScore}</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">
              AI<span className="sr-only"> score</span>
            </span>
            <ScoreRing offset={row.ringOffset} className={cn("size-6", row.ringClass)} delayMs={delayMs} />
            <span className="text-[13px] font-semibold tabular-nums">
              {row.aiScore ?? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="sr-only">none</span>
                </>
              )}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform duration-250 ease-spring motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </span>
      </button>
      {open && (
        <div id={detailsId} className="flex flex-col gap-3 px-4 pb-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold text-primary">AI advice</p>
            <SourceTag>
              <span className="sr-only">Source: </span>
              {row.source}
            </SourceTag>
          </div>
          <p className="text-sm leading-[1.55] text-pretty">{row.advice}</p>
          <SkillChips skills={row.skills} />
          <OpenPostingLink href={row.url} size="touch" />
        </div>
      )}
    </li>
  );
}
