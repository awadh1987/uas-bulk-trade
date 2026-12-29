"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import { Barcode, Link2, PackagePlus, Search, X } from "lucide-react";
import type { CatalogTypeaheadItem } from "@/lib/catalog/catalogSearchEngine";
import { fmtNum } from "@/lib/formulas";

interface UnknownBarcodeQuickModalProps {
  open: boolean;
  barcode: string;
  warehouseId?: string | null;
  currency: string;
  onClose: () => void;
  onLinkedOrCreated: (item: CatalogTypeaheadItem, preferredUnitCode?: string) => void;
  onToast: (msg: string) => void;
}

export function UnknownBarcodeQuickModal({
  open,
  barcode,
  warehouseId = null,
  currency,
  onClose,
  onLinkedOrCreated,
  onToast,
}: UnknownBarcodeQuickModalProps) {
  const uid = useId();
  const [tab, setTab] = useState<"alias" | "create">("alias");
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<CatalogTypeaheadItem[]>([]);
  const [loadingSearch, setLoadingSearch] = useState(false);
  const [selectedItem, setSelectedItem] = useState<CatalogTypeaheadItem | null>(null);
  const [selectedConversionId, setSelectedConversionId] = useState<string>("");

  const [newNameAr, setNewNameAr] = useState("");
  const [newSku, setNewSku] = useState("");
  const [newWholesalePrice, setNewWholesalePrice] = useState("");
  const [newRetailPrice, setNewRetailPrice] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open || tab !== "alias") return;
    const q = search.trim();
    if (!q) return;
    const timer = window.setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoadingSearch(true);
      const params = new URLSearchParams({
        mode: "typeahead",
        sectorType: "COMMERCIAL",
        q,
        limit: "25",
      });
      if (warehouseId) params.set("warehouseId", warehouseId);
      fetch(`/api/inventory/items?${params.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { items?: CatalogTypeaheadItem[] } | null) => {
          if (data?.items) setMatches(data.items);
        })
        .catch(() => null)
        .finally(() => {
          if (!controller.signal.aborted) setLoadingSearch(false);
        });
    }, 160);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, tab, search, warehouseId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || !barcode) return null;

  async function handleBindAlias(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedItem || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/ops/inventory/barcodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ADD_ALIAS",
          itemId: selectedItem.id,
          conversionId: selectedConversionId || null,
          barcode,
          aliasType: "SUPPLIER",
          note: "ربط سريع من شاشة البيع المباشر",
        }),
      });
      const data = (await res.json()) as { error?: string; message?: string };
      if (!res.ok) {
        onToast(data.error || "تعذر ربط الباركود البديل بالصنف");
        return;
      }
      const chosenTier = selectedConversionId
        ? selectedItem.unitTiers.find((t) => t.conversionId === selectedConversionId)
        : selectedItem.unitTiers[0];
      onToast(data.message || `✅ تم ربط الباركود (${barcode}) بالصنف ${selectedItem.nameAr}`);
      onLinkedOrCreated(selectedItem, chosenTier?.unitCode);
      setSearch("");
      setSelectedItem(null);
      setSelectedConversionId("");
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickCreateItem(e: React.FormEvent) {
    e.preventDefault();
    if (!newNameAr.trim() || submitting) return;
    setSubmitting(true);
    try {
      const wholesale = Math.max(0, Number(newWholesalePrice) || 0);
      const retail = Math.max(0, Number(newRetailPrice) || wholesale);
      const res = await fetch("/api/inventory/items", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nameAr: newNameAr.trim(),
          nameEn: newNameAr.trim(),
          sku: newSku.trim() || undefined,
          barcode,
          sectorType: "COMMERCIAL",
          itemType: "STOCKABLE",
          defaultWarehouseId: warehouseId || undefined,
          wholesalePrice: wholesale,
          retailPrice: retail,
          status: "ACTIVE",
        }),
      });
      const data = (await res.json()) as {
        error?: string;
        item?: { id: string; sku: string; nameAr: string };
      };
      if (!res.ok || !data.item) {
        onToast(data.error || "تعذر إنشاء الصنف التجاري السريع");
        return;
      }
      // Hydrate via typeahead so unitTiers & warehouse stock are consistent
      const qParams = new URLSearchParams({
        mode: "typeahead",
        sectorType: "COMMERCIAL",
        q: barcode,
        limit: "5",
      });
      if (warehouseId) qParams.set("warehouseId", warehouseId);
      const lookRes = await fetch(`/api/inventory/items?${qParams.toString()}`, {
        cache: "no-store",
      });
      const lookData = (await lookRes.json().catch(() => null)) as {
        items?: CatalogTypeaheadItem[];
      } | null;
      const hydrated =
        lookData?.items?.find((i) => i.id === data.item?.id) || lookData?.items?.[0];
      if (hydrated) {
        onLinkedOrCreated(hydrated);
      }
      onToast(`✅ تم إنشاء الصنف (${data.item.nameAr}) وربطه بالباركود ${barcode}`);
      setNewNameAr("");
      setNewSku("");
      setNewWholesalePrice("");
      setNewRetailPrice("");
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
      data-testid="unknown-barcode-quick-modal"
    >
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-amber-300 dark:border-amber-700 max-w-lg w-full p-4 space-y-3 shadow-2xl text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-black text-sm">
            <Barcode className="w-4 h-4 text-amber-600" />
            <span>باركود غير مسجل:</span>
            <bdi dir="ltr" className="font-mono px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-900 dark:text-amber-200">
              {barcode}
            </bdi>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="إغلاق"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setTab("alias")}
            className={`py-2 px-3 rounded-xl font-extrabold border inline-flex items-center justify-center gap-1.5 ${
              tab === "alias"
                ? "accent-bg border-transparent"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>ربط كباركود بديل لصنف قائم</span>
          </button>
          <button
            type="button"
            onClick={() => setTab("create")}
            className={`py-2 px-3 rounded-xl font-extrabold border inline-flex items-center justify-center gap-1.5 ${
              tab === "create"
                ? "accent-bg border-transparent"
                : "border-slate-300 dark:border-slate-700"
            }`}
          >
            <PackagePlus className="w-3.5 h-3.5" />
            <span>إنشاء صنف تجاري سريع</span>
          </button>
        </div>

        {tab === "alias" ? (
          <form onSubmit={handleBindAlias} className="space-y-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
              <input name="fld_unknownbarcodequickmodal_1" aria-label="ابحث بحرف واحد أو أكثر عن الصنف لربط الباركود به..."
                id={`${uid}-alias-search`}
                type="text"
                value={search}
                onChange={(e) => {
                  const v = e.target.value;
                  setSearch(v);
                  if (!v.trim()) setMatches([]);
                }}
                placeholder="ابحث بحرف واحد أو أكثر عن الصنف لربط الباركود به..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent pr-8 pl-3 py-2"
              />
            </div>

            {loadingSearch && (
              <div className="text-[11px] text-slate-500">جاري البحث في كامل كتالوج المنشأة...</div>
            )}

            {matches.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
                {matches.map((it) => {
                  const active = selectedItem?.id === it.id;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => {
                        setSelectedItem(it);
                        setSelectedConversionId(it.unitTiers[0]?.conversionId || "");
                      }}
                      className={`w-full px-3 py-2 text-right flex items-center justify-between gap-2 ${
                        active
                          ? "bg-emerald-50 dark:bg-emerald-950/40 font-extrabold"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate font-bold">{it.nameAr}</div>
                        <div className="text-[10px] text-slate-500 font-mono">{it.sku}</div>
                      </div>
                      <div className="text-left shrink-0 font-mono text-[11px]">
                        {fmtNum(it.wholesalePrice || it.retailPrice)} {currency}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {selectedItem && (
              <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2">
                <div className="font-black text-emerald-900 dark:text-emerald-200">
                  الصنف المحدد: {selectedItem.nameAr} ({selectedItem.sku})
                </div>
                {selectedItem.unitTiers.length > 0 && (
                  <div>
                    <label htmlFor={`${uid}-conv`} className="block text-[11px] font-bold mb-1">
                      وحدة التعبئة المرتبطة بهذا الباركود
                    </label>
                    <select name="fld_unknownbarcodequickmodal_2"
                      id={`${uid}-conv`}
                      value={selectedConversionId}
                      onChange={(e) => setSelectedConversionId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 font-bold"
                    >
                      {selectedItem.unitTiers.map((t) => (
                        <option key={`${t.unitId}-${t.conversionId || "base"}`} value={t.conversionId || ""}>
                          {t.unitLabel} (×{t.multiplierToBase}) — {fmtNum(t.unitPrice)} {currency}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={!selectedItem || submitting}
                className="px-4 py-1.5 rounded-xl accent-bg font-black disabled:opacity-50"
              >
                {submitting ? "جاري الربط..." : "ربط الباركود وإضافة للفاتورة"}
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleQuickCreateItem} className="space-y-2.5">
            <div>
              <label htmlFor={`${uid}-name`} className="block font-bold mb-1">
                اسم الصنف التجاري *
              </label>
              <input name="fld_unknownbarcodequickmodal_3"
                id={`${uid}-name`}
                type="text"
                required
                value={newNameAr}
                onChange={(e) => setNewNameAr(e.target.value)}
                placeholder="مثال: زيت طبخ 1.5 لتر"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor={`${uid}-sku`} className="block font-bold mb-1">
                  رمز SKU (اختياري)
                </label>
                <input name="fld_unknownbarcodequickmodal_4"
                  id={`${uid}-sku`}
                  type="text"
                  dir="ltr"
                  value={newSku}
                  onChange={(e) => setNewSku(e.target.value)}
                  placeholder="تلقائي"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-wp`} className="block font-bold mb-1">
                  سعر الجملة ({currency})
                </label>
                <input name="fld_unknownbarcodequickmodal_5"
                  id={`${uid}-wp`}
                  type="number"
                  min="0"
                  step="any"
                  value={newWholesalePrice}
                  onChange={(e) => setNewWholesalePrice(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 font-mono"
                />
              </div>
              <div>
                <label htmlFor={`${uid}-rp`} className="block font-bold mb-1">
                  سعر التجزئة ({currency})
                </label>
                <input name="fld_unknownbarcodequickmodal_6"
                  id={`${uid}-rp`}
                  type="number"
                  min="0"
                  step="any"
                  value={newRetailPrice}
                  onChange={(e) => setNewRetailPrice(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={!newNameAr.trim() || submitting}
                className="px-4 py-1.5 rounded-xl accent-bg font-black disabled:opacity-50"
              >
                {submitting ? "جاري الإنشاء..." : "إنشاء الصنف وإضافته"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
