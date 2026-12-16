import type { ComponentProps } from "react";
import { SegmentButton } from "@/components/ui/segment-button";
import type { JobFilter, JobTab } from "@/lib/recent-jobs";
import { cn } from "@/lib/utils";

type ItemHandlers = Pick<ComponentProps<"button">, "onPointerEnter" | "onClick">;

type Props = {
  tabs: JobTab[];
  value: JobFilter;
  onChange: (filter: JobFilter) => void;
  /** extra handlers for every item, e.g. sound; `onClick` runs before `onChange` */
  itemProps?: ItemHandlers;
  className?: string;
};

/**
 * All / Apply / Tailor / Skip with their counts (DESIGN.md 2: segmented). Full width with 36px items on a phone
 * (DESIGN.md 6.2), 28px items from sm.
 */
export function JobFilterTabs({ tabs, value, onChange, itemProps, className }: Props) {
  return (
    <fieldset
      aria-label="Filter by recommendation"
      className={cn("flex w-full min-w-0 gap-0.5 rounded-seg bg-secondary p-[3px] sm:w-auto", className)}
    >
      {tabs.map((tab) => (
        <SegmentButton
          key={tab.key}
          active={tab.key === value}
          onPointerEnter={itemProps?.onPointerEnter}
          onClick={(e) => {
            itemProps?.onClick?.(e);
            onChange(tab.key);
          }}
          className="inline-flex h-9 items-center justify-center gap-1.5 px-2.5 font-medium sm:h-7"
        >
          {tab.label}
          <span className="text-[11px] text-muted-foreground tabular-nums">
            <span className="sr-only">(</span>
            {tab.count}
            <span className="sr-only"> jobs)</span>
          </span>
        </SegmentButton>
      ))}
    </fieldset>
  );
}
