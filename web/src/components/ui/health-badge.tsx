import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import type { LambdaHealth } from "@/lib/lambdas";
import { cn } from "@/lib/utils";

const healthBadgeVariants = cva(
  "inline-flex h-[22px] w-fit shrink-0 items-center rounded-xs px-[9px] text-xs font-semibold whitespace-nowrap",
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

type Props = Omit<ComponentProps<"span">, "children"> & { health: LambdaHealth };

/** "Healthy" / "Degraded" / "Failing" / "No runs" on its semantic pair (DESIGN.md 1.1, 5) */
export function HealthBadge({ health, className, ...props }: Props) {
  return (
    <span className={cn(healthBadgeVariants({ tone: health.tone }), className)} {...props}>
      {health.label}
    </span>
  );
}
