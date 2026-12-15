import type { ComponentProps } from "react";
import { SegmentButton } from "@/components/ui/segment-button";
import { RANGES } from "@/lib/constants";
import type { Range } from "@/lib/types";
import { cn } from "@/lib/utils";

type ItemHandlers = Pick<ComponentProps<"button">, "onPointerEnter" | "onClick">;

type Props = {
  value: Range;
  onChange: (range: Range) => void;
  /** extra handlers for every item, e.g. sound; `onClick` runs before `onChange` */
  itemProps?: ItemHandlers;
  className?: string;
};

export function RangeSwitch({ value, onChange, itemProps, className }: Props) {
  return (
    <fieldset aria-label="Date range" className={cn("flex rounded-seg bg-secondary p-[3px]", className)}>
      {RANGES.map((range) => (
        <SegmentButton
          key={range}
          active={range === value}
          onPointerEnter={itemProps?.onPointerEnter}
          onClick={(e) => {
            itemProps?.onClick?.(e);
            onChange(range);
          }}
        >
          {range}D
        </SegmentButton>
      ))}
    </fieldset>
  );
}
