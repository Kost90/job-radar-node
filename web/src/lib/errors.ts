export type DashboardErrorKind = "network" | "timeout" | "http" | "contract";

export class DashboardError extends Error {
  constructor(
    readonly kind: DashboardErrorKind,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "DashboardError";
  }
}
