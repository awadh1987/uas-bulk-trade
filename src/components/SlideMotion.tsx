"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Sparkles, Wind } from "lucide-react";

export type SlideDirection =
  // Directional & Corner Fly-Ins (8)
  | "from-top-left"
  | "from-top-right"
  | "from-bottom-left"
  | "from-bottom-right"
  | "from-left"
  | "from-right"
  | "from-top"
  | "from-bottom"
  // Depth, Zoom & Scale (3)
  | "zoom-in"
  | "zoom-out-settle"
  | "blur-rise"
  // 3D & Perspective (4)
  | "perspective-rise"
  | "flip-3d-y"
  | "flip-3d-x"
  | "swivel-3d"
  // Presentation Accents (3)
  | "curtain-up"
  | "curtain-side"
  | "drop-bounce";

export type MotionMode = "full" | "calm";
type ScrollOrigin = "bottom" | "top";

const MOTION_STORAGE_KEY = "trading_ye_slide_motion_mode_v1";
const REPEAT_STORAGE_KEY = "trading_ye_slide_motion_repeat_v1";
const DEFAULT_COOLDOWN_MS = 220;

interface MotionContextValue {
  motionMode: MotionMode;
  reducedMotion: boolean;
  repeatOnScroll: boolean;
  setMotionMode: (mode: MotionMode) => void;
  toggleMotionMode: () => void;
  setRepeatOnScroll: (repeat: boolean) => void;
  toggleRepeatOnScroll: () => void;
}

const MotionContext = createContext<MotionContextValue>({
  motionMode: "full",
  reducedMotion: false,
  repeatOnScroll: true,
  setMotionMode: () => {},
  toggleMotionMode: () => {},
  setRepeatOnScroll: () => {},
  toggleRepeatOnScroll: () => {},
});

const motionStoreListeners = new Set<() => void>();

function emitMotionStoreChange(): void {
  for (const listener of motionStoreListeners) {
    listener();
  }
}

function subscribeMotionStore(callback: () => void): () => void {
  motionStoreListeners.add(callback);
  if (typeof window === "undefined") {
    return () => {
      motionStoreListeners.delete(callback);
    };
  }
  const onStorage = (ev: StorageEvent) => {
    if (ev.key === null || ev.key === MOTION_STORAGE_KEY || ev.key === REPEAT_STORAGE_KEY) {
      callback();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    motionStoreListeners.delete(callback);
    window.removeEventListener("storage", onStorage);
  };
}

function subscribeReducedMotion(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
  mq.addEventListener?.("change", callback);
  return () => mq.removeEventListener?.("change", callback);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function getServerFalse(): boolean {
  return false;
}

function getStoredMotionMode(): MotionMode {
  if (typeof window === "undefined") return "full";
  try {
    const saved = window.localStorage.getItem(MOTION_STORAGE_KEY);
    if (saved === "calm" || saved === "full") return saved;
  } catch {
    // ignore storage errors
  }
  return "full";
}

function getServerMotionMode(): MotionMode {
  return "full";
}

function getStoredRepeatPreference(fallback: boolean): boolean {
  if (typeof window === "undefined") return fallback;
  try {
    const saved = window.localStorage.getItem(REPEAT_STORAGE_KEY);
    if (saved === "false") return false;
    if (saved === "true") return true;
  } catch {
    // ignore storage errors
  }
  return fallback;
}

/**
 * Splits layout placement classes onto the non-transformed IntersectionObserver wrapper
 * so transformed inner elements never cause viewport-edge flicker loops.
 */
function splitContainerClasses(className: string): { outer: string; inner: string } {
  if (!className.trim()) return { outer: "", inner: "" };
  const tokens = className.trim().split(/\s+/);
  const outerTokens: string[] = [];
  const innerTokens: string[] = [];

  for (const token of tokens) {
    if (token === "h-full") {
      outerTokens.push(token);
      innerTokens.push(token);
      continue;
    }
    if (
      /^(?:(?:sm|md|lg|xl|2xl):)?(?:col-span-|col-start-|col-end-|row-span-|order-|self-|justify-self-|place-self-|w-full|min-w-0|shrink-0|grow|flex-1)/.test(
        token
      )
    ) {
      outerTokens.push(token);
    } else {
      innerTokens.push(token);
    }
  }

  return {
    outer: outerTokens.join(" "),
    inner: innerTokens.join(" "),
  };
}

export const SlideMotionProvider: React.FC<{
  children: React.ReactNode;
  className?: string;
  defaultRepeatOnScroll?: boolean;
}> = ({ children, className, defaultRepeatOnScroll = true }) => {
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getServerFalse
  );
  const storedMotionMode = useSyncExternalStore(
    subscribeMotionStore,
    getStoredMotionMode,
    getServerMotionMode
  );
  const repeatOnScroll = useSyncExternalStore(
    subscribeMotionStore,
    () => getStoredRepeatPreference(defaultRepeatOnScroll),
    () => defaultRepeatOnScroll
  );

  const setMotionMode = (mode: MotionMode) => {
    try {
      window.localStorage.setItem(MOTION_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
    emitMotionStoreChange();
  };

  const toggleMotionMode = () => {
    setMotionMode(storedMotionMode === "full" ? "calm" : "full");
  };

  const setRepeatOnScroll = (repeat: boolean) => {
    try {
      window.localStorage.setItem(REPEAT_STORAGE_KEY, repeat ? "true" : "false");
    } catch {
      // ignore
    }
    emitMotionStoreChange();
  };

  const toggleRepeatOnScroll = () => {
    setRepeatOnScroll(!repeatOnScroll);
  };

  const effectiveMode: MotionMode = reducedMotion ? "calm" : storedMotionMode;
  const effectiveRepeat: boolean = effectiveMode === "full" && repeatOnScroll;

  return (
    <MotionContext.Provider
      value={{
        motionMode: effectiveMode,
        reducedMotion,
        repeatOnScroll: effectiveRepeat,
        setMotionMode,
        toggleMotionMode,
        setRepeatOnScroll,
        toggleRepeatOnScroll,
      }}
    >
      <div
        data-motion-mode={effectiveMode}
        data-motion-repeat={effectiveRepeat ? "true" : "false"}
        className={className}
      >
        {children}
      </div>
    </MotionContext.Provider>
  );
};

export function useMotionMode(): MotionContextValue {
  return useContext(MotionContext);
}

export interface SlideInProps {
  direction?: SlideDirection;
  delayMs?: number;
  durationMs?: number;
  immediate?: boolean;
  /** Default false so landing elements repeat cleanly when scrolling down and up. */
  once?: boolean;
  /** Explicit override for repeating on scroll; defaults to provider setting when once is false. */
  repeatOnScroll?: boolean;
  /** Minimum cooldown between visibility flips to avoid fast-scroll strobe/jitter. */
  cooldownMs?: number;
  className?: string;
  children: React.ReactNode;
}

export const SlideIn: React.FC<SlideInProps> = ({
  direction = "from-bottom",
  delayMs = 0,
  durationMs = 640,
  immediate = false,
  once = false,
  repeatOnScroll,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  className = "",
  children,
}) => {
  const { motionMode, reducedMotion, repeatOnScroll: contextRepeat } = useMotionMode();
  const observerRef = useRef<HTMLDivElement | null>(null);

  const isSettledMode = reducedMotion || motionMode === "calm";
  const shouldRepeat = !isSettledMode && !once && (repeatOnScroll ?? contextRepeat);

  const [visible, setVisible] = useState<boolean>(false);
  const [scrollOrigin, setScrollOrigin] = useState<ScrollOrigin>("bottom");

  const effectiveVisible = isSettledMode || visible;

  const visibleRef = useRef<boolean>(false);
  const lastTransitionAtRef = useRef<number>(0);
  const pendingTimerRef = useRef<number | null>(null);
  const pendingStateRef = useRef<{ wantVisible: boolean; origin?: ScrollOrigin } | null>(null);

  useEffect(() => {
    visibleRef.current = effectiveVisible;
  }, [effectiveVisible]);

  const boundedDelay = Math.max(0, Math.min(360, Math.round(delayMs)));
  const boundedDuration = Math.max(240, Math.min(900, Math.round(durationMs)));
  const safeCooldown = Math.max(120, Math.min(500, Math.round(cooldownMs)));

  const { outer: outerClass, inner: innerClass } = useMemo(
    () => splitContainerClasses(className),
    [className]
  );

  useEffect(() => {
    const clearPending = () => {
      if (pendingTimerRef.current !== null) {
        window.clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = null;
      }
      pendingStateRef.current = null;
    };

    if (isSettledMode) {
      clearPending();
      return;
    }

    let raf1 = 0;
    let raf2 = 0;

    if (immediate) {
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          lastTransitionAtRef.current = performance.now();
          visibleRef.current = true;
          setScrollOrigin("bottom");
          setVisible(true);
        });
      });
      if (!shouldRepeat) {
        return () => {
          window.cancelAnimationFrame(raf1);
          if (raf2) window.cancelAnimationFrame(raf2);
        };
      }
    }

    const el = observerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      raf1 = window.requestAnimationFrame(() => {
        visibleRef.current = true;
        setVisible(true);
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    const applyVisibility = (wantVisible: boolean, origin?: ScrollOrigin) => {
      if (origin) setScrollOrigin(origin);
      if (visibleRef.current === wantVisible) return;

      const now = performance.now();
      const elapsed = now - lastTransitionAtRef.current;

      if (elapsed >= safeCooldown) {
        clearPending();
        lastTransitionAtRef.current = now;
        visibleRef.current = wantVisible;
        setVisible(wantVisible);
        return;
      }

      pendingStateRef.current = { wantVisible, origin };
      if (pendingTimerRef.current === null) {
        const waitMs = Math.max(16, Math.round(safeCooldown - elapsed));
        pendingTimerRef.current = window.setTimeout(() => {
          pendingTimerRef.current = null;
          const latest = pendingStateRef.current;
          pendingStateRef.current = null;
          if (!latest) return;
          if (latest.origin) setScrollOrigin(latest.origin);
          if (visibleRef.current !== latest.wantVisible) {
            lastTransitionAtRef.current = performance.now();
            visibleRef.current = latest.wantVisible;
            setVisible(latest.wantVisible);
          }
        }, waitMs);
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;

        const isSufficientlyVisible =
          entry.isIntersecting &&
          (entry.intersectionRatio >= 0.08 || entry.intersectionRect.height >= 28);

        if (isSufficientlyVisible) {
          applyVisibility(true);
          if (!shouldRepeat) {
            observer.disconnect();
          }
          return;
        }

        if (shouldRepeat && !entry.isIntersecting) {
          const exitedAboveViewport = entry.boundingClientRect.bottom <= 0;
          const nextOrigin: ScrollOrigin = exitedAboveViewport ? "top" : "bottom";
          applyVisibility(false, nextOrigin);
        }
      },
      {
        threshold: [0, 0.08, 0.16],
        rootMargin: "0px 0px 0px 0px",
      }
    );

    observer.observe(el);

    return () => {
      clearPending();
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      observer.disconnect();
    };
  }, [immediate, isSettledMode, safeCooldown, shouldRepeat]);

  return (
    <div ref={observerRef} className={`sm-slide-observer ${outerClass}`.trim()}>
      <div
        data-slide={direction}
        data-scroll-origin={scrollOrigin}
        style={
          {
            "--sm-slide-delay": `${boundedDelay}ms`,
            "--sm-slide-duration": `${boundedDuration}ms`,
          } as React.CSSProperties
        }
        className={`sm-slide ${effectiveVisible ? "sm-slide-visible" : "sm-slide-hidden"} ${innerClass}`.trim()}
      >
        {children}
      </div>
    </div>
  );
};

export interface Tilt3DCardProps {
  maxTiltDeg?: number;
  className?: string;
  children: React.ReactNode;
}

export const Tilt3DCard: React.FC<Tilt3DCardProps> = ({
  maxTiltDeg = 5.5,
  className = "",
  children,
}) => {
  const { motionMode, reducedMotion } = useMotionMode();
  const ref = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const tiltDisabled = reducedMotion || motionMode === "calm";

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (tiltDisabled || e.pointerType !== "mouse") return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const normX = (e.clientX - rect.left) / rect.width - 0.5;
    const normY = (e.clientY - rect.top) / rect.height - 0.5;
    const tiltY = Number((normX * maxTiltDeg * 2).toFixed(2));
    const tiltX = Number((-normY * maxTiltDeg * 2).toFixed(2));
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    rafRef.current = window.requestAnimationFrame(() => {
      el.style.setProperty("--sm-tilt-x", `${tiltX}deg`);
      el.style.setProperty("--sm-tilt-y", `${tiltY}deg`);
    });
  };

  const handlePointerLeave = () => {
    const el = ref.current;
    if (!el) return;
    if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    el.style.setProperty("--sm-tilt-x", "0deg");
    el.style.setProperty("--sm-tilt-y", "0deg");
  };

  return (
    <div
      ref={ref}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`sm-tilt-3d ${className}`.trim()}
    >
      {children}
    </div>
  );
};

export const MotionModeToggle: React.FC<{
  lang?: "ar" | "en";
  className?: string;
}> = ({ lang = "ar", className = "" }) => {
  const { motionMode, reducedMotion, toggleMotionMode } = useMotionMode();
  const isAr = lang === "ar";
  const isFull = motionMode === "full" && !reducedMotion;

  return (
    <button
      type="button"
      onClick={toggleMotionMode}
      disabled={reducedMotion}
      data-testid="motion-mode-toggle"
      aria-pressed={!isFull}
      title={
        reducedMotion
          ? isAr
            ? "تم تفعيل تقليل الحركة من إعدادات النظام"
            : "System reduced-motion preference is active"
          : isAr
            ? "تبديل نمط الحركة: كاملة (تتكرر عند التمرير صعوداً وهبوطاً) / هادئة (ثابتة بدون تكرار)"
            : "Toggle presentation motion: Full (repeats smoothly scrolling down & up) / Calm (immediately settled)"
      }
      className={
        className ||
        "shrink-0 px-2.5 sm:px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 transition text-slate-700 dark:text-slate-300 whitespace-nowrap disabled:opacity-60 uas-light-btn"
      }
    >
      {isFull ? (
        <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
      ) : (
        <Wind className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
      )}
      <span>
        {isAr
          ? isFull
            ? "الحركة: كاملة"
            : "الحركة: هادئة"
          : isFull
            ? "Motion: Full"
            : "Motion: Calm"}
      </span>
    </button>
  );
};
