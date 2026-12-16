import { ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";

type Props = {
  href: string;
  /** `touch`: the phone card's full-width 44px target (DESIGN.md 6.3, 6.4); `default`: 34px, as in the table */
  size?: "default" | "touch";
  className?: string;
};

/** outline link to the job posting, opened in a new tab (DESIGN.md 2: outline button) */
export function OpenPostingLink({ href, size = "default", className }: Props) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex shrink-0 items-center gap-2 rounded-lg border bg-card font-medium text-foreground shadow-card transition-colors hover:bg-accent active:bg-accent",
        "outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
        size === "touch" ? "h-11 w-full justify-center text-sm" : "h-[34px] px-3.5 text-[13px]",
        className,
      )}
    >
      Open posting
      <ExternalLink aria-hidden="true" className="size-3.5" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}
