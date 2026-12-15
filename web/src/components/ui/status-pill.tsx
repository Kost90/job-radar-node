import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const statusPillVariants = cva(
  "inline-flex h-6 w-fit shrink-0 items-center gap-1.5 rounded-pill px-2.5 text-xs font-semibold whitespace-nowrap",
  {
    variants: {
      status: {
        success: "bg-success-bg text-success-fg",
        danger: "bg-danger-bg text-danger-fg",
        neutral: "bg-neutral-bg text-neutral-fg",
      },
    },
    defaultVariants: { status: "neutral" },
  },
);

type Props = ComponentProps<"span"> & VariantProps<typeof statusPillVariants>;

export function StatusPill({ status, className, children, ...props }: Props) {
  return (
    <span className={cn(statusPillVariants({ status }), className)} {...props}>
      {status === "success" && <span aria-hidden="true" className="live-dot size-[7px] rounded-full bg-chart-green" />}
      {children}
    </span>
  );
}
