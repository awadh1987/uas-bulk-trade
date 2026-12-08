"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CheckSquare, X } from "lucide-react";

export function useBulkSelection(visibleIds: string[]) {
  const [rawSelectedIds, setRawSelectedIds] = useState<Set<string>>(() => new Set());

  const visibleIdSet = useMemo(() => new Set(visibleIds), [visibleIds]);

  const selectedIds = useMemo(
    () => visibleIds.filter((id) => rawSelectedIds.has(id)),
    [visibleIds, rawSelectedIds]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCount = selectedIds.length;
  const visibleCount = visibleIds.length;
  const allVisibleSelected = visibleCount > 0 && selectedCount === visibleCount;
  const someVisibleSelected = selectedCount > 0 && selectedCount < visibleCount;

  const isSelected = useCallback((id: string) => selectedSet.has(id), [selectedSet]);

  const toggleOne = useCallback((id: string) => {
    setRawSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAllVisible = useCallback(() => {
    setRawSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = visibleIds.length > 0 && visibleIds.every((id) => next.has(id));
      if (allSelected) {
        for (const id of visibleIds) next.delete(id);
      } else {
        for (const id of visibleIds) next.add(id);
      }
      return next;
    });
  }, [visibleIds]);

  const selectIds = useCallback((ids: string[]) => {
    setRawSelectedIds(new Set(ids.filter((id) => visibleIdSet.has(id))));
  }, [visibleIdSet]);

  const clearSelection = useCallback(() => {
    setRawSelectedIds(new Set());
  }, []);

  return {
    selectedIds,
    selectedSet,
    selectedCount,
    visibleCount,
    allVisibleSelected,
    someVisibleSelected,
    isSelected,
    toggleOne,
    toggleAllVisible,
    selectIds,
    clearSelection,
  };
}

interface BulkSelectMasterBarProps {
  visibleCount: number;
  selectedCount: number;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  onToggleAllVisible: () => void;
  onClearSelection: () => void;
  itemLabelPlural?: string;
  extraRight?: React.ReactNode;
  testIdPrefix?: string;
}

export function BulkSelectMasterBar({
  visibleCount,
  selectedCount,
  allVisibleSelected,
  someVisibleSelected,
  onToggleAllVisible,
  onClearSelection,
  itemLabelPlural = "عنصر",
  extraRight,
  testIdPrefix,
}: BulkSelectMasterBarProps) {
  const uid = useId();
  const checkboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (checkboxRef.current) {
      checkboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const inputId = `${uid}-bulk-select-all`;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs no-print">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center gap-2">
          <input
            ref={checkboxRef}
            id={inputId}
            name="bulk_select_all"
            type="checkbox"
            data-testid={testIdPrefix ? `${testIdPrefix}-select-all` : undefined}
            aria-label={`تحديد الكل (${visibleCount})`}
            checked={allVisibleSelected}
            disabled={visibleCount === 0}
            onChange={onToggleAllVisible}
            className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600 disabled:opacity-40"
          />
          <label htmlFor={inputId} className="font-bold cursor-pointer select-none text-slate-700 dark:text-slate-200">
            {allVisibleSelected
              ? `إلغاء تحديد المفلتر (${visibleCount})`
              : `تحديد الكل / المفلتر (${visibleCount})`}
          </label>
        </div>

        {selectedCount > 0 && (
          <>
            <span
              data-testid={testIdPrefix ? `${testIdPrefix}-selected-badge` : undefined}
              className="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200 font-extrabold inline-flex items-center gap-1"
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>تم تحديد {selectedCount} {itemLabelPlural}</span>
            </span>
            <button
              type="button"
              onClick={onClearSelection}
              className="px-2 py-0.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
            >
              <X className="w-3 h-3" />
              <span>مسح التحديد</span>
            </button>
          </>
        )}
      </div>

      {extraRight && <div className="flex flex-wrap items-center gap-1.5">{extraRight}</div>}
    </div>
  );
}

interface BulkTableHeaderCheckboxProps {
  visibleCount: number;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  onToggleAllVisible: () => void;
  testId?: string;
}

export function BulkTableHeaderCheckbox({
  visibleCount,
  allVisibleSelected,
  someVisibleSelected,
  onToggleAllVisible,
  testId,
}: BulkTableHeaderCheckboxProps) {
  const uid = useId();
  const checkboxRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (checkboxRef.current) {
      checkboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  return (
    <input
      ref={checkboxRef}
      id={`${uid}-th-select-all`}
      name="bulk_table_select_all"
      type="checkbox"
      data-testid={testId}
      aria-label={`تحديد جميع الصفوف المعروضة (${visibleCount})`}
      checked={allVisibleSelected}
      disabled={visibleCount === 0}
      onChange={onToggleAllVisible}
      className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600 disabled:opacity-40"
    />
  );
}

interface BulkRowCheckboxProps {
  rowId: string;
  label: string;
  checked: boolean;
  onToggle: (id: string) => void;
  uidPrefix: string;
  testId?: string;
}

export function BulkRowCheckbox({
  rowId,
  label,
  checked,
  onToggle,
  uidPrefix,
  testId,
}: BulkRowCheckboxProps) {
  return (
    <input
      id={`${uidPrefix}-bulk-${rowId}`}
      name={`bulk_select_${rowId}`}
      type="checkbox"
      data-testid={testId}
      aria-label={`تحديد ${label}`}
      checked={checked}
      onChange={() => onToggle(rowId)}
      onClick={(e) => e.stopPropagation()}
      className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer accent-emerald-600 shrink-0"
    />
  );
}

export interface BulkActionItem {
  id: string;
  label: string;
  onClick: () => void | Promise<void>;
  tone?: "primary" | "secondary" | "warning" | "danger";
  icon?: React.ReactNode;
  disabled?: boolean;
  hidden?: boolean;
  testId?: string;
}

interface StickyBulkActionBarProps {
  selectedCount: number;
  onClearSelection: () => void;
  actions: BulkActionItem[];
  itemLabelPlural?: string;
  busy?: boolean;
  children?: React.ReactNode;
  testId?: string;
}

export function StickyBulkActionBar({
  selectedCount,
  onClearSelection,
  actions,
  itemLabelPlural = "عنصر",
  busy = false,
  children,
  testId,
}: StickyBulkActionBarProps) {
  if (selectedCount <= 0) return null;

  const visibleActions = actions.filter((a) => !a.hidden);

  return (
    <div
      data-testid={testId}
      className="sticky bottom-3 z-30 rounded-2xl border-2 border-emerald-500/80 dark:border-emerald-500/60 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-xs no-print"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="px-2.5 py-1 rounded-full bg-emerald-600 text-white font-black inline-flex items-center gap-1.5">
          <CheckSquare className="w-3.5 h-3.5" />
          <span>تم تحديد {selectedCount} {itemLabelPlural}</span>
        </span>
        {children}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {visibleActions.map((act) => {
          const toneCls =
            act.tone === "primary"
              ? "accent-bg font-extrabold shadow-sm"
              : act.tone === "warning"
                ? "border border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 font-bold hover:bg-amber-100"
                : act.tone === "danger"
                  ? "border border-rose-400 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 font-bold hover:bg-rose-100"
                  : "border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold hover:bg-slate-100 dark:hover:bg-slate-700";
          return (
            <button
              key={act.id}
              type="button"
              data-testid={act.testId}
              disabled={busy || act.disabled}
              onClick={() => void act.onClick()}
              className={`px-3 py-1.5 rounded-xl inline-flex items-center gap-1.5 disabled:opacity-50 transition ${toneCls}`}
            >
              {act.icon}
              <span>{act.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          disabled={busy}
          onClick={onClearSelection}
          className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-bold hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1"
        >
          <X className="w-3.5 h-3.5" />
          <span>إلغاء التحديد</span>
        </button>
      </div>
    </div>
  );
}
