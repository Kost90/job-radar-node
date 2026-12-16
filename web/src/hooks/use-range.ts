"use client";
import { useCallback, useEffect, useState } from "react";
import { DEFAULT_RANGE } from "@/lib/constants";
import { parseRange, RANGE_PARAM, rangeHref } from "@/lib/range";
import type { Range } from "@/lib/types";

/**
 * The selected range, kept in `?range=`. The page is a static export, so the URL is read after mount
 * (useSearchParams would need a Suspense boundary that hides the header while prerendering).
 * Changes replace the history entry instead of adding one per click; the default range drops the param.
 */
export function useRange(): [Range, (range: Range) => void] {
  const [range, setRangeState] = useState<Range>(DEFAULT_RANGE);

  useEffect(() => {
    setRangeState(parseRange(new URLSearchParams(window.location.search).get(RANGE_PARAM)));
  }, []);

  const setRange = useCallback((next: Range) => {
    setRangeState(next);
    // `null`, not history.state: Next's patched replaceState passes its own state (`__NA`) straight through without
    // telling the router, which could later rewrite the URL back; with null it copies its state and syncs the router
    window.history.replaceState(null, "", rangeHref(window.location.href, next));
  }, []);

  return [range, setRange];
}
