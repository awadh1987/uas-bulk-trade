"use client";

import React, { useId, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  Ban,
  Building2,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Globe,
  History,
  KeyRound,
  Laptop,
  Loader2,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sliders,
  Upload,
  UserCheck,
  Users,
  UserX,
  X,
} from "lucide-react";
import { PlatformBillingPanel } from "@/components/PlatformBillingPanel";
import { CmsMasterSettingsSection } from "@/components/control-panel/CmsMasterSettingsSection";
import { getStoredSessionToken, safeFetchJson } from "@/lib/apiClient";
import { resolveDefaultCloudDomain } from "@/lib/serverConnection";
import {
  transliterateArabicToAscii,
  validateTenantSlug,
} from "@/lib/tenant/tenantSlug";
import type { LicenseStatusData } from "@/components/LicenseActivationModal";
import type {
  IssuedSuperadminLicenseView,
  LicensePlanId,
} from "@/components/SuperadminLicenseGeneratorPanel";

export interface ControlPanelTenantItem {
  slug: string;
  tenantId: string;
  companyName: string;
  nameAr: string;
  nameEn: string;
  workspaceUrl: string;
  plan: string;
  licenseId: string | null;
  expiresAt: string | null;
  issuedAt: string | null;
  adminEmail: string | null;
  adminUsername: string | null;
  uaskey: string | null;
  maxSeats: number;
  status: string;
  effectiveStatus: "active" | "suspended" | "revoked" | "expired";
  governanceReason: string | null;
  rotatedKeysCount: number;
  deviceCount: number;
  activeDeviceCount: number;
  userCount: number;
  activeUserCount: number;
  allowedModes: string[];
  hasUasFile: boolean;
  hasTxtFile: boolean;
  logoUrl?: string | null;
  hasCustomLogo?: boolean;
  dbHealth?: "ok" | "unreachable" | "unprovisioned";
  customDomainCount?: number;
  primaryCustomDomain?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ControlPanelDeviceItem {
  id: string;
  deviceId: string;
  source: "tenant_device" | "seat_binding" | "both";
  platform: string;
  appVersion: string;
  osVersion: string;
  deviceLabel: string;
  userId: string | null;
  userEmail: string | null;
  userDisplay: string | null;
  lastSeenAt: string;
  ipAddress: string | null;
  status: string;
  syncMode: string;
  pendingCommand: string | null;
  seatActive: boolean | null;
}

export interface ControlPanelUserItem {
  id: string;
  username: string;
  name: string;
  fullName: string;
  displayName: string;
  email: string;
  role: string;
  department: string;
  active: boolean;
  isActive: boolean;
  archivedAt: string | null;
  lastLoginAt: string | null;
  mustChangePassword: boolean;
  sessionRevokedAt: string | null;
  signInBlocked: boolean;
  boundDevices: Array<{
    deviceId: string;
    platform: string;
    label: string;
    status: string;
    lastSeenAt: string;
  }>;
}

export interface RotatedKeyItem {
  licenseId: string;
  slug: string;
  rotatedAt: string;
  graceUntil: string | null;
  immediatelyRevoked: boolean;
  replacedByLicenseId: string;
  actorEmail: string;
  reason?: string;
}

export interface ControlPanelAuditItem {
  id: string;
  timestamp: string;
  actorEmail: string;
  actorRole: string;
  actionType: string;
  targetTenantSlug: string | null;
  targetEntityType: "TENANT" | "LICENSE" | "DEVICE" | "USER" | "PLATFORM" | "POLICY" | "BROADCAST" | "COMMUNICATIONS";
  targetEntityId: string;
  details: string;
  reason?: string | null;
  beforeJson?: string | null;
  afterJson?: string | null;
}

interface ConfirmDialogState {
  title: string;
  message: string;
  tone: "danger" | "warning" | "primary";
  requireReason?: boolean;
  reasonLabel?: string;
  onConfirm: (reason: string) => Promise<void>;
}

interface PlatformControlPanelProps {
  lang?: "ar" | "en";
  onToast?: (msg: string) => void;
  showStandaloneLinks?: boolean;
  /** Hide the built-in header/KPIs/tab bar (used inside the Platform Console shell). */
  embedded?: boolean;
  /** Controlled section when embedded. */
  section?: "tenants" | "issue" | "audit" | "license" | "billing" | "master-settings" | "landing-cms" | "cms";
}

function formatDateShort(raw?: string | null): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function formatDateTime(raw?: string | null): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toISOString().replace("T", " ").slice(0, 16);
}

async function copySafe(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback
    }
  }
  if (typeof document !== "undefined") {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
  return false;
}

function suggestSlug(companyName: string): string {
  return transliterateArabicToAscii(companyName)
    .replace(/[\s_./\\]+/g, "-")
    .replace(/[^a-z0-9-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
}

function StatusBadge({
  status,
  isAr,
}: {
  status: string;
  isAr: boolean;
}) {
  const s = status.toLowerCase();
  if (s === "active") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
        {isAr ? "نشط" : "Active"}
      </span>
    );
  }
  if (s === "suspended") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
        {isAr ? "معلّق" : "Suspended"}
      </span>
    );
  }
  if (s === "revoked") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 whitespace-nowrap">
        <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
        {isAr ? "ملغى" : "Revoked"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap">
      <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />
      {isAr ? "منتهي" : "Expired"}
    </span>
  );
}

function PlatformIcon({ platform }: { platform: string }) {
  const p = platform.toLowerCase();
  if (p === "android") return <Smartphone className="w-4 h-4 text-emerald-600 shrink-0" />;
  if (p === "windows") return <Laptop className="w-4 h-4 text-indigo-600 shrink-0" />;
  return <Monitor className="w-4 h-4 text-sky-600 shrink-0" />;
}

const CP_RUNTIME_MODES: Array<{
  id: "local" | "lan" | "cloud";
  labelAr: string;
  labelEn: string;
}> = [
  { id: "local", labelAr: "محلي (Local)", labelEn: "Local" },
  { id: "lan", labelAr: "شبكة محلية (LAN)", labelEn: "LAN" },
  { id: "cloud", labelAr: "سحابي (Cloud)", labelEn: "Cloud" },
];

export function PlatformControlPanel({
  lang = "ar",
  onToast,
  showStandaloneLinks = true,
  embedded = false,
  section,
}: PlatformControlPanelProps) {
  const formUid = useId();
  const isAr = lang === "ar";
  const dir = isAr ? "rtl" : "ltr";

  const [rootDomain, setRootDomain] = useState<string>(() => resolveDefaultCloudDomain());
  const [mainTabState, setMainTab] = useState<"tenants" | "issue" | "audit" | "license" | "billing" | "master-settings" | "landing-cms" | "cms">("tenants");
  // When embedded in the Platform Console shell, the sidebar controls which section is shown.
  const mainTab = section ?? mainTabState;
  const [tenants, setTenants] = useState<ControlPanelTenantItem[]>([]);
  const [loadingTenants, setLoadingTenants] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [planFilter, setPlanFilter] = useState<string>("all");

  // Selected tenant detail
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<"lifecycle" | "devices" | "users" | "history">("lifecycle");
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [detailTenant, setDetailTenant] = useState<ControlPanelTenantItem | null>(null);
  const [devices, setDevices] = useState<ControlPanelDeviceItem[]>([]);
  const [users, setUsers] = useState<ControlPanelUserItem[]>([]);
  const [rotatedKeys, setRotatedKeys] = useState<RotatedKeyItem[]>([]);
  const [tenantAuditLogs, setTenantAuditLogs] = useState<ControlPanelAuditItem[]>([]);

  // Lifecycle config form state
  const [editPlan, setEditPlan] = useState<LicensePlanId>("enterprise");
  const [editMaxSeats, setEditMaxSeats] = useState("7");
  const [editWinPerUser, setEditWinPerUser] = useState("1");
  const [editAndroidPerUser, setEditAndroidPerUser] = useState("1");
  const [editMaxBranches, setEditMaxBranches] = useState("3");
  const [editMaxLanSeats, setEditMaxLanSeats] = useState("10");
  const [editHwid, setEditHwid] = useState("*");
  const [editAllowedModes, setEditAllowedModes] = useState<Array<"local" | "lan" | "cloud">>([
    "local",
    "lan",
    "cloud",
  ]);
  const [editExpiresAt, setEditExpiresAt] = useState("2027-12-31");
  const [rotateGraceHours, setRotateGraceHours] = useState("0");
  const [rotateImmediateRevoke, setRotateImmediateRevoke] = useState(true);
  const [rotateResetAdminPass, setRotateResetAdminPass] = useState(false);
  const [rotatedResult, setRotatedResult] = useState<IssuedSuperadminLicenseView | null>(null);

  // Temp password banner on user password reset
  const [tempPasswordBanner, setTempPasswordBanner] = useState<{
    email: string;
    password: string;
  } | null>(null);

  // New tenant issuance form
  const [newCompanyName, setNewCompanyName] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newSlugTouched, setNewSlugTouched] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState("");
  const [newAdminEmailTouched, setNewAdminEmailTouched] = useState(false);
  const [newPlan, setNewPlan] = useState<LicensePlanId>("enterprise");
  const [newExpiresAt, setNewExpiresAt] = useState("2027-12-31");
  const [newHwid, setNewHwid] = useState("*");
  const [newAllowedModes, setNewAllowedModes] = useState<Array<"local" | "lan" | "cloud">>([
    "local",
    "lan",
    "cloud",
  ]);
  const [newMaxUsers, setNewMaxUsers] = useState("7");
  const [newWinPerUser, setNewWinPerUser] = useState("1");
  const [newAndroidPerUser, setNewAndroidPerUser] = useState("1");
  const [newMaxBranches, setNewMaxBranches] = useState("3");
  const [newMaxLanSeats, setNewMaxLanSeats] = useState("10");
  const [newProvisionTenant, setNewProvisionTenant] = useState(true);
  const [issuing, setIssuing] = useState(false);
  const [issuedResult, setIssuedResult] = useState<IssuedSuperadminLicenseView | null>(null);

  // Platform License Status & Activation tab
  const [licenseStatus, setLicenseStatus] = useState<LicenseStatusData | null>(null);
  const [loadingLicenseStatus, setLoadingLicenseStatus] = useState(false);
  const [licenseStatusError, setLicenseStatusError] = useState<string | null>(null);
  const [activationPayloadText, setActivationPayloadText] = useState("");
  const [activatingLicense, setActivatingLicense] = useState(false);

  // Platform audit feed
  const [platformAuditLogs, setPlatformAuditLogs] = useState<ControlPanelAuditItem[]>([]);
  const [auditSearch, setAuditSearch] = useState("");
  const [auditEntityFilter, setAuditEntityFilter] = useState("ALL");
  const [auditTenantFilter, setAuditTenantFilter] = useState("");
  const [auditPage, setAuditPage] = useState(1);
  const [auditPagination, setAuditPagination] = useState<{ page: number; pageSize: number; total: number; totalPages: number }>({
    page: 1,
    pageSize: 50,
    total: 0,
    totalPages: 1,
  });
  const [auditSource, setAuditSource] = useState<string>("");
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Confirm modal & busy state
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);
  const [confirmReason, setConfirmReason] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string) => {
      onToast?.(msg);
    },
    [onToast]
  );

  const handleCopy = useCallback(
    async (text: string | null | undefined, id: string, label: string) => {
      if (!text) return;
      const ok = await copySafe(text);
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId((p) => (p === id ? null : p)), 2000);
        notify(isAr ? `✅ تم نسخ ${label}` : `✅ Copied ${label}`);
      } else {
        notify(isAr ? "تعذر النسخ التلقائي" : "Copy failed");
      }
    },
    [isAr, notify]
  );

  const fetchTenantsRequest = useCallback(async () => {
    return safeFetchJson<{
      success?: boolean;
      rootDomain?: string;
      tenants?: ControlPanelTenantItem[];
      error?: string;
    }>("/api/control-panel/tenants", {
      cache: "no-store",
      credentials: "include",
    });
  }, []);

  const loadTenants = useCallback(async () => {
    setLoadingTenants(true);
    setListError(null);
    try {
      const res = await fetchTenantsRequest();
      if (!res.ok || !res.data?.success) {
        setListError(
          res.data?.error ||
            (isAr ? "تعذر تحميل بيانات لوحة التحكم" : "Failed to load control panel tenants")
        );
        return;
      }
      if (typeof res.data.rootDomain === "string" && res.data.rootDomain.trim()) {
        setRootDomain(res.data.rootDomain.trim());
      }
      setTenants(Array.isArray(res.data.tenants) ? res.data.tenants : []);
    } finally {
      setLoadingTenants(false);
    }
  }, [fetchTenantsRequest, isAr]);

  const loadTenantDetail = useCallback(
    async (slug: string) => {
      setLoadingDetail(true);
      try {
        const res = await safeFetchJson<{
          success?: boolean;
          tenant?: ControlPanelTenantItem;
          devices?: ControlPanelDeviceItem[];
          users?: ControlPanelUserItem[];
          rotatedKeys?: RotatedKeyItem[];
          auditLogs?: ControlPanelAuditItem[];
          error?: string;
        }>(`/api/control-panel/tenants/${encodeURIComponent(slug)}`, {
          cache: "no-store",
          credentials: "include",
        });
        if (!res.ok || !res.data?.success || !res.data.tenant) {
          notify(res.data?.error || (isAr ? "تعذر تحميل تفاصيل المنشأة" : "Failed to load tenant"));
          return;
        }
        const t = res.data.tenant;
        setDetailTenant(t);
        setDevices(res.data.devices || []);
        setUsers(res.data.users || []);
        setRotatedKeys(res.data.rotatedKeys || []);
        setTenantAuditLogs(res.data.auditLogs || []);
        setEditPlan(
          (["enterprise", "pro", "starter"].includes(t.plan) ? t.plan : "enterprise") as LicensePlanId
        );
        setEditMaxSeats(String(t.maxSeats || 7));
        setEditExpiresAt(formatDateShort(t.expiresAt) !== "—" ? formatDateShort(t.expiresAt) : "2027-12-31");
        const modes = Array.isArray(t.allowedModes)
          ? t.allowedModes.filter((m): m is "local" | "lan" | "cloud" =>
              ["local", "lan", "cloud"].includes(m)
            )
          : [];
        setEditAllowedModes(modes.length > 0 ? modes : ["local", "lan", "cloud"]);
      } finally {
        setLoadingDetail(false);
      }
    },
    [isAr, notify]
  );

  const fetchAuditRequest = useCallback(async (pageOverride?: number) => {
    const qs = new URLSearchParams();
    if (auditEntityFilter !== "ALL") qs.set("entityType", auditEntityFilter);
    if (auditTenantFilter.trim()) qs.set("slug", auditTenantFilter.trim());
    if (auditSearch.trim()) qs.set("search", auditSearch.trim());
    qs.set("page", String(pageOverride ?? auditPage));
    qs.set("pageSize", "50");
    return safeFetchJson<{
      success?: boolean;
      auditLogs?: ControlPanelAuditItem[];
      pagination?: { page: number; pageSize: number; total: number; totalPages: number };
      source?: string;
    }>(`/api/control-panel/audit?${qs.toString()}`, {
      cache: "no-store",
      credentials: "include",
    });
  }, [auditEntityFilter, auditTenantFilter, auditSearch, auditPage]);

  const loadPlatformAudit = useCallback(async (pageOverride?: number) => {
    setLoadingAudit(true);
    try {
      const res = await fetchAuditRequest(pageOverride);
      if (res.ok && res.data?.success) {
        setPlatformAuditLogs(res.data.auditLogs || []);
        if (res.data.pagination) setAuditPagination(res.data.pagination);
        if (res.data.source) setAuditSource(res.data.source);
      }
    } finally {
      setLoadingAudit(false);
    }
  }, [fetchAuditRequest]);

  useEffect(() => {
    let cancelled = false;
    void fetchTenantsRequest().then((res) => {
      if (cancelled) return;
      if (!res.ok || !res.data?.success) {
        setListError(
          res.data?.error ||
            "تعذر تحميل بيانات لوحة التحكم / Failed to load control panel tenants"
        );
        setLoadingTenants(false);
        return;
      }
      if (typeof res.data.rootDomain === "string" && res.data.rootDomain.trim()) {
        setRootDomain(res.data.rootDomain.trim());
      }
      setTenants(Array.isArray(res.data.tenants) ? res.data.tenants : []);
      setListError(null);
      setLoadingTenants(false);
    });
    return () => {
      cancelled = true;
    };
  }, [fetchTenantsRequest]);

  const fetchLicenseStatusRequest = useCallback(async () => {
    return safeFetchJson<LicenseStatusData & { error?: string }>("/api/licensing/status", {
      cache: "no-store",
      credentials: "include",
    });
  }, []);

  const loadLicenseStatus = useCallback(async () => {
    setLoadingLicenseStatus(true);
    setLicenseStatusError(null);
    try {
      const res = await fetchLicenseStatusRequest();
      if (!res.ok || !res.data) {
        setLicenseStatusError(
          res.data?.error ||
            "تعذر تحميل حالة الترخيص / Failed to load license status"
        );
        return;
      }
      setLicenseStatus(res.data);
    } finally {
      setLoadingLicenseStatus(false);
    }
  }, [fetchLicenseStatusRequest]);

  useEffect(() => {
    if (mainTab !== "license") return;
    let cancelled = false;
    void fetchLicenseStatusRequest().then((res) => {
      if (cancelled) return;
      if (!res.ok || !res.data) {
        setLicenseStatusError(
          res.data?.error ||
            "تعذر تحميل حالة الترخيص / Failed to load license status"
        );
        return;
      }
      setLicenseStatus(res.data);
      setLicenseStatusError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [mainTab, fetchLicenseStatusRequest]);

  useEffect(() => {
    if (mainTab !== "audit") return;
    let cancelled = false;
    void fetchAuditRequest().then((res) => {
      if (cancelled) return;
      if (res.ok && res.data?.success) {
        setPlatformAuditLogs(res.data.auditLogs || []);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [mainTab, fetchAuditRequest]);

  const filteredTenants = useMemo(() => {
    return tenants.filter((t) => {
      if (statusFilter !== "all" && t.effectiveStatus !== statusFilter) return false;
      if (planFilter !== "all" && t.plan.toLowerCase() !== planFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          t.slug.toLowerCase().includes(q) ||
          t.companyName.toLowerCase().includes(q) ||
          (t.adminEmail || "").toLowerCase().includes(q) ||
          (t.licenseId || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [tenants, statusFilter, planFilter, searchQuery]);

  const stats = useMemo(() => {
    return {
      total: tenants.length,
      active: tenants.filter((t) => t.effectiveStatus === "active").length,
      blocked: tenants.filter((t) => t.effectiveStatus !== "active").length,
      devices: tenants.reduce((acc, t) => acc + t.deviceCount, 0),
      users: tenants.reduce((acc, t) => acc + t.userCount, 0),
    };
  }, [tenants]);

  async function handleDownload(slug: string, type: "uas" | "txt") {
    const token = getStoredSessionToken();
    const headers: Record<string, string> = {};
    if (token) headers["x-uas-session-token"] = token;
    const res = await fetch(
      `/api/control-panel/tenants/${encodeURIComponent(slug)}/download?type=${type}`,
      { credentials: "include", headers }
    );
    if (!res.ok) {
      notify(isAr ? "تعذر تنزيل الملف" : "Download failed");
      return;
    }
    const blob = await res.blob();
    const filename = type === "uas" ? `${slug}.uas` : `${slug}.uaskey.txt`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function openConfirm(cfg: ConfirmDialogState) {
    setConfirmReason("");
    setConfirmDialog(cfg);
  }

  async function runConfirmedAction() {
    if (!confirmDialog) return;
    setActionBusy(true);
    try {
      await confirmDialog.onConfirm(confirmReason.trim());
      setConfirmDialog(null);
      setConfirmReason("");
    } finally {
      setActionBusy(false);
    }
  }

  async function executeTenantLifecycle(
    slug: string,
    payload: Record<string, unknown>,
    successMsg: string
  ) {
    const res = await safeFetchJson<{
      success?: boolean;
      error?: string;
      tenantDbSynced?: boolean;
      warnings?: string[];
    }>(
      `/api/control-panel/tenants/${encodeURIComponent(slug)}`,
      {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    );
    if (!res.ok || !res.data?.success) {
      notify(res.data?.error || (isAr ? "فشل تحديث حالة المنشأة" : "Failed to update tenant"));
      return;
    }
    if (res.data.tenantDbSynced === false || (res.data.warnings && res.data.warnings.length > 0)) {
      notify(
        isAr
          ? `⚠️ ${successMsg} — تحذير: تعذر مزامنة قاعدة بيانات المنشأة (${res.data.warnings?.join("; ") || "DB unreachable"})`
          : `⚠️ ${successMsg} — Warning: tenant DB sync failed (${res.data.warnings?.join("; ") || "DB unreachable"})`
      );
    } else {
      notify(successMsg);
    }
    await Promise.all([loadTenants(), loadTenantDetail(slug)]);
  }

  async function executeKeyRotation(slug: string, reason: string) {
    const res = await safeFetchJson<{
      success?: boolean;
      license?: IssuedSuperadminLicenseView;
      error?: string;
      tenantDbSynced?: boolean;
      warnings?: string[];
    }>(`/api/control-panel/tenants/${encodeURIComponent(slug)}/rotate`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan: editPlan,
        maxSeats: Number(editMaxSeats) || 7,
        winPerUser: Math.max(0, Number(editWinPerUser) || 0),
        androidPerUser: Math.max(0, Number(editAndroidPerUser) || 0),
        maxBranches: Math.max(1, Number(editMaxBranches) || 3),
        maxLanSeats: Math.max(1, Number(editMaxLanSeats) || 10),
        hwid: editHwid.trim() || "*",
        allowedModes: editAllowedModes,
        expiresAt: editExpiresAt,
        revokePriorKeyImmediately: rotateImmediateRevoke,
        graceHours: rotateImmediateRevoke ? 0 : Number(rotateGraceHours) || 24,
        resetAdminPassword: rotateResetAdminPass,
        reason,
      }),
    });
    if (!res.ok || !res.data?.success || !res.data.license) {
      notify(res.data?.error || (isAr ? "فشل تدوير المفتاح" : "Key rotation failed"));
      return;
    }
    setRotatedResult(res.data.license);
    if (res.data.tenantDbSynced === false || (res.data.warnings && res.data.warnings.length > 0)) {
      notify(
        isAr
          ? `⚠️ تم إصدار مفتاح جديد (${res.data.license.licenseId}) ولكن تعذر مزامنة قاعدة بيانات المنشأة`
          : `⚠️ Rotated (${res.data.license.licenseId}) — Warning: tenant DB sync failed`
      );
    } else {
      notify(
        isAr
          ? `✅ تم إصدار مفتاح جديد (${res.data.license.licenseId})`
          : `✅ Rotated license key (${res.data.license.licenseId})`
      );
    }
    await Promise.all([loadTenants(), loadTenantDetail(slug)]);
  }

  async function executeDeviceAction(
    slug: string,
    deviceId: string,
    action: "approve" | "suspend" | "revoke" | "reset",
    reason: string
  ) {
    const res = await safeFetchJson<{ success?: boolean; error?: string }>(
      `/api/control-panel/tenants/${encodeURIComponent(slug)}/devices/${encodeURIComponent(deviceId)}`,
      {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason }),
      }
    );
    if (!res.ok || !res.data?.success) {
      notify(res.data?.error || (isAr ? "فشل تحديث الجهاز" : "Device action failed"));
      return;
    }
    notify(isAr ? "✅ تم تحديث حالة الجهاز" : "✅ Device updated");
    await Promise.all([loadTenants(), loadTenantDetail(slug)]);
  }

  async function executeUserAction(
    slug: string,
    user: ControlPanelUserItem,
    action: "revoke_access" | "reactivate" | "reset_password",
    reason: string
  ) {
    const res = await safeFetchJson<{
      success?: boolean;
      temporaryPassword?: string;
      error?: string;
    }>(
      `/api/control-panel/tenants/${encodeURIComponent(slug)}/users/${encodeURIComponent(user.id)}`,
      {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reason }),
      }
    );
    if (!res.ok || !res.data?.success) {
      notify(res.data?.error || (isAr ? "فشل تنفيذ الإجراء على المستخدم" : "User action failed"));
      return;
    }
    if (res.data.temporaryPassword) {
      setTempPasswordBanner({
        email: user.email,
        password: res.data.temporaryPassword,
      });
    }
    notify(isAr ? "✅ تم تحديث صلاحية المستخدم" : "✅ User updated");
    await Promise.all([loadTenants(), loadTenantDetail(slug)]);
  }

  async function handleIssueTenant(e: React.FormEvent) {
    e.preventDefault();
    setIssuing(true);
    try {
      const cleanSlug = newSlug.trim().toLowerCase();
      const res = await safeFetchJson<{
        success?: boolean;
        license?: IssuedSuperadminLicenseView;
        error?: string;
      }>("/api/control-panel/tenants", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: cleanSlug,
          companyName: newCompanyName.trim(),
          adminEmail: newAdminEmail.trim() || `admin@${cleanSlug}.${rootDomain}`,
          plan: newPlan,
          expiresAt: newExpiresAt,
          provisionTenant: newProvisionTenant,
          hwid: newHwid.trim() || "*",
          allowedModes: newAllowedModes,
          maxUsers: Math.max(1, Number(newMaxUsers) || 7),
          winPerUser: Math.max(0, Number(newWinPerUser) || 0),
          androidPerUser: Math.max(0, Number(newAndroidPerUser) || 0),
          maxBranches: Math.max(1, Number(newMaxBranches) || 3),
          maxLanSeats: Math.max(1, Number(newMaxLanSeats) || 10),
        }),
      });
      if (!res.ok || !res.data?.success || !res.data.license) {
        notify(res.data?.error || (isAr ? "فشل إصدار الترخيص" : "Failed to issue license"));
        return;
      }
      setIssuedResult(res.data.license);
      notify(
        isAr
          ? `✅ تم إصدار الترخيص وتجهيز ${res.data.license.workspaceUrl}`
          : `✅ Issued license for ${res.data.license.workspaceUrl}`
      );
      await loadTenants();
    } finally {
      setIssuing(false);
    }
  }

  async function handleActivatePlatformLicense(e: React.FormEvent) {
    e.preventDefault();
    const raw = activationPayloadText.trim();
    if (!raw) {
      notify(isAr ? "يرجى لصق مفتاح UASKEY أو محتوى ملف .uas" : "Paste UASKEY or .uas content first");
      return;
    }
    setActivatingLicense(true);
    try {
      const payload = raw.includes("UASKEY-")
        ? { activationKey: raw }
        : { licenseFileContent: raw };
      const res = await safeFetchJson<{
        success?: boolean;
        error?: string;
      }>("/api/licensing/activate", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.data?.success) {
        notify(res.data?.error || (isAr ? "فشل تفعيل الترخيص" : "License activation failed"));
        return;
      }
      notify(isAr ? "✅ تم تفعيل الترخيص والتحقق من التوقيع بنجاح" : "✅ License activated successfully");
      setActivationPayloadText("");
      await loadLicenseStatus();
    } finally {
      setActivatingLicense(false);
    }
  }

  async function handleReadUasFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setActivationPayloadText(text);
    } catch {
      notify(isAr ? "تعذر قراءة ملف الترخيص" : "Failed to read uploaded license file");
    }
  }

  return (
    <div dir={dir} className="space-y-5 w-full max-w-full overflow-x-hidden text-xs sm:text-sm">
      {!embedded && (
      <>
      {/* Header */}
      <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-600/10 via-emerald-500/5 to-transparent p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-black text-sm sm:text-base">
            <ShieldCheck className="w-5 h-5 shrink-0" />
            <span>
              {isAr
                ? "لوحة التحكم المركزية لمنصة UAS (الحوكمة الكاملة)"
                : "UAS Platform Control Panel (Full Governance Suite)"}
            </span>
          </div>
          <p className="text-[11px] sm:text-xs text-slate-600 dark:text-slate-300">
            {isAr
              ? "إدارة دورة حياة التراخيص وتدوير مفاتيح Ed25519 والتحكم بالأجهزة وجلسات المستخدمين وسجل التدقيق الشامل."
              : "Lifecycle governance, Ed25519 key rotation, device trust/revocation, user session termination, and platform audit trail."}
          </p>
        </div>

        {showStandaloneLinks && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Link
              href="/control-panel"
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-emerald-600 text-white font-bold text-xs hover:bg-emerald-700 transition"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{isAr ? "فتح لوحة التحكم المستقلة" : "Open /control-panel"}</span>
            </Link>
          </div>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <div className="text-[11px] text-slate-500">{isAr ? "إجمالي المنشآت" : "Total Tenants"}</div>
          <div className="text-xl font-black mt-1 tabular-nums">{stats.total}</div>
        </div>
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <div className="text-[11px] text-slate-500">{isAr ? "تراخيص نشطة" : "Active Licenses"}</div>
          <div className="text-xl font-black mt-1 text-emerald-600 tabular-nums">{stats.active}</div>
        </div>
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <div className="text-[11px] text-slate-500">{isAr ? "معلّق / ملغى / منتهي" : "Blocked / Expired"}</div>
          <div className="text-xl font-black mt-1 text-rose-600 tabular-nums">{stats.blocked}</div>
        </div>
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5">
          <div className="text-[11px] text-slate-500">{isAr ? "الأجهزة المسجلة" : "Registered Devices"}</div>
          <div className="text-xl font-black mt-1 text-indigo-600 tabular-nums">{stats.devices}</div>
        </div>
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 col-span-2 sm:col-span-1">
          <div className="text-[11px] text-slate-500">{isAr ? "مستخدمو المنشآت" : "Tenant Users"}</div>
          <div className="text-xl font-black mt-1 tabular-nums">{stats.users}</div>
        </div>
      </div>

      {/* Main Switcher */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
        <button
          type="button"
          onClick={() => {
            setMainTab("tenants");
            setSelectedSlug(null);
          }}
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "tenants"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Building2 className="w-4 h-4" />
          <span>{isAr ? "المنشآت والحوكمة" : "Tenants & Governance"}</span>
        </button>

        <button
          type="button"
          onClick={() => setMainTab("issue")}
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "issue"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Plus className="w-4 h-4" />
          <span>{isAr ? "إصدار ترخيص منشأة" : "Issue New License"}</span>
        </button>

        <button
          type="button"
          onClick={() => setMainTab("audit")}
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "audit"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <History className="w-4 h-4" />
          <span>{isAr ? "سجل التدقيق الشامل" : "Platform Audit Log"}</span>
        </button>

        <button
          type="button"
          onClick={() => setMainTab("license")}
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "license"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <CheckCircle2 className="w-4 h-4" />
          <span>{isAr ? "حالة وتفعيل الترخيص" : "Status & Activation"}</span>
        </button>
        <button
          type="button"
          onClick={() => setMainTab("billing")}
          data-testid="control-panel-billing-tab"
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "billing"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Sliders className="w-4 h-4" />
          <span>{isAr ? "الاشتراكات والأسعار" : "Billing & Pricing"}</span>
        </button>
        <button
          type="button"
          onClick={() => setMainTab("master-settings")}
          data-testid="control-panel-master-settings-tab"
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "master-settings" || mainTab === "cms"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Sliders className="w-4 h-4" />
          <span>{isAr ? "الإعدادات الرئيسية للمنصة" : "Master Settings"}</span>
        </button>
        <button
          type="button"
          onClick={() => setMainTab("landing-cms")}
          data-testid="control-panel-landing-cms-tab"
          className={`min-h-[40px] px-4 rounded-xl font-extrabold text-xs inline-flex items-center gap-2 transition ${
            mainTab === "landing-cms"
              ? "bg-emerald-600 text-white shadow-xs"
              : "card-surface border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          }`}
        >
          <Globe className="w-4 h-4" />
          <span>{isAr ? "استوديو الواجهة والسياسات" : "Landing CMS Studio"}</span>
        </button>
      </div>

      </>
      )}

      {(mainTab === "master-settings" || mainTab === "cms") && (
        <CmsMasterSettingsSection key="cp-ms" mode="master-settings" lang={lang} onToastAction={onToast} />
      )}
      {mainTab === "landing-cms" && (
        <CmsMasterSettingsSection key="cp-lcms" mode="landing-cms" lang={lang} onToastAction={onToast} />
      )}

      {/* TAB 1: TENANTS LIST OR TENANT DETAIL */}
      {mainTab === "tenants" && !selectedSlug && (
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input id={`${formUid}-f11`} name="search_field_11" aria-label="بحث"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isAr ? "بحث بالاسم، النطاق، البريد، أو رقم الترخيص..." : "Search company, slug, email, license ID..."}
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent ps-9 pe-3 py-1.5 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select id={`${formUid}-f12`} name="select_field_12" aria-label="اختيار قيمة"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-bold"
              >
                <option value="all">{isAr ? "كل الحالات" : "All Statuses"}</option>
                <option value="active">{isAr ? "نشط" : "Active"}</option>
                <option value="suspended">{isAr ? "معلّق" : "Suspended"}</option>
                <option value="revoked">{isAr ? "ملغى" : "Revoked"}</option>
                <option value="expired">{isAr ? "منتهي" : "Expired"}</option>
              </select>

              <select id={`${formUid}-f13`} name="select_field_13" aria-label="اختيار قيمة"
                value={planFilter}
                onChange={(e) => setPlanFilter(e.target.value)}
                className="min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-bold"
              >
                <option value="all">{isAr ? "كل الباقات" : "All Plans"}</option>
                <option value="enterprise">Enterprise</option>
                <option value="pro">Pro</option>
                <option value="starter">Starter</option>
              </select>

              <button
                type="button"
                onClick={() => void loadTenants()}
                disabled={loadingTenants}
                className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 text-xs font-bold"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingTenants ? "animate-spin" : ""}`} />
                <span>{isAr ? "تحديث" : "Refresh"}</span>
              </button>
            </div>
          </div>

          {listError && (
            <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300">
              {listError}
            </div>
          )}

          {loadingTenants && tenants.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{isAr ? "جاري تحميل المنشآت..." : "Loading tenants..."}</span>
            </div>
          ) : filteredTenants.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              {isAr ? "لا توجد منشآت مطابقة للبحث." : "No matching tenants found."}
            </div>
          ) : (
            <>
              {/* Mobile Cards */}
              <div className="grid grid-cols-1 gap-3 md:hidden">
                {filteredTenants.map((t) => (
                  <div
                    key={t.slug}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 p-3.5 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center overflow-hidden shrink-0">
                          {t.logoUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={t.logoUrl} alt={t.companyName} className="w-full h-full object-contain p-0.5" />
                          ) : (
                            <Building2 className="w-4 h-4 text-emerald-600" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="font-black text-sm truncate">{t.companyName}</div>
                          <div dir="ltr" className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400 truncate">
                            {t.workspaceUrl?.replace(/^https?:\/\//i, "") || `${t.slug}.${rootDomain}`}
                          </div>
                        </div>
                      </div>
                      <StatusBadge status={t.effectiveStatus} isAr={isAr} />
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <span className="text-slate-400 block">{isAr ? "الباقة" : "Plan"}</span>
                        <span className="font-bold uppercase">{t.plan}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">{isAr ? "المقاعد" : "Seats"}</span>
                        <span className="font-bold tabular-nums">{t.maxSeats}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">{isAr ? "الأجهزة / المستخدمون" : "Dev / Users"}</span>
                        <span className="font-bold tabular-nums">{t.deviceCount} / {t.userCount}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSlug(t.slug);
                        setDetailTab("lifecycle");
                        setRotatedResult(null);
                        setTempPasswordBanner(null);
                        void loadTenantDetail(t.slug);
                      }}
                      className="w-full min-h-[40px] rounded-xl bg-emerald-600 text-white font-bold text-xs flex items-center justify-center gap-1.5"
                    >
                      <Sliders className="w-3.5 h-3.5" />
                      <span>{isAr ? "إدارة الحوكمة والأجهزة والمستخدمين" : "Manage Tenant Governance"}</span>
                    </button>
                  </div>
                ))}
              </div>

              {/* Desktop Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                      <th className="py-2.5 px-3 text-start font-bold">{isAr ? "المنشأة" : "Tenant"}</th>
                      <th className="py-2.5 px-3 text-start font-bold">{isAr ? "الحالة" : "Status"}</th>
                      <th className="py-2.5 px-3 text-start font-bold">{isAr ? "الباقة والمقاعد" : "Plan & Seats"}</th>
                      <th className="py-2.5 px-3 text-start font-bold">{isAr ? "الترخيص والانتهاء" : "License & Expiry"}</th>
                      <th className="py-2.5 px-3 text-start font-bold">{isAr ? "الأجهزة / المستخدمون" : "Devices / Users"}</th>
                      <th className="py-2.5 px-3 text-end font-bold">{isAr ? "التحكم" : "Control"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                    {filteredTenants.map((t) => (
                      <tr key={t.slug} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center overflow-hidden shrink-0">
                              {t.logoUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={t.logoUrl} alt={t.companyName} className="w-full h-full object-contain p-0.5" />
                              ) : (
                                <Building2 className="w-4 h-4 text-emerald-600" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold">{t.companyName}</div>
                              <div dir="ltr" className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                                {t.workspaceUrl?.replace(/^https?:\/\//i, "") || `${t.slug}.${rootDomain}`}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex flex-col items-start gap-1">
                            <StatusBadge status={t.effectiveStatus} isAr={isAr} />
                            {t.dbHealth === "unreachable" && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 text-[10px] font-bold">
                                ⚠ DB
                              </span>
                            )}
                            {t.primaryCustomDomain && (
                              <span dir="ltr" className="text-[10px] font-mono text-sky-700 dark:text-sky-300">
                                {t.primaryCustomDomain}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-bold uppercase text-[10px]">
                            {t.plan}
                          </span>
                          <span className="ms-2 font-mono text-[11px] text-slate-500">
                            {t.maxSeats} {isAr ? "مقاعد" : "seats"}
                          </span>
                        </td>
                        <td className="py-3 px-3 font-mono text-[11px]">
                          <div>{t.licenseId || "—"}</div>
                          <div className="text-slate-400">{formatDateShort(t.expiresAt)}</div>
                        </td>
                        <td className="py-3 px-3 tabular-nums font-bold">
                          <span>{t.activeDeviceCount}/{t.deviceCount} {isAr ? "أجهزة" : "dev"}</span>
                          <span className="mx-1.5 text-slate-300">·</span>
                          <span>{t.activeUserCount}/{t.userCount} {isAr ? "مستخدم" : "usr"}</span>
                        </td>
                        <td className="py-3 px-3 text-end">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSlug(t.slug);
                                setDetailTab("lifecycle");
                                setRotatedResult(null);
                                setTempPasswordBanner(null);
                                void loadTenantDetail(t.slug);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] inline-flex items-center gap-1"
                            >
                              <Sliders className="w-3.5 h-3.5" />
                              <span>{isAr ? "إدارة" : "Manage"}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* TENANT DETAIL GOVERNANCE CONSOLE */}
      {mainTab === "tenants" && selectedSlug && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                setSelectedSlug(null);
                setDetailTenant(null);
              }}
              className="min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold inline-flex items-center gap-1.5"
            >
              <ChevronRight className={`w-4 h-4 ${isAr ? "" : "rotate-180"}`} />
              <span>{isAr ? "العودة لقائمة المنشآت" : "Back to Tenants"}</span>
            </button>

            {detailTenant && (
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={detailTenant.effectiveStatus} isAr={isAr} />
                <button
                  type="button"
                  onClick={() => void handleDownload(detailTenant.slug, "uas")}
                  className="min-h-[36px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>.uas</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownload(detailTenant.slug, "txt")}
                  className="min-h-[36px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>.uaskey.txt</span>
                </button>
                {detailTenant.uaskey && (
                  <button
                    type="button"
                    onClick={() => void handleCopy(detailTenant.uaskey, `det-${detailTenant.slug}`, "UASKEY")}
                    className="min-h-[36px] px-3 rounded-xl bg-emerald-600 text-white text-xs font-bold inline-flex items-center gap-1"
                  >
                    {copiedId === `det-${detailTenant.slug}` ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{isAr ? "نسخ المفتاح" : "Copy Key"}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {loadingDetail && !detailTenant ? (
            <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
              <span>{isAr ? "جاري تحميل لوحة حوكمة المنشأة..." : "Loading tenant governance..."}</span>
            </div>
          ) : detailTenant ? (
            <>
              {/* Tenant Banner */}
              <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 flex items-center justify-center overflow-hidden shrink-0">
                    {detailTenant.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={detailTenant.logoUrl} alt={detailTenant.companyName} className="w-full h-full object-contain p-1" />
                    ) : (
                      <Building2 className="w-6 h-6 text-emerald-600" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-base font-black truncate">{detailTenant.companyName}</h2>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                      <span dir="ltr" className="font-mono text-emerald-600 dark:text-emerald-400">
                        {detailTenant.workspaceUrl}
                      </span>
                      <span>·</span>
                      <span dir="ltr" className="font-mono">{detailTenant.licenseId || "NO-LICENSE"}</span>
                      <span>·</span>
                      <span>{isAr ? `ينتهي ${formatDateShort(detailTenant.expiresAt)}` : `Expires ${formatDateShort(detailTenant.expiresAt)}`}</span>
                    </div>
                    {detailTenant.governanceReason && (
                      <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                        {isAr ? "سبب الحالة:" : "Reason:"} {detailTenant.governanceReason}
                      </div>
                    )}
                  </div>
                </div>

                {/* Quick Lifecycle Action Buttons + Super-Admin Logo Upload */}
                <div className="flex flex-wrap items-center gap-2">
                  <label className="min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer">
                    {uploadingLogo ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    <span>{isAr ? "رفع شعار المنشأة" : "Upload Logo"}</span>
                    <input id="fld-platformcontrolpanel-1" name="fld_platformcontrolpanel_2"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={uploadingLogo}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file || !detailTenant) return;
                        setUploadingLogo(true);
                        try {
                          const fd = new FormData();
                          fd.append("file", file);
                          const token = getStoredSessionToken();
                          const res = await fetch(`/api/control-panel/tenants/${encodeURIComponent(detailTenant.slug)}/logo`, {
                            method: "POST",
                            body: fd,
                            credentials: "same-origin",
                            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                          });
                          const data = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(data.error || "Upload failed");
                          onToast?.(isAr ? "✅ تم تحديث شعار المنشأة بنجاح" : "✅ Tenant logo updated");
                          await loadTenantDetail(detailTenant.slug);
                          await loadTenants();
                        } catch (err) {
                          onToast?.(err instanceof Error ? err.message : (isAr ? "تعذر رفع الشعار" : "Failed to upload logo"));
                        } finally {
                          setUploadingLogo(false);
                        }
                      }}
                    />
                  </label>
                  {detailTenant.effectiveStatus !== "active" && (
                    <button
                      type="button"
                      onClick={() =>
                        openConfirm({
                          title: isAr ? "إعادة تفعيل المنشأة والترخيص" : "Reactivate Tenant License",
                          message: isAr
                            ? `هل تريد إعادة تفعيل ترخيص المنشأة (${detailTenant.companyName}) وإزالة الحظر؟`
                            : `Reactivate license and workspace access for ${detailTenant.companyName}?`,
                          tone: "primary",
                          onConfirm: async (reason) => {
                            await executeTenantLifecycle(
                              detailTenant.slug,
                              { action: "reactivate", reason },
                              isAr ? "✅ تم إعادة تفعيل المنشأة" : "✅ Tenant reactivated"
                            );
                          },
                        })
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{isAr ? "إعادة تفعيل" : "Reactivate"}</span>
                    </button>
                  )}

                  {detailTenant.effectiveStatus === "active" && (
                    <button
                      type="button"
                      onClick={() =>
                        openConfirm({
                          title: isAr ? "تعليق ترخيص المنشأة" : "Suspend Tenant License",
                          message: isAr
                            ? `سيؤدي التعليق إلى إيقاف التحقق السحابي والمحلي ومنع الدخول لمنشأة (${detailTenant.companyName}).`
                            : `Suspending ${detailTenant.companyName} blocks online/LAN/offline verification and sign-in immediately.`,
                          tone: "warning",
                          requireReason: true,
                          reasonLabel: isAr ? "سبب التعليق" : "Suspension reason",
                          onConfirm: async (reason) => {
                            await executeTenantLifecycle(
                              detailTenant.slug,
                              { action: "suspend", reason },
                              isAr ? "⏸️ تم تعليق المنشأة" : "⏸️ Tenant suspended"
                            );
                          },
                        })
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Ban className="w-3.5 h-3.5" />
                      <span>{isAr ? "تعليق مؤقت" : "Suspend"}</span>
                    </button>
                  )}

                  {detailTenant.effectiveStatus !== "revoked" && (
                    <button
                      type="button"
                      onClick={() =>
                        openConfirm({
                          title: isAr ? "إلغاء ترخيص المنشأة نهائياً" : "Revoke Tenant License",
                          message: isAr
                            ? `سيتم إلغاء الترخيص وإرسال أمر مسح الجلسات لجميع أجهزة (${detailTenant.companyName}).`
                            : `Revoking ${detailTenant.companyName} permanently disables the license and triggers credential wipe on connected devices.`,
                          tone: "danger",
                          requireReason: true,
                          reasonLabel: isAr ? "سبب الإلغاء" : "Revocation reason",
                          onConfirm: async (reason) => {
                            await executeTenantLifecycle(
                              detailTenant.slug,
                              { action: "revoke", reason },
                              isAr ? "⛔ تم إلغاء الترخيص" : "⛔ Tenant revoked"
                            );
                          },
                        })
                      }
                      className="min-h-[38px] px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>{isAr ? "إلغاء الترخيص" : "Revoke"}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Detail Sub-Tabs */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setDetailTab("lifecycle")}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 ${
                    detailTab === "lifecycle"
                      ? "bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
                      : "card-surface border border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>{isAr ? "الترخيص وتدوير المفاتيح" : "License & Key Rotation"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab("devices")}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 ${
                    detailTab === "devices"
                      ? "bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
                      : "card-surface border border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <Laptop className="w-3.5 h-3.5" />
                  <span>
                    {isAr ? `الأجهزة المسجلة (${devices.length})` : `Devices (${devices.length})`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab("users")}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 ${
                    detailTab === "users"
                      ? "bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
                      : "card-surface border border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>
                    {isAr ? `المستخدمون والجلسات (${users.length})` : `Users (${users.length})`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailTab("history")}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 ${
                    detailTab === "history"
                      ? "bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
                      : "card-surface border border-slate-200 dark:border-slate-700"
                  }`}
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>{isAr ? "سجل عمليات المنشأة" : "Tenant Audit Trail"}</span>
                </button>
              </div>

              {/* DETAIL TAB 1: LICENSE LIFECYCLE & KEY ROTATION */}
              {detailTab === "lifecycle" && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Plan, Seat Quota & Expiry Management */}
                  <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                    <h3 className="font-black text-sm flex items-center gap-2">
                      <Sliders className="w-4 h-4 text-emerald-600" />
                      <span>{isAr ? "الباقة والمقاعد وتاريخ الانتهاء" : "Plan, Seat Quota & Expiration"}</span>
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label htmlFor={`${formUid}-f1`} className="block text-[11px] font-bold mb-1">
                          {isAr ? "الباقة" : "Plan"}
                        </label>
                        <select id={`${formUid}-f1`} name="select_field_1"
                          value={editPlan}
                          onChange={(e) => setEditPlan(e.target.value as LicensePlanId)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-bold"
                        >
                          <option value="enterprise">Enterprise</option>
                          <option value="pro">Pro</option>
                          <option value="starter">Starter</option>
                        </select>
                      </div>

                      <div>
                        <label htmlFor={`${formUid}-f2`} className="block text-[11px] font-bold mb-1">
                          {isAr ? "حد المقاعد (المستخدمون)" : "Max Seats"}
                        </label>
                        <input id={`${formUid}-f2`} name="number_field_2"
                          type="number"
                          min={1}
                          max={10000}
                          value={editMaxSeats}
                          onChange={(e) => setEditMaxSeats(e.target.value)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
                        />
                      </div>

                      <div>
                        <label htmlFor={`${formUid}-f3`} className="block text-[11px] font-bold mb-1">
                          {isAr ? "تاريخ الانتهاء" : "Expires At"}
                        </label>
                        <input id={`${formUid}-f3`} name="date_field_3"
                          type="date"
                          dir="ltr"
                          value={editExpiresAt}
                          onChange={(e) => setEditExpiresAt(e.target.value)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor={`${formUid}-edit-hwid`} className="block text-[11px] font-bold mb-1">
                          {isAr ? "ربط HWID / رمز الطلب" : "HWID Lock / Request Code"}
                        </label>
                        <input
                          id={`${formUid}-edit-hwid`}
                          name="editHwid"
                          type="text"
                          dir="ltr"
                          value={editHwid}
                          onChange={(e) => setEditHwid(e.target.value)}
                          placeholder="* or REQ-..."
                          className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label htmlFor={`${formUid}-edit-branches`} className="block text-[11px] font-bold mb-1">
                            {isAr ? "الفروع" : "Branches"}
                          </label>
                          <input
                            id={`${formUid}-edit-branches`}
                            name="editMaxBranches"
                            type="number"
                            min={1}
                            max={1000}
                            value={editMaxBranches}
                            onChange={(e) => setEditMaxBranches(e.target.value)}
                            className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 text-xs font-mono"
                          />
                        </div>
                        <div>
                          <label htmlFor={`${formUid}-edit-lan-seats`} className="block text-[11px] font-bold mb-1">
                            {isAr ? "مقاعد LAN" : "LAN Seats"}
                          </label>
                          <input
                            id={`${formUid}-edit-lan-seats`}
                            name="editMaxLanSeats"
                            type="number"
                            min={1}
                            max={10000}
                            value={editMaxLanSeats}
                            onChange={(e) => setEditMaxLanSeats(e.target.value)}
                            className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 text-xs font-mono"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
                      <div>
                        <label htmlFor={`${formUid}-edit-win`} className="block text-[11px] font-bold mb-1">
                          {isAr ? "ويندوز/مستخدم" : "Win/User"}
                        </label>
                        <input
                          id={`${formUid}-edit-win`}
                          name="editWinPerUser"
                          type="number"
                          min={0}
                          max={10}
                          value={editWinPerUser}
                          onChange={(e) => setEditWinPerUser(e.target.value)}
                          className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label htmlFor={`${formUid}-edit-android`} className="block text-[11px] font-bold mb-1">
                          {isAr ? "أندرويد/مستخدم" : "Android/User"}
                        </label>
                        <input
                          id={`${formUid}-edit-android`}
                          name="editAndroidPerUser"
                          type="number"
                          min={0}
                          max={10}
                          value={editAndroidPerUser}
                          onChange={(e) => setEditAndroidPerUser(e.target.value)}
                          className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2 text-xs font-mono"
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-3 flex flex-wrap gap-2">
                        {CP_RUNTIME_MODES.map((m) => (
                          <label
                            key={m.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold cursor-pointer"
                          >
                            <input
                              id={`${formUid}-edit-mode-${m.id}`}
                              name={`editAllowedMode_${m.id}`}
                              type="checkbox"
                              checked={editAllowedModes.includes(m.id)}
                              onChange={() =>
                                setEditAllowedModes((prev) =>
                                  prev.includes(m.id)
                                    ? prev.length > 1
                                      ? prev.filter((x) => x !== m.id)
                                      : prev
                                    : [...prev, m.id]
                                )
                              }
                              className="rounded border-slate-300"
                            />
                            <span>{m.id.toUpperCase()}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openConfirm({
                            title: isAr ? "حفظ تعديل الباقة والمقاعد" : "Update Plan & Seat Quota",
                            message: isAr
                              ? `تحديث الترخيص إلى باقة (${editPlan}) بحد (${editMaxSeats}) مقاعد وانتهاء (${editExpiresAt}) وإعادة التوقيع؟`
                              : `Update plan to ${editPlan}, maxSeats=${editMaxSeats}, expiresAt=${editExpiresAt} and re-sign .uas?`,
                            tone: "primary",
                            onConfirm: async (reason) => {
                              await executeTenantLifecycle(
                                detailTenant.slug,
                                {
                                  action: "update_config",
                                  plan: editPlan,
                                  maxSeats: Number(editMaxSeats) || 7,
                                  allowedModes: editAllowedModes,
                                  expiresAt: editExpiresAt,
                                  reason,
                                },
                                isAr ? "✅ تم تحديث إعدادات الترخيص" : "✅ License config updated"
                              );
                            },
                          })
                        }
                        className="min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs"
                      >
                        {isAr ? "حفظ وتحديث الترخيص" : "Save & Re-Sign Config"}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          openConfirm({
                            title: isAr ? "وسم الترخيص كمنتهي الصلاحية" : "Mark License Expired",
                            message: isAr
                              ? `سيتم تحويل حالة المنشأة (${detailTenant.companyName}) إلى منتهي الصلاحية.`
                              : `Mark ${detailTenant.companyName} license as EXPIRED?`,
                            tone: "warning",
                            onConfirm: async (reason) => {
                              await executeTenantLifecycle(
                                detailTenant.slug,
                                { action: "expire", reason },
                                isAr ? "تم تحديث الحالة إلى منتهي" : "Marked expired"
                              );
                            },
                          })
                        }
                        className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold"
                      >
                        {isAr ? "وسم كمنتهي" : "Mark Expired"}
                      </button>
                    </div>
                  </div>

                  {/* Regenerate / Rotate Ed25519 License Key */}
                  <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
                    <h3 className="font-black text-sm flex items-center gap-2">
                      <RotateCcw className="w-4 h-4 text-indigo-600" />
                      <span>{isAr ? "تدوير وإعادة توليد مفتاح الترخيص" : "Regenerate / Rotate Ed25519 Key"}</span>
                    </h3>

                    <div className="space-y-2.5 text-xs">
                      <label className="flex items-center gap-2 font-semibold cursor-pointer">
                        <input id={`${formUid}-f14`} name="checkbox_field_14"
                          type="checkbox"
                          checked={rotateImmediateRevoke}
                          onChange={(e) => setRotateImmediateRevoke(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        <span>
                          {isAr
                            ? "إلغاء فوري للمفتاح السابق عند التدوير"
                            : "Immediately revoke prior license key on rotation"}
                        </span>
                      </label>

                      {!rotateImmediateRevoke && (
                        <div>
                          <label htmlFor={`${formUid}-f4`} className="block text-[11px] font-bold mb-1">
                            {isAr ? "فترة سماح المفتاح السابق (ساعات)" : "Prior Key Grace Period (hours)"}
                          </label>
                          <input id={`${formUid}-f4`} name="number_field_4"
                            type="number"
                            min={1}
                            max={720}
                            value={rotateGraceHours}
                            onChange={(e) => setRotateGraceHours(e.target.value)}
                            className="w-36 min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
                          />
                        </div>
                      )}

                      <label className="flex items-center gap-2 font-semibold cursor-pointer">
                        <input id={`${formUid}-f15`} name="checkbox_field_15"
                          type="checkbox"
                          checked={rotateResetAdminPass}
                          onChange={(e) => setRotateResetAdminPass(e.target.checked)}
                          className="rounded border-slate-300"
                        />
                        <span>
                          {isAr
                            ? "توليد كلمة مرور جديدة لمدير المنشأة وتضمينها"
                            : "Also reset tenant admin password"}
                        </span>
                      </label>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        openConfirm({
                          title: isAr ? "تأكيد تدوير مفتاح الترخيص" : "Confirm License Key Rotation",
                          message: isAr
                            ? `سيتم إصدار رقم ترخيص جديد وتوقيع Ed25519 محدث لمنشأة (${detailTenant.companyName}).`
                            : `Issue a new License ID and Ed25519-signed key for ${detailTenant.companyName}?`,
                          tone: "warning",
                          requireReason: true,
                          reasonLabel: isAr ? "سبب التدوير" : "Rotation reason",
                          onConfirm: async (reason) => {
                            await executeKeyRotation(detailTenant.slug, reason);
                          },
                        })
                      }
                      className="min-h-[42px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs inline-flex items-center gap-2"
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>{isAr ? "إصدار وتدوير المفتاح الآن" : "Rotate License Key Now"}</span>
                    </button>

                    {rotatedResult && (
                      <div className="rounded-xl border border-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30 p-3 space-y-2 text-xs">
                        <div className="font-black text-emerald-800 dark:text-emerald-300">
                          {isAr ? "المفتاح الجديد:" : "New Rotated License:"} {rotatedResult.licenseId}
                        </div>
                        {rotatedResult.adminPassword && (
                          <div className="font-mono text-[11px]">
                            {isAr ? "كلمة المرور:" : "Password:"} {rotatedResult.adminPassword}
                          </div>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleCopy(rotatedResult.uaskey, "rot-key", "UASKEY")}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-[11px] inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" />
                            <span>{isAr ? "نسخ UASKEY" : "Copy UASKEY"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownload(detailTenant.slug, "uas")}
                            className="px-2.5 py-1.5 rounded-lg border border-emerald-600/40 font-bold text-[11px]"
                          >
                            .uas
                          </button>
                        </div>
                      </div>
                    )}

                    {rotatedKeys.length > 0 && (
                      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                        <div className="text-[11px] font-bold text-slate-500">
                          {isAr ? "سجل المفاتيح المدورة السابقة:" : "Prior Rotated Keys:"}
                        </div>
                        <div className="space-y-1 max-h-36 overflow-y-auto">
                          {rotatedKeys.map((rk) => (
                            <div
                              key={`${rk.licenseId}-${rk.rotatedAt}`}
                              className="text-[11px] font-mono bg-slate-50 dark:bg-slate-900 rounded-lg px-2.5 py-1.5 flex items-center justify-between gap-2"
                            >
                              <span>{rk.licenseId} → {rk.replacedByLicenseId}</span>
                              <span className={rk.immediatelyRevoked ? "text-rose-600" : "text-amber-600"}>
                                {rk.immediatelyRevoked
                                  ? isAr ? "ملغى فوراً" : "Revoked"
                                  : `${isAr ? "سماح حتى" : "Grace"} ${formatDateTime(rk.graceUntil)}`}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* DETAIL TAB 2: REGISTERED DEVICES */}
              {detailTab === "devices" && (
                <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-black text-sm">
                      {isAr ? "الأجهزة المرتبطة بالمنشأة" : "Registered Tenant Devices"}
                    </h3>
                    <button
                      type="button"
                      onClick={() => void loadTenantDetail(detailTenant.slug)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{isAr ? "تحديث" : "Refresh"}</span>
                    </button>
                  </div>

                  {devices.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      {isAr ? "لا توجد أجهزة مسجلة لهذه المنشأة حتى الآن." : "No devices registered for this tenant yet."}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                            <th className="py-2 px-2.5 text-start">{isAr ? "الجهاز والمنصة" : "Device & Platform"}</th>
                            <th className="py-2 px-2.5 text-start">{isAr ? "المستخدم" : "User"}</th>
                            <th className="py-2 px-2.5 text-start">{isAr ? "آخر ظهور / IP" : "Last Seen / IP"}</th>
                            <th className="py-2 px-2.5 text-start">{isAr ? "الحالة" : "Status"}</th>
                            <th className="py-2 px-2.5 text-end">{isAr ? "الإجراءات" : "Actions"}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                          {devices.map((d) => (
                            <tr key={d.deviceId}>
                              <td className="py-2.5 px-2.5">
                                <div className="flex items-center gap-2">
                                  <PlatformIcon platform={d.platform} />
                                  <div>
                                    <div className="font-bold">{d.deviceLabel || d.deviceId}</div>
                                    <div dir="ltr" className="font-mono text-[10px] text-slate-500">
                                      {d.deviceId} · {d.platform} · v{d.appVersion} {d.osVersion ? `(${d.osVersion})` : ""}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-[11px]">
                                <div>{d.userDisplay || "—"}</div>
                                <div dir="ltr" className="font-mono text-slate-500">{d.userEmail || "—"}</div>
                              </td>
                              <td dir="ltr" className="py-2.5 px-2.5 font-mono text-[11px]">
                                <div>{formatDateTime(d.lastSeenAt)}</div>
                                <div className="text-slate-400">{d.ipAddress || "—"}</div>
                              </td>
                              <td className="py-2.5 px-2.5">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    d.status === "ACTIVE"
                                      ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                                      : d.status === "SUSPENDED"
                                      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                                      : "bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                                  }`}
                                >
                                  {d.status}
                                </span>
                              </td>
                              <td className="py-2.5 px-2.5 text-end">
                                <div className="inline-flex flex-wrap justify-end gap-1">
                                  {d.status !== "ACTIVE" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void executeDeviceAction(detailTenant.slug, d.deviceId, "approve", "")
                                      }
                                      className="px-2 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold"
                                    >
                                      {isAr ? "اعتماد" : "Approve"}
                                    </button>
                                  )}
                                  {d.status === "ACTIVE" && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openConfirm({
                                          title: isAr ? "حظر/تعليق الجهاز" : "Suspend Device",
                                          message: isAr
                                            ? `تعليق الجهاز (${d.deviceLabel || d.deviceId}) ومنعه من المزامنة؟`
                                            : `Suspend device ${d.deviceId}?`,
                                          tone: "warning",
                                          onConfirm: async (reason) => {
                                            await executeDeviceAction(detailTenant.slug, d.deviceId, "suspend", reason);
                                          },
                                        })
                                      }
                                      className="px-2 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-bold"
                                    >
                                      {isAr ? "تعليق" : "Suspend"}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openConfirm({
                                        title: isAr ? "إلغاء ربط الجهاز" : "Revoke / Unbind Device",
                                        message: isAr
                                          ? `إلغاء صلاحية الجهاز (${d.deviceId}) وتحرير مقعده وإرسال أمر مسح الجلسة؟`
                                          : `Revoke ${d.deviceId}, free its seat, and wipe credentials?`,
                                        tone: "danger",
                                        onConfirm: async (reason) => {
                                          await executeDeviceAction(detailTenant.slug, d.deviceId, "revoke", reason);
                                        },
                                      })
                                    }
                                    className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold"
                                  >
                                    {isAr ? "إلغاء ربط" : "Revoke"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openConfirm({
                                        title: isAr ? "إعادة تعيين / إعادة تسجيل الجهاز" : "Reset / Re-enroll Device",
                                        message: isAr
                                          ? `إعادة ضبط مؤشر المزامنة وتحرير المقعد لإعادة تسجيل الجهاز (${d.deviceId})؟`
                                          : `Reset sync cursor and release seat binding for re-enrollment of ${d.deviceId}?`,
                                        tone: "primary",
                                        onConfirm: async (reason) => {
                                          await executeDeviceAction(detailTenant.slug, d.deviceId, "reset", reason);
                                        },
                                      })
                                    }
                                    className="px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-bold"
                                  >
                                    {isAr ? "إعادة ضبط" : "Reset"}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* DETAIL TAB 3: TENANT USERS & CREDENTIALS */}
              {detailTab === "users" && (
                <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-black text-sm">
                      {isAr ? "مستخدمو المنشأة وإدارة الجلسات" : "Tenant Users & Credential Governance"}
                    </h3>
                    <button
                      type="button"
                      onClick={() => void loadTenantDetail(detailTenant.slug)}
                      className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{isAr ? "تحديث" : "Refresh"}</span>
                    </button>
                  </div>

                  {tempPasswordBanner && (
                    <div className="rounded-xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5 text-xs">
                        <div className="font-black text-amber-900 dark:text-amber-200">
                          {isAr
                            ? `تم توليد كلمة مرور مؤقتة للحساب: ${tempPasswordBanner.email}`
                            : `Temporary password generated for ${tempPasswordBanner.email}`}
                        </div>
                        <div dir="ltr" className="font-mono font-black text-sm select-all">
                          {tempPasswordBanner.password}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopy(tempPasswordBanner.password, "tmp-pw", isAr ? "كلمة المرور المؤقتة" : "Temporary password")
                          }
                          className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold text-xs inline-flex items-center gap-1"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>{isAr ? "نسخ كلمة المرور" : "Copy Password"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setTempPasswordBanner(null)}
                          className="p-1.5 rounded-lg hover:bg-amber-200/50"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )}

                  {users.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      {isAr ? "لا يوجد مستخدمون مسجلون." : "No users found."}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-700 text-slate-500">
                            <th className="py-2 px-2.5 text-start">{isAr ? "المستخدم والدور" : "User & Role"}</th>
                            <th className="py-2 px-2.5 text-start">{isAr ? "الحالة وآخر دخول" : "State & Last Login"}</th>
                            <th className="py-2 px-2.5 text-start">{isAr ? "الأجهزة المرتبطة" : "Bound Devices"}</th>
                            <th className="py-2 px-2.5 text-end">{isAr ? "الإجراءات" : "Actions"}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800">
                          {users.map((u) => (
                            <tr key={u.id}>
                              <td className="py-2.5 px-2.5">
                                <div className="font-bold">{u.displayName || u.name}</div>
                                <div dir="ltr" className="font-mono text-[11px] text-slate-500">
                                  {u.email} ({u.username})
                                </div>
                                <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">
                                  {u.role}
                                </span>
                              </td>
                              <td className="py-2.5 px-2.5 text-[11px]">
                                <div>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                      u.active && !u.signInBlocked
                                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                                        : "bg-rose-100 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
                                    }`}
                                  >
                                    {u.active && !u.signInBlocked
                                      ? isAr ? "نشط" : "Active"
                                      : isAr ? "موقوف / محظور" : "Blocked"}
                                  </span>
                                </div>
                                <div dir="ltr" className="font-mono text-slate-400 mt-1">
                                  {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "—"}
                                </div>
                              </td>
                              <td className="py-2.5 px-2.5 text-[11px]">
                                {u.boundDevices.length === 0 ? (
                                  <span className="text-slate-400">—</span>
                                ) : (
                                  <div className="space-y-1">
                                    {u.boundDevices.map((bd) => (
                                      <div key={bd.deviceId} className="font-mono text-[10px]">
                                        {bd.platform}: {bd.label} ({bd.status})
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-2.5 text-end">
                                <div className="inline-flex flex-wrap justify-end gap-1.5">
                                  {u.active && !u.signInBlocked ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openConfirm({
                                          title: isAr ? "إلغاء الجلسات وحظر الدخول" : "Revoke Access & Sessions",
                                          message: isAr
                                            ? `إنهاء جميع الجلسات النشطة فوراً وحظر تسجيل الدخول للمستخدم (${u.email})؟`
                                            : `Terminate active sessions and block sign-in for ${u.email}?`,
                                          tone: "danger",
                                          requireReason: true,
                                          reasonLabel: isAr ? "السبب" : "Reason",
                                          onConfirm: async (reason) => {
                                            await executeUserAction(detailTenant.slug, u, "revoke_access", reason);
                                          },
                                        })
                                      }
                                      className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[11px] font-bold inline-flex items-center gap-1"
                                    >
                                      <UserX className="w-3 h-3" />
                                      <span>{isAr ? "إلغاء الوصول" : "Revoke Access"}</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openConfirm({
                                          title: isAr ? "إعادة تفعيل المستخدم" : "Reactivate User",
                                          message: isAr
                                            ? `إعادة السماح بتسجيل الدخول للمستخدم (${u.email})؟`
                                            : `Re-enable sign-in for ${u.email}?`,
                                          tone: "primary",
                                          onConfirm: async (reason) => {
                                            await executeUserAction(detailTenant.slug, u, "reactivate", reason);
                                          },
                                        })
                                      }
                                      className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold inline-flex items-center gap-1"
                                    >
                                      <UserCheck className="w-3 h-3" />
                                      <span>{isAr ? "تفعيل" : "Reactivate"}</span>
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() =>
                                      openConfirm({
                                        title: isAr ? "إعادة تعيين كلمة المرور" : "Reset User Password",
                                        message: isAr
                                          ? `توليد كلمة مرور مؤقتة جديدة وإنهاء الجلسات السابقة للمستخدم (${u.email})؟`
                                          : `Generate a temporary password and invalidate prior sessions for ${u.email}?`,
                                        tone: "warning",
                                        onConfirm: async (reason) => {
                                          await executeUserAction(detailTenant.slug, u, "reset_password", reason);
                                        },
                                      })
                                    }
                                    className="px-2.5 py-1 rounded-lg border border-amber-500/60 text-amber-700 dark:text-amber-300 text-[11px] font-bold inline-flex items-center gap-1"
                                  >
                                    <KeyRound className="w-3 h-3" />
                                    <span>{isAr ? "تعيين كلمة مرور" : "Reset Password"}</span>
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* DETAIL TAB 4: TENANT AUDIT LOG */}
              {detailTab === "history" && (
                <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <h3 className="font-black text-sm">
                    {isAr ? "سجل حوكمة المنشأة" : "Tenant Governance Audit Log"}
                  </h3>
                  {tenantAuditLogs.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-500">
                      {isAr ? "لا توجد سجلات حوكمة لهذه المنشأة بعد." : "No governance audit entries yet."}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {tenantAuditLogs.map((a) => (
                        <div
                          key={a.id}
                          className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                        >
                          <div>
                            <div className="font-bold">
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] me-2">
                                {a.actionType}
                              </span>
                              <span>{a.details}</span>
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {a.actorEmail} · {a.targetEntityType}:{a.targetEntityId}
                            </div>
                          </div>
                          <div dir="ltr" className="font-mono text-[11px] text-slate-400 shrink-0">
                            {formatDateTime(a.timestamp)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* TAB 2: ISSUE NEW LICENSE */}
      {mainTab === "issue" && (
        <form
          onSubmit={handleIssueTenant}
          className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6 space-y-4"
        >
          <h3 className="font-black text-sm flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <KeyRound className="w-4 h-4 text-emerald-600" />
            <span>{isAr ? "إصدار ترخيص وتجهيز منشأة جديدة" : "Issue New Ed25519 Tenant License"}</span>
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor={`${formUid}-f5`} className="block text-xs font-bold mb-1">
                {isAr ? "اسم المنشأة *" : "Company Name *"}
              </label>
              <input id={`${formUid}-f5`} name="text_field_5"
                type="text"
                required
                value={newCompanyName}
                onChange={(e) => {
                  const v = e.target.value;
                  setNewCompanyName(v);
                  if (!newSlugTouched) {
                    const s = suggestSlug(v);
                    setNewSlug(s);
                    if (!newAdminEmailTouched) {
                      setNewAdminEmail(s ? `admin@${s}.${rootDomain}` : "");
                    }
                  }
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-sm"
              />
            </div>

            <div>
              <label htmlFor={`${formUid}-f6`} className="block text-xs font-bold mb-1">
                {isAr ? "النطاق الفرعي (Slug) *" : "Tenant Slug *"}
              </label>
              <input id={`${formUid}-f6`} name="text_field_6"
                type="text"
                required
                dir="ltr"
                value={newSlug}
                onChange={(e) => {
                  setNewSlugTouched(true);
                  const cleaned = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 32);
                  setNewSlug(cleaned);
                  if (!newAdminEmailTouched) {
                    setNewAdminEmail(cleaned ? `admin@${cleaned}.${rootDomain}` : "");
                  }
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-sm font-mono"
              />
              {newSlug && !validateTenantSlug(newSlug).valid && (
                <span className="text-[11px] text-rose-600">
                  {validateTenantSlug(newSlug).error}
                </span>
              )}
            </div>

            <div>
              <label htmlFor={`${formUid}-f7`} className="block text-xs font-bold mb-1">
                {isAr ? "بريد المدير" : "Admin Email"}
              </label>
              <input id={`${formUid}-f7`} name="email_field_7"
                type="email"
                dir="ltr"
                value={newAdminEmail}
                onChange={(e) => {
                  setNewAdminEmailTouched(true);
                  setNewAdminEmail(e.target.value);
                }}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-sm font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor={`${formUid}-f8`} className="block text-xs font-bold mb-1">{isAr ? "الباقة" : "Plan"}</label>
                <select id={`${formUid}-f8`} name="select_field_8"
                  value={newPlan}
                  onChange={(e) => {
                    const p = e.target.value as LicensePlanId;
                    setNewPlan(p);
                    if (p === "enterprise") {
                      setNewMaxUsers("7");
                      setNewMaxBranches("3");
                      setNewMaxLanSeats("10");
                    } else if (p === "pro") {
                      setNewMaxUsers("5");
                      setNewMaxBranches("2");
                      setNewMaxLanSeats("7");
                    } else {
                      setNewMaxUsers("2");
                      setNewMaxBranches("1");
                      setNewMaxLanSeats("3");
                    }
                  }}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-bold"
                >
                  <option value="enterprise">Enterprise (7 users)</option>
                  <option value="pro">Pro (5 users)</option>
                  <option value="starter">Starter (2 users)</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${formUid}-f9`} className="block text-xs font-bold mb-1">{isAr ? "الانتهاء" : "Expires At"}</label>
                <input id={`${formUid}-f9`} name="date_field_9"
                  type="date"
                  dir="ltr"
                  value={newExpiresAt}
                  onChange={(e) => setNewExpiresAt(e.target.value)}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor={`${formUid}-issue-hwid`} className="block text-xs font-bold mb-1">
                {isAr ? "معرف الجهاز / رمز الطلب (HWID أو *)" : "Hardware ID / Request Code (HWID or *)"}
              </label>
              <input
                id={`${formUid}-issue-hwid`}
                name="issueHwid"
                type="text"
                dir="ltr"
                value={newHwid}
                onChange={(e) => setNewHwid(e.target.value)}
                placeholder="* or REQ-..."
                className="w-full min-h-[40px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-mono"
              />
            </div>

            <div>
              <div className="block text-xs font-bold mb-1">
                {isAr ? "أنماط التشغيل المسموحة" : "Allowed Runtime Modes"}
              </div>
              <div className="flex flex-wrap gap-2">
                {CP_RUNTIME_MODES.map((m) => (
                  <label
                    key={m.id}
                    className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer"
                  >
                    <input
                      id={`${formUid}-issue-mode-${m.id}`}
                      name={`issueAllowedMode_${m.id}`}
                      type="checkbox"
                      checked={newAllowedModes.includes(m.id)}
                      onChange={() =>
                        setNewAllowedModes((prev) =>
                          prev.includes(m.id)
                            ? prev.length > 1
                              ? prev.filter((x) => x !== m.id)
                              : prev
                            : [...prev, m.id]
                        )
                      }
                      className="rounded border-slate-300"
                    />
                    <span>{isAr ? m.labelAr : m.labelEn}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div>
              <label htmlFor={`${formUid}-issue-users`} className="block text-[11px] font-bold mb-1">
                {isAr ? "المستخدمون" : "Max Users"}
              </label>
              <input
                id={`${formUid}-issue-users`}
                name="issueMaxUsers"
                type="number"
                min={1}
                max={10000}
                value={newMaxUsers}
                onChange={(e) => setNewMaxUsers(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-issue-win`} className="block text-[11px] font-bold mb-1">
                {isAr ? "ويندوز/مستخدم" : "Win/User"}
              </label>
              <input
                id={`${formUid}-issue-win`}
                name="issueWinPerUser"
                type="number"
                min={0}
                max={10}
                value={newWinPerUser}
                onChange={(e) => setNewWinPerUser(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-issue-android`} className="block text-[11px] font-bold mb-1">
                {isAr ? "أندرويد/مستخدم" : "Android/User"}
              </label>
              <input
                id={`${formUid}-issue-android`}
                name="issueAndroidPerUser"
                type="number"
                min={0}
                max={10}
                value={newAndroidPerUser}
                onChange={(e) => setNewAndroidPerUser(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-issue-branches`} className="block text-[11px] font-bold mb-1">
                {isAr ? "الفروع" : "Branches"}
              </label>
              <input
                id={`${formUid}-issue-branches`}
                name="issueMaxBranches"
                type="number"
                min={1}
                max={1000}
                value={newMaxBranches}
                onChange={(e) => setNewMaxBranches(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
              />
            </div>
            <div>
              <label htmlFor={`${formUid}-issue-lan`} className="block text-[11px] font-bold mb-1">
                {isAr ? "مقاعد LAN" : "LAN Seats"}
              </label>
              <input
                id={`${formUid}-issue-lan`}
                name="issueMaxLanSeats"
                type="number"
                min={1}
                max={10000}
                value={newMaxLanSeats}
                onChange={(e) => setNewMaxLanSeats(e.target.value)}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 text-xs font-mono"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-bold cursor-pointer">
            <input
              id={`${formUid}-issue-provision`}
              name="issueProvisionTenant"
              type="checkbox"
              checked={newProvisionTenant}
              onChange={(e) => setNewProvisionTenant(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>
              {isAr
                ? "تهيئة مساحة عمل سحابية معزولة تلقائياً (عند الإلغاء يتم توليد .uas و UASKEY فقط)"
                : "Auto-provision isolated cloud workspace (uncheck for standalone .uas & UASKEY only)"}
            </span>
          </label>

          <button
            type="submit"
            disabled={issuing}
            className="min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs inline-flex items-center gap-2 disabled:opacity-60"
          >
            {issuing ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            <span>{isAr ? "إصدار الترخيص وتجهيز المنشأة" : "Issue License & Provision"}</span>
          </button>

          {issuedResult && (
            <div className="rounded-xl border border-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/30 p-4 space-y-2 text-xs">
              <div className="font-black text-emerald-800 dark:text-emerald-300">
                ✅ {issuedResult.companyName} ({issuedResult.licenseId})
              </div>
              <div dir="ltr" className="font-mono text-[11px]">
                {issuedResult.workspaceUrl} · {issuedResult.adminEmail} · Pass: {issuedResult.adminPassword}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopy(issuedResult.uaskey, "new-key", "UASKEY")}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold text-[11px] inline-flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{isAr ? "نسخ UASKEY" : "Copy UASKEY"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownload(issuedResult.slug, "uas")}
                  className="px-3 py-1.5 rounded-lg border border-emerald-600/40 font-bold text-[11px]"
                >
                  .uas
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownload(issuedResult.slug, "txt")}
                  className="px-3 py-1.5 rounded-lg border border-slate-400/40 font-bold text-[11px]"
                >
                  .uaskey.txt
                </button>
              </div>
            </div>
          )}
        </form>
      )}

      {/* TAB 3: PLATFORM AUDIT LOG */}
      {mainTab === "billing" && <PlatformBillingPanel isAr={isAr} />}

      {mainTab === "audit" && (
        <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input id={`${formUid}-f16`} name="search_field_16" aria-label={isAr ? "بحث في سجل التدقيق..." : "Search audit events..."}
                type="search"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder={isAr ? "بحث في سجل التدقيق..." : "Search audit events..."}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent ps-9 pe-3 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label={isAr ? "تصفية بمعرف المنشأة" : "Filter by tenant slug"}
                value={auditTenantFilter}
                onChange={(e) => {
                  setAuditTenantFilter(e.target.value);
                  setAuditPage(1);
                }}
                placeholder={isAr ? "معرف المنشأة (slug)" : "Tenant slug"}
                dir="ltr"
                className="min-h-[38px] w-36 rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-mono"
              />
              <select id={`${formUid}-f17`} name="select_field_17" aria-label={isAr ? "نوع الكيان" : "Entity Type"}
                value={auditEntityFilter}
                onChange={(e) => {
                  setAuditEntityFilter(e.target.value);
                  setAuditPage(1);
                }}
                className="min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs font-bold"
              >
                <option value="ALL">{isAr ? "كل الكيانات" : "All Entities"}</option>
                <option value="LICENSE">{isAr ? "التراخيص" : "Licenses"}</option>
                <option value="TENANT">{isAr ? "المنشآت" : "Tenants"}</option>
                <option value="DEVICE">{isAr ? "الأجهزة" : "Devices"}</option>
                <option value="USER">{isAr ? "المستخدمون" : "Users"}</option>
                <option value="PLATFORM">{isAr ? "المنصة" : "Platform"}</option>
              </select>

              <button
                type="button"
                onClick={() => void loadPlatformAudit()}
                disabled={loadingAudit}
                className="min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? "animate-spin" : ""}`} />
                <span>{isAr ? "تحديث" : "Refresh"}</span>
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>
              {isAr ? "الإجمالي:" : "Total:"} <bdi className="font-mono font-bold">{auditPagination.total}</bdi>
              {auditSource && <span className="ms-2 px-1.5 py-0.5 rounded bg-emerald-100/70 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-mono text-[10px]">{auditSource}</span>}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={auditPage <= 1 || loadingAudit}
                onClick={() => {
                  const p = Math.max(1, auditPage - 1);
                  setAuditPage(p);
                  void loadPlatformAudit(p);
                }}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
              >
                {isAr ? "السابق" : "Prev"}
              </button>
              <span className="font-mono tabular-nums">{auditPagination.page} / {auditPagination.totalPages}</span>
              <button
                type="button"
                disabled={auditPage >= auditPagination.totalPages || loadingAudit}
                onClick={() => {
                  const p = Math.min(auditPagination.totalPages, auditPage + 1);
                  setAuditPage(p);
                  void loadPlatformAudit(p);
                }}
                className="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
              >
                {isAr ? "التالي" : "Next"}
              </button>
            </div>
          </div>

          {platformAuditLogs.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              {isAr ? "لا توجد سجلات مطابقة." : "No audit entries found."}
            </div>
          ) : (
            <div className="space-y-2">
              {platformAuditLogs.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                      <div className="font-bold">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] me-2">
                          {a.actionType}
                        </span>
                        <span>{a.details}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {a.actorEmail} · {a.targetTenantSlug || "platform"} · {a.targetEntityType}:{a.targetEntityId}
                        {a.reason ? ` · ${isAr ? "السبب" : "Reason"}: ${a.reason}` : ""}
                      </div>
                    </div>
                    <div dir="ltr" className="font-mono text-[11px] text-slate-400 shrink-0">
                      {formatDateTime(a.timestamp)}
                    </div>
                  </div>
                  {(a.beforeJson || a.afterJson) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800 text-[10px] font-mono">
                      {a.beforeJson && (
                        <div className="rounded-lg bg-rose-50/70 dark:bg-rose-950/30 p-2 overflow-x-auto">
                          <div className="font-sans font-bold text-rose-700 dark:text-rose-300 mb-0.5">{isAr ? "قبل التعديل" : "Before"}</div>
                          <bdi dir="ltr">{a.beforeJson}</bdi>
                        </div>
                      )}
                      {a.afterJson && (
                        <div className="rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 p-2 overflow-x-auto">
                          <div className="font-sans font-bold text-emerald-700 dark:text-emerald-300 mb-0.5">{isAr ? "بعد التعديل" : "After"}</div>
                          <bdi dir="ltr">{a.afterJson}</bdi>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: LICENSE STATUS & ACTIVATION */}
      {mainTab === "license" && (
        <div className="space-y-4">
          <div className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2 font-black text-sm">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>{isAr ? "حالة ترخيص المنصة الحالية" : "Active Platform License Status"}</span>
              </div>
              <button
                type="button"
                disabled={loadingLicenseStatus}
                onClick={() => void loadLicenseStatus()}
                className="min-h-[36px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingLicenseStatus ? "animate-spin" : ""}`} />
                <span>{isAr ? "تحديث الحالة" : "Refresh"}</span>
              </button>
            </div>

            {licenseStatusError && (
              <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300">
                {licenseStatusError}
              </div>
            )}

            {licenseStatus ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "الحالة" : "Status"}</div>
                  <div className="font-black text-emerald-600">
                    {licenseStatus.license_status}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "رقم الترخيص" : "License ID"}</div>
                  <div dir="ltr" className="font-mono font-bold">
                    {licenseStatus.license_id || "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "المنشأة المرخصة" : "Licensed Company"}</div>
                  <div className="font-bold truncate">
                    {licenseStatus.company_name || licenseStatus.customer_name || "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "الصلاحية المتبقية" : "Expires / Remaining"}</div>
                  <div dir="ltr" className="font-mono font-bold">
                    {formatDateShort(licenseStatus.expires_at)} ({licenseStatus.remaining_days}d)
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "معرف الجهاز (HWID)" : "Hardware ID"}</div>
                  <div dir="ltr" className="font-mono font-bold break-all">
                    {licenseStatus.hwid || "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-1">
                  <div className="text-[11px] text-slate-500">{isAr ? "رمز الطلب (Request Code)" : "Request Code"}</div>
                  <div className="flex items-center gap-1.5">
                    <span dir="ltr" className="font-mono font-bold text-[11px] truncate flex-1">
                      {licenseStatus.request_code || "—"}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(licenseStatus.request_code, "cp-req-code", "Request Code")}
                      className="p-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title={isAr ? "نسخ رمز الطلب" : "Copy Request Code"}
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "أنماط التشغيل المسموحة" : "Allowed Modes"}</div>
                  <div dir="ltr" className="font-mono font-bold uppercase">
                    {(licenseStatus.allowed_modes || []).join(", ") || "—"}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-0.5">
                  <div className="text-[11px] text-slate-500">{isAr ? "المقاعد والمستخدمون" : "Seats / Max Users"}</div>
                  <div dir="ltr" className="font-mono font-bold">
                    {licenseStatus.seats?.used_users ?? licenseStatus.active_seats ?? 0} / {licenseStatus.max_users ?? "—"}
                  </div>
                </div>
              </div>
            ) : (
              <div className="py-6 text-center text-xs text-slate-500">
                {isAr ? "جاري فحص حالة الترخيص..." : "Checking active license..."}
              </div>
            )}
          </div>

          <form
            onSubmit={handleActivatePlatformLicense}
            className="card-surface rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4"
          >
            <div className="flex items-center gap-2 font-black text-sm border-b border-slate-200 dark:border-slate-800 pb-3">
              <KeyRound className="w-4 h-4 text-emerald-600" />
              <span>{isAr ? "تفعيل أو تجديد ترخيص النظام (UASKEY / .uas)" : "Activate or Renew License (UASKEY / .uas)"}</span>
            </div>

            <div>
              <label htmlFor={`${formUid}-lic-activation-input`} className="block text-xs font-bold mb-1">
                {isAr ? "مفتاح التفعيل (UASKEY-...) أو محتوى JSON لملف .uas" : "UASKEY-... Token or .uas JSON Content"}
              </label>
              <textarea
                id={`${formUid}-lic-activation-input`}
                name="licenseActivationInput"
                rows={4}
                dir="ltr"
                value={activationPayloadText}
                onChange={(e) => setActivationPayloadText(e.target.value)}
                placeholder="UASKEY-... or { &quot;license_id&quot;: ... }"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent p-3 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <label
                  htmlFor={`${formUid}-lic-file-upload`}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{isAr ? "استيراد ملف .uas" : "Load .uas File"}</span>
                </label>
                <input
                  id={`${formUid}-lic-file-upload`}
                  name="licenseFileUpload"
                  type="file"
                  accept=".uas,.txt,.json"
                  onChange={handleReadUasFileUpload}
                  className="sr-only"
                />
              </div>

              <button
                type="submit"
                disabled={activatingLicense}
                className="min-h-[42px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs inline-flex items-center gap-2 disabled:opacity-60"
              >
                {activatingLicense ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                <span>{isAr ? "تفعيل الترخيص الآن" : "Activate License Now"}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirmation Dialog */}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start gap-2.5">
              <AlertTriangle
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  confirmDialog.tone === "danger"
                    ? "text-rose-600"
                    : confirmDialog.tone === "warning"
                    ? "text-amber-600"
                    : "text-emerald-600"
                }`}
              />
              <div>
                <h4 className="font-black text-sm">{confirmDialog.title}</h4>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">
                  {confirmDialog.message}
                </p>
              </div>
            </div>

            <div>
              <label htmlFor={`${formUid}-f10`} className="block text-[11px] font-bold mb-1">
                {confirmDialog.reasonLabel || (isAr ? "ملاحظة / سبب (اختياري)" : "Reason / Note (optional)")}
              </label>
              <input id={`${formUid}-f10`} name="text_field_10"
                type="text"
                value={confirmReason}
                onChange={(e) => setConfirmReason(e.target.value)}
                placeholder={isAr ? "اكتب السبب للتوثيق في سجل التدقيق..." : "Enter audit note..."}
                className="w-full min-h-[38px] rounded-xl border border-slate-300 dark:border-slate-700 bg-transparent px-3 text-xs"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => setConfirmDialog(null)}
                className="min-h-[38px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold"
              >
                {isAr ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="button"
                disabled={actionBusy || (confirmDialog.requireReason && !confirmReason.trim())}
                onClick={() => void runConfirmedAction()}
                className={`min-h-[38px] px-4 rounded-xl text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 ${
                  confirmDialog.tone === "danger"
                    ? "bg-rose-600 hover:bg-rose-700"
                    : confirmDialog.tone === "warning"
                    ? "bg-amber-600 hover:bg-amber-700"
                    : "bg-emerald-600 hover:bg-emerald-700"
                }`}
              >
                {actionBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? "تأكيد التنفيذ" : "Confirm"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
