"use client";

import React, { useId, useState } from "react";
import {
  DualLogoBadge,
  ENTERPRISE_LOGO_PRESETS,
  UAS_LOGO_PRESETS,
  renderEnterprisePresetSvg,
  renderUasPresetSvg,
} from "@/components/DualLogoBadge";
import {
  ExternalLink,
  Eye,
  Globe,
  Info,
  Lock,
  Palette,
  RotateCcw,
  Save,
  Sparkles,
  Store,
  Upload,
} from "lucide-react";
import {
  DEFAULT_TAGLINE_AR,
  DEFAULT_TAGLINE_EN,
  resolveEffectiveBrandInfo,
} from "@/lib/branding";
import { sanitizeHeaderValue } from "@/lib/apiClient";
import { TenantAdminConfigPanel } from "@/components/TenantAdminConfigPanel";
import { PhoneContactInput } from "@/components/PhoneContactInput";
import { canManageSettings } from "@/lib/permissions";
import type { LanguageCode, UasEnterpriseProfile, UasUser } from "@/types/uas";
import { DEFAULT_PROFILE_DRAFT } from "@/components/tabs/system/systemTabShared";

export interface SystemBrandingSectionProps {
  enterpriseProfile?: UasEnterpriseProfile | null;
  logoText: string;
  lang: LanguageCode;
  currentUser: UasUser;
  readOnly: boolean;
  canManageUsers: boolean;
  canManageCms: boolean;
  onSaveEnterpriseBranding?: (payload: Partial<UasEnterpriseProfile>) => Promise<void>;
  onRefreshState?: () => Promise<void>;
  onToast: (msg: string) => void;
}

export function SystemBrandingSection({
  enterpriseProfile,
  logoText,
  lang,
  currentUser,
  readOnly,
  canManageUsers,
  canManageCms,
  onSaveEnterpriseBranding,
  onRefreshState,
  onToast,
}: Readonly<SystemBrandingSectionProps>) {
  const formUid = useId();
  const isAr = lang === "ar";
  const [cmsOverrides, setCmsOverrides] = useState<Partial<UasEnterpriseProfile> | null>(null);
  const [savingCms, setSavingCms] = useState(false);

  const cmsDraft: Partial<UasEnterpriseProfile> = {
    ...DEFAULT_PROFILE_DRAFT,
    ...(enterpriseProfile || {}),
    ...(cmsOverrides || {}),
  };

  function updateCmsDraft(
    updater: (prev: Partial<UasEnterpriseProfile>) => Partial<UasEnterpriseProfile>
  ) {
    setCmsOverrides((prevOverrides) =>
      updater({
        ...DEFAULT_PROFILE_DRAFT,
        ...(enterpriseProfile || {}),
        ...(prevOverrides || {}),
      })
    );
  }


  async function handleLogoFileUpload(
    field: "uasLogoCustomUrl" | "enterpriseLogoCustomUrl" | "faviconUrl",
    styleField: "uasLogoStyle" | "enterpriseLogoStyle" | null,
    file?: File
  ) {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      onToast(isAr ? "حجم الملف يجب أن لا يتجاوز 1 ميجابايت" : "Image file must be <= 1 MB");
      return;
    }

    if (field === "enterpriseLogoCustomUrl" || field === "faviconUrl") {
      const kind = field === "faviconUrl" ? "favicon" : "logo";
      const formData = new FormData();
      formData.append("kind", kind);
      formData.append("file", file);
      formData.append(
        "actor",
        JSON.stringify({
          userId: currentUser.id,
          userDisplay: `${currentUser.name} (${currentUser.role})`,
          userRole: currentUser.role,
        })
      );
      try {
        const res = await fetch("/api/system/branding/upload", {
          method: "POST",
          headers: {
            "x-uas-user-id": currentUser.id,
            "x-uas-role": String(currentUser.role),
            "x-uas-user-display": sanitizeHeaderValue(`${currentUser.name} (${currentUser.role})`),
          },
          body: formData,
        });
        const data = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          assetUrl?: string;
          error?: string;
        };
        if (!res.ok || !data.success || !data.assetUrl) {
          onToast(data.error || (isAr ? "تعذر رفع الملف" : "Failed to upload brand asset"));
          return;
        }
        updateCmsDraft((prev) => ({
          ...prev,
          [field]: data.assetUrl,
          ...(kind === "logo"
            ? {
              logoUrl: data.assetUrl,
              enterpriseLogoStyle: "custom",
              showEnterpriseLogo: true,
            }
            : {}),
        }));
        onToast(
          kind === "favicon"
            ? isAr
              ? "✅ تم رفع أيقونة المتصفح (Favicon) المخصصة للمنشأة"
              : "✅ Custom tenant favicon uploaded"
            : isAr
              ? "✅ تم رفع شعار المنشأة المخصص وتحديث أيقونة التبويب"
              : "✅ Custom enterprise logo uploaded & browser tab icon updated"
        );
        await onRefreshState?.();
        return;
      } catch {
        onToast(isAr ? "تعذر الاتصال بالخادم لرفع الملف" : "Network error uploading asset");
        return;
      }
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (result) {
        updateCmsDraft((prev) => ({
          ...prev,
          [field]: result,
          ...(styleField ? { [styleField]: "custom" } : {}),
        }));
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleResetDefaultBrand() {
    if (!onSaveEnterpriseBranding) return;
    setSavingCms(true);
    try {
      await onSaveEnterpriseBranding({
        resetToDefaultBrand: true,
      } as Partial<UasEnterpriseProfile> & { resetToDefaultBrand?: boolean });
      setCmsOverrides(null);
      await onRefreshState?.();
    } finally {
      setSavingCms(false);
    }
  }

  async function handleSaveCmsSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!onSaveEnterpriseBranding) return;
    setSavingCms(true);
    try {
      await onSaveEnterpriseBranding(cmsDraft);
      setCmsOverrides(null);
    } finally {
      setSavingCms(false);
    }
  }


  return (
        <div className="space-y-6">
        <TenantAdminConfigPanel
          lang={lang}
          currentUser={currentUser}
          readOnly={readOnly || (!canManageUsers && !canManageCms && !canManageSettings(currentUser))}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
        <form
          onSubmit={handleSaveCmsSubmit}
          className="card-surface rounded-2xl p-5 space-y-6 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-700 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl accent-badge flex items-center justify-center">
                <Palette className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold">
                  {isAr
                    ? "تخصيص الشعار المزدوج والنصوص العامة (اختياري)"
                    : "Enterprise Dual-Badge & Public Copy Overrides (Optional)"}
                </h3>
                <p className="text-xs text-slate-500">
                  {isAr
                    ? "صور نقطية فقط (PNG, JPEG, WebP) — يُمنع رفع ملفات SVG لدواعي الأمان."
                    : "Raster images only (PNG, JPEG, WebP). SVG uploads are blocked for security."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="px-3 py-2 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 flex items-center gap-3">
                <span className="text-[10px] font-bold text-slate-500 flex items-center gap-1">
                  <Eye className="w-3.5 h-3.5" />
                  {isAr ? "معاينة حية:" : "Live Preview:"}
                </span>
                <DualLogoBadge
                  profile={cmsDraft as UasEnterpriseProfile}
                  logoText={logoText}
                  size="md"
                />
              </div>
              <button
                type="button"
                disabled={readOnly || !canManageCms || savingCms}
                onClick={() => void handleResetDefaultBrand()}
                className="px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                title={
                  isAr
                    ? "إزالة الشعار والأيقونة والشعار الفرعي المخصص والعودة إلى الهوية الافتراضية"
                    : "Remove custom logo/favicon/tagline and restore default branding"
                }
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isAr ? "استعادة الهوية الافتراضية" : "Reset Default Brand"}</span>
              </button>
              <button
                type="submit"
                disabled={readOnly || !canManageCms || savingCms}
                className="px-4 py-2.5 rounded-xl accent-bg font-extrabold inline-flex items-center gap-2 shadow-sm disabled:opacity-50"
              >
                <Save className="w-4 h-4" />
                <span>
                  {savingCms
                    ? isAr
                      ? "جاري الحفظ..."
                      : "Saving..."
                    : isAr
                      ? "حفظ الهوية والصفحة الرئيسية"
                      : "Save Branding & CMS"}
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/40 text-sky-900 dark:text-sky-200 font-semibold">
            <Info className="w-4 h-4 shrink-0" />
            <span>
              {isAr
                ? "إعدادات الهوية الأساسية (الشعار الفاتح/الداكن، الأيقونة، بانر الدخول، والألوان) تُدار من لوحة إعدادات المنشأة أعلاه؛ هذا القسم مخصص لتخصيص الشعار المزدوج ونصوص البوابة العامة."
                : "Primary branding assets (light/dark logo, favicon, login banner, and colors) are managed in the Tenant Config panel above; use this section for optional dual-badge presets and public copy overrides."}
            </span>
          </div>

          {!canManageCms && (
            <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 text-amber-800 dark:text-amber-300 font-semibold">
              <Lock className="w-4 h-4 shrink-0" />
              <span>
                {isAr
                  ? "تعديل الهوية المؤسسية ومحتوى الصفحة الرئيسية متاح لمدير النظام العام (SUPER_ADMIN) فقط."
                  : "Branding & Landing CMS customization is restricted to SUPER_ADMIN."}
              </span>
            </div>
          )}

          {/* Dual Logo Generator Controls */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* UAS System Logo Slot */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-900/30">
              <div className="flex items-center justify-between">
                <div className="font-extrabold flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-emerald-600" />
                  <span>{isAr ? "شعار المنصة الأساسي" : "Platform Primary Mark"}</span>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                  <input id={`${formUid}-f45`} name="checkbox_field_45"
                    type="checkbox"
                    checked={cmsDraft.showUasLogo ?? true}
                    disabled={readOnly || !canManageCms}
                    onChange={(e) =>
                      updateCmsDraft((prev) => ({ ...prev, showUasLogo: e.target.checked }))
                    }
                    className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                  />
                  <span>{isAr ? "إظهار الشعار" : "Show Logo"}</span>
                </label>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {UAS_LOGO_PRESETS.map((preset) => {
                  const active = (cmsDraft.uasLogoStyle || "emerald-shield") === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={readOnly || !canManageCms}
                      onClick={() =>
                        updateCmsDraft((prev) => ({
                          ...prev,
                          uasLogoStyle: preset.id,
                        }))
                      }
                      className={`p-2 rounded-xl border flex flex-col items-center gap-1.5 transition ${active
                        ? "border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300"
                        : "border-slate-200 dark:border-slate-700 hover:border-emerald-400"
                        }`}
                    >
                      <div className="w-8 h-8 rounded-lg accent-bg flex items-center justify-center text-white">
                        {renderUasPresetSvg(preset.id, "w-5 h-5", logoText)}
                      </div>
                      <span className="text-[10px] font-bold text-center leading-tight line-clamp-1">
                        {isAr ? preset.labelAr : preset.labelEn}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input id={`${formUid}-f46`} name="text_field_46" aria-label={isAr ? "رابط صورة مخصص (PNG/JPG/WebP)..." : "Custom raster image URL (optional)..."}
                  type="text"
                  value={cmsDraft.uasLogoCustomUrl ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) =>
                    updateCmsDraft((prev) => ({
                      ...prev,
                      uasLogoCustomUrl: e.target.value,
                      uasLogoStyle: e.target.value.trim() ? "custom" : prev.uasLogoStyle || "emerald-shield",
                    }))
                  }
                  placeholder={isAr ? "رابط صورة مخصص (PNG/JPG/WebP)..." : "Custom raster image URL (optional)..."}
                  className="flex-1 min-w-[180px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                />
                <label className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{isAr ? "رفع صورة" : "Upload"}</span>
                  <input id={`${formUid}-f47`} name="file_field_47"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={readOnly || !canManageCms}
                    className="hidden"
                    onChange={(e) =>
                      handleLogoFileUpload("uasLogoCustomUrl", "uasLogoStyle", e.target.files?.[0])
                    }
                  />
                </label>
              </div>
            </div>

            {/* Enterprise Custom Logo Slot */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-900/30">
              <div className="flex items-center justify-between">
                <div className="font-extrabold flex items-center gap-1.5">
                  <Globe className="w-4 h-4 text-indigo-600" />
                  <span>{isAr ? "شعار المؤسسة المخصص" : "Enterprise Custom Logo"}</span>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                  <input id={`${formUid}-f48`} name="checkbox_field_48"
                    type="checkbox"
                    checked={cmsDraft.showEnterpriseLogo ?? false}
                    disabled={readOnly || !canManageCms}
                    onChange={(e) =>
                      updateCmsDraft((prev) => ({ ...prev, showEnterpriseLogo: e.target.checked }))
                    }
                    className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                  />
                  <span>{isAr ? "إظهار الشعار" : "Show Logo"}</span>
                </label>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {ENTERPRISE_LOGO_PRESETS.map((preset) => {
                  const active = (cmsDraft.enterpriseLogoStyle || "agri-leaf") === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      disabled={readOnly || !canManageCms}
                      onClick={() =>
                        updateCmsDraft((prev) => ({
                          ...prev,
                          enterpriseLogoStyle: preset.id,
                        }))
                      }
                      className={`p-2 rounded-xl border flex flex-col items-center gap-1.5 transition ${active
                        ? "border-indigo-600 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300"
                        : "border-slate-200 dark:border-slate-700 hover:border-indigo-400"
                        }`}
                    >
                      <div
                        className="w-8 h-8 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-center"
                        style={{ color: cmsDraft.brandColor || "#059669" }}
                      >
                        {renderEnterprisePresetSvg(preset.id, "w-5 h-5")}
                      </div>
                      <span className="text-[10px] font-bold text-center leading-tight line-clamp-1">
                        {isAr ? preset.labelAr : preset.labelEn}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input id={`${formUid}-f49`} name="text_field_49" aria-label={isAr ? "رابط شعار المؤسسة أو رفع صورة..." : "Enterprise raster image URL..."}
                  type="text"
                  value={cmsDraft.enterpriseLogoCustomUrl ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) =>
                    updateCmsDraft((prev) => ({
                      ...prev,
                      enterpriseLogoCustomUrl: e.target.value,
                      enterpriseLogoStyle: e.target.value.trim() ? "custom" : prev.enterpriseLogoStyle || "agri-leaf",
                    }))
                  }
                  placeholder={isAr ? "رابط شعار المؤسسة (PNG/JPEG/WebP)..." : "Enterprise raster image URL (PNG/JPEG/WebP)..."}
                  className="flex-1 min-w-[180px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                />
                <label className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{isAr ? "رفع صورة" : "Upload"}</span>
                  <input id={`${formUid}-f50`} name="file_field_50"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={readOnly || !canManageCms}
                    className="hidden"
                    onChange={(e) =>
                      void handleLogoFileUpload(
                        "enterpriseLogoCustomUrl",
                        "enterpriseLogoStyle",
                        e.target.files?.[0]
                      )
                    }
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Browser Tab Favicon & Editable Brand Subtitle/Tagline */}
          {(() => {
            const previewBrand = resolveEffectiveBrandInfo(cmsDraft as UasEnterpriseProfile);
            return (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-700">
                <div className="rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-900/30">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-extrabold flex items-center gap-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={previewBrand.effectiveFaviconUrl}
                        alt="Browser Tab Icon"
                        className="w-5 h-5 rounded object-contain border border-slate-200 dark:border-slate-700 bg-white p-0.5"
                      />
                      <span>
                        {isAr
                          ? "أيقونة تبويب المتصفح (Favicon) وعنوان التبويب"
                          : "Browser Tab Icon (Favicon) & Tab Title"}
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-slate-200/70 dark:bg-slate-800 text-[10px] font-mono" dir="ltr">
                      {previewBrand.tabTitleEn}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {previewBrand.hasCustomFavicon
                      ? isAr
                        ? "أيقونة Favicon مخصصة نشطة حالياً لتبويب المتصفح."
                        : "Dedicated custom favicon is active for browser tabs."
                      : previewBrand.derivedFaviconFromLogo
                        ? isAr
                          ? "يتم اشتقاق أيقونة تبويب المتصفح تلقائياً من شعار المؤسسة المخصص."
                          : "Browser tab favicon is automatically derived from your custom enterprise logo."
                        : isAr
                          ? "يتم استخدام الأيقونة الافتراضية حتى يتم رفع شعار أو أيقونة مخصصة."
                          : "Using default platform favicon until a custom logo or favicon is uploaded."}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <input id={`${formUid}-f51`} name="favicon_url" aria-label={isAr ? "رابط أيقونة المتصفح (Favicon URL)" : "Favicon URL"}
                      type="text"
                      value={cmsDraft.faviconUrl ?? ""}
                      disabled={readOnly || !canManageCms}
                      onChange={(e) =>
                        updateCmsDraft((prev) => ({
                          ...prev,
                          faviconUrl: e.target.value,
                        }))
                      }
                      placeholder={
                        isAr
                          ? "رابط أيقونة مخصصة (اختياري — يُشتق من الشعار تلقائياً)..."
                          : "Custom favicon URL (optional — auto-derived from logo)..."
                      }
                      className="flex-1 min-w-[180px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5"
                    />
                    <label className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{isAr ? "رفع أيقونة" : "Upload Icon"}</span>
                      <input id={`${formUid}-f52`} name="file_field_52"
                        type="file"
                        accept="image/png,image/x-icon,.ico,image/webp"
                        disabled={readOnly || !canManageCms}
                        className="hidden"
                        onChange={(e) =>
                          void handleLogoFileUpload("faviconUrl", null, e.target.files?.[0])
                        }
                      />
                    </label>
                    {cmsDraft.faviconUrl && (
                      <button
                        type="button"
                        disabled={readOnly || !canManageCms}
                        onClick={() => updateCmsDraft((prev) => ({ ...prev, faviconUrl: null }))}
                        className="px-2.5 py-1.5 rounded-xl border border-rose-300 text-rose-600 font-bold hover:bg-rose-50 dark:hover:bg-rose-950/30"
                      >
                        {isAr ? "مسح" : "Clear"}
                      </button>
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-700 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-900/30">
                  <div className="font-extrabold">
                    {isAr
                      ? "الوصف التعريفي أسفل اسم المنشأة"
                      : "Editable Brand Subtitle / Tagline"}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label htmlFor={`${formUid}-f13`} className="block font-bold mb-1">
                        {isAr ? "الشعار اللفظي / الوصف (عربي)" : "Tagline (Arabic)"}
                      </label>
                      <input id={`${formUid}-f13`} name="text_field_13"
                        type="text"
                        value={cmsDraft.taglineAr ?? ""}
                        disabled={readOnly || !canManageCms}
                        onChange={(e) =>
                          updateCmsDraft((p) => ({ ...p, taglineAr: e.target.value }))
                        }
                        placeholder={DEFAULT_TAGLINE_AR}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${formUid}-f14`} className="block font-bold mb-1">
                        {isAr ? "الشعار اللفظي / الوصف (إنجليزي)" : "Tagline (English)"}
                      </label>
                      <input id={`${formUid}-f14`} name="text_field_14"
                        type="text"
                        value={cmsDraft.taglineEn ?? ""}
                        disabled={readOnly || !canManageCms}
                        onChange={(e) =>
                          updateCmsDraft((p) => ({ ...p, taglineEn: e.target.value }))
                        }
                        placeholder={DEFAULT_TAGLINE_EN}
                        className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Legal Identity & Theme Color */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-200 dark:border-slate-700">
            <div>
              <label htmlFor={`${formUid}-f15`} className="block font-bold mb-1">
                {isAr ? "الاسم القانوني للمؤسسة (عربي)" : "Legal Name (AR)"}
              </label>
              <input id={`${formUid}-f15`} name="text_field_15"
                type="text"
                value={cmsDraft.legalNameAr ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, legalNameAr: e.target.value }))}
                placeholder={isAr ? "اسم المنشأة" : "Enterprise Name"}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f16`} className="block font-bold mb-1">
                {isAr ? "الاسم القانوني (English)" : "Legal Name (EN)"}
              </label>
              <input id={`${formUid}-f16`} name="text_field_16"
                type="text"
                value={cmsDraft.legalNameEn ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, legalNameEn: e.target.value }))}
                placeholder="Enterprise Legal Name"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f17`} className="block font-bold mb-1">
                {isAr ? "الرقم الضريبي" : "Tax Number"}
              </label>
              <input id={`${formUid}-f17`} name="text_field_17"
                type="text"
                value={cmsDraft.taxNumber ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, taxNumber: e.target.value }))}
                placeholder={isAr ? "مثال: 300xxxxxxxxx" : "e.g. 300xxxxxxxxx"}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f18`} className="block font-bold mb-1">
                {isAr ? "السجل التجاري" : "Commercial Reg"}
              </label>
              <input id={`${formUid}-f18`} name="text_field_18"
                type="text"
                value={cmsDraft.commercialReg ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, commercialReg: e.target.value }))}
                placeholder="CR-0000"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f19`} className="block font-bold mb-1">
                {isAr ? "البريد الإلكتروني الرسمي" : "Official Email"}
              </label>
              <input id={`${formUid}-f19`} name="email_field_19"
                type="email"
                value={cmsDraft.email ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, email: e.target.value }))}
                placeholder="finance@enterprise.com"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f20`} className="block font-bold mb-1">
                {isAr ? "العنوان الرسمي المسجل" : "Registered Address"}
              </label>
              <input id={`${formUid}-f20`} name="text_field_20"
                type="text"
                value={cmsDraft.address ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, address: e.target.value }))}
                placeholder={isAr ? "المدينة - الدولة" : "City - Country"}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f21`} className="block font-bold mb-1">
                {isAr ? "لون الهوية الرئيسي" : "Brand Accent Color"}
              </label>
              <div className="flex items-center gap-2">
                <input id={`${formUid}-f21`} name="color_field_21"
                  type="color"
                  value={cmsDraft.primaryColor || cmsDraft.brandColor || "#059669"}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) =>
                    updateCmsDraft((p) => ({
                      ...p,
                      brandColor: e.target.value,
                      primaryColor: e.target.value,
                    }))
                  }
                  className="w-10 h-9 rounded-lg border border-slate-300 bg-transparent p-0.5 cursor-pointer"
                />
                <input id={`${formUid}-f53`} name="brand_color_hex" aria-label={isAr ? "رمز اللون الأساسي للعلامة التجارية (Hex)" : "Brand Color Hex"}
                  type="text"
                  value={cmsDraft.primaryColor || cmsDraft.brandColor || "#059669"}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) =>
                    updateCmsDraft((p) => ({
                      ...p,
                      brandColor: e.target.value,
                      primaryColor: e.target.value,
                    }))
                  }
                  className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 font-mono"
                />
              </div>
            </div>
            <div className="flex flex-col justify-end gap-2 pb-1">
              <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                <input id={`${formUid}-f54`} name="checkbox_field_54"
                  type="checkbox"
                  checked={cmsDraft.showPublicMetrics ?? true}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, showPublicMetrics: e.target.checked }))}
                  className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                />
                <span>{isAr ? "عرض المؤشرات العامة للزوار" : "Show Public KPIs"}</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer font-bold">
                <input id={`${formUid}-f55`} name="checkbox_field_55"
                  type="checkbox"
                  checked={cmsDraft.showPublicVerify ?? true}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, showPublicVerify: e.target.checked }))}
                  className="rounded border-slate-300 text-emerald-600 w-4 h-4"
                />
                <span>{isAr ? "عرض بوابة التحقق والباركود" : "Show QR Verify Portal"}</span>
              </label>
            </div>
          </div>

          {/* Landing Page CMS Fields */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-700">
            <div className="space-y-3">
              <h4 className="font-extrabold text-emerald-700 dark:text-emerald-400">
                {isAr ? "المحتوى العربي للصفحة الرئيسية" : "Arabic Landing CMS"}
              </h4>
              <div>
                <label htmlFor={`${formUid}-f22`} className="block font-bold mb-1">{isAr ? "شارة الهيرو (عربي)" : "Hero Badge (AR)"}</label>
                <input id={`${formUid}-f22`} name="text_field_22"
                  type="text"
                  value={cmsDraft.heroBadgeAr ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, heroBadgeAr: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f23`} className="block font-bold mb-1">{isAr ? "العنوان الرئيسي (عربي)" : "Hero Title (AR)"}</label>
                <input id={`${formUid}-f23`} name="text_field_23"
                  type="text"
                  value={cmsDraft.heroTitleAr ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, heroTitleAr: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f24`} className="block font-bold mb-1">{isAr ? "الوصف المختصر (عربي)" : "Hero Subtitle (AR)"}</label>
                <textarea id={`${formUid}-f24`} name="textarea_field_24"
                  rows={2}
                  value={cmsDraft.heroSubtitleAr ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, heroSubtitleAr: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f25`} className="block font-bold mb-1">{isAr ? "عن المؤسسة والرسالة (عربي)" : "About / Mission (AR)"}</label>
                <textarea id={`${formUid}-f25`} name="textarea_field_25"
                  rows={2}
                  value={cmsDraft.aboutMissionAr ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, aboutMissionAr: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f26`} className="block font-bold mb-1">{isAr ? "نص زر الدخول الرئيسي (عربي)" : "Primary CTA Text (AR)"}</label>
                <input id={`${formUid}-f26`} name="text_field_26"
                  type="text"
                  value={cmsDraft.ctaPrimaryTextAr ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, ctaPrimaryTextAr: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
            </div>

            <div className="space-y-3">
              <h4 className="font-extrabold text-indigo-700 dark:text-indigo-400">
                {isAr ? "المحتوى الإنجليزي والتواصل" : "English & Contact CMS"}
              </h4>
              <div>
                <label htmlFor={`${formUid}-f27`} className="block font-bold mb-1">{isAr ? "شارة الهيرو (EN)" : "Hero Badge (EN)"}</label>
                <input id={`${formUid}-f27`} name="text_field_27"
                  type="text"
                  value={cmsDraft.heroBadgeEn ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, heroBadgeEn: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f28`} className="block font-bold mb-1">{isAr ? "العنوان الرئيسي (EN)" : "Hero Title (EN)"}</label>
                <input id={`${formUid}-f28`} name="text_field_28"
                  type="text"
                  value={cmsDraft.heroTitleEn ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, heroTitleEn: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f29`} className="block font-bold mb-1">{isAr ? "الوصف المختصر (EN)" : "Hero Subtitle (EN)"}</label>
                <textarea id={`${formUid}-f29`} name="textarea_field_29"
                  rows={2}
                  value={cmsDraft.heroSubtitleEn ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, heroSubtitleEn: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f30`} className="block font-bold mb-1">{isAr ? "عن المؤسسة والرسالة (EN)" : "About / Mission (EN)"}</label>
                <textarea id={`${formUid}-f30`} name="textarea_field_30"
                  rows={2}
                  value={cmsDraft.aboutMissionEn ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, aboutMissionEn: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
              <div>
                <label htmlFor={`${formUid}-f31`} className="block font-bold mb-1">{isAr ? "نص زر الدخول الرئيسي (EN)" : "Primary CTA Text (EN)"}</label>
                <input id={`${formUid}-f31`} name="text_field_31"
                  type="text"
                  value={cmsDraft.ctaPrimaryTextEn ?? ""}
                  disabled={readOnly || !canManageCms}
                  onChange={(e) => updateCmsDraft((p) => ({ ...p, ctaPrimaryTextEn: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                />
              </div>
            </div>
          </div>

          {/* Public Contact Channels */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-200 dark:border-slate-700">
            <div>
              <label htmlFor={`${formUid}-f32`} className="block font-bold mb-1">{isAr ? "هاتف التواصل العام" : "Contact Phone"}</label>
              <PhoneContactInput id={`${formUid}-f32`} name="phonecontactinput_field_32"
                isAr={isAr}
                value={cmsDraft.contactPhone ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(val) => updateCmsDraft((p) => ({ ...p, contactPhone: val }))}
                placeholder="+967 1 000 000"
                inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-right"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f33`} className="block font-bold mb-1">{isAr ? "رقم التواصل والإشعارات" : "Notification Number"}</label>
              <PhoneContactInput id={`${formUid}-f33`} name="phonecontactinput_field_33"
                isAr={isAr}
                format="whatsapp_digits"
                value={cmsDraft.contactWhatsApp ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(val) => updateCmsDraft((p) => ({ ...p, contactWhatsApp: val }))}
                placeholder="967770000000"
                inputClassName="flex-1 min-w-0 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 font-mono text-right"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-f34`} className="block font-bold mb-1">{isAr ? "العنوان العام (المقر)" : "Public Office Address"}</label>
              <input id={`${formUid}-f34`} name="text_field_34"
                type="text"
                value={cmsDraft.contactAddress ?? ""}
                disabled={readOnly || !canManageCms}
                onChange={(e) => updateCmsDraft((p) => ({ ...p, contactAddress: e.target.value }))}
                placeholder={isAr ? "المدينة - الدولة" : "City - Country"}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
              />
            </div>
          </div>

          {/* Storefront Branding & Live Preview Card */}
          {(() => {
            const slug = (enterpriseProfile?.tenantSlug || "").trim().toLowerCase();
            const hasDedicatedStore = Boolean(slug && slug !== "default");
            const storeUrl = hasDedicatedStore
              ? `https://market-${slug}.trading-ye.online`
              : "https://market.trading-ye.online";
            const storePrimary = cmsDraft.primaryColor || cmsDraft.brandColor || "#059669";
            const storeTagline = isAr
              ? cmsDraft.taglineAr || "متجر جملة وتجزئة معتمد • طلب سريع وواتساب"
              : cmsDraft.taglineEn || "Verified wholesale & retail storefront • Fast cart & WhatsApp";
            return (
              <div
                data-testid="storefront-branding-preview-card"
                className="rounded-2xl border border-emerald-500/35 p-4 space-y-3"
                style={{
                  background: `linear-gradient(135deg, ${storePrimary}18 0%, transparent 65%)`,
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-8 h-8 rounded-xl flex items-center justify-center text-white shadow-sm shrink-0"
                      style={{ backgroundColor: storePrimary }}
                    >
                      <Store className="w-4 h-4" />
                    </span>
                    <div>
                      <div className="font-black text-xs text-slate-900 dark:text-white">
                        {isAr
                          ? "هوية وألوان المتجر الإلكتروني (معاينة مباشرة)"
                          : "Storefront Branding & Live Preview"}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500" dir="ltr">
                        {storeUrl.replace(/^https?:\/\//, "")}
                      </div>
                    </div>
                  </div>
                  <a
                    href={storeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-xl text-white text-[11px] font-black inline-flex items-center gap-1.5 shadow-sm hover:opacity-95 transition"
                    style={{ backgroundColor: storePrimary }}
                  >
                    <span>{isAr ? "معاينة المتجر الحي" : "Open Live Storefront"}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor={`${formUid}-store-color`} className="block font-bold mb-1">
                      {isAr ? "لون المتجر الأساسي" : "Storefront Primary Color"}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id={`${formUid}-store-color`}
                        type="color"
                        value={/^#[0-9a-f]{6}$/i.test(storePrimary) ? storePrimary : "#059669"}
                        disabled={readOnly || !canManageCms}
                        onChange={(e) =>
                          updateCmsDraft((p) => ({
                            ...p,
                            brandColor: e.target.value,
                            primaryColor: e.target.value,
                          }))
                        }
                        className="w-10 h-9 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer bg-transparent"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        aria-label={isAr ? "كود لون المتجر" : "Storefront hex color"}
                        value={storePrimary}
                        disabled={readOnly || !canManageCms}
                        onChange={(e) =>
                          updateCmsDraft((p) => ({
                            ...p,
                            brandColor: e.target.value,
                            primaryColor: e.target.value,
                          }))
                        }
                        className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                  <div className="md:col-span-2">
                    <label htmlFor={`${formUid}-store-tagline`} className="block font-bold mb-1">
                      {isAr ? "شعار / رسالة البانر في المتجر" : "Storefront Banner Tagline"}
                    </label>
                    <input
                      id={`${formUid}-store-tagline`}
                      type="text"
                      value={isAr ? cmsDraft.taglineAr ?? "" : cmsDraft.taglineEn ?? ""}
                      disabled={readOnly || !canManageCms}
                      onChange={(e) =>
                        updateCmsDraft((p) =>
                          isAr
                            ? { ...p, taglineAr: e.target.value }
                            : { ...p, taglineEn: e.target.value }
                        )
                      }
                      placeholder={
                        isAr
                          ? "متجر جملة وتجزئة معتمد • طلب سريع وواتساب"
                          : "Verified wholesale & retail storefront • Fast cart & WhatsApp"
                      }
                      className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2"
                    />
                  </div>
                </div>

                {/* Live Mini Storefront Preview Strip */}
                <div className="rounded-xl bg-white/85 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-white text-[10px] font-black shrink-0"
                      style={{ backgroundColor: storePrimary }}
                    >
                      {(cmsDraft.legalNameAr || "م").slice(0, 2)}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[11px] font-black text-slate-900 dark:text-white truncate">
                        {isAr
                          ? `متجر ${cmsDraft.legalNameAr || "منشأتك"}`
                          : `${cmsDraft.legalNameEn || "Your Store"}`}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">{storeTagline}</div>
                    </div>
                  </div>
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-black text-white"
                    style={{ backgroundColor: storePrimary }}
                  >
                    {isAr ? "تاجر معتمد" : "Verified"}
                  </span>
                </div>
              </div>
            );
          })()}
        </form>
        </div>

  );
}
