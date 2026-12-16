"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchDashboard } from "@/lib/api";
import { DashboardError } from "@/lib/errors";
import type { DashboardV1 } from "@/lib/types";

type State = {
  data: DashboardV1 | null;
  error: DashboardError | null;
  isLoading: boolean;
};

export function useDashboard() {
  const [state, setState] = useState<State>({
    data: null,
    error: null,
    isLoading: true,
  });
  const ctrlRef = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;

    setState((s) => ({ ...s, error: null, isLoading: true }));
    fetchDashboard({ signal: ctrl.signal })
      .then((data) => {
        if (ctrl.signal.aborted) return;
        setState({ data, error: null, isLoading: false });
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return;
        const error = e instanceof DashboardError ? e : new DashboardError("network", String(e), { cause: e });
        setState((s) => ({ data: s.data, error, isLoading: false }));
      });
  }, []);

  useEffect(() => {
    load();
    return () => ctrlRef.current?.abort();
  }, [load]);

  return { ...state, refetch: load };
}
