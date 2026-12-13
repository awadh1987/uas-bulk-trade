"use client";

import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, Upload } from "lucide-react";
import { safeFetchJson } from "@/lib/apiClient";
import { consoleBtnGhost, consoleBtnPrimary, consoleCard, consoleInput, consoleLabel } from "./consoleUi";

export const COPILOT_HIDDEN_KEY = "uas_copilot_launcher_hidden";
export const COPILOT_MINIMIZED_KEY = "uas_copilot_minimized";
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"];

interface ProfileUser {
  displayName: string;
  fullName: string;
  name: string;
  phone: string;
  email: string;
  avatarUrl: string;
  avatarChar: string;
  preferredLang: string;
}

function readFlag(key: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(key) === "true";
  } catch {
    return false;
  }
}

const profileNoopSubscribe = () => () => {};
const getClientCopilotHiddenSnapshot = () => readFlag(COPILOT_HIDDEN_KEY);
const getClientCopilotMinimizedSnapshot = () => readFlag(COPILOT_MINIMIZED_KEY);
const getServerFalseSnapshot = () => false;

/** Platform admin "My Profile & Security": profile, avatar, language, password self-reset, Copilot launcher. */
export function ProfileSecuritySection({
  isAr,
  onToast,
  onLangChange,
}: {
  isAr: boolean;
  onToast: (m: string) => void;
  onLangChange: (lang: "ar" | "en") => void;
}) {
  const uid = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [user, setUser] = useState<ProfileUser | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [lang, setLang] = useState<"ar" | "en">("ar");
  const [avatarData, setAvatarData] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const storedCopilotHidden = useSyncExternalStore(
    profileNoopSubscribe,
    getClientCopilotHiddenSnapshot,
    getServerFalseSnapshot
  );
  const storedCopilotMinimized = useSyncExternalStore(
    profileNoopSubscribe,
    getClientCopilotMinimizedSnapshot,
    getServerFalseSnapshot
  );
  const [copilotHiddenOverride, setCopilotHidden] = useState<boolean | null>(null);
  const [copilotMinimizedOverride, setCopilotMinimized] = useState<boolean | null>(null);
  const copilotHidden = copilotHiddenOverride ?? storedCopilotHidden;
  const copilotMinimized = copilotMinimizedOverride ?? storedCopilotMinimized;

  useEffect(() => {
    let cancelled = false;
    void safeFetchJson<{ user?: ProfileUser; error?: string }>("/api/users/me/profile", {
      cache: "no-store",
      credentials: "include",
    }).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data?.user) {
        const u = res.data.user;
        setUser(u);
        setFullName(u.displayName || u.fullName || u.name || "");
        setPhone(u.phone || "");
        setEmail(u.email || "");
        setLang(u.preferredLang === "en" ? "en" : "ar");
      } else {
        setLoadError(res.data?.error || (isAr ? "تعذر تحميل الملف الشخصي" : "Could not load profile"));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isAr]);

  function pickAvatar(file: File | null) {
    if (!file) return;
    if (!AVATAR_TYPES.includes(file.type)) {
      setProfileMsg({ ok: false, text: isAr ? "الصورة يجب أن تكون PNG أو JPEG أو WebP" : "Photo must be PNG, JPEG or WebP" });
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      setProfileMsg({ ok: false, text: isAr ? "حجم الصورة يتجاوز 2 ميجابايت" : "Photo exceeds 2 MB" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAvatarData(reader.result);
        setProfileMsg(null);
      }
    };
    reader.readAsDataURL(file);
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setProfileMsg(null);
    const res = await safeFetchJson<{ error?: string; user?: ProfileUser }>("/api/users/me/profile", {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        displayName: fullName.trim(),
        phone: phone.trim(),
        email: email.trim(),
        preferredLang: lang,
        ...(avatarData ? { avatarUrl: avatarData } : {}),
      }),
    });
    setSaving(false);
    if (res.ok && res.data?.user) {
      setUser(res.data.user);
      setAvatarData(null);
      onLangChange(lang);
      setProfileMsg({ ok: true, text: isAr ? "✅ تم حفظ الملف الشخصي" : "✅ Profile saved" });
      onToast(isAr ? "تم حفظ الملف الشخصي" : "Profile saved");
    } else {
      setProfileMsg({ ok: false, text: res.data?.error || (isAr ? "تعذر الحفظ" : "Save failed") });
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    if (newPw.length < 8) {
      setPwMsg({ ok: false, text: isAr ? "كلمة المرور الجديدة 8 أحرف على الأقل" : "New password must be at least 8 characters" });
      return;
    }
    if (newPw !== confirmPw) {
      setPwMsg({ ok: false, text: isAr ? "تأكيد كلمة المرور غير مطابق" : "Password confirmation does not match" });
      return;
    }
    setPwBusy(true);
    const res = await safeFetchJson<{ error?: string }>("/api/users/me/password", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ currentPassword: curPw, newPassword: newPw, confirmPassword: confirmPw }),
    });
    setPwBusy(false);
    if (res.ok) {
      setCurPw("");
      setNewPw("");
      setConfirmPw("");
      setPwMsg({ ok: true, text: isAr ? "✅ تم تغيير كلمة المرور" : "✅ Password changed" });
    } else {
      setPwMsg({ ok: false, text: res.data?.error || (isAr ? "تعذر تغيير كلمة المرور" : "Password change failed") });
    }
  }

  function setFlag(key: string, value: boolean, set: (v: boolean) => void) {
    set(value);
    try {
      window.localStorage.setItem(key, value ? "true" : "false");
    } catch {
      // storage restricted: preference applies for this session only
    }
  }

  if (!user && !loadError) {
    return (
      <div className="p-6 flex items-center gap-2 text-xs" role="status">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        {isAr ? "جارٍ التحميل…" : "Loading…"}
      </div>
    );
  }

  const avatarSrc = avatarData || user?.avatarUrl || "";

  return (
    <section aria-labelledby={`${uid}-t`} className="space-y-4" data-testid="console-profile-section">
      <h2 id={`${uid}-t`} className="font-black text-base">{isAr ? "ملفي الشخصي والأمان" : "My profile & security"}</h2>
      {loadError && <p role="alert" className="text-xs font-bold text-rose-700 dark:text-rose-400">{loadError}</p>}

      <form onSubmit={saveProfile} className={`${consoleCard} grid grid-cols-1 md:grid-cols-2 gap-4`} aria-label={isAr ? "بيانات الملف الشخصي" : "Profile details"}>
        <div className="md:col-span-2 flex items-center gap-4">
          {avatarSrc ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={avatarSrc} alt={isAr ? "الصورة الشخصية" : "Profile photo"} className="w-16 h-16 rounded-full object-cover border border-slate-300" />
          ) : (
            <span className="w-16 h-16 rounded-full bg-emerald-700 text-white flex items-center justify-center text-xl font-black" aria-hidden="true">
              {user?.avatarChar || "م"}
            </span>
          )}
          <div>
            <label htmlFor={`${uid}-avatar`} className={`${consoleBtnGhost} cursor-pointer`}>
              <Upload className="w-4 h-4" aria-hidden="true" />
              {isAr ? "تغيير الصورة" : "Change photo"}
              <input
                id={`${uid}-avatar`}
                name="avatarFile"
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => {
                  pickAvatar(e.target.files?.[0] || null);
                  e.target.value = "";
                }}
              />
            </label>
            <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">{isAr ? "PNG / JPEG / WebP حتى 2 ميجابايت" : "PNG / JPEG / WebP up to 2 MB"}</p>
          </div>
        </div>
        <div>
          <label htmlFor={`${uid}-name`} className={consoleLabel}>{isAr ? "الاسم الكامل" : "Full name"}</label>
          <input id={`${uid}-name`} name="displayName" className={consoleInput} value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="name" required minLength={2} />
        </div>
        <div>
          <label htmlFor={`${uid}-phone`} className={consoleLabel}>{isAr ? "الجوال / واتساب" : "Phone / WhatsApp"}</label>
          <input id={`${uid}-phone`} name="phone" dir="ltr" type="tel" className={consoleInput} value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
        </div>
        <div>
          <label htmlFor={`${uid}-email`} className={consoleLabel}>{isAr ? "البريد الإلكتروني" : "Email"}</label>
          <input id={`${uid}-email`} name="email" dir="ltr" type="email" className={consoleInput} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
        </div>
        <div>
          <label htmlFor={`${uid}-lang`} className={consoleLabel}>{isAr ? "اللغة المفضلة" : "Preferred language"}</label>
          <select id={`${uid}-lang`} name="preferredLang" className={consoleInput} value={lang} onChange={(e) => setLang(e.target.value === "en" ? "en" : "ar")}>
            <option value="ar">العربية</option>
            <option value="en">English</option>
          </select>
        </div>
        <div className="md:col-span-2 flex flex-wrap items-center gap-3">
          <button type="submit" className={consoleBtnPrimary} disabled={saving}>
            {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {isAr ? "حفظ الملف الشخصي" : "Save profile"}
          </button>
          {profileMsg && (
            <span role={profileMsg.ok ? "status" : "alert"} className={`text-xs font-bold ${profileMsg.ok ? "text-emerald-800 dark:text-emerald-300" : "text-rose-700 dark:text-rose-400"}`}>
              {profileMsg.text}
            </span>
          )}
        </div>
      </form>

      <form onSubmit={changePassword} className={`${consoleCard} grid grid-cols-1 md:grid-cols-3 gap-4`} aria-label={isAr ? "تغيير كلمة المرور" : "Change password"}>
        <h3 className="md:col-span-3 font-black text-sm">{isAr ? "تغيير كلمة المرور" : "Change password"}</h3>
        <div>
          <label htmlFor={`${uid}-cur`} className={consoleLabel}>{isAr ? "كلمة المرور الحالية" : "Current password"}</label>
          <input id={`${uid}-cur`} name="currentPassword" dir="ltr" type="password" className={consoleInput} value={curPw} onChange={(e) => setCurPw(e.target.value)} autoComplete="current-password" required />
        </div>
        <div>
          <label htmlFor={`${uid}-new`} className={consoleLabel}>{isAr ? "كلمة المرور الجديدة (8+)" : "New password (8+)"}</label>
          <input id={`${uid}-new`} name="newPassword" dir="ltr" type="password" className={consoleInput} value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="new-password" minLength={8} required />
        </div>
        <div>
          <label htmlFor={`${uid}-confirm`} className={consoleLabel}>{isAr ? "تأكيد كلمة المرور" : "Confirm password"}</label>
          <input id={`${uid}-confirm`} name="confirmPassword" dir="ltr" type="password" className={consoleInput} value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="new-password" required />
        </div>
        <div className="md:col-span-3 flex flex-wrap items-center gap-3">
          <button type="submit" className={consoleBtnPrimary} disabled={pwBusy}>
            {pwBusy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {isAr ? "تغيير كلمة المرور" : "Change password"}
          </button>
          {pwMsg && (
            <span role={pwMsg.ok ? "status" : "alert"} className={`text-xs font-bold ${pwMsg.ok ? "text-emerald-800 dark:text-emerald-300" : "text-rose-700 dark:text-rose-400"}`}>
              {pwMsg.text}
            </span>
          )}
        </div>
      </form>

      <fieldset className={`${consoleCard} space-y-2`} data-testid="console-copilot-controls">
        <legend className="font-black text-sm px-1">{isAr ? "المساعد الذكي (AI Copilot)" : "AI Copilot launcher"}</legend>
        <label htmlFor={`${uid}-cp-show`} className="flex items-center gap-2 text-xs min-h-10">
          <input
            id={`${uid}-cp-show`}
            name="copilotLauncherVisible"
            type="checkbox"
            checked={!copilotHidden}
            onChange={(e) => setFlag(COPILOT_HIDDEN_KEY, !e.target.checked, setCopilotHidden)}
          />
          {isAr ? "إظهار زر المساعد الذكي العائم داخل النظام" : "Show the floating AI Copilot launcher inside the ERP"}
        </label>
        <label htmlFor={`${uid}-cp-min`} className="flex items-center gap-2 text-xs min-h-10">
          <input
            id={`${uid}-cp-min`}
            name="copilotStartMinimized"
            type="checkbox"
            checked={copilotMinimized}
            disabled={copilotHidden}
            onChange={(e) => setFlag(COPILOT_MINIMIZED_KEY, e.target.checked, setCopilotMinimized)}
          />
          {isAr ? "بدء المساعد مصغّراً" : "Start the Copilot minimized"}
        </label>
        <p className="text-[11px] text-slate-600 dark:text-slate-300">
          {isAr ? "يُحفظ هذا الإعداد على هذا المتصفح فقط." : "Saved on this browser only."}
        </p>
      </fieldset>
    </section>
  );
}
