"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmActionModal } from "@/components/ui/ConfirmActionModal";
import { X } from "lucide-react";

export interface ConfirmDialogOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "warning" | "primary";
  dir?: "rtl" | "ltr";
}

export interface PromptDialogOptions {
  title: string;
  description?: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  inputType?: "text" | "number";
  confirmLabel?: string;
  cancelLabel?: string;
  dir?: "rtl" | "ltr";
}

/**
 * Promise-based accessible replacement for native window.confirm / window.prompt.
 * Mount `confirmDialog` once in the component JSX tree.
 */
export function useConfirmAction(defaultDir: "rtl" | "ltr" = "rtl") {
  const [confirmState, setConfirmState] = useState<ConfirmDialogOptions | null>(null);
  const confirmResolverRef = useRef<((accepted: boolean) => void) | null>(null);

  const [promptState, setPromptState] = useState<PromptDialogOptions | null>(null);
  const [promptValue, setPromptValue] = useState("");
  const promptResolverRef = useRef<((value: string | null) => void) | null>(null);
  const promptUid = useId();

  useEffect(() => {
    return () => {
      if (confirmResolverRef.current) {
        confirmResolverRef.current(false);
        confirmResolverRef.current = null;
      }
      if (promptResolverRef.current) {
        promptResolverRef.current(null);
        promptResolverRef.current = null;
      }
    };
  }, []);

  const confirmAction = useCallback(
    (options: ConfirmDialogOptions): Promise<boolean> => {
      if (confirmResolverRef.current) {
        confirmResolverRef.current(false);
        confirmResolverRef.current = null;
      }
      return new Promise<boolean>((resolve) => {
        confirmResolverRef.current = resolve;
        setConfirmState({
          ...options,
          dir: options.dir ?? defaultDir,
        });
      });
    },
    [defaultDir]
  );

  const resolveConfirm = useCallback((accepted: boolean) => {
    const fn = confirmResolverRef.current;
    confirmResolverRef.current = null;
    setConfirmState(null);
    fn?.(accepted);
  }, []);

  const promptAction = useCallback(
    (options: PromptDialogOptions): Promise<string | null> => {
      if (promptResolverRef.current) {
        promptResolverRef.current(null);
        promptResolverRef.current = null;
      }
      return new Promise<string | null>((resolve) => {
        promptResolverRef.current = resolve;
        setPromptValue(options.defaultValue ?? "");
        setPromptState({
          ...options,
          dir: options.dir ?? defaultDir,
        });
      });
    },
    [defaultDir]
  );

  const resolvePrompt = useCallback((val: string | null) => {
    const fn = promptResolverRef.current;
    promptResolverRef.current = null;
    setPromptState(null);
    fn?.(val);
  }, []);

  useEffect(() => {
    if (!promptState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") resolvePrompt(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [promptState, resolvePrompt]);

  const activeDir = promptState?.dir ?? defaultDir;

  const confirmNode = confirmState ? (
    <ConfirmActionModal
      open
      title={confirmState.title}
      description={confirmState.description}
      confirmLabel={
        confirmState.confirmLabel ??
        (confirmState.dir === "ltr" ? "Confirm" : "تأكيد")
      }
      cancelLabel={
        confirmState.cancelLabel ??
        (confirmState.dir === "ltr" ? "Cancel" : "إلغاء")
      }
      tone={confirmState.tone ?? "warning"}
      dir={confirmState.dir ?? defaultDir}
      onCancel={() => resolveConfirm(false)}
      onConfirm={() => resolveConfirm(true)}
    />
  ) : null;

  const promptNode = promptState ? (
    <div
      dir={activeDir}
      className="fixed inset-0 z-[120] bg-slate-950/65 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${promptUid}-title`}
      onClick={() => resolvePrompt(null)}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          resolvePrompt(promptValue);
        }}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl space-y-4 text-xs"
      >
        <div className="flex items-start justify-between gap-3">
          <h3 id={`${promptUid}-title`} className="font-black text-sm text-slate-900 dark:text-slate-100">
            {promptState.title}
          </h3>
          <button
            type="button"
            onClick={() => resolvePrompt(null)}
            aria-label={promptState.cancelLabel ?? (activeDir === "ltr" ? "Cancel" : "إلغاء")}
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {promptState.description && (
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
            {promptState.description}
          </p>
        )}

        <div className="space-y-1.5">
          {promptState.label && (
            <label htmlFor={`${promptUid}-input`} className="block font-bold text-slate-700 dark:text-slate-200">
              {promptState.label}
            </label>
          )}
          <input
            id={`${promptUid}-input`}
            type={promptState.inputType ?? "text"}
            value={promptValue}
            onChange={(e) => setPromptValue(e.target.value)}
            placeholder={promptState.placeholder}
            autoFocus
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-600"
          />
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => resolvePrompt(null)}
            className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {promptState.cancelLabel ?? (activeDir === "ltr" ? "Cancel" : "إلغاء")}
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl font-black bg-emerald-700 hover:bg-emerald-800 text-white"
          >
            {promptState.confirmLabel ?? (activeDir === "ltr" ? "Save" : "حفظ")}
          </button>
        </div>
      </form>
    </div>
  ) : null;

  const canPortal = typeof document !== "undefined";
  const confirmDialog =
    (confirmNode || promptNode) && canPortal
      ? createPortal(
          <>
            {confirmNode}
            {promptNode}
          </>,
          document.body
        )
      : null;

  return {
    confirmAction,
    promptAction,
    confirmDialog,
  };
}
