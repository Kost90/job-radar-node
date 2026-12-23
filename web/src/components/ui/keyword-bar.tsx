import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

type Props = {
  /** 0..100 */
  score: number;
  className?: string;
  delayMs?: number;
};

export function KeywordBar({ score, className, delayMs = 0 }: Props) {
  const width = Math.min(100, Math.max(0, score));
  return (
    <span
      aria-hidden="true"
      className={cn("block h-1.5 min-w-0 flex-1 overflow-hidden rounded-pill bg-muted", className)}
    >
      <span
        style={{ width: `${width}%`, "--delay": `${delayMs}ms` } as CSSProperties}
        className="kw-grow block h-full rounded-pill bg-chart-sky"
      />
    </span>
  );
}
