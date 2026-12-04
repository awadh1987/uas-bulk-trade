/**
 * Pure state machine + timing constants for the branded trading-ye processing overlay.
 * No React / DOM imports so the behaviour is unit-testable in Node.
 */

/** Number of segments / cycles in the animated ring and step indicator. */
export const PROCESSING_CYCLES = 12;
/** Milliseconds per cycle step (one full revolution = 12 × 160 ms). */
export const PROCESSING_CYCLE_MS = 160;
/** Delay before the overlay becomes visible, so instant operations never flash it. */
export const PROCESSING_SHOW_DELAY_MS = 200;
/** Fade-back (dismissal) duration. */
export const PROCESSING_FADE_MS = 350;
/** Hard failsafe: any task (and the overlay itself) is force-ended after this long. */
export const PROCESSING_MAX_VISIBLE_MS = 15_000;
/** Shorter failsafe for navigation transitions. */
export const PROCESSING_NAV_MAX_MS = 4_000;
/** Default visible time of a `pulse` (short branded transition). */
export const PROCESSING_PULSE_MS = 700;

export interface ProcessingLabel {
  ar: string;
  en: string;
}

export const DEFAULT_PROCESSING_LABEL: ProcessingLabel = {
  ar: "جارٍ المعالجة…",
  en: "Processing…",
};

export type ProcessingPhase = "hidden" | "pending" | "visible" | "fading";

export interface ProcessingState {
  active: number;
  phase: ProcessingPhase;
  label: ProcessingLabel;
}

export type ProcessingEvent =
  | { type: "begin"; label?: ProcessingLabel }
  | { type: "end" }
  | { type: "show" }
  | { type: "faded" }
  | { type: "reset" };

export const INITIAL_PROCESSING_STATE: ProcessingState = {
  active: 0,
  phase: "hidden",
  label: DEFAULT_PROCESSING_LABEL,
};

export function reduceProcessing(state: ProcessingState, event: ProcessingEvent): ProcessingState {
  switch (event.type) {
    case "begin": {
      const label = event.label ?? state.label;
      // Re-entering while fading cancels the fade; a hidden overlay waits for the show delay.
      const phase: ProcessingPhase =
        state.phase === "fading" ? "visible" : state.phase === "hidden" ? "pending" : state.phase;
      return { active: state.active + 1, phase, label };
    }
    case "end": {
      const active = Math.max(0, state.active - 1);
      if (active > 0) return { ...state, active };
      // Finished before the show delay elapsed → never shown (no flash).
      if (state.phase === "pending") return { ...state, active: 0, phase: "hidden" };
      if (state.phase === "visible") return { ...state, active: 0, phase: "fading" };
      return { ...state, active: 0 };
    }
    case "show":
      return state.phase === "pending" && state.active > 0 ? { ...state, phase: "visible" } : state;
    case "faded":
      if (state.phase !== "fading") return state;
      return state.active > 0 ? { ...state, phase: "visible" } : { ...state, phase: "hidden" };
    case "reset":
      return { ...INITIAL_PROCESSING_STATE };
    default:
      return state;
  }
}

/** Current ring step (0..11) for an elapsed time since the overlay became visible. */
export function stepForElapsed(elapsedMs: number): number {
  const n = Math.max(0, Math.floor(elapsedMs / PROCESSING_CYCLE_MS));
  return n % PROCESSING_CYCLES;
}

/** Human cycle counter 1..12. */
export function cycleNumber(step: number): number {
  return (((step % PROCESSING_CYCLES) + PROCESSING_CYCLES) % PROCESSING_CYCLES) + 1;
}

/**
 * Opacity of ring segment `index` when `step` is the active one: the active segment is full,
 * previous segments fade out as a tail, others stay at a dim base.
 */
export function segmentOpacity(index: number, step: number): number {
  const behind = (((step - index) % PROCESSING_CYCLES) + PROCESSING_CYCLES) % PROCESSING_CYCLES;
  return Math.max(0.15, 1 - behind * 0.2);
}

/** True when `href` is a same-origin in-app navigation worth showing a transition for. */
export function isInternalNavigation(
  href: string | null | undefined,
  currentOrigin: string,
  currentPath: string
): boolean {
  if (!href) return false;
  const raw = href.trim();
  if (!raw || raw.startsWith("#") || /^(mailto:|tel:|javascript:|blob:|data:)/i.test(raw)) return false;
  try {
    const url = new URL(raw, currentOrigin);
    if (url.origin !== currentOrigin) return false;
    if (/^\/(api|downloads)\//.test(url.pathname) || /\.[a-z0-9]{2,5}$/i.test(url.pathname)) return false;
    return url.pathname !== currentPath;
  } catch {
    return false;
  }
}
