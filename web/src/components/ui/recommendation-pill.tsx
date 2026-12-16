import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import type { PillTone } from "@/lib/recent-jobs";
import { cn } from "@/lib/utils";

const recommendationPillVariants = cva(
  "inline-flex h-6 w-fit shrink-0 items-center rounded-pill px-2.5 text-xs font-semibold whitespace-nowrap",
  {
    variants: {
      tone: {
        success: "bg-success-bg text-success-fg",
        warning: "bg-warning-bg text-warning-fg",
        danger: "bg-danger-bg text-danger-fg",
        neutral: "bg-neutral-bg text-neutral-fg",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

type Props = Omit<ComponentProps<"span">, "children"> & { label: string; tone: PillTone };

/** "Apply as is" / "Tailor résumé" / "Skip" / "Not scored" on its semantic pair (DESIGN.md 1.2, 2: status pill) */
export function RecommendationPill({ label, tone, className, ...props }: Props) {
  return (
    <span className={cn(recommendationPillVariants({ tone }), className)} {...props}>
      {label}
    </span>
  );
}
