import type { CSSProperties, ReactNode } from "react";
import { barDensity, tooltipShift } from "@/lib/chart";
import { cn } from "@/lib/utils";

export type BarPlotBar = {
  key: string;
  /** bar height as a share of the plot, 0..1 */
  ratio: number;
};

/** bar i starts at `delayMs + i * spreadMs / bars` and grows for `durationMs` */
export type BarPlotAnimation = {
  delayMs?: number;
  durationMs?: number;
  spreadMs?: number;
};

type Props = {
  bars: BarPlotBar[];
  barClass: string;
  hovered: number | null;
  onHover: (index: number | null) => void;
  tooltip: (index: number) => ReactNode;
  /** a new value remounts the bars, which replays their grow-in */
  remountKey?: string;
  /** small strip without axes: a fixed gap and radius whatever the number of bars */
  compact?: boolean;
  animation?: BarPlotAnimation;
  className?: string;
  children?: ReactNode;
};

const SHIFT = {
  left: "-translate-x-[12%]",
  center: "-translate-x-1/2",
  right: "-translate-x-[88%]",
} as const;

/**
 * Shared by Pipeline activity and AI usage. Visual only (aria-hidden): the caller renders the same numbers for screen
 * readers.
 */
export function BarPlot({
  bars,
  barClass,
  hovered,
  onHover,
  tooltip,
  remountKey,
  compact = false,
  animation = {},
  className,
  children,
}: Props) {
  const n = bars.length;
  const { gap, radius } = barDensity(n, compact);
  const { delayMs = 0, durationMs = 950, spreadMs = 650 } = animation;
  const active = hovered === null ? null : (bars[hovered] ?? null);

  return (
    <div
      aria-hidden="true"
      className={cn("relative", className)}
      // a touch pointer "leaves" right after every tap: only a mouse closes the tooltip, a tap keeps it until the next
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") onHover(null);
      }}
    >
      {children}

      <div
        key={remountKey}
        className={cn("absolute inset-0 flex items-end", gap)}
        style={
          {
            "--bar-delay": `${delayMs}ms`,
            "--bar-duration": `${durationMs}ms`,
            "--stagger": `${n ? spreadMs / n : 0}ms`,
          } as CSSProperties
        }
      >
        {bars.map((bar, i) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: pointer-only hit area of a hidden chart; the caller renders the data for screen readers
          // biome-ignore lint/a11y/useKeyWithClickEvents: same as above, keyboard users read the caller's text
          <div
            key={bar.key}
            className="flex h-full min-w-0 flex-1 cursor-pointer items-end"
            // hover is for a mouse only: a finger "enters" a bar as soon as it lands, before the browser knows it is a
            // scroll, so a swipe over the chart would open a tooltip nothing closes. Touch and pen go through onClick
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") onHover(i);
            }}
            onClick={() => onHover(i)}
          >
            <div
              className={cn(
                "bar-grow min-h-0.5 w-full transition-opacity duration-180",
                radius,
                barClass,
                hovered !== null && hovered !== i && "opacity-30",
              )}
              style={{ height: `${bar.ratio * 100}%`, "--i": i } as CSSProperties}
            />
          </div>
        ))}
      </div>

      {/* stays mounted while the pointer moves from bar to bar, so it glides to the next one */}
      {hovered !== null && active && (
        <div
          className={cn(
            "pointer-events-none absolute z-10 transition-[left,bottom] duration-180 ease-out",
            SHIFT[tooltipShift(hovered, n)],
          )}
          style={{ left: `${((hovered + 0.5) / n) * 100}%`, bottom: `calc(${active.ratio * 100}% + 12px)` }}
        >
          {tooltip(hovered)}
        </div>
      )}
    </div>
  );
}
