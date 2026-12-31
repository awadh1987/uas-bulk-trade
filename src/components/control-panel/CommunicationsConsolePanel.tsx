"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirmAction } from "@/components/ui/useConfirmAction";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  KeyRound,
  Loader2,
  Mail,
  MessageSquareText,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import {
  consoleBtnGhost,
  consoleBtnPrimary,
  consoleCard,
  consoleInput,
  consoleLabel,
} from "./consoleUi";
import {
  DEFAULT_EMAIL_TEMPLATES,
  SAMPLE_PREVIEW_VARIABLES,
} from "@/lib/cms/emailTemplateEngine";
import type {
  CommsChannel,
  CommsProvider,
  CommsScope,
  CommunicationGatewaySettingDto,
  EmailBrandingDto,
  EmailTemplateDto,
  RecoveryChannelsDto,
} from "@/lib/cms/cmsTypes";

const PROVIDERS_BY_CHANNEL: Record<CommsChannel, CommsProvider[]> = {
  SMTP: ["smtp", "sendgrid"],
  SMS: ["custom_http", "twilio", "unifonic", "taqnyat"],
};

export function CommunicationsConsolePanel({
  lang = "ar",
  onToastAction,
}: {
  lang?: "ar" | "en";
  onToastAction?: (msg: string) => void;
}) {
  const isAr = lang === "ar";
  const { confirmAction, confirmDialog } = useConfirmAction(isAr ? "rtl" : "ltr");

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Gateway filters (with debounced tenant filter)
  const [scopeFilter, setScopeFilter] = useState("");
  const [channelFilter, setChannelFilter] = useState("");
  const [tenantFilter, setTenantFilter] = useState("");
  const tenantDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Data
  const [gateways, setGateways] = useState<CommunicationGatewaySettingDto[]>([]);
  const [recovery, setRecovery] = useState<RecoveryChannelsDto>({
    emailRecoveryEnabled: true,
    smsRecoveryEnabled: true,
  });
  const [branding, setBranding] = useState<EmailBrandingDto>({
    emailHeaderHtml: "",
    emailFooterHtml: "",
    emailFromNameAr: "",
    emailFromNameEn: "",
  });

  // Templates (with scope selector & dirty indicator)
  const [tplScope, setTplScope] = useState<CommsScope>("PLATFORM");
  const [tplTenantId, setTplTenantId] = useState("");
  const [templates, setTemplates] = useState<EmailTemplateDto[]>([]);
  const [activeTplKey, setActiveTplKey] = useState<string>("invite_user");
  const [tplDraft, setTplDraft] = useState<EmailTemplateDto | null>(null);
  const [tplDirty, setTplDirty] = useState(false);
  const [previewLocale, setPreviewLocale] = useState<"ar" | "en">("ar");
  const [previewDoc, setPreviewDoc] = useState<string>("");

  // Modals
  const [brandingModalOpen, setBrandingModalOpen] = useState(false);
  const [settingModalOpen, setSettingModalOpen] = useState(false);
  const [editingGatewayId, setEditingGatewayId] = useState<string | null>(null);
  const [gwForm, setGwForm] = useState({
    scope: "PLATFORM" as CommsScope,
    tenantId: "",
    channel: "SMTP" as CommsChannel,
    provider: "smtp" as CommsProvider,
    senderIdentity: "",
    hostOrUrl: "",
    port: "587",
    username: "",
    useTls: true,
    secret: "",
    isActive: true,
  });

  const [testingId, setTestingId] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string) => {
      if (onToastAction) onToastAction(msg);
    },
    [onToastAction]
  );

  // Close open modals on Escape key
  useEffect(() => {
    if (!brandingModalOpen && !settingModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBrandingModalOpen(false);
        setSettingModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [brandingModalOpen, settingModalOpen]);

  useEffect(() => {
    return () => {
      if (tenantDebounceRef.current) clearTimeout(tenantDebounceRef.current);
    };
  }, []);

  const fetchGateways = useCallback(
    async (scope: string, channel: string, tenantId: string) => {
      const params = new URLSearchParams();
      if (scope) params.set("scope", scope);
      if (channel) params.set("channel", channel);
      if (tenantId.trim()) params.set("tenantId", tenantId.trim());
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await safeFetchJson<{
        success?: boolean;
        settings?: CommunicationGatewaySettingDto[];
      }>(`/api/control-panel/communications/settings${qs}`, {
        cache: "no-store",
        credentials: "include",
      });
      return { ok: res.ok, list: res.ok && Array.isArray(res.data?.settings) ? res.data.settings : [] };
    },
    []
  );

  const fetchTemplates = useCallback(async (scope: CommsScope, tenantId: string) => {
    const params = new URLSearchParams({ scope });
    if (scope === "TENANT" && tenantId.trim()) params.set("tenantId", tenantId.trim());
    const res = await safeFetchJson<{
      success?: boolean;
      templates?: EmailTemplateDto[];
    }>(`/api/control-panel/communications/templates?${params.toString()}`, {
      cache: "no-store",
      credentials: "include",
    });
    return { ok: res.ok, list: res.ok && Array.isArray(res.data?.templates) ? res.data.templates : [] };
  }, []);

  const fetchAllComms = useCallback(
    async (
      scope: string,
      channel: string,
      tenantId: string,
      nextTplScope: CommsScope,
      nextTplTenantId: string
    ) => {
      const [gwRes, recRes, brRes, tplRes] = await Promise.all([
        fetchGateways(scope, channel, tenantId),
        safeFetchJson<{ success?: boolean; channels?: RecoveryChannelsDto }>(
          "/api/control-panel/communications/recovery-channels",
          { cache: "no-store", credentials: "include" }
        ),
        safeFetchJson<{ success?: boolean; branding?: EmailBrandingDto }>(
          "/api/control-panel/communications/email-branding",
          { cache: "no-store", credentials: "include" }
        ),
        fetchTemplates(nextTplScope, nextTplTenantId),
      ]);
      return { gwRes, recRes, brRes, tplRes };
    },
    [fetchGateways, fetchTemplates]
  );

  const buildFallbackTemplate = useCallback(
    (key: string, scope: CommsScope, tenantId: string): EmailTemplateDto => {
      const def =
        DEFAULT_EMAIL_TEMPLATES.find((d) => d.templateKey === key) || DEFAULT_EMAIL_TEMPLATES[0];
      return {
        id: "",
        scope,
        tenantId: scope === "TENANT" ? tenantId.trim() : "",
        templateKey: def.templateKey,
        subjectAr: def.subjectAr,
        subjectEn: def.subjectEn,
        bodyHtmlAr: def.bodyHtmlAr,
        bodyHtmlEn: def.bodyHtmlEn,
        isActive: true,
        updatedBy: null,
        updatedAt: new Date().toISOString(),
      };
    },
    []
  );

  const syncTemplatesList = useCallback(
    (list: EmailTemplateDto[], scope: CommsScope, tenantId: string, preferredKey: string) => {
      setTemplates(list);
      const match = list.find((t) => t.templateKey === preferredKey) || list[0] || null;
      if (match) {
        setActiveTplKey(match.templateKey);
        setTplDraft(match);
      } else {
        setTplDraft(buildFallbackTemplate(preferredKey, scope, tenantId));
      }
      setTplDirty(false);
    },
    [buildFallbackTemplate]
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { gwRes, recRes, brRes, tplRes } = await fetchAllComms("", "", "", "PLATFORM", "");
        if (cancelled) return;
        const failed: string[] = [];
        if (gwRes.ok) setGateways(gwRes.list);
        else failed.push(isAr ? "البوابات" : "Gateways");
        if (recRes.ok && recRes.data?.channels) setRecovery(recRes.data.channels);
        else failed.push(isAr ? "قنوات الاستعادة" : "Recovery Channels");
        if (brRes.ok && brRes.data?.branding) setBranding(brRes.data.branding);
        else failed.push(isAr ? "الهوية البريدية" : "Email Branding");
        if (tplRes.ok) syncTemplatesList(tplRes.list, "PLATFORM", "", "invite_user");
        else failed.push(isAr ? "قوالب البريد" : "Email Templates");
        setLoadError(
          failed.length > 0
            ? isAr
              ? `تعذر تحميل: ${failed.join("، ")}`
              : `Failed to load: ${failed.join(", ")}`
            : null
        );
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchAllComms, isAr, syncTemplatesList]);

  async function applyFilters(nextScope: string, nextChannel: string, nextTenant: string) {
    setScopeFilter(nextScope);
    setChannelFilter(nextChannel);
    const res = await fetchGateways(nextScope, nextChannel, nextTenant);
    if (res.ok) setGateways(res.list);
    else notify(isAr ? "تعذر تصفية البوابات" : "Failed to filter gateways");
  }

  function handleTenantFilterChange(val: string) {
    setTenantFilter(val);
    if (tenantDebounceRef.current) clearTimeout(tenantDebounceRef.current);
    tenantDebounceRef.current = setTimeout(() => {
      void applyFilters(scopeFilter, channelFilter, val);
    }, 300);
  }

  async function loadTemplatesForScope(nextScope: CommsScope, nextTenantId: string) {
    const res = await fetchTemplates(nextScope, nextTenantId);
    if (res.ok) {
      syncTemplatesList(res.list, nextScope, nextTenantId, activeTplKey);
      setPreviewDoc("");
    } else {
      notify(isAr ? "تعذر تحميل قوالب البريد" : "Failed to load email templates");
    }
  }

  async function handleRefresh() {
    setLoading(true);
    setLoadError(null);
    try {
      const { gwRes, recRes, brRes, tplRes } = await fetchAllComms(
        scopeFilter,
        channelFilter,
        tenantFilter,
        tplScope,
        tplTenantId
      );
      const failed: string[] = [];
      if (gwRes.ok) setGateways(gwRes.list);
      else failed.push(isAr ? "البوابات" : "Gateways");
      if (recRes.ok && recRes.data?.channels) setRecovery(recRes.data.channels);
      else failed.push(isAr ? "قنوات الاستعادة" : "Recovery Channels");
      if (brRes.ok && brRes.data?.branding) setBranding(brRes.data.branding);
      else failed.push(isAr ? "الهوية البريدية" : "Email Branding");
      if (tplRes.ok) syncTemplatesList(tplRes.list, tplScope, tplTenantId, activeTplKey);
      else failed.push(isAr ? "قوالب البريد" : "Email Templates");
      setLoadError(
        failed.length > 0
          ? isAr
            ? `تعذر تحميل: ${failed.join("، ")}`
            : `Failed to load: ${failed.join(", ")}`
          : null
      );
    } finally {
      setLoading(false);
    }
  }

  async function saveRecovery(next: RecoveryChannelsDto) {
    const prev = recovery;
    setRecovery(next);
    const res = await safeFetchJson<{
      success?: boolean;
      channels?: RecoveryChannelsDto;
      error?: string;
    }>("/api/control-panel/communications/recovery-channels", {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    if (res.ok && res.data?.channels) {
      setRecovery(res.data.channels);
      notify(isAr ? "تم تحديث قنوات استعادة كلمة المرور" : "Password recovery channels updated");
    } else {
      setRecovery(prev);
      notify(res.data?.error || (isAr ? "فشل تحديث القنوات" : "Failed to update channels"));
    }
  }

  async function saveBranding() {
    setBusy(true);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        branding?: EmailBrandingDto;
        error?: string;
      }>("/api/control-panel/communications/email-branding", {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(branding),
      });
      if (res.ok && res.data?.branding) {
        setBranding(res.data.branding);
        setBrandingModalOpen(false);
        notify(isAr ? "تم حفظ ترويسة وتذييل البريد" : "Email header & footer branding saved");
      } else {
        notify(res.data?.error || (isAr ? "فشل الحفظ" : "Save failed"));
      }
    } finally {
      setBusy(false);
    }
  }

  function openNewGatewayModal() {
    setEditingGatewayId(null);
    setGwForm({
      scope: "PLATFORM",
      tenantId: "",
      channel: "SMTP",
      provider: "smtp",
      senderIdentity: "",
      hostOrUrl: "",
      port: "587",
      username: "",
      useTls: true,
      secret: "",
      isActive: true,
    });
    setSettingModalOpen(true);
  }

  function openEditGatewayModal(item: CommunicationGatewaySettingDto) {
    setEditingGatewayId(item.id);
    setGwForm({
      scope: item.scope,
      tenantId: item.tenantId || "",
      channel: item.channel,
      provider: item.provider,
      senderIdentity: item.senderIdentity,
      hostOrUrl: item.hostOrUrl,
      port: item.port ? String(item.port) : item.channel === "SMTP" ? "587" : "",
      username: item.username,
      useTls: item.useTls,
      secret: item.hasSecret && item.secretMask ? item.secretMask : "",
      isActive: item.isActive,
    });
    setSettingModalOpen(true);
  }

  async function saveGateway() {
    setBusy(true);
    try {
      const payload = {
        ...(editingGatewayId ? { id: editingGatewayId } : {}),
        scope: gwForm.scope,
        tenantId: gwForm.scope === "TENANT" ? gwForm.tenantId.trim() : null,
        channel: gwForm.channel,
        provider: gwForm.provider,
        senderIdentity: gwForm.senderIdentity,
        hostOrUrl: gwForm.hostOrUrl,
        port: gwForm.channel === "SMTP" && gwForm.port ? Number(gwForm.port) : null,
        username: gwForm.username,
        useTls: gwForm.useTls,
        secret: gwForm.secret,
        isActive: gwForm.isActive,
      };
      const res = await safeFetchJson<{
        success?: boolean;
        setting?: CommunicationGatewaySettingDto;
        error?: string;
      }>("/api/control-panel/communications/settings", {
        method: editingGatewayId ? "PATCH" : "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok && res.data?.setting) {
        const listRes = await fetchGateways(scopeFilter, channelFilter, tenantFilter);
        if (listRes.ok) setGateways(listRes.list);
        setSettingModalOpen(false);
        notify(isAr ? "تم حفظ إعداد البوابة بأمان" : "Gateway setting saved securely");
      } else {
        notify(res.data?.error || (isAr ? "فشل حفظ البوابة" : "Failed to save gateway"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function deleteGateway(id: string) {
    const confirmed = await confirmAction({
      title: isAr ? "حذف إعداد البوابة" : "Delete gateway setting",
      description: isAr
        ? "هل أنت متأكد من حذف إعداد البوابة هذا؟"
        : "Permanently delete this communication gateway setting?",
      confirmLabel: isAr ? "حذف" : "Delete",
      cancelLabel: isAr ? "إلغاء" : "Cancel",
      tone: "danger",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      const res = await safeFetchJson<{ success?: boolean; error?: string }>(
        `/api/control-panel/communications/settings?id=${encodeURIComponent(id)}`,
        { method: "DELETE", credentials: "include" }
      );
      if (res.ok) {
        setGateways((prev) => prev.filter((g) => g.id !== id));
        notify(isAr ? "تم حذف إعداد البوابة" : "Gateway setting deleted");
      } else {
        notify(res.data?.error || (isAr ? "فشل الحذف" : "Delete failed"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function testGateway(id: string) {
    setTestingId(id);
    try {
      const res = await safeFetchJson<{
        success?: boolean;
        result?: { ok: boolean; status: "success" | "failed"; latencyMs: number; summary: string };
        error?: string;
      }>("/api/control-panel/communications/settings/test", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (res.ok && res.data?.result) {
        notify(res.data.result.summary);
        const listRes = await fetchGateways(scopeFilter, channelFilter, tenantFilter);
        if (listRes.ok) setGateways(listRes.list);
      } else {
        notify(res.data?.error || (isAr ? "فشل اختبار الاتصال" : "Gateway probe failed"));
      }
    } finally {
      setTestingId(null);
    }
  }

  async function saveTemplate() {
    if (!tplDraft) return;
    if (tplScope === "TENANT" && !tplTenantId.trim()) {
      notify(isAr ? "يرجى إدخال معرف المنشأة أولاً" : "Please enter a tenant UUID / slug first");
      return;
    }
    setBusy(true);
    try {
      const payload = {
        ...tplDraft,
        scope: tplScope,
        tenantId: tplScope === "TENANT" ? tplTenantId.trim() : "",
      };
      const res = await safeFetchJson<{
        success?: boolean;
        template?: EmailTemplateDto;
        error?: string;
      }>("/api/control-panel/communications/templates", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok && res.data?.template) {
        const saved = res.data.template;
        setTemplates((prev) => {
          const exists = prev.some((t) => t.templateKey === saved.templateKey);
          return exists
            ? prev.map((t) => (t.templateKey === saved.templateKey ? saved : t))
            : [...prev, saved].sort((a, b) => a.templateKey.localeCompare(b.templateKey));
        });
        setTplDraft(saved);
        setTplDirty(false);
        notify(isAr ? "تم حفظ قالب البريد الإلكتروني" : "Email template saved");
      } else {
        notify(res.data?.error || (isAr ? "فشل حفظ القالب" : "Failed to save template"));
      }
    } finally {
      setBusy(false);
    }
  }

  async function runTemplatePreview(draft: EmailTemplateDto, locale: "ar" | "en") {
    const res = await safeFetchJson<{
      success?: boolean;
      preview?: { previewDoc: string };
      error?: string;
    }>("/api/control-panel/communications/templates", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "preview",
        locale,
        subjectAr: draft.subjectAr,
        subjectEn: draft.subjectEn,
        bodyHtmlAr: draft.bodyHtmlAr,
        bodyHtmlEn: draft.bodyHtmlEn,
        variables: SAMPLE_PREVIEW_VARIABLES,
      }),
    });
    if (res.ok && res.data?.preview?.previewDoc) {
      setPreviewDoc(res.data.preview.previewDoc);
    } else {
      notify(res.data?.error || (isAr ? "تعذر توليد المعاينة" : "Preview failed"));
    }
  }

  if (loading) {
    return (
      <div className={`${consoleCard} flex items-center justify-center py-10 gap-2 text-xs font-bold`}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? "جاري تحميل إعدادات الاتصالات وقوالب البريد..." : "Loading communications & templates..."}</span>
      </div>
    );
  }

  const activeTplMeta = DEFAULT_EMAIL_TEMPLATES.find((d) => d.templateKey === activeTplKey);

  return (
    <div className="space-y-4" data-testid="communications-console-panel">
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

      {/* Password recovery channels (platform default) */}
      <div className={`${consoleCard} space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-600" />
              <span>
                {isAr
                  ? "قنوات استعادة كلمة المرور (الإعداد الافتراضي للمنصة)"
                  : "Password recovery channels (platform default)"}
              </span>
            </h3>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "تحكم في القنوات المسموح بها لإرسال رموز استعادة كلمة المرور (مُفعَّل برمجياً في بوابة الاستعادة)."
                : "Control which outbound channels are enabled for password recovery (enforced live on recovery endpoints)."}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer">
              <input
                type="checkbox"
                checked={recovery.emailRecoveryEnabled}
                onChange={(e) =>
                  void saveRecovery({ ...recovery, emailRecoveryEnabled: e.target.checked })
                }
              />
              <Mail className="w-3.5 h-3.5 text-emerald-600" />
              <span>{isAr ? "البريد الإلكتروني" : "Email"}</span>
            </label>
            <label className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer">
              <input
                type="checkbox"
                checked={recovery.smsRecoveryEnabled}
                onChange={(e) =>
                  void saveRecovery({ ...recovery, smsRecoveryEnabled: e.target.checked })
                }
              />
              <MessageSquareText className="w-3.5 h-3.5 text-sky-600" />
              <span>{isAr ? "رسائل SMS" : "SMS"}</span>
            </label>
          </div>
        </div>
      </div>

      {/* Communications Gateways Toolbar & Filters */}
      <div className={`${consoleCard} space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-black">
              {isAr
                ? "الاتصالات وقوالب البريد الإلكتروني (SMTP / SMS)"
                : "Communications & HTML Email Templates"}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "تُشفَّر مفاتيح وكلمات مرور البوابات بخوارزمية AES-256-GCM وتُحظر عناوين الشبكة الداخلية ضد SSRF."
                : "Secrets are AES-256-GCM encrypted at rest; private/loopback/CGNAT targets are SSRF-blocked."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={consoleBtnGhost}
              onClick={() => setBrandingModalOpen(true)}
              data-testid="email-branding-modal-btn"
            >
              <Palette className="w-4 h-4" />
              <span>{isAr ? "ترويسة وتذييل البريد" : "Email Header & Footer Branding"}</span>
            </button>
            <button
              type="button"
              className={consoleBtnPrimary}
              onClick={openNewGatewayModal}
              data-testid="add-comms-setting-btn"
            >
              <Plus className="w-4 h-4" />
              <span>{isAr ? "إضافة إعداد" : "Add setting"}</span>
            </button>
            <button
              type="button"
              className={consoleBtnGhost}
              aria-label={isAr ? "تحديث" : "Refresh"}
              onClick={() => void handleRefresh()}
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scope / Channel / Debounced Tenant UUID filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <select
            className={consoleInput}
            aria-label={isAr ? "تصفية حسب النطاق" : "Filter by scope"}
            value={scopeFilter}
            onChange={(e) => void applyFilters(e.target.value, channelFilter, tenantFilter)}
          >
            <option value="">{isAr ? "كل النطاقات" : "All scopes"}</option>
            <option value="PLATFORM">{isAr ? "افتراضي المنصة" : "Platform defaults"}</option>
            <option value="TENANT">{isAr ? "تخصيص منشأة" : "Tenant overrides"}</option>
          </select>
          <select
            className={consoleInput}
            aria-label={isAr ? "تصفية حسب القناة" : "Filter by channel"}
            value={channelFilter}
            onChange={(e) => void applyFilters(scopeFilter, e.target.value, tenantFilter)}
          >
            <option value="">{isAr ? "كل القنوات" : "All channels"}</option>
            <option value="SMTP">SMTP / Email</option>
            <option value="SMS">SMS</option>
          </select>
          <input
            className={consoleInput}
            dir="ltr"
            aria-label={isAr ? "تصفية بمعرف المنشأة" : "Filter by tenant UUID / slug"}
            placeholder={isAr ? "تصفية بمعرف المنشأة (UUID / Slug)" : "Filter by tenant UUID / slug"}
            value={tenantFilter}
            onChange={(e) => handleTenantFilterChange(e.target.value)}
          />
        </div>

        {gateways.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center text-xs text-slate-500">
            {isAr
              ? "لا توجد إعدادات بوابات مطابقة. اضغط «إضافة إعداد» لإضافة SMTP أو SMS."
              : "No gateway settings match the current filters. Click “Add setting” to configure SMTP or SMS."}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {gateways.map((gw) => (
              <div
                key={gw.id}
                className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-2.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="p-2 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 shrink-0">
                      {gw.channel === "SMTP" ? (
                        <Mail className="w-4 h-4" />
                      ) : (
                        <MessageSquareText className="w-4 h-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="font-black truncate">{gw.senderIdentity}</div>
                      <div className="text-[11px] text-slate-500">
                        {gw.channel} · {gw.provider} ·{" "}
                        {gw.scope === "TENANT"
                          ? isAr ? "منشأة محددة" : "TENANT"
                          : isAr ? "المنصة (افتراضي)" : "PLATFORM"}
                        {gw.tenantId ? ` (${gw.tenantId})` : ""}
                      </div>
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      gw.isActive
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    {gw.isActive ? (isAr ? "نشط" : "Active") : isAr ? "معطل" : "Disabled"}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 font-mono" dir="ltr">
                  {gw.hostOrUrl && <span className="truncate">{gw.hostOrUrl}{gw.port ? `:${gw.port}` : ""}</span>}
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-sans font-bold text-[10px]">
                    <ShieldCheck className="w-3 h-3" />
                    {gw.hasSecret ? (isAr ? "المفتاح مشفّر" : "Secret encrypted") : isAr ? "بدون مفتاح" : "No secret"}
                  </span>
                </div>

                {gw.lastTestAt && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    {gw.lastTestStatus === "success" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                    )}
                    <span className="truncate text-slate-600 dark:text-slate-300">
                      {gw.lastTestSummary}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    className={consoleBtnGhost}
                    disabled={testingId === gw.id}
                    onClick={() => void testGateway(gw.id)}
                  >
                    {testingId === gw.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{isAr ? "اختبار" : "Test"}</span>
                  </button>
                  <button
                    type="button"
                    className={consoleBtnGhost}
                    onClick={() => openEditGatewayModal(gw)}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>{isAr ? "تعديل" : "Edit"}</span>
                  </button>
                  <button
                    type="button"
                    className="ms-auto p-2 rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                    onClick={() => void deleteGateway(gw.id)}
                    aria-label={isAr ? "حذف" : "Delete"}
                    title={isAr ? "حذف" : "Delete"}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* HTML Email Templates Editor + Scope Selector + Sandboxed Preview */}
      <div className={`${consoleCard} space-y-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-black flex items-center gap-2">
              <span>
                {isAr ? "قوالب البريد الإلكتروني HTML (معاينة معزولة)" : "HTML Email Templates (Sandboxed Preview)"}
              </span>
              {tplDirty && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-black">
                  {isAr ? "غير محفوظ" : "Unsaved"}
                </span>
              )}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isAr
                ? "استبدال متغيرات {{variable}} مع ترميز HTML تلقائي ومعاينة داخل إطار معزول بدون سكربتات."
                : "Strict {{variable}} HTML-escaped substitution with zero SSTI/XSS inside <iframe sandbox=\"\">."}
            </p>
          </div>
          {tplDraft && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={consoleBtnGhost}
                onClick={() => void runTemplatePreview(tplDraft, previewLocale)}
              >
                <Eye className="w-4 h-4" />
                <span>{isAr ? "معاينة آمنة" : "Safe Preview"}</span>
              </button>
              <button
                type="button"
                className={consoleBtnPrimary}
                disabled={busy}
                onClick={() => void saveTemplate()}
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                <span>{isAr ? "حفظ القالب" : "Save Template"}</span>
              </button>
            </div>
          )}
        </div>

        {/* Template scope selector */}
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-52">
            <label className={consoleLabel}>{isAr ? "نطاق القالب" : "Template Scope"}</label>
            <select
              className={consoleInput}
              value={tplScope}
              onChange={(e) => {
                const nextScope = e.target.value as CommsScope;
                setTplScope(nextScope);
                if (nextScope === "PLATFORM") {
                  void loadTemplatesForScope("PLATFORM", "");
                }
              }}
            >
              <option value="PLATFORM">{isAr ? "المنصة (افتراضي)" : "Platform Default"}</option>
              <option value="TENANT">{isAr ? "منشأة محددة" : "Tenant Override"}</option>
            </select>
          </div>
          {tplScope === "TENANT" && (
            <div className="flex items-end gap-2 flex-1 min-w-[220px] max-w-md">
              <div className="flex-1">
                <label className={consoleLabel}>{isAr ? "معرف المنشأة (UUID / Slug)" : "Tenant UUID / Slug"}</label>
                <input
                  className={consoleInput}
                  dir="ltr"
                  placeholder="tenant-slug"
                  value={tplTenantId}
                  onChange={(e) => setTplTenantId(e.target.value)}
                />
              </div>
              <button
                type="button"
                className={consoleBtnGhost}
                onClick={() => void loadTemplatesForScope("TENANT", tplTenantId)}
              >
                {isAr ? "تحميل" : "Load"}
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {DEFAULT_EMAIL_TEMPLATES.map((meta) => {
            const match = templates.find((t) => t.templateKey === meta.templateKey);
            return (
              <button
                key={meta.templateKey}
                type="button"
                onClick={() => {
                  void (async () => {
                    if (tplDirty && activeTplKey !== meta.templateKey) {
                      const ok = await confirmAction({
                        title: isAr ? "تجاهل التغييرات غير المحفوظة" : "Discard unsaved changes",
                        description: isAr
                          ? "لديك تغييرات غير محفوظة في القالب الحالي. هل تريد تجاهلها؟"
                          : "Discard unsaved changes in the current template?",
                        confirmLabel: isAr ? "تجاهل ومتابعة" : "Discard",
                        cancelLabel: isAr ? "البقاء" : "Stay",
                        tone: "warning",
                      });
                      if (!ok) return;
                    }
                    setActiveTplKey(meta.templateKey);
                    setTplDraft(match || buildFallbackTemplate(meta.templateKey, tplScope, tplTenantId));
                    setTplDirty(false);
                    setPreviewDoc("");
                  })();
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
                  activeTplKey === meta.templateKey
                    ? "bg-emerald-700 text-white border-emerald-700"
                    : "border-slate-300 dark:border-slate-700"
                }`}
              >
                {isAr ? meta.labelAr : meta.labelEn}
              </button>
            );
          })}
        </div>

        {tplDraft && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {activeTplMeta && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    <span className="font-sans font-bold text-slate-500">
                      {isAr ? "المتغيرات المتاحة:" : "Placeholders:"}
                    </span>
                    {activeTplMeta.placeholders.map((ph) => (
                      <span key={ph} className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                        {`{{${ph}}}`}
                      </span>
                    ))}
                  </div>
                )}
                <label className="inline-flex items-center gap-2 text-xs font-bold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tplDraft.isActive}
                    onChange={(e) => {
                      setTplDraft({ ...tplDraft, isActive: e.target.checked });
                      setTplDirty(true);
                    }}
                  />
                  <span>{isAr ? "القالب مفعّل" : "Template Active"}</span>
                </label>
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "عنوان الرسالة (عربي)" : "Subject (AR)"}</label>
                <input
                  className={consoleInput}
                  value={tplDraft.subjectAr}
                  onChange={(e) => {
                    setTplDraft({ ...tplDraft, subjectAr: e.target.value });
                    setTplDirty(true);
                  }}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "عنوان الرسالة (إنجليزي)" : "Subject (EN)"}</label>
                <input
                  className={consoleInput}
                  dir="ltr"
                  value={tplDraft.subjectEn}
                  onChange={(e) => {
                    setTplDraft({ ...tplDraft, subjectEn: e.target.value });
                    setTplDirty(true);
                  }}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "محتوى HTML (عربي)" : "Body HTML (AR)"}</label>
                <textarea
                  className={`${consoleInput} min-h-32 font-mono`}
                  dir="ltr"
                  value={tplDraft.bodyHtmlAr}
                  onChange={(e) => {
                    setTplDraft({ ...tplDraft, bodyHtmlAr: e.target.value });
                    setTplDirty(true);
                  }}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "محتوى HTML (إنجليزي)" : "Body HTML (EN)"}</label>
                <textarea
                  className={`${consoleInput} min-h-32 font-mono`}
                  dir="ltr"
                  value={tplDraft.bodyHtmlEn}
                  onChange={(e) => {
                    setTplDraft({ ...tplDraft, bodyHtmlEn: e.target.value });
                    setTplDirty(true);
                  }}
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black">
                  {isAr ? "معاينة القالب المعزولة (sandbox)" : "Sandboxed Preview (no scripts)"}
                </span>
                <div className="inline-flex rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
                  {(["ar", "en"] as const).map((loc) => (
                    <button
                      key={loc}
                      type="button"
                      onClick={() => {
                        setPreviewLocale(loc);
                        void runTemplatePreview(tplDraft, loc);
                      }}
                      className={`px-2.5 py-1 ${previewLocale === loc ? "bg-emerald-700 text-white" : ""}`}
                    >
                      {loc.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
              {previewDoc ? (
                <iframe
                  title="Email template preview"
                  sandbox=""
                  srcDoc={previewDoc}
                  className="w-full h-[380px] rounded-xl border border-slate-300 dark:border-slate-700 bg-white"
                />
              ) : (
                <div className="w-full h-[380px] rounded-xl border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-xs text-slate-500 p-4 text-center">
                  {isAr
                    ? "اضغط «معاينة آمنة» لعرض القالب داخل إطار sandbox معزول."
                    : "Click “Safe Preview” to render inside a script-free sandboxed iframe."}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Email Header & Footer Branding Modal */}
      {brandingModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          onClick={() => setBrandingModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={isAr ? "ترويسة وتذييل رسائل البريد" : "Email Header & Footer Branding"}
            className="w-full max-w-xl rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
              <h3 className="text-sm font-black">
                {isAr ? "ترويسة وتذييل رسائل البريد" : "Email Header & Footer Branding"}
              </h3>
              <button
                type="button"
                aria-label={isAr ? "إغلاق" : "Close"}
                onClick={() => setBrandingModalOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={consoleLabel}>{isAr ? "اسم المرسل (عربي)" : "From Name (AR)"}</label>
                <input
                  className={consoleInput}
                  value={branding.emailFromNameAr}
                  onChange={(e) => setBranding({ ...branding, emailFromNameAr: e.target.value })}
                />
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "اسم المرسل (إنجليزي)" : "From Name (EN)"}</label>
                <input
                  className={consoleInput}
                  dir="ltr"
                  value={branding.emailFromNameEn}
                  onChange={(e) => setBranding({ ...branding, emailFromNameEn: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "ترويسة HTML (مُعقَّمة تلقائياً)" : "Header HTML (sanitized)"}</label>
              <textarea
                className={`${consoleInput} min-h-24 font-mono`}
                dir="ltr"
                value={branding.emailHeaderHtml}
                onChange={(e) => setBranding({ ...branding, emailHeaderHtml: e.target.value })}
              />
            </div>
            <div>
              <label className={consoleLabel}>{isAr ? "تذييل HTML (مُعقَّم تلقائياً)" : "Footer HTML (sanitized)"}</label>
              <textarea
                className={`${consoleInput} min-h-24 font-mono`}
                dir="ltr"
                value={branding.emailFooterHtml}
                onChange={(e) => setBranding({ ...branding, emailFooterHtml: e.target.value })}
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className={consoleBtnGhost} onClick={() => setBrandingModalOpen(false)}>
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button type="button" className={consoleBtnPrimary} disabled={busy} onClick={() => void saveBranding()}>
                <Save className="w-4 h-4" />
                <span>{isAr ? "حفظ الهوية البريدية" : "Save Branding"}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* + Add / Edit Gateway Setting Modal */}
      {settingModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          onClick={() => setSettingModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={
              editingGatewayId
                ? isAr ? "تعديل إعداد البوابة" : "Edit Gateway Setting"
                : isAr ? "إضافة إعداد بوابة جديدة" : "Add Communication Setting"
            }
            className="w-full max-w-lg rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-3 shadow-2xl max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
              <h3 className="text-sm font-black">
                {editingGatewayId
                  ? isAr ? "تعديل إعداد البوابة" : "Edit Gateway Setting"
                  : isAr ? "إضافة إعداد بوابة جديدة" : "Add Communication Setting"}
              </h3>
              <button
                type="button"
                aria-label={isAr ? "إغلاق" : "Close"}
                onClick={() => setSettingModalOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={consoleLabel}>{isAr ? "النطاق" : "Scope"}</label>
                <select
                  className={consoleInput}
                  disabled={Boolean(editingGatewayId)}
                  value={gwForm.scope}
                  onChange={(e) => setGwForm({ ...gwForm, scope: e.target.value as CommsScope })}
                >
                  <option value="PLATFORM">{isAr ? "المنصة (افتراضي)" : "Platform Default"}</option>
                  <option value="TENANT">{isAr ? "منشأة محددة" : "Tenant Override"}</option>
                </select>
              </div>
              {gwForm.scope === "TENANT" && (
                <div>
                  <label className={consoleLabel}>{isAr ? "معرف المنشأة" : "Tenant UUID / Slug"}</label>
                  <input
                    className={consoleInput}
                    dir="ltr"
                    value={gwForm.tenantId}
                    onChange={(e) => setGwForm({ ...gwForm, tenantId: e.target.value })}
                  />
                </div>
              )}
              <div>
                <label className={consoleLabel}>{isAr ? "القناة" : "Channel"}</label>
                <select
                  className={consoleInput}
                  disabled={Boolean(editingGatewayId)}
                  value={gwForm.channel}
                  onChange={(e) => {
                    const nextCh = e.target.value as CommsChannel;
                    setGwForm({
                      ...gwForm,
                      channel: nextCh,
                      provider: PROVIDERS_BY_CHANNEL[nextCh][0],
                      port: nextCh === "SMTP" ? "587" : "",
                    });
                  }}
                >
                  <option value="SMTP">SMTP</option>
                  <option value="SMS">SMS</option>
                </select>
              </div>
              <div>
                <label className={consoleLabel}>{isAr ? "المزود" : "Provider"}</label>
                <select
                  className={consoleInput}
                  disabled={Boolean(editingGatewayId)}
                  value={gwForm.provider}
                  onChange={(e) => setGwForm({ ...gwForm, provider: e.target.value as CommsProvider })}
                >
                  {PROVIDERS_BY_CHANNEL[gwForm.channel].map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className={consoleLabel}>
                {gwForm.channel === "SMTP"
                  ? isAr ? "هوية المرسل (noreply@domain.com)" : "Sender identity (noreply@domain.com)"
                  : isAr ? "معرف المرسل / الرقم" : "Sender ID / Phone"}
              </label>
              <input
                className={consoleInput}
                dir="ltr"
                value={gwForm.senderIdentity}
                onChange={(e) => setGwForm({ ...gwForm, senderIdentity: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className={gwForm.channel === "SMTP" ? "sm:col-span-2" : "sm:col-span-3"}>
                <label className={consoleLabel}>
                  {gwForm.channel === "SMTP"
                    ? isAr ? "خادم SMTP (عام فقط)" : "SMTP Host (public only)"
                    : isAr ? "رابط HTTPS للبوابة" : "HTTPS Gateway URL"}
                </label>
                <input
                  className={consoleInput}
                  dir="ltr"
                  placeholder={gwForm.channel === "SMTP" ? "smtp.example.com" : "https://sms.example.com/send"}
                  value={gwForm.hostOrUrl}
                  onChange={(e) => setGwForm({ ...gwForm, hostOrUrl: e.target.value })}
                />
              </div>
              {gwForm.channel === "SMTP" && (
                <div>
                  <label className={consoleLabel}>{isAr ? "المنفذ" : "Port"}</label>
                  <input
                    type="number"
                    className={consoleInput}
                    dir="ltr"
                    value={gwForm.port}
                    onChange={(e) => setGwForm({ ...gwForm, port: e.target.value })}
                  />
                </div>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={consoleLabel}>{isAr ? "اسم المستخدم" : "Username"}</label>
                <input
                  className={consoleInput}
                  dir="ltr"
                  value={gwForm.username}
                  onChange={(e) => setGwForm({ ...gwForm, username: e.target.value })}
                />
              </div>
              <div>
                <label className={consoleLabel}>
                  {isAr ? "كلمة المرور / مفتاح API (مشفّر AES-256-GCM)" : "Password / API Token (AES-256-GCM)"}
                </label>
                <input
                  type="password"
                  className={consoleInput}
                  dir="ltr"
                  placeholder={editingGatewayId ? (isAr ? "اتركه مقنّعاً للإبقاء على الحالي" : "Leave masked to keep existing") : ""}
                  value={gwForm.secret}
                  onChange={(e) => setGwForm({ ...gwForm, secret: e.target.value })}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-4 text-xs font-bold">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={gwForm.useTls}
                  onChange={(e) => setGwForm({ ...gwForm, useTls: e.target.checked })}
                />
                <span>TLS</span>
              </label>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={gwForm.isActive}
                  onChange={(e) => setGwForm({ ...gwForm, isActive: e.target.checked })}
                />
                <span>{isAr ? "مفعّل" : "Active"}</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className={consoleBtnGhost} onClick={() => setSettingModalOpen(false)}>
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button type="button" className={consoleBtnPrimary} disabled={busy} onClick={() => void saveGateway()}>
                <Save className="w-4 h-4" />
                <span>{isAr ? "حفظ البوابة" : "Save Gateway"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
