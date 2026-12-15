import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

type Props = Omit<ComponentProps<"button">, "aria-pressed"> & {
  active: boolean;
};

export function SegmentButton({ active, className, type = "button", ...props }: Props) {
  return (
    <button
      type={type}
      aria-pressed={active}
      className={cn(
        "h-[38px] flex-1 cursor-pointer rounded-seg-item px-3.5 text-[13px] font-semibold tabular-nums transition-colors sm:h-[30px] sm:flex-none",
        "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring",
        "disabled:cursor-not-allowed disabled:opacity-50",
        active ? "bg-card text-foreground shadow-seg-active" : "text-muted-foreground hover:text-foreground",
        className,
      )}
      {...props}
    />
  );
}
