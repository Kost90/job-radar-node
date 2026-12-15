import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchDashboard } from "../src/lib/api";
import { DashboardError } from "../src/lib/errors";

const sample = readFileSync(new URL("../public/data/dashboard.json", import.meta.url), "utf8");

const respond =
  (body: BodyInit, init?: ResponseInit): typeof fetch =>
  async () =>
    new Response(body, init);

const failWith =
  (error: unknown): typeof fetch =>
  async () => {
    throw error;
  };

const kindOf = async (fetchFn: typeof fetch) => {
  const error = await fetchDashboard({ fetchFn }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(DashboardError);
  return (error as DashboardError).kind;
};

describe("fetchDashboard", () => {
  it("returns the validated data", async () => {
    const data = await fetchDashboard({ fetchFn: respond(sample) });
    expect(data.contract).toBe("dashboard");
    expect(data.version).toBe(1);
  });

  it("maps a non-2xx response to http and keeps the status", async () => {
    const fetchFn = respond("<Error/>", { status: 404 });
    const error = await fetchDashboard({ fetchFn }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "http" });
    expect((error as Error).message).toContain("404");
  });

  it("maps broken JSON to contract", async () => {
    expect(await kindOf(respond("{not json"))).toBe("contract");
  });

  it("maps a schema mismatch to contract and keeps the ZodError as cause", async () => {
    const error = await fetchDashboard({
      fetchFn: respond(JSON.stringify({ contract: "dashboard", version: 2 })),
    }).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "contract" });
    expect((error as DashboardError).cause).toBeDefined();
  });

  it("maps a fetch TypeError to network", async () => {
    expect(await kindOf(failWith(new TypeError("Failed to fetch")))).toBe("network");
  });

  it("maps TimeoutError to timeout", async () => {
    const timeout = new DOMException("timed out", "TimeoutError");
    expect(await kindOf(failWith(timeout))).toBe("timeout");
  });

  it("rethrows AbortError as is", async () => {
    const abort = new DOMException("aborted", "AbortError");
    const error = await fetchDashboard({ fetchFn: failWith(abort) }).catch((e: unknown) => e);
    expect(error).toBe(abort);
  });

  it("always passes a signal, even without one from the caller", async () => {
    let seen: AbortSignal | null | undefined;
    const fetchFn: typeof fetch = async (_input, init) => {
      seen = init?.signal;
      return new Response(sample);
    };
    await fetchDashboard({ fetchFn });
    expect(seen).toBeInstanceOf(AbortSignal);
  });

  it("follows the caller's signal", async () => {
    const ctrl = new AbortController();
    let seen: AbortSignal | null | undefined;
    const fetchFn: typeof fetch = async (_input, init) => {
      seen = init?.signal;
      return new Response(sample);
    };
    await fetchDashboard({ fetchFn, signal: ctrl.signal });
    ctrl.abort();
    expect(seen?.aborted).toBe(true);
  });
});
