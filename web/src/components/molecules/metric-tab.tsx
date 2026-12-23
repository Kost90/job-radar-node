import type { ComponentProps } from "react";
import { cn, formatCount } from "@/lib/utils";

type Props = Omit<ComponentProps<"button">, "aria-pressed" | "children"> & {
  label: string;
  value: number;
  dotClass: string;
  active: boolean;
};

/** The borders assume the tabs are direct children of a 2-column grid on a phone and of a flex row from sm up. */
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
        // z-1: in the phone grid the next row's top border would paint over the active bar
        className={cn(
          "absolute inset-x-0 -bottom-px z-1 h-0.5 transition-colors",
          active ? dotClass : "bg-transparent",
        )}
      />
    </button>
  );
}
