import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import type { Delta } from "@/lib/kpi";
import { cn } from "@/lib/utils";

const deltaBadgeVariants = cva(
  "inline-flex h-[22px] w-fit shrink-0 items-center rounded-xs px-[7px] text-xs font-semibold whitespace-nowrap tabular-nums sm:px-2",
  {
    variants: {
      tone: {
        success: "bg-success-bg text-success-fg",
        danger: "bg-danger-bg text-danger-fg",
        neutral: "bg-neutral-bg text-neutral-fg",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

type Props = Omit<ComponentProps<"span">, "children"> & { delta: Delta };

/** "↑ 12.4%" on a success or danger pair, "—" on neutral (DESIGN.md 2: delta badge) */
export function DeltaBadge({ delta, className, ...props }: Props) {
  return (
    <span className={cn(deltaBadgeVariants({ tone: delta.tone }), className)} {...props}>
      {delta.text}
    </span>
  );
}
