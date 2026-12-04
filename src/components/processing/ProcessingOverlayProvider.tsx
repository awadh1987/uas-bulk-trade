"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  DEFAULT_PROCESSING_LABEL,
  INITIAL_PROCESSING_STATE,
  PROCESSING_FADE_MS,
  PROCESSING_MAX_VISIBLE_MS,
  PROCESSING_NAV_MAX_MS,
  PROCESSING_PULSE_MS,
  PROCESSING_SHOW_DELAY_MS,
  isInternalNavigation,
  reduceProcessing,
  type ProcessingLabel,
} from "@/lib/processing/processingOverlayCore";
import { TradingYeProcessingOverlay } from "./TradingYeProcessingOverlay";

export interface ProcessingApi {
  /** Starts a task; returns an idempotent `end` function. Auto-ends after the failsafe timeout. */
  begin: (label?: ProcessingLabel, maxMs?: number) => () => void;
  /** Runs an async function while the overlay is shown (always ends, even on error). */
  run: <T>(fn: () => Promise<T>, label?: ProcessingLabel) => Promise<T>;
  /** Short branded transition. */
  pulse: (label?: ProcessingLabel, ms?: number) => void;
}

const NOOP_API: ProcessingApi = {
  begin: () => () => undefined,
  run: (fn) => fn(),
  pulse: () => undefined,
};

const ProcessingContext = createContext<ProcessingApi>(NOOP_API);

/** Hook for triggering the branded processing window. A safe no-op outside the provider. */
export function useProcessing(): ProcessingApi {
  return useContext(ProcessingContext);
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

export function ProcessingOverlayProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(reduceProcessing, INITIAL_PROCESSING_STATE);
  const [reduced, setReduced] = useState(false);
  const idRef = useRef(0);
  const tasks = useRef(new Map<number, number>());
  const showTimer = useRef<number | null>(null);
  const fadeTimer = useRef<number | null>(null);
  const navTask = useRef<(() => void) | null>(null);
  const pathname = usePathname();

  // Reduced-motion preference (read after mount; also reacts to changes).
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    mq.addEventListener?.("change", sync);
    const t = window.setTimeout(sync, 0);
    return () => {
      mq.removeEventListener?.("change", sync);
      window.clearTimeout(t);
    };
  }, []);

  // Phase timers: show delay (pending → visible) and fade-back (fading → hidden).
  useEffect(() => {
    if (state.phase === "pending") {
      showTimer.current = window.setTimeout(() => dispatch({ type: "show" }), PROCESSING_SHOW_DELAY_MS);
    }
    if (state.phase === "fading") {
      const ms = prefersReducedMotion() ? 0 : PROCESSING_FADE_MS;
      fadeTimer.current = window.setTimeout(() => dispatch({ type: "faded" }), ms);
    }
    return () => {
      if (showTimer.current) window.clearTimeout(showTimer.current);
      if (fadeTimer.current) window.clearTimeout(fadeTimer.current);
    };
  }, [state.phase]);

  // Overlay-level failsafe: never stay on screen longer than the hard limit.
  useEffect(() => {
    if (state.phase !== "visible") return;
    const t = window.setTimeout(() => {
      tasks.current.forEach((timeoutId) => window.clearTimeout(timeoutId));
      tasks.current.clear();
      dispatch({ type: "reset" });
    }, PROCESSING_MAX_VISIBLE_MS + 1000);
    return () => window.clearTimeout(t);
  }, [state.phase]);

  const begin = useCallback((label?: ProcessingLabel, maxMs: number = PROCESSING_MAX_VISIBLE_MS) => {
    const id = ++idRef.current;
    dispatch({ type: "begin", label });
    const timeoutId = window.setTimeout(() => finish(id), maxMs);
    tasks.current.set(id, timeoutId);
    function finish(taskId: number) {
      const t = tasks.current.get(taskId);
      if (t === undefined) return; // already ended (idempotent)
      window.clearTimeout(t);
      tasks.current.delete(taskId);
      dispatch({ type: "end" });
    }
    return () => finish(id);
  }, []);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, label?: ProcessingLabel): Promise<T> => {
      const end = begin(label);
      try {
        return await fn();
      } finally {
        end();
      }
    },
    [begin]
  );

  const pulse = useCallback(
    (label?: ProcessingLabel, ms: number = PROCESSING_PULSE_MS) => {
      const end = begin(label, ms + 500);
      window.setTimeout(end, ms);
    },
    [begin]
  );

  // Navigation transitions: start on same-origin link clicks, end when the pathname changes.
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a");
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      if (!isInternalNavigation(anchor.getAttribute("href"), window.location.origin, window.location.pathname)) return;
      navTask.current?.();
      navTask.current = begin({ ar: "جارٍ الانتقال…", en: "Loading…" }, PROCESSING_NAV_MAX_MS);
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [begin]);

  useEffect(() => {
    navTask.current?.();
    navTask.current = null;
  }, [pathname]);

  const api = useMemo<ProcessingApi>(() => ({ begin, run, pulse }), [begin, run, pulse]);

  return (
    <ProcessingContext.Provider value={api}>
      {children}
      <TradingYeProcessingOverlay phase={state.phase} label={state.label ?? DEFAULT_PROCESSING_LABEL} reducedMotion={reduced} />
    </ProcessingContext.Provider>
  );
}
