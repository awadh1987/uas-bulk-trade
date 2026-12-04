"use client";

import { useEffect, useState } from "react";
import {
  PROCESSING_CYCLES,
  PROCESSING_CYCLE_MS,
  PROCESSING_FADE_MS,
  cycleNumber,
  segmentOpacity,
  stepForElapsed,
  type ProcessingLabel,
  type ProcessingPhase,
} from "@/lib/processing/processingOverlayCore";

/** trading-ye.online commercial mark: emerald tile with a rising trade line and ledger bars. */
export function TradingYeMark({ className = "w-12 h-12" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} role="img" aria-label="trading-ye.online" data-testid="trading-ye-mark">
      <rect x="2" y="2" width="44" height="44" rx="12" fill="#047857" />
      <rect x="11" y="28" width="6" height="10" rx="1.5" fill="#d1fae5" />
      <rect x="21" y="22" width="6" height="16" rx="1.5" fill="#a7f3d0" />
      <rect x="31" y="15" width="6" height="23" rx="1.5" fill="#6ee7b7" />
      <path d="M10 22 L19 15 L26 18 L38 9" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M32 9 H38 V15" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const SEGMENT_ANGLES = Array.from({ length: PROCESSING_CYCLES }, (_, i) => (i * 360) / PROCESSING_CYCLES);

export interface TradingYeProcessingOverlayProps {
  phase: ProcessingPhase;
  label: ProcessingLabel;
  reducedMotion?: boolean;
}

/**
 * Branded processing window: commercial mark + 12-cycle ring/step indicator + fade-back dismissal.
 * Non-blocking (pointer-events: none) so it can never trap input or interfere with automated checks.
 */
export function TradingYeProcessingOverlay({ phase, label, reducedMotion = false }: TradingYeProcessingOverlayProps) {
  const rendered = phase === "visible" || phase === "fading";
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (phase !== "visible" || reducedMotion) return;
    const started = Date.now();
    const id = window.setInterval(() => setElapsed(Date.now() - started), PROCESSING_CYCLE_MS);
    return () => window.clearInterval(id);
  }, [phase, reducedMotion]);

  if (!rendered) return null;

  const step = reducedMotion ? 0 : stepForElapsed(elapsed);
  const fading = phase === "fading";

  return (
    <div
      data-testid="trading-ye-processing-overlay"
      data-phase={phase}
      role="status"
      aria-live="polite"
      aria-label={`${label.ar} / ${label.en}`}
      className="ty-processing-overlay fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/45 dark:bg-slate-950/60 backdrop-blur-sm pointer-events-none"
      style={{ opacity: fading ? 0 : 1, transition: reducedMotion ? "none" : `opacity ${PROCESSING_FADE_MS}ms ease` }}
    >
      <div className="rounded-3xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 shadow-2xl px-8 py-7 flex flex-col items-center gap-4 min-w-[260px]">
        <div className="relative w-28 h-28" aria-hidden="true">
          <svg viewBox="0 0 100 100" className="absolute inset-0 w-full h-full">
            {SEGMENT_ANGLES.map((angle, i) => (
              <line
                key={angle}
                x1="50"
                y1="6"
                x2="50"
                y2="20"
                stroke="#047857"
                strokeWidth="5"
                strokeLinecap="round"
                transform={`rotate(${angle} 50 50)`}
                data-testid="processing-ring-segment"
                style={{
                  opacity: segmentOpacity(i, step),
                  transition: reducedMotion ? "none" : `opacity ${PROCESSING_CYCLE_MS}ms linear`,
                }}
              />
            ))}
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <TradingYeMark className="w-12 h-12" />
          </div>
        </div>

        <div className="text-center space-y-0.5">
          <div className="font-black text-sm" dir="ltr">trading-ye.online</div>
          <div className="text-sm font-bold" dir="rtl" lang="ar">{label.ar}</div>
          <div className="text-xs text-slate-600 dark:text-slate-300" dir="ltr" lang="en">{label.en}</div>
        </div>

        <div className="flex flex-col items-center gap-1.5" data-testid="processing-cycle-indicator">
          <div className="flex items-center gap-1" aria-hidden="true">
            {SEGMENT_ANGLES.map((angle, i) => (
              <span
                key={angle}
                className={`h-1.5 w-3 rounded-full ${i <= step ? "bg-emerald-700" : "bg-slate-300 dark:bg-slate-600"}`}
              />
            ))}
          </div>
          <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300" dir="ltr">
            <bdi>{cycleNumber(step)}</bdi> / <bdi>{PROCESSING_CYCLES}</bdi>
          </div>
        </div>
      </div>
    </div>
  );
}
