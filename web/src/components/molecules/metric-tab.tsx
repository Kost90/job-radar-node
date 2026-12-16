import type { ComponentProps } from "react";
import { cn, formatCount } from "@/lib/utils";

type Props = Omit<ComponentProps<"button">, "aria-pressed" | "children"> & {
  label: string;
  /** sum over the range */
  value: number;
  /** the metric's colour for the active bar, e.g. `bg-chart-purple` */
  dotClass: string;
  active: boolean;
};

/**
 * One metric tab in the chart header (DESIGN.md 2: metric tabs): label, value, and a 2px bar in the metric colour along
 * the bottom edge when active. Borders assume the tabs are direct children of a 2-column grid on a phone (top border,
 * left border on the 2nd column) and of a flex row from sm up (left border on every tab).
 */
export function MetricTab({ label, value, dotClass, active, className, type = "button", ...props }: Props) {
  const exact = value.toLocaleString("en-US");
  return (
    <button
      type={type}
      aria-pressed={active}
      className={cn(
        "relative flex min-w-0 flex-1 cursor-pointer flex-col justify-center gap-1 border-t px-4 py-3 text-left text-foreground transition-colors even:border-l",
        "sm:border-t-0 sm:border-l sm:py-3.5 sm:last:rounded-tr-card",
        "outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
        active ? "bg-row-selected" : "bg-card hover:bg-row-hover",
        className,
      )}
      {...props}
    >
      <span className="truncate text-xs text-muted-foreground">{label}</span>
      <span className="text-xl leading-tight font-[650] tracking-[-0.02em] tabular-nums sm:text-[22px]" title={exact}>
        <span aria-hidden="true">{formatCount(value)}</span>
        <span className="sr-only">{exact}</span>
      </span>
      <span
        aria-hidden="true"
        // z-1: in the phone grid the top row's bar overlaps the next row's top border, which would paint over its lower pixel
        className={cn(
          "absolute inset-x-0 -bottom-px z-1 h-0.5 transition-colors",
          active ? dotClass : "bg-transparent",
        )}
      />
    </button>
  );
}
