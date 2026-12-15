import * as z from "zod/mini";
import { DASHBOARD_URL, FETCH_TIMEOUT_MS } from "./constants";
import { DashboardError } from "./errors";
import { DashboardV1Schema } from "./schema";
import type { DashboardV1 } from "./types";

export async function fetchDashboard(
  opts: { signal?: AbortSignal; fetchFn?: typeof fetch; url?: string } = {},
): Promise<DashboardV1> {
  const { signal, fetchFn = fetch, url = DASHBOARD_URL } = opts;
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);

  let body: unknown;
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) {
      throw new DashboardError("http", `${res.status} ${url}`);
    }
    body = await res.json();
  } catch (error) {
    if (error instanceof DashboardError) throw error;
    if (error instanceof Error) {
      if (error.name === "AbortError") throw error;
      if (error.name === "TimeoutError") {
        throw new DashboardError("timeout", url, { cause: error });
      }
      if (error instanceof SyntaxError) {
        throw new DashboardError("contract", `invalid JSON: ${url}`, {
          cause: error,
        });
      }
    }
    throw new DashboardError("network", url, { cause: error });
  }

  const parsed = DashboardV1Schema.safeParse(body);
  if (!parsed.success) {
    throw new DashboardError("contract", z.prettifyError(parsed.error), {
      cause: parsed.error,
    });
  }
  return parsed.data;
}
