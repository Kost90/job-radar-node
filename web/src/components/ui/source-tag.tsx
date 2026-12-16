import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** the job board a job came from, e.g. "Greenhouse" (DESIGN.md 2: source tag) */
export function SourceTag({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] w-fit shrink-0 items-center rounded-xs border bg-card px-2 text-xs font-medium capitalize",
        className,
      )}
      {...props}
    />
  );
}
