import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DashboardError, DashboardErrorKind } from "@/lib/errors";

const MESSAGES: Record<DashboardErrorKind, { title: string; hint: string }> = {
  network: { title: "Can't reach the server", hint: "Check your connection and try again." },
  timeout: { title: "The request took too long", hint: "The server did not answer in time." },
  http: { title: "The data file isn't available", hint: "The dashboard data could not be loaded." },
  contract: { title: "The data has an unexpected format", hint: "The data file does not match what the page expects." },
};

type Props = {
  error: DashboardError;
  onRetry: () => void;
  retrying?: boolean;
};

export function ErrorState({ error, onRetry, retrying = false }: Props) {
  const { title, hint } = MESSAGES[error.kind];
  return (
    <section
      role="alert"
      className="flex flex-col items-start gap-4 rounded-card border bg-card px-4 py-5 shadow-card sm:px-6"
    >
      <div className="flex items-start gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-tile bg-danger-bg text-danger-fg">
          <AlertTriangle className="size-5" aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
          <p className="text-[13px] text-muted-foreground">{hint}</p>
        </div>
      </div>
      <Button
        variant="outline"
        size="lg"
        className="bg-card shadow-card hover:bg-accent"
        aria-disabled={retrying}
        onClick={() => {
          if (!retrying) onRetry(); // aria-disabled, not disabled: keeps keyboard focus on the button
        }}
      >
        <RotateCcw aria-hidden="true" className={retrying ? "animate-spin motion-reduce:animate-none" : undefined} />
        {retrying ? "Loading…" : "Try again"}
      </Button>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">Details</summary>
        <p className="mt-1 font-mono break-all">{error.message}</p>
      </details>
    </section>
  );
}
