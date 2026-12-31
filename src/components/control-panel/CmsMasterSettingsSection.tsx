"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import Link from "next/link";
import {
  AlertTriangle,
  ExternalLink,
  FileText,
  Globe,
  LayoutTemplate,
  Loader2,
  Mail,
  Megaphone,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Scale,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { isSafeMediaUrl } from "@/lib/security/safeUrl";
import { CommunicationsConsolePanel } from "./CommunicationsConsolePanel";
import {
  consoleBtnGhost,
  consoleBtnPrimary,
  consoleCard,
  consoleInput,
  consoleLabel,
} from "./consoleUi";
import type {
  BroadcastSeverity,
  BroadcastTargetScope,
  CmsLandingSectionDto,
  CmsLocale,
  CmsPolicyPageDto,
  PlatformMasterSettingsDto,
  PolicySectionBlock,
  SystemBroadcastDto,
} from "@/lib/cms/cmsTypes";

type CmsTab =
  | "master"
  | "broadcasts"
  | "compliance"
  | "communications"
  | "landing"
  | "policies";

export type CmsSectionMode = "master-settings" | "landing-cms" | "all";

const SECTION_KEYS = ["hero", "features", "metrics", "faq", "footer", "about"] as const;

const SECTION_KEY_LABELS: Record<(typeof SECTION_KEYS)[number], { ar: string; en: string }> = {
  hero: { ar: "الواجهة الترحيبية", en: "Hero" },
  features: { ar: "المزايا", en: "Features" },
  metrics: { ar: "المؤشرات", en: "Metrics" },
  faq: { ar: "الأسئلة الشائعة", en: "FAQ" },
  footer: { ar: "التذييل", en: "Footer" },
  about: { ar: "عن المنصة", en: "About" },
};

const SEVERITY_LABELS: Record<BroadcastSeverity, { ar: string; en: string; badgeClass: string }> = {
  info: {
    ar: "معلومة",
    en: "Info",
    badgeClass: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  },
  warning: {
    ar: "تحذير",
    en: "Warning",
    badgeClass: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  },
  maintenance: {
    ar: "صيانة",
    en: "Maintenance",
    badgeClass: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300",
  },
  critical: {
    ar: "حرج",
    en: "Critical",
    badgeClass: "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300",
  },
};

const THEME_OPTIONS = [
  { value: "emerald", ar: "زمردي (افتراضي)", en: "Emerald (Default)" },
  { value: "indigo", ar: "نيلي", en: "Indigo" },
  { value: "slate", ar: "رمادي داكن", en: "Slate" },
  { value: "light", ar: "فاتح", en: "Light" },
  { value: "dark", ar: "داكن", en: "Dark" },
];

export function CmsMasterSettingsSection({
  mode = "all",
  lang = "ar",
  onToastAction,
}: {
  mode?: CmsSectionMode;
  lang?: "ar" | "en";
  onToastAction?: (msg: string) => void;
}) {
  const isAr = lang === "ar";
  const { confirmAction, confirmDialog } = useConfirmAction(isAr ? "rtl" : "ltr");
  const defaultTab: CmsTab = mode === "landing-cms" ? "landing" : "master";
  const [tab, setTab] = useState<CmsTab>(defaultTab);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Dirty-state tracking per editor
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [landingDirty, setLandingDirty] = useState(false);
  const [policyDirty, setPolicyDirty] = useState(false);

  // Master settings state
  const [settings, setSettings] = useState<PlatformMasterSettingsDto | null>(null);
  const [uploadingKind, setUploadingKind] = useState<string | null>(null);

  // Landing editor state
  const [sections, setSections] = useState<CmsLandingSectionDto[]>([]);
  const [selectedSectionKey, setSelectedSectionKey] = useState<string>("hero");
  const [selectedLocale, setSelectedLocale] = useState<CmsLocale>("ar");
  const [secTitle, setSecTitle] = useState("");
  const [secSubtitle, setSecSubtitle] = useState("");
  const [secSortOrder, setSecSortOrder] = useState(1);
  const [secVisible, setSecVisible] = useState(true);
  const [secContentJson, setSecContentJson] = useState("{}");

  // Policies editor state
  const [policies, setPolicies] = useState<CmsPolicyPageDto[]>([]);
  const [activePolicySlug, setActivePolicySlug] = useState<string>("privacy");
  const [policyDraft, setPolicyDraft] = useState<CmsPolicyPageDto | null>(null);

  // Broadcasts state
  const [broadcasts, setBroadcasts] = useState<SystemBroadcastDto[]>([]);
  const [newBcast, setNewBcast] = useState({
    titleAr: "",
    titleEn: "",
    messageAr: "",
    messageEn: "",
    severity: "info" as BroadcastSeverity,
    targetScope: "all" as BroadcastTargetScope,
    isDismissible: true,
    expiresAt: "",
  });

  const notify = useCallback(
    (msg: string) => {
      if (onToastAction) onToastAction(msg);
    },
    [onToastAction]
  );

  const patchSettings = useCallback((patch: Partial<PlatformMasterSettingsDto>) => {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
    setSettingsDirty(true);
  }, []);

  const confirmDiscardIfDirty = useCallback(
    async (dirty: boolean) => {
      if (!dirty) return true;
      return confirmAction({
        title: isAr ? "تجاهل التغييرات غير المحفوظة" : "Discard unsaved changes",
        description: isAr
          ? "لديك تغييرات غير محفوظة. هل تريد المتابعة وتجاهلها؟"
          : "You have unsaved changes. Continue and discard them?",
        confirmLabel: isAr ? "تجاهل ومتابعة" : "Discard & Continue",
        cancelLabel: isAr ? "البقاء" : "Stay",
        tone: "warning",
      });
    },
    [confirmAction, isAr]
  );

  const applySectionDraft = useCallback(
    (key: string, locale: CmsLocale, list: CmsLandingSectionDto[]) => {
      const match = list.find((s) => s.sectionKey === key && s.locale === locale);
      setSecTitle(match?.title || "");
      setSecSubtitle(match?.subtitle || "");
      setSecSortOrder(match?.sortOrder ?? 1);
      setSecVisible(match?.isVisible ?? true);
      setSecContentJson(JSON.stringify(match?.content || {}, null, 2));
      setLandingDirty(false);
    },
    []
  );

  const fetchAllCmsData = useCallback(async () => {
    const [msRes, secRes, polRes, bRes] = await Promise.all([
      safeFetchJson<{ success?: boolean; settings?: PlatformMasterSettingsDto; error?: string }>(
        "/api/control-panel/master-settings",
        { cache: "no-store", credentials: "include" }
      ),
      safeFetchJson<{ success?: boolean; sections?: CmsLandingSectionDto[]; error?: string }>(
        "/api/control-panel/landing/sections",
        { cache: "no-store", credentials: "include" }
      ),
      safeFetchJson<{ success?: boolean; policies?: CmsPolicyPageDto[]; error?: string }>(
        "/api/control-panel/policies",
        { cache: "no-store", credentials: "include" }
      ),
      safeFetchJson<{ success?: boolean; broadcasts?: SystemBroadcastDto[]; error?: string }>(
        "/api/control-panel/broadcasts",
        { cache: "no-store", credentials: "include" }
      ),
    ]);
    return { msRes, secRes, polRes, bRes };
  }, []);

  const applyFetchedData = useCallback(
    (
      data: Awaited<ReturnType<typeof fetchAllCmsData>>,
      targetSectionKey: string,
      targetLocale: CmsLocale,
      targetPolicySlug: string
    ) => {
      const { msRes, secRes, polRes, bRes } = data;
      const failed: string[] = [];
      if (msRes.ok && msRes.data?.settings) {
        setSettings(msRes.data.settings);
        setSettingsDirty(false);
      } else {
        failed.push(isAr ? "الإعدادات الرئيسية" : "Master Settings");
      }
      if (secRes.ok && Array.isArray(secRes.data?.sections)) {
        setSections(secRes.data.sections);
        applySectionDraft(targetSectionKey, targetLocale, secRes.data.sections);
      } else {
        failed.push(isAr ? "أقسام الواجهة" : "Landing Sections");
      }
      if (polRes.ok && Array.isArray(polRes.data?.policies)) {
        setPolicies(polRes.data.policies);
        const match =
          polRes.data.policies.find((p) => p.slug === targetPolicySlug) ||
          polRes.data.policies[0] ||
          null;
        if (match) {
          setActivePolicySlug(match.slug);
          setPolicyDraft(match);
          setPolicyDirty(false);
        }
      } else {
        failed.push(isAr ? "السياسات" : "Policies");
      }
      if (bRes.ok && Array.isArray(bRes.data?.broadcasts)) {
        setBroadcasts(bRes.data.broadcasts);
      } else {
        failed.push(isAr ? "التنبيهات" : "Broadcasts");
      }
      setLoadError(
        failed.length > 0
          ? isAr
            ? `تعذر تحميل: ${failed.join("، ")}`
            : `Failed to load: ${failed.join(", ")}`
          : null
      );
    },
    [applySectionDraft, isAr]
  );

  const handleRefresh = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchAllCmsData();
      applyFetchedData(data, selectedSectionKey, selectedLocale, activePolicySlug);
    } finally {
      setLoading(false);
    }
  }, [fetchAllCmsData, applyFetchedData, selectedSectionKey, selectedLocale, activePolicySlug]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const data = await fetchAllCmsData();
        if (cancelled) return;
        applyFetchedData(data, "hero", "ar", "privacy");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchAllCmsData, applyFetchedData]);

  async function saveMasterSettings() {
    if (!settings) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        settings?: PlatformMasterSettingsDto;
        error?: string;
      }>("/api/control-panel/master-settings", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      if (res.ok && res.data?.settings) {
        setSettings(res.data.settings);
        setSettingsDirty(false);
        notify(isAr ? "تم حفظ الإعدادات الرئيسية بنجاح" : "Master settings saved");
      } else {
        notify(res.data?.error || (isAr ? "فشل حفظ الإعدادات" : "Failed to save settings"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleAssetUpload(
    kind: "logo-light" | "logo-dark" | "favicon" | "login-banner",
    file: File | undefined
  ) {
    if (!file) return;
    setUploadingKind(kind);
    try {
      const fd = new FormData();
      fd.append("kind", kind);
      fd.append("file", file);
      const r = await fetch("/api/control-panel/master-settings/upload", {
        method: "POST",
        credentials: "include",
        body: fd,
      });
      const json = (await r.json().catch(() => ({}))) as {
        success?: boolean;
        settings?: PlatformMasterSettingsDto;
        error?: string;
      };
      if (r.ok && json.settings) {
        setSettings(json.settings);
        setSettingsDirty(false);
        notify(isAr ? "تم رفع الأصل وحفظه بنجاح" : "Asset uploaded & verified");
      } else {
        notify(json.error || (isAr ? "فشل رفع الصورة" : "Upload failed"));
      }
    } finally {
      setUploadingKind(null);
    }
  }

  async function handleClearAsset(
    field: "logoLightUrl" | "logoDarkUrl" | "faviconUrl" | "loginBannerUrl"
  ) {
    if (!settings) return;
    const confirmed = await confirmAction({
      title: isAr ? "إزالة الصورة واستعادة الافتراضي" : "Remove custom asset",
      description: isAr
        ? "هل تريد إزالة هذه الصورة والعودة إلى الأصل الافتراضي؟"
        : "Remove this custom asset and restore the default?",
      confirmLabel: isAr ? "إزالة" : "Remove",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "warning",
    });
    if (!confirmed) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        settings?: PlatformMasterSettingsDto;
        error?: string;
      }>("/api/control-panel/master-settings", {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: null }),
      });
      if (res.ok && res.data?.settings) {
        setSettings(res.data.settings);
        notify(isAr ? "تمت استعادة الأصل الافتراضي" : "Default asset restored");
      } else {
        notify(res.data?.error || (isAr ? "تعذر التحديث" : "Failed to restore default"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function saveLandingSection() {
    let parsedContent: Record<string, unknown> = {};
    try {
      parsedContent = JSON.parse(secContentJson || "{}");
    } catch {
      notify(isAr ? "تنسيق JSON غير صالح في بيانات القسم" : "Invalid JSON in section content");
      return;
    }
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        section?: CmsLandingSectionDto;
        error?: string;
      }>("/api/control-panel/landing/sections", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sectionKey: selectedSectionKey,
          locale: selectedLocale,
          title: secTitle,
          subtitle: secSubtitle,
          sortOrder: secSortOrder,
          isVisible: secVisible,
          content: parsedContent,
        }),
      });
      if (res.ok && res.data?.section) {
        const saved = res.data.section;
        setSections((prev) => {
          const rest = prev.filter(
            (x) => !(x.sectionKey === saved.sectionKey && x.locale === saved.locale)
          );
          return [...rest, saved].sort((a, b) => a.sortOrder - b.sortOrder);
        });
        setLandingDirty(false);
        notify(isAr ? "تم حفظ قسم الواجهة الرئيسية" : "Landing section saved");
      } else {
        notify(res.data?.error || (isAr ? "فشل حفظ القسم" : "Failed to save section"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function resetLanding() {
    const confirmed = await confirmAction({
      title: isAr ? "استعادة أقسام الواجهة الرئيسية" : "Reset landing sections",
      description: isAr
        ? "هل أنت متأكد من استعادة جميع أقسام الواجهة الرئيسية للقيم الافتراضية؟ سيتم فقدان التعديلات الحالية."
        : "Reset all landing page CMS sections to defaults? Current customizations will be replaced.",
      confirmLabel: isAr ? "استعادة الافتراضي" : "Reset to Defaults",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "danger",
    });
    if (!confirmed) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        sections?: CmsLandingSectionDto[];
        error?: string;
      }>("/api/control-panel/landing/sections", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset" }),
      });
      if (res.ok && Array.isArray(res.data?.sections)) {
        setSections(res.data.sections);
        applySectionDraft(selectedSectionKey, selectedLocale, res.data.sections);
        notify(isAr ? "تمت استعادة أقسام الواجهة الافتراضية" : "Landing sections reset to defaults");
      } else {
        notify(res.data?.error || (isAr ? "تعذر الاستعادة" : "Reset failed"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function savePolicy() {
    if (!policyDraft) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        policy?: CmsPolicyPageDto;
        error?: string;
      }>("/api/control-panel/policies", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(policyDraft),
      });
      if (res.ok && res.data?.policy) {
        const saved = res.data.policy;
        setPolicies((prev) => {
          const exists = prev.some((p) => p.slug === saved.slug);
          return exists
            ? prev.map((p) => (p.slug === saved.slug ? saved : p))
            : [...prev, saved].sort((a, b) => a.slug.localeCompare(b.slug));
        });
        setActivePolicySlug(saved.slug);
        setPolicyDraft(saved);
        setPolicyDirty(false);
        notify(isAr ? "تم حفظ وثيقة السياسة بنجاح" : "Policy page saved");
      } else {
        notify(res.data?.error || (isAr ? "فشل حفظ السياسة" : "Failed to save policy"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function deletePolicy(slug: string) {
    const confirmed = await confirmAction({
      title: isAr ? "حذف السياسة" : "Delete policy",
      description: isAr
        ? `هل أنت متأكد من حذف السياسة «${slug}»؟ لا يمكن التراجع عن هذا الإجراء.`
        : `Delete policy '${slug}'? This action cannot be undone.`,
      confirmLabel: isAr ? "حذف نهائي" : "Delete",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "danger",
    });
    if (!confirmed) return;
    setSaving(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>(
        `/api/control-panel/policies?slug=${encodeURIComponent(slug)}`,
        { method: "DELETE", credentials: "include" }
      );
      if (res.ok) {
        const next = policies.filter((p) => p.slug !== slug);
        setPolicies(next);
        setPolicyDraft(next[0] || null);
        setActivePolicySlug(next[0]?.slug || "");
        setPolicyDirty(false);
        notify(isAr ? "تم حذف السياسة" : "Policy deleted");
      } else {
        notify(res.data?.error || (isAr ? "فشل حذف السياسة" : "Failed to delete policy"));
      }
    } finally {
      setSaving(false);
    }
  }

  function updatePolicyBlock(idx: number, patch: Partial<PolicySectionBlock>) {
    if (!policyDraft) return;
    const nextSections = policyDraft.sections.map((s, i) =>
      i === idx ? { ...s, ...patch } : s
    );
    setPolicyDraft({ ...policyDraft, sections: nextSections });
    setPolicyDirty(true);
  }

  async function handleCreateBroadcast() {
    setSaving(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        broadcast?: SystemBroadcastDto;
        error?: string;
      }>("/api/control-panel/broadcasts", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...newBcast,
          expiresAt: newBcast.expiresAt ? new Date(newBcast.expiresAt).toISOString() : null,
        }),
      });
      if (res.ok && res.data?.broadcast) {
        setBroadcasts((prev) => [res.data!.broadcast!, ...prev]);
        setNewBcast({
          titleAr: "",
          titleEn: "",
          messageAr: "",
          messageEn: "",
          severity: "info",
          targetScope: "all",
          isDismissible: true,
          expiresAt: "",
        });
        notify(isAr ? "تم نشر التنبيه بنجاح" : "Broadcast published");
      } else {
        notify(res.data?.error || (isAr ? "فشل نشر التنبيه" : "Failed to create broadcast"));
      }
    } finally {
      setSaving(false);
    }
  }

  async function toggleBroadcast(item: SystemBroadcastDto) {
    const res = await safeFetchJson<{ success?: boolean; broadcast?: SystemBroadcastDto }>(
      "/api/control-panel/broadcasts",
      {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, isActive: !item.isActive }),
      }
    );
    if (res.ok && res.data?.broadcast) {
      setBroadcasts((prev) =>
        prev.map((b) => (b.id === item.id ? res.data!.broadcast! : b))
      );
    }
  }

  async function removeBroadcast(id: string) {
    const confirmed = await confirmAction({
      title: isAr ? "حذف التنبيه نهائياً" : "Delete broadcast",
      description: isAr
        ? "هل تريد حذف هذا التنبيه نهائياً؟"
        : "Permanently delete this broadcast?",
      confirmLabel: isAr ? "حذف نهائي" : "Delete",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "danger",
    });
    if (!confirmed) return;
    const res = await safeFetchJson<{ success?: boolean }>(
      `/api/control-panel/broadcasts?id=${encodeURIComponent(id)}`,
      { method: "DELETE", credentials: "include" }
    );
    if (res.ok) {
      setBroadcasts((prev) => prev.filter((b) => b.id !== id));
      notify(isAr ? "تم حذف التنبيه" : "Broadcast deleted");
    }
  }

  if (loading && !settings && !loadError) {
    return (
      <div className={`${consoleCard} flex items-center justify-center py-12 gap-2 text-xs font-bold`}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? "جاري تحميل إدارة المحتوى والإعدادات..." : "Loading CMS & Master Settings..."}</span>
      </div>
    );
  }

  const allTabs: Array<{ id: CmsTab; group: CmsSectionMode; labelAr: string; labelEn: string; icon: React.ReactNode }> = [
    { id: "master", group: "master-settings", labelAr: "1. الهوية والعلامة التجارية", labelEn: "1. Identity & Branding", icon: <ShieldCheck className="w-4 h-4" /> },
    { id: "broadcasts", group: "master-settings", labelAr: "2. التنبيهات العامة", labelEn: "2. System Broadcasts", icon: <Megaphone className="w-4 h-4" /> },
    { id: "compliance", group: "master-settings", labelAr: "3. التعددية والامتثال", labelEn: "3. Multi-Tenant & Compliance", icon: <Scale className="w-4 h-4" /> },
    { id: "communications", group: "master-settings", labelAr: "4. قوالب البريد و SMTP", labelEn: "4. Email Templates & SMTP", icon: <Mail className="w-4 h-4" /> },
    { id: "landing", group: "landing-cms", labelAr: "1. محرر الواجهة الرئيسية", labelEn: "1. Landing Editor", icon: <LayoutTemplate className="w-4 h-4" /> },
    { id: "policies", group: "landing-cms", labelAr: "2. السياسات والقانونية", labelEn: "2. Policies & Legal", icon: <FileText className="w-4 h-4" /> },
  ];

  const tabs = mode === "all" ? allTabs : allTabs.filter((t) => t.group === mode);
  const currentTabDirty =
    (tab === "master" || tab === "compliance") ? settingsDirty : tab === "landing" ? landingDirty : tab === "policies" ? policyDirty : false;

  const isExistingPolicy = Boolean(
    policyDraft &&
      (policyDraft.slug === "privacy" ||
        policyDraft.slug === "terms" ||
        (policyDraft.id && policies.some((p) => p.id === policyDraft.id)))
  );

  return (
    <section className="space-y-4" data-testid={`cms-section-${mode}`}>
      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 px-4 py-3 text-xs font-bold text-rose-800 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2"
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </span>
          <button type="button" className={consoleBtnGhost} onClick={() => void handleRefresh()}>
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{isAr ? "إعادة المحاولة" : "Retry"}</span>
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                if (t.id === tab) return;
                void (async () => {
                  if (
                    (tab === "master" || tab === "compliance") &&
                    t.id !== "master" &&
                    t.id !== "compliance" &&
                    !(await confirmDiscardIfDirty(settingsDirty))
                  ) {
                    return;
                  }
                  if (tab === "landing" && !(await confirmDiscardIfDirty(landingDirty))) return;
                  if (tab === "policies" && !(await confirmDiscardIfDirty(policyDirty))) return;
                  setTab(t.id);
                })();
              }}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-black min-h-10 transition border ${
                tab === t.id
                  ? "bg-emerald-700 text-white border-emerald-700"
                  : "border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              }`}
            >
              {t.icon}
              <span>{isAr ? t.labelAr : t.labelEn}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {currentTabDirty && (
            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[11px] font-black">
              {isAr ? "تغييرات غير محفوظة" : "Unsaved changes"}
            </span>
          )}
          <button type="button" className={consoleBtnGhost} onClick={() => void handleRefresh()}>
            <RefreshCw className="w-4 h-4" />
            <span>{isAr ? "تحديث" : "Refresh"}</span>
          </button>
        </div>
      </div>

      {/* TAB 1: IDENTITY & BRANDING */}
      {tab === "master" && settings && (
        <div className={`${consoleCard} space-y-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-sm font-black">
                {isAr ? "الإعدادات الرئيسية والهوية البصرية" : "Platform Master Settings & Branding"}
              </h2>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? "صور نقطية فقط (PNG, JPEG, WebP, ICO) — يُمنع رفع ملفات SVG لدواعي الأمان."
                  : "Raster images only (PNG, JPEG, WebP, ICO). SVG uploads are blocked for security."}
              </p>
            </div>
            <button
              type="button"
              className={consoleBtnPrimary}
              disabled={saving}
              onClick={() => void saveMasterSettings()}
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{isAr ? "حفظ الإعدادات" : "Save Settings"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className={consoleLabel}>{isAr ? "اسم المنصة (عربي)" : "Platform Name (AR)"}</label>
              <input
                className={consoleInput}
                value={settings.platformNameAr}
                onChange={(e) => patchSettings({ platformNameAr: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "اسم المنصة (إنجليزي)" : "Platform Name (EN)"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.platformNameEn}
                onChange={(e) => patchSettings({ platformNameEn: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "الشعار النصي (عربي)" : "Tagline (AR)"}</label>
              <input
                className={consoleInput}
                value={settings.taglineAr}
                onChange={(e) => patchSettings({ taglineAr: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "الشعار النصي (إنجليزي)" : "Tagline (EN)"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.taglineEn}
                onChange={(e) => patchSettings({ taglineEn: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "البريد الرسمي للدعم" : "Support Email"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.supportEmail}
                onChange={(e) => patchSettings({ supportEmail: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "هاتف الدعم" : "Support Phone"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.supportPhone}
                onChange={(e) => patchSettings({ supportPhone: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "رقم واتساب الدعم" : "Support WhatsApp"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                placeholder="+967..."
                value={settings.supportWhatsApp}
                onChange={(e) => patchSettings({ supportWhatsApp: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "السمة الافتراضية" : "Default Theme"}</label>
              <select
                className={consoleInput}
                value={settings.defaultTheme || "emerald"}
                onChange={(e) => patchSettings({ defaultTheme: e.target.value })}
              >
                {THEME_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {isAr ? opt.ar : opt.en}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "الموقع في التذييل (عربي)" : "Footer Location (AR)"}</label>
              <input
                className={consoleInput}
                value={settings.footerLocationAr}
                onChange={(e) => patchSettings({ footerLocationAr: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "الموقع في التذييل (إنجليزي)" : "Footer Location (EN)"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.footerLocationEn}
                onChange={(e) => patchSettings({ footerLocationEn: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "حقوق النشر (عربي)" : "Footer Copyright (AR)"}</label>
              <input
                className={consoleInput}
                value={settings.footerCopyrightAr}
                onChange={(e) => patchSettings({ footerCopyrightAr: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "حقوق النشر (إنجليزي)" : "Footer Copyright (EN)"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.footerCopyrightEn}
                onChange={(e) => patchSettings({ footerCopyrightEn: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(
              [
                ["primaryColor", isAr ? "اللون الرئيسي" : "Primary Color"],
                ["secondaryColor", isAr ? "اللون الثانوي" : "Secondary Color"],
                ["accentColor", isAr ? "اللون المميز" : "Accent Color"],
              ] as const
            ).map(([field, label]) => (
              <div key={field}>
                <label className={consoleLabel}>{label}</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    className="w-10 h-10 rounded-lg border border-slate-300 cursor-pointer"
                    value={settings[field] || "#059669"}
                    onChange={(e) => patchSettings({ [field]: e.target.value })}
                  />
                  <input
                    className={consoleInput}
                    dir="ltr"
                    value={settings[field]}
                    onChange={(e) => patchSettings({ [field]: e.target.value })}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            {(
              [
                { kind: "logo-light" as const, field: "logoLightUrl" as const, label: isAr ? "الشعار الفاتح" : "Light Logo", accept: "image/png,image/jpeg,image/webp", val: settings.logoLightUrl },
                { kind: "logo-dark" as const, field: "logoDarkUrl" as const, label: isAr ? "الشعار الداكن" : "Dark Logo", accept: "image/png,image/jpeg,image/webp", val: settings.logoDarkUrl },
                { kind: "favicon" as const, field: "faviconUrl" as const, label: isAr ? "أيقونة المتصفح (Favicon)" : "Favicon", accept: "image/png,image/x-icon,.ico,image/webp", val: settings.faviconUrl },
                { kind: "login-banner" as const, field: "loginBannerUrl" as const, label: isAr ? "بانر الدخول" : "Login Banner", accept: "image/png,image/jpeg,image/webp", val: settings.loginBannerUrl },
              ]
            ).map((slot) => {
              const safePreview = slot.val && isSafeMediaUrl(slot.val) ? slot.val : null;
              return (
                <div key={slot.kind} className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2">
                  <div className="text-[11px] font-black">{slot.label}</div>
                  {safePreview ? (
                    <div
                      className={`h-16 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden p-1 ${
                        slot.kind === "logo-dark" ? "bg-slate-900" : "bg-slate-50 dark:bg-slate-800"
                      }`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={safePreview}
                        alt={slot.label}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                  ) : (
                    <div className="h-16 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-[10px] text-slate-400">
                      {isAr ? "الأصل الافتراضي" : "Default asset"}
                    </div>
                  )}
                  <div className="text-[10px] font-mono truncate text-slate-500" dir="ltr">
                    {slot.val || (isAr ? "افتراضي" : "Default")}
                  </div>
                  <div className="flex gap-1.5">
                    <label className={`${consoleBtnGhost} flex-1 cursor-pointer`}>
                      {uploadingKind === slot.kind ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>{isAr ? "رفع صورة" : "Upload"}</span>
                      <input
                        type="file"
                        className="hidden"
                        accept={slot.accept}
                        onChange={(e) => {
                          void handleAssetUpload(slot.kind, e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </label>
                    {slot.val && (
                      <button
                        type="button"
                        disabled={saving}
                        className={`${consoleBtnGhost} px-2.5 text-rose-600`}
                        title={isAr ? "استعادة الافتراضي" : "Restore default"}
                        aria-label={isAr ? "استعادة الافتراضي" : "Restore default"}
                        onClick={() => void handleClearAsset(slot.field)}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 2: SYSTEM BROADCASTS */}
      {tab === "broadcasts" && (
        <div className="space-y-4">
          <div className={`${consoleCard} space-y-3`}>
            <h2 className="text-sm font-black">
              {isAr ? "نشر تنبيه نظام عام جديد" : "Publish New System Broadcast"}
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                className={consoleInput}
                placeholder={isAr ? "عنوان التنبيه (عربي)" : "Title (AR)"}
                value={newBcast.titleAr}
                onChange={(e) => setNewBcast({ ...newBcast, titleAr: e.target.value })}
              />
              <input
                className={consoleInput}
                dir="ltr"
                placeholder="Title (EN)"
                value={newBcast.titleEn}
                onChange={(e) => setNewBcast({ ...newBcast, titleEn: e.target.value })}
              />
              <textarea
                className={`${consoleInput} min-h-16`}
                placeholder={isAr ? "نص التنبيه (عربي)" : "Message (AR)"}
                value={newBcast.messageAr}
                onChange={(e) => setNewBcast({ ...newBcast, messageAr: e.target.value })}
              />
              <textarea
                className={`${consoleInput} min-h-16`}
                dir="ltr"
                placeholder="Message (EN)"
                value={newBcast.messageEn}
                onChange={(e) => setNewBcast({ ...newBcast, messageEn: e.target.value })}
              />
              <div>
                <label className={consoleLabel}>{isAr ? "مستوى الأهمية" : "Severity"}</label>
                <select
                  className={consoleInput}
                  value={newBcast.severity}
                  onChange={(e) =>
                    setNewBcast({ ...newBcast, severity: e.target.value as BroadcastSeverity })
                  }
                >
                  {(["info", "warning", "maintenance", "critical"] as BroadcastSeverity[]).map((sev) => (
                    <option key={sev} value={sev}>
                      {isAr ? SEVERITY_LABELS[sev].ar : SEVERITY_LABELS[sev].en}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "نطاق الظهور" : "Target Scope"}</label>
                <select
                  className={consoleInput}
                  value={newBcast.targetScope}
                  onChange={(e) =>
                    setNewBcast({ ...newBcast, targetScope: e.target.value as BroadcastTargetScope })
                  }
                >
                  <option value="all">{isAr ? "الجميع" : "All"}</option>
                  <option value="public">{isAr ? "الواجهة العامة" : "Public Landing"}</option>
                  <option value="tenants">{isAr ? "المنشآت" : "Tenants"}</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className={consoleLabel}>
                  {isAr ? "تاريخ ووقت الانتهاء (اختياري)" : "Expiration Date & Time (Optional)"}
                </label>
                <input
                  type="datetime-local"
                  className={`${consoleInput} max-w-xs`}
                  dir="ltr"
                  value={newBcast.expiresAt}
                  onChange={(e) => setNewBcast({ ...newBcast, expiresAt: e.target.value })}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs font-bold">
                <input
                  type="checkbox"
                  checked={newBcast.isDismissible}
                  onChange={(e) => setNewBcast({ ...newBcast, isDismissible: e.target.checked })}
                />
                <span>{isAr ? "قابل للإغلاق من المستخدم" : "Dismissible by user"}</span>
              </label>
              <button
                type="button"
                className={consoleBtnPrimary}
                disabled={saving}
                onClick={() => void handleCreateBroadcast()}
              >
                <Plus className="w-4 h-4" />
                <span>{isAr ? "نشر التنبيه" : "Publish Broadcast"}</span>
              </button>
            </div>
          </div>

          <div className={`${consoleCard} space-y-2`}>
            <h3 className="text-xs font-black">
              {isAr ? "التنبيهات المسجلة" : "Active & Past Broadcasts"} ({broadcasts.length})
            </h3>
            {broadcasts.length === 0 ? (
              <p className="text-xs text-slate-500">
                {isAr ? "لا توجد تنبيهات حالياً." : "No broadcasts yet."}
              </p>
            ) : (
              <div className="space-y-2">
                {broadcasts.map((b) => {
                  const sevMeta = SEVERITY_LABELS[b.severity] || SEVERITY_LABELS.info;
                  return (
                    <div
                      key={b.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-black flex flex-wrap items-center gap-2">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-black ${sevMeta.badgeClass}`}>
                            {isAr ? sevMeta.ar : sevMeta.en}
                          </span>
                          <span>{isAr ? b.titleAr : b.titleEn}</span>
                          {b.expiresAt && (
                            <span className="text-[10px] font-mono text-slate-400" dir="ltr">
                              {isAr ? "ينتهي:" : "Expires:"} {b.expiresAt.slice(0, 16).replace("T", " ")}
                            </span>
                          )}
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 mt-0.5">
                          {isAr ? b.messageAr : b.messageEn}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          className={consoleBtnGhost}
                          onClick={() => void toggleBroadcast(b)}
                        >
                          {b.isActive ? (isAr ? "تعطيل" : "Disable") : isAr ? "تفعيل" : "Enable"}
                        </button>
                        <button
                          type="button"
                          className="p-2 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg"
                          aria-label={isAr ? "حذف التنبيه" : "Delete broadcast"}
                          onClick={() => void removeBroadcast(b.id)}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: MULTI-TENANT & COMPLIANCE */}
      {tab === "compliance" && settings && (
        <div className={`${consoleCard} space-y-5`} data-testid="compliance-settings-panel">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-sm font-black">
                {isAr ? "سياسات التعددية والامتثال وسيادة البيانات" : "Multi-Tenant & Regulatory Compliance"}
              </h2>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? "ضوابط عزل المنشآت، النطاقات المخصصة، الاحتفاظ بسجلات التدقيق، الروابط القانونية، وشارة سيادة البيانات."
                  : "Tenant isolation controls, custom domain enforcement, audit retention policy, legal links, and sovereignty disclosure."}
              </p>
            </div>
            <button
              type="button"
              className={consoleBtnPrimary}
              disabled={saving}
              onClick={() => void saveMasterSettings()}
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>{isAr ? "حفظ سياسات الامتثال" : "Save Compliance Settings"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className={consoleLabel}>{isAr ? "منطقة استضافة البيانات" : "Data Residency Region"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.dataResidencyRegion}
                onChange={(e) => patchSettings({ dataResidencyRegion: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>
                {isAr ? "مدة الاحتفاظ بسجل التدقيق (يوم — تصريح سياسة)" : "Audit Retention Days (Policy Declaration)"}
              </label>
              <input
                type="number"
                min={30}
                max={3650}
                className={consoleInput}
                dir="ltr"
                value={settings.auditRetentionDays}
                onChange={(e) =>
                  patchSettings({ auditRetentionDays: Number(e.target.value) })
                }
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "رابط شروط الاستخدام" : "Terms of Service URL"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.legalTermsUrl}
                onChange={(e) => patchSettings({ legalTermsUrl: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "رابط سياسة الخصوصية" : "Privacy Policy URL"}</label>
              <input
                className={consoleInput}
                dir="ltr"
                value={settings.privacyPolicyUrl}
                onChange={(e) => patchSettings({ privacyPolicyUrl: e.target.value })}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4 pt-1 text-xs font-bold">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.enforceTenantIsolation}
                onChange={(e) =>
                  patchSettings({ enforceTenantIsolation: e.target.checked })
                }
              />
              <span>
                {isAr
                  ? "فرض العزل الصارم بين المنشآت (تصريح سياسة)"
                  : "Enforce strict tenant isolation (policy declaration)"}
              </span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.allowTenantCustomDomains}
                onChange={(e) =>
                  patchSettings({ allowTenantCustomDomains: e.target.checked })
                }
              />
              <span>
                {isAr
                  ? "السماح بالنطاقات المخصصة للمنشآت (مُفعَّل برمجياً)"
                  : "Allow tenant custom domains (enforced live)"}
              </span>
            </label>
          </div>

          <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
            <label className="inline-flex items-center gap-2 text-xs font-black cursor-pointer">
              <input
                type="checkbox"
                checked={settings.enableSovereigntyBadge}
                onChange={(e) =>
                  patchSettings({ enableSovereigntyBadge: e.target.checked })
                }
              />
              <span>{isAr ? "إظهار شارة سيادة البيانات وأمن البنية التحتية" : "Show Data Sovereignty Badge"}</span>
            </label>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className={consoleLabel}>{isAr ? "عنوان الشارة (عربي)" : "Badge Title (AR)"}</label>
                <input
                  className={consoleInput}
                  value={settings.sovereigntyBadgeTitleAr}
                  onChange={(e) => patchSettings({ sovereigntyBadgeTitleAr: e.target.value })}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "عنوان الشارة (إنجليزي)" : "Badge Title (EN)"}</label>
                <input
                  className={consoleInput}
                  dir="ltr"
                  value={settings.sovereigntyBadgeTitleEn}
                  onChange={(e) => patchSettings({ sovereigntyBadgeTitleEn: e.target.value })}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "نص الشارة (عربي)" : "Badge Text (AR)"}</label>
                <textarea
                  className={`${consoleInput} min-h-20`}
                  value={settings.sovereigntyBadgeTextAr}
                  onChange={(e) => patchSettings({ sovereigntyBadgeTextAr: e.target.value })}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "نص الشارة (إنجليزي)" : "Badge Text (EN)"}</label>
                <textarea
                  className={`${consoleInput} min-h-20`}
                  dir="ltr"
                  value={settings.sovereigntyBadgeTextEn}
                  onChange={(e) => patchSettings({ sovereigntyBadgeTextEn: e.target.value })}
                />
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
              {isAr ? "معاينة بطاقة سيادة البيانات" : "Sovereignty Policy Card Preview"}
            </h3>
            <div className="rounded-2xl border border-emerald-300/70 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="space-y-1 text-xs">
                <div className="font-black text-emerald-900 dark:text-emerald-200">
                  {isAr ? settings.sovereigntyBadgeTitleAr : settings.sovereigntyBadgeTitleEn}
                </div>
                <p className="text-emerald-800/90 dark:text-emerald-300/90 leading-relaxed">
                  {isAr ? settings.sovereigntyBadgeTextAr : settings.sovereigntyBadgeTextEn}
                </p>
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  {isAr
                    ? `منطقة البيانات: ${settings.dataResidencyRegion} • الاحتفاظ بسجل التدقيق: ${settings.auditRetentionDays} يوم`
                    : `Region: ${settings.dataResidencyRegion} • Audit retention: ${settings.auditRetentionDays}d`}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: EMAIL TEMPLATES & SMTP / COMMUNICATIONS */}
      {tab === "communications" && (
        <CommunicationsConsolePanel lang={lang} onToastAction={onToastAction} />
      )}

      {/* LANDING EDITOR */}
      {tab === "landing" && (
        <div className={`${consoleCard} space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-sm font-black">
              {isAr ? "محرر أقسام الواجهة الرئيسية" : "Landing Page CMS Editor"}
            </h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={consoleBtnGhost} disabled={saving} onClick={() => void resetLanding()}>
                <RotateCcw className="w-4 h-4" />
                <span>{isAr ? "استعادة الافتراضي" : "Reset Defaults"}</span>
              </button>
              <button type="button" className={consoleBtnPrimary} disabled={saving} onClick={() => void saveLandingSection()}>
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>{isAr ? "حفظ القسم" : "Save Section"}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {SECTION_KEYS.map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => {
                  if (k === selectedSectionKey) return;
                  void (async () => {
                    if (!(await confirmDiscardIfDirty(landingDirty))) return;
                    setSelectedSectionKey(k);
                    applySectionDraft(k, selectedLocale, sections);
                  })();
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
                  selectedSectionKey === k
                    ? "bg-slate-900 text-white border-slate-900 dark:bg-emerald-600 dark:border-emerald-600"
                    : "border-slate-300 dark:border-slate-700"
                }`}
              >
                {isAr ? SECTION_KEY_LABELS[k].ar : SECTION_KEY_LABELS[k].en}
              </button>
            ))}
            <div className="ms-auto inline-flex rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden">
              {(["ar", "en"] as CmsLocale[]).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => {
                    if (loc === selectedLocale) return;
                    void (async () => {
                      if (!(await confirmDiscardIfDirty(landingDirty))) return;
                      setSelectedLocale(loc);
                      applySectionDraft(selectedSectionKey, loc, sections);
                    })();
                  }}
                  className={`px-3 py-1.5 text-xs font-black flex items-center gap-1 ${
                    selectedLocale === loc ? "bg-emerald-700 text-white" : ""
                  }`}
                >
                  <Globe className="w-3.5 h-3.5" />
                  {loc.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <label className={consoleLabel}>{isAr ? "العنوان" : "Title"}</label>
              <input
                className={consoleInput}
                dir={selectedLocale === "ar" ? "rtl" : "ltr"}
                value={secTitle}
                onChange={(e) => {
                  setSecTitle(e.target.value);
                  setLandingDirty(true);
                }}
              />
            </div>
            <div className="flex items-end gap-3">
              <div className="w-24">
                <label className={consoleLabel}>{isAr ? "الترتيب" : "Order"}</label>
                <input
                  type="number"
                  className={consoleInput}
                  value={secSortOrder}
                  onChange={(e) => {
                    setSecSortOrder(Number(e.target.value) || 0);
                    setLandingDirty(true);
                  }}
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-bold pb-2">
                <input
                  type="checkbox"
                  checked={secVisible}
                  onChange={(e) => {
                    setSecVisible(e.target.checked);
                    setLandingDirty(true);
                  }}
                />
                <span>{isAr ? "مرئي" : "Visible"}</span>
              </label>
            </div>
          </div>

          <div>
            <label className={consoleLabel}>{isAr ? "النص الفرعي" : "Subtitle"}</label>
            <textarea
              className={`${consoleInput} min-h-20`}
              dir={selectedLocale === "ar" ? "rtl" : "ltr"}
              value={secSubtitle}
              onChange={(e) => {
                setSecSubtitle(e.target.value);
                setLandingDirty(true);
              }}
            />
          </div>

          <div>
            <label className={consoleLabel}>
              {isAr ? "بيانات القسم المنظمة (JSON بدون HTML)" : "Structured Content JSON (no raw HTML)"}
            </label>
            <textarea
              className={`${consoleInput} min-h-48 font-mono`}
              dir="ltr"
              value={secContentJson}
              onChange={(e) => {
                setSecContentJson(e.target.value);
                setLandingDirty(true);
              }}
            />
          </div>
        </div>
      )}

      {/* POLICIES & LEGAL */}
      {tab === "policies" && (
        <div className={`${consoleCard} space-y-4`}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <h2 className="text-sm font-black">
              {isAr ? "السياسات والصفحات القانونية (نص منظم آمن)" : "Legal & Policy Pages (Structured Safe Text)"}
            </h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={consoleBtnGhost}
                onClick={() => {
                  void (async () => {
                    if (!(await confirmDiscardIfDirty(policyDirty))) return;
                    const newSlug = `policy-${Date.now().toString().slice(-4)}`;
                  const draft: CmsPolicyPageDto = {
                    id: "",
                    tenantSlug: "__platform__",
                    slug: newSlug,
                    titleAr: "سياسة جديدة",
                    titleEn: "New Policy",
                    summaryAr: "",
                    summaryEn: "",
                    sections: [
                      {
                        headingAr: "البند الأول",
                        headingEn: "Section 1",
                        paragraphsAr: [""],
                        paragraphsEn: [""],
                        bulletsAr: [],
                        bulletsEn: [],
                      },
                    ],
                    version: "1.0",
                    effectiveDate: new Date().toISOString().slice(0, 10),
                    isPublished: true,
                    updatedBy: null,
                    updatedAt: new Date().toISOString(),
                  };
                  setActivePolicySlug(newSlug);
                  setPolicyDraft(draft);
                  setPolicyDirty(true);
                  })();
                }}
              >
                <Plus className="w-4 h-4" />
                <span>{isAr ? "سياسة جديدة" : "New Policy"}</span>
              </button>
              {policyDraft && (
                <button type="button" className={consoleBtnPrimary} disabled={saving} onClick={() => void savePolicy()}>
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{isAr ? "حفظ السياسة" : "Save Policy"}</span>
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {policies.map((p) => {
              const pubHref =
                p.slug === "privacy" || p.slug === "terms"
                  ? `/${p.slug}?lang=${lang}`
                  : `/policies/${encodeURIComponent(p.slug)}?lang=${lang}`;
              return (
                <div key={p.slug} className="inline-flex items-center rounded-xl border border-slate-300 dark:border-slate-700 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => {
                      if (policyDraft?.slug === p.slug) return;
                      void (async () => {
                        if (!(await confirmDiscardIfDirty(policyDirty))) return;
                        setActivePolicySlug(p.slug);
                        setPolicyDraft(p);
                        setPolicyDirty(false);
                      })();
                    }}
                    className={`px-3 py-1.5 text-xs font-bold ${
                      policyDraft?.slug === p.slug ? "bg-emerald-700 text-white" : ""
                    }`}
                  >
                    {p.slug} (v{p.version})
                  </button>
                  <Link
                    href={pubHref}
                    target="_blank"
                    className="px-2 py-1.5 text-slate-500 hover:text-emerald-600"
                    title={isAr ? "عرض الصفحة العامة" : "View public page"}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                </div>
              );
            })}
          </div>

          {policyDraft && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className={consoleLabel}>
                    {isAr ? "المعرّف (Slug)" : "Slug"}
                  </label>
                  <input
                    className={`${consoleInput} ${isExistingPolicy ? "opacity-70 bg-slate-100 dark:bg-slate-800 cursor-not-allowed" : ""}`}
                    dir="ltr"
                    readOnly={isExistingPolicy}
                    disabled={isExistingPolicy}
                    value={policyDraft.slug}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, slug: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
                <div>
                  <label className={consoleLabel}>{isAr ? "الإصدار" : "Version"}</label>
                  <input
                    className={consoleInput}
                    dir="ltr"
                    value={policyDraft.version}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, version: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
                <div>
                  <label className={consoleLabel}>{isAr ? "تاريخ السريان" : "Effective Date"}</label>
                  <input
                    type="date"
                    className={consoleInput}
                    value={policyDraft.effectiveDate}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, effectiveDate: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
                <div className="flex items-end justify-between gap-2 pb-2">
                  <label className="inline-flex items-center gap-2 text-xs font-bold">
                    <input
                      type="checkbox"
                      checked={policyDraft.isPublished}
                      onChange={(e) => {
                        setPolicyDraft({ ...policyDraft, isPublished: e.target.checked });
                        setPolicyDirty(true);
                      }}
                    />
                    <span>{isAr ? "منشورة" : "Published"}</span>
                  </label>
                  {policyDraft.slug !== "privacy" && policyDraft.slug !== "terms" && (
                    <button
                      type="button"
                      className="text-rose-600 hover:underline text-xs font-bold inline-flex items-center gap-1"
                      onClick={() => void deletePolicy(policyDraft.slug)}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{isAr ? "حذف" : "Delete"}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className={consoleLabel}>{isAr ? "العنوان (عربي)" : "Title (AR)"}</label>
                  <input
                    className={consoleInput}
                    value={policyDraft.titleAr}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, titleAr: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
                <div>
                  <label className={consoleLabel}>{isAr ? "العنوان (إنجليزي)" : "Title (EN)"}</label>
                  <input
                    className={consoleInput}
                    dir="ltr"
                    value={policyDraft.titleEn}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, titleEn: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
                <div>
                  <label className={consoleLabel}>{isAr ? "الملخص (عربي)" : "Summary (AR)"}</label>
                  <textarea
                    className={`${consoleInput} min-h-16`}
                    value={policyDraft.summaryAr}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, summaryAr: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
                <div>
                  <label className={consoleLabel}>{isAr ? "الملخص (إنجليزي)" : "Summary (EN)"}</label>
                  <textarea
                    className={`${consoleInput} min-h-16`}
                    dir="ltr"
                    value={policyDraft.summaryEn}
                    onChange={(e) => {
                      setPolicyDraft({ ...policyDraft, summaryEn: e.target.value });
                      setPolicyDirty(true);
                    }}
                  />
                </div>
              </div>

              <div className="space-y-3">
                {policyDraft.sections.map((blk, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black">
                        {isAr ? `البند #${idx + 1}` : `Section #${idx + 1}`}
                      </span>
                      <button
                        type="button"
                        className="text-rose-600 text-[11px] font-bold"
                        onClick={() => {
                          setPolicyDraft({
                            ...policyDraft,
                            sections: policyDraft.sections.filter((_, i) => i !== idx),
                          });
                          setPolicyDirty(true);
                        }}
                      >
                        {isAr ? "إزالة" : "Remove"}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      <input
                        className={consoleInput}
                        placeholder={isAr ? "عنوان البند (عربي)" : "Heading (AR)"}
                        value={blk.headingAr}
                        onChange={(e) => updatePolicyBlock(idx, { headingAr: e.target.value })}
                      />
                      <input
                        className={consoleInput}
                        dir="ltr"
                        placeholder={isAr ? "عنوان البند (إنجليزي)" : "Heading (EN)"}
                        value={blk.headingEn}
                        onChange={(e) => updatePolicyBlock(idx, { headingEn: e.target.value })}
                      />
                      <textarea
                        className={`${consoleInput} min-h-20`}
                        placeholder={isAr ? "الفقرات العربية (سطر لكل فقرة)" : "AR paragraphs (one per line)"}
                        value={blk.paragraphsAr.join("\n")}
                        onChange={(e) =>
                          updatePolicyBlock(idx, {
                            paragraphsAr: e.target.value.split("\n").filter(Boolean),
                          })
                        }
                      />
                      <textarea
                        className={`${consoleInput} min-h-20`}
                        dir="ltr"
                        placeholder={isAr ? "الفقرات الإنجليزية (سطر لكل فقرة)" : "EN paragraphs (one per line)"}
                        value={blk.paragraphsEn.join("\n")}
                        onChange={(e) =>
                          updatePolicyBlock(idx, {
                            paragraphsEn: e.target.value.split("\n").filter(Boolean),
                          })
                        }
                      />
                      <textarea
                        className={`${consoleInput} min-h-16`}
                        placeholder={isAr ? "نقاط عربية (سطر لكل نقطة)" : "AR bullets (one per line)"}
                        value={(blk.bulletsAr || []).join("\n")}
                        onChange={(e) =>
                          updatePolicyBlock(idx, {
                            bulletsAr: e.target.value.split("\n").filter(Boolean),
                          })
                        }
                      />
                      <textarea
                        className={`${consoleInput} min-h-16`}
                        dir="ltr"
                        placeholder={isAr ? "نقاط إنجليزية (سطر لكل نقطة)" : "EN bullets (one per line)"}
                        value={(blk.bulletsEn || []).join("\n")}
                        onChange={(e) =>
                          updatePolicyBlock(idx, {
                            bulletsEn: e.target.value.split("\n").filter(Boolean),
                          })
                        }
                      />
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className={consoleBtnGhost}
                  onClick={() => {
                    setPolicyDraft({
                      ...policyDraft,
                      sections: [
                        ...policyDraft.sections,
                        {
                          headingAr: "",
                          headingEn: "",
                          paragraphsAr: [],
                          paragraphsEn: [],
                          bulletsAr: [],
                          bulletsEn: [],
                        },
                      ],
                    });
                    setPolicyDirty(true);
                  }}
                >
                  <Plus className="w-4 h-4" />
                  <span>{isAr ? "إضافة بند جديد" : "Add Section"}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {confirmDialog}
    </section>
  );
}
