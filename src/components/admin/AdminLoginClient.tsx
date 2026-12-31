"use client";

import React, { useId, useState } from "react";
import type { CSSProperties } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Eye,
  EyeOff,
  Globe2,
  Loader2,
  Lock,
  LogIn,
  ShieldCheck,
} from "lucide-react";
import {
  safeFetchJson,
  setStoredSessionToken,
  setStoredTenantId,
  setStoredTenantSlug,
} from "@/lib/apiClient";
import type { TenantStorefrontBrandingDto } from "@/lib/marketplace/marketplaceService";

export interface AdminLoginClientProps {
  mode: "platform" | "tenant";
  rootDomain: string;
  tenantSlug?: string | null;
  tenantBranding?: TenantStorefrontBrandingDto | null;
}

function darkenHex(hex: string, factor = 0.85): string {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return "#047857";
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export function AdminLoginClient({
  mode,
  rootDomain,
  tenantSlug = null,
  tenantBranding = null,
}: AdminLoginClientProps) {
  const formUid = useId();
  const isPlatform = mode === "platform";
  const [lang, setLang] = useState<"ar" | "en">(tenantBranding?.defaultLang || "ar");
  const isAr = lang === "ar";

  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const brandColor = !isPlatform ? tenantBranding?.brandColor || "#059669" : "#059669";
  const accentStyle: CSSProperties = {
    "--tenant-accent": brandColor,
    "--tenant-accent-hover": darkenHex(brandColor, 0.85),
  } as CSSProperties;

  const heading = isPlatform
    ? isAr
      ? "بوابة إدارة منصة UAS"
      : "UAS Platform Administration"
    : isAr
      ? `إدارة مساحة عمل ${tenantBranding?.nameAr || tenantSlug}`
      : `${tenantBranding?.nameEn || tenantSlug} — Workspace Admin`;

  const subtitle = isPlatform
    ? isAr
      ? "وصول محصور بمالك المنصة ومديري التحكم المركزي. يتم تسجيل جميع محاولات الدخول."
      : "Restricted to platform super-administrators. All authentication attempts are audited."
    : isAr
      ? "تسجيل دخول الموظفين ومديري المنشأة إلى النظام المحاسبي وإدارة المخزون."
      : "Authorized staff & administrator access to your isolated ERP workspace.";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password) return;
    setErrorMsg(null);
    setSubmitting(true);

    const targetTenant = isPlatform ? "default" : tenantSlug || "default";
    try {
      setStoredTenantId(targetTenant);
      if (!isPlatform && tenantSlug) {
        setStoredTenantSlug(tenantSlug);
      }

      const res = await safeFetchJson<{
        sessionToken?: string;
        user?: { id?: string; role?: string; mustChangePassword?: boolean };
        error?: string;
        code?: string;
      }>("/api/auth/login", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-uas-tenant-id": targetTenant,
        },
        body: JSON.stringify({
          identifier: identifier.trim(),
          password,
        }),
      });

      if (!res.ok || !res.data?.sessionToken) {
        setErrorMsg(
          res.data?.error ||
            (isAr
              ? "تعذر تسجيل الدخول. يرجى التحقق من البيانات والمحاولة مرة أخرى."
              : "Authentication failed. Please check your credentials and try again.")
        );
        return;
      }

      setStoredSessionToken(res.data.sessionToken);
      setPassword("");

      const destination = isPlatform ? "/control-panel" : "/dashboard";
      // Full navigation ensures proxy evaluates the newly attached HttpOnly session cookie.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(`${window.location.origin}${destination}`);
    } catch {
      setErrorMsg(
        isAr
          ? "حدث خطأ في الاتصال بالخادم. يرجى المحاولة لاحقاً."
          : "Network error while contacting authentication server."
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      dir={isAr ? "rtl" : "ltr"}
      style={accentStyle}
      data-testid={isPlatform ? "platform-admin-login" : "tenant-admin-login"}
      className="min-h-screen flex flex-col items-center justify-center p-4 sm:p-6 bg-slate-950 text-slate-100 relative overflow-hidden"
    >
      {/* Subtle security backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 -start-40 w-[520px] h-[520px] rounded-full blur-3xl opacity-20"
        style={{ backgroundColor: brandColor }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-40 -end-40 w-[480px] h-[480px] rounded-full bg-slate-700/20 blur-3xl"
      />

      <div className="relative z-10 w-full max-w-md space-y-5">
        {/* Top bar */}
        <div className="flex items-center justify-between text-xs">
          <Link
            href={typeof window !== "undefined" && window.location.hostname.startsWith("adminportal.") ? `https://${window.location.hostname.replace(/^adminportal\./, "")}` : "/"}
            className="inline-flex items-center gap-1.5 text-slate-400 hover:text-white font-bold transition"
          >
            <ArrowRight className={`w-3.5 h-3.5 ${isAr ? "" : "rotate-180"}`} />
            <span>{isAr ? "العودة للرئيسية" : "Back to Home"}</span>
          </Link>
          <button
            type="button"
            onClick={() => setLang(isAr ? "en" : "ar")}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-700 bg-slate-900/80 text-slate-200 hover:border-slate-500 font-bold transition"
          >
            <Globe2 className="w-3.5 h-3.5" />
            <span>{isAr ? "English" : "العربية"}</span>
          </button>
        </div>

        {/* Login Card */}
        <div className="rounded-3xl border border-slate-800 bg-slate-900/90 backdrop-blur-xl shadow-2xl p-6 sm:p-8 space-y-6">
          <div className="flex flex-col items-center text-center space-y-3">
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center shadow-lg overflow-hidden border border-white/15"
              style={{
                backgroundColor:
                  !isPlatform && tenantBranding?.logoUrl ? "#ffffff" : brandColor,
              }}
            >
              {!isPlatform && tenantBranding?.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={tenantBranding.logoUrl}
                  alt={tenantBranding.nameAr}
                  className="w-full h-full object-contain p-1 bg-white"
                />
              ) : isPlatform ? (
                <ShieldCheck className="w-8 h-8 text-white" />
              ) : (
                <span className="text-white font-black text-xl">
                  {tenantBranding?.brandShortMark ||
                    (tenantBranding?.nameAr || tenantSlug || "A").slice(0, 2)}
                </span>
              )}
            </div>

            <div className="space-y-1">
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black font-mono border border-white/10 bg-white/5 text-slate-300"
                dir="ltr"
              >
                <Lock className="w-3 h-3" style={{ color: brandColor }} />
                {isPlatform
                  ? `${rootDomain}/admin`
                  : `${tenantSlug}.${rootDomain}/admin`}
              </span>
              <h1 className="text-xl font-black tracking-tight text-white">
                {heading}
              </h1>
              <p className="text-xs text-slate-400 leading-relaxed max-w-sm">
                {subtitle}
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4" autoComplete="on">
            <div className="space-y-1.5">
              <label
                htmlFor={`${formUid}-id`}
                className="block text-xs font-extrabold text-slate-300"
              >
                {isAr ? "اسم المستخدم أو البريد الإلكتروني" : "Username or Email"}
              </label>
              <input
                id={`${formUid}-id`}
                name="username"
                type="text"
                dir="ltr"
                autoComplete="username"
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={isPlatform ? "system_owner" : "admin@company.com"}
                className="w-full min-h-[46px] rounded-xl border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${formUid}-pw`}
                className="block text-xs font-extrabold text-slate-300"
              >
                {isAr ? "كلمة المرور" : "Password"}
              </label>
              <div className="relative">
                <input
                  id={`${formUid}-pw`}
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full min-h-[46px] rounded-xl border border-slate-700 bg-slate-950/70 ps-3.5 pe-11 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/50"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((p) => !p)}
                  aria-label={showPassword ? (isAr ? "إخفاء كلمة المرور" : "Hide password") : isAr ? "إظهار كلمة المرور" : "Show password"}
                  className="absolute top-1/2 -translate-y-1/2 end-3 text-slate-400 hover:text-white transition"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div
                role="alert"
                data-testid="admin-login-error"
                className="rounded-xl bg-rose-950/60 border border-rose-700/70 px-3.5 py-2.5 text-xs font-bold text-rose-200"
              >
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !identifier.trim() || !password}
              data-testid="admin-login-submit-btn"
              className="w-full min-h-[48px] rounded-xl text-white font-black text-sm flex items-center justify-center gap-2 shadow-lg hover:opacity-95 disabled:opacity-55 transition"
              style={{ backgroundColor: brandColor }}
            >
              {submitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogIn className="w-4 h-4" />
              )}
              <span>
                {submitting
                  ? isAr
                    ? "جاري التحقق..."
                    : "Authenticating..."
                  : isPlatform
                    ? isAr
                      ? "دخول لوحة تحكم المنصة"
                      : "Enter Control Panel"
                    : isAr
                      ? "دخول مساحة العمل"
                      : "Enter Workspace"}
              </span>
            </button>
          </form>

          <div className="pt-3 border-t border-slate-800 flex items-center justify-center gap-2 text-[10px] font-bold text-slate-500">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500/80 shrink-0" />
            <span>
              {isAr
                ? "بوابة إدارة معزولة • محمية بتشفير الجلسة وتقييد المحاولات"
                : "Isolated admin portal • Protected with signed sessions & rate limiting"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
