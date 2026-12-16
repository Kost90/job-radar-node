import { cn } from "@/lib/utils";

export type ChartTooltipRow = {
  key: string;
  label: string;
  /** colour of the square, e.g. `bg-chart-sky` */
  dotClass: string;
  value: string;
  /** the metric the chart shows: its value is bold */
  active?: boolean;
};

type Props = {
  title: string;
  rows: ChartTooltipRow[];
  /** shown instead of the rows, e.g. for a day without a run */
  note?: string;
  className?: string;
};

/** Popover-style box for a chart bar (DESIGN.md 2: tooltip). Positioning is up to the chart. */
export function ChartTooltip({ title, rows, note, className }: Props) {
  return (
    <div className={cn("min-w-42 rounded-[10px] border bg-popover px-3 py-2.5 shadow-popover", className)}>
      <p className="mb-1.5 text-xs font-semibold whitespace-nowrap">{title}</p>
      {note ? (
        <p className="text-xs leading-5 whitespace-nowrap text-muted-foreground">{note}</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.key} className="flex items-center gap-2 text-xs leading-5">
              <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-[2px]", row.dotClass)} />
              <span className="flex-1 whitespace-nowrap text-muted-foreground">{row.label}</span>
              <span className={cn("tabular-nums", row.active ? "font-bold" : "font-medium")}>{row.value}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
