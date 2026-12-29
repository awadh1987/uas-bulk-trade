import { NextRequest, NextResponse } from "next/server";
import { extractTrustedClientIp } from "@/lib/security/clientIp";
import { defaultPrisma, prisma } from "@/lib/prisma";
import { getActiveTenantId, normalizeTenantId } from "@/lib/tenant/tenantContext";
import {
  canAccessModule,
  canApprove,
  canCreate,
  canDeleteVoid,
  canEdit,
  canEditDate,
  canManageLandingCms,
  canManageSettings,
  canManageTreasury,
  canPostLedger,
  isReadOnly,
  normalizeRole,
  type ModuleIdentifier,
} from "@/lib/permissions";
import { parseAssignedProjects } from "@/lib/serverBootstrap";
import { checkLicenseAndClock } from "@/lib/licensing/guard";
import { getRuntimeConfig } from "@/lib/runtimeMode";
import { extractSessionTokenFromRequest } from "@/lib/authSession";
import {
  isDeviceSessionRevoked,
  isUserSessionRevoked,
} from "@/lib/controlPanel/governanceStore";
import { buildCorsHeaders, corsOptionsResponse } from "@/lib/cors";
import type { UasUser, UserRole } from "@/types/uas";

export { buildCorsHeaders, corsOptionsResponse };

export interface ActorPayload {
  userId?: string | null;
  userDisplay?: string;
  userRole?: string;
  role?: string;
}

export interface ResolvedActor {
  userId: string | null;
  userDisplay: string;
  userRole: UserRole;
  user?: UasUser | null;
  claimedRole?: UserRole;
  sessionTenantId?: string;
  sessionDeviceId?: string;
  sessionIat?: number;
  sessionVerified?: boolean;
  authenticated?: boolean;
  invalidToken?: boolean;
  sessionRevoked?: boolean;
  deviceRevoked?: boolean;
  tenantMismatch?: boolean;
  inactive?: boolean;
  spoofAttempt?: boolean;
}

const USER_AUTH_SELECT = {
  id: true,
  username: true,
  email: true,
  name: true,
  fullName: true,
  displayName: true,
  role: true,
  active: true,
  isActive: true,
  archivedAt: true,
  department: true,
  avatarChar: true,
  avatarColor: true,
  useCustomPermissions: true,
  customAllowedGroups: true,
  customPermissionsJson: true,
  mustChangePassword: true,
  passwordUpdatedAt: true,
  assignedProjects: true,
} as const;

function safeDecodeHeaderValue(raw?: string | null): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

export function extractActor(
  body: Record<string, unknown>,
  req?: NextRequest
): ResolvedActor {
  const session = extractSessionTokenFromRequest(req);
  if (session.payload) {
    const role = normalizeRole(session.payload.role);
    return {
      userId: session.payload.uid,
      userDisplay: session.payload.disp || `مستخدم النظام (${role})`,
      userRole: role,
      sessionTenantId: normalizeTenantId(session.payload.tid),
      sessionDeviceId: session.payload.did || undefined,
      sessionIat: session.payload.iat,
      sessionVerified: true,
      authenticated: true,
    };
  }
  if (session.hadInvalidToken) {
    return {
      userId: null,
      userDisplay: "غير مصرح",
      userRole: "EXTERNAL_AUDITOR",
      sessionVerified: false,
      authenticated: false,
      invalidToken: true,
    };
  }

  const actor = (body?.actor as ActorPayload | undefined) || {};
  const headerUserId = req?.headers.get("x-uas-user-id")?.trim() || undefined;
  const headerRole = req?.headers.get("x-uas-role")?.trim() || undefined;
  const headerDisplay = safeDecodeHeaderValue(req?.headers.get("x-uas-user-display"));

  const rawBodyUserId =
    typeof actor.userId === "string"
      ? actor.userId.trim()
      : typeof body?.userId === "string"
        ? body.userId.trim()
        : undefined;

  const userId = rawBodyUserId || headerUserId || null;
  const rawClaimedRole =
    actor.userRole ||
    actor.role ||
    (typeof body?.userRole === "string" ? body.userRole : undefined) ||
    headerRole ||
    undefined;

  const claimedRole = rawClaimedRole ? normalizeRole(rawClaimedRole) : undefined;
  const userRole: UserRole = userId && claimedRole ? claimedRole : "EXTERNAL_AUDITOR";

  return {
    userId,
    userDisplay:
      actor.userDisplay ||
      headerDisplay ||
      (userId ? `مستخدم (${userId})` : "غير مصرح"),
    userRole,
    claimedRole,
    sessionVerified: false,
    authenticated: false,
  };
}

export async function resolveVerifiedActor(
  body: Record<string, unknown>,
  req?: NextRequest
): Promise<ResolvedActor> {
  const actor = extractActor(body, req);
  if (actor.invalidToken || !actor.userId) {
    return {
      userId: null,
      userDisplay: actor.userDisplay || "غير مصرح",
      userRole: "EXTERNAL_AUDITOR",
      user: null,
      sessionVerified: false,
      authenticated: false,
      invalidToken: actor.invalidToken,
    };
  }

  const activeTenantId = normalizeTenantId(getActiveTenantId());
  const tokenTenantId = actor.sessionVerified
    ? normalizeTenantId(actor.sessionTenantId)
    : activeTenantId;

  if (!actor.sessionVerified) {
    let dbRole: UserRole | null = null;
    if (actor.userId) {
      const matched = await prisma.user.findFirst({
        where: {
          OR: [{ id: actor.userId }, { username: actor.userId }],
        },
        select: { role: true },
      });
      if (matched) {
        dbRole = normalizeRole(matched.role);
      }
    }

    const roleSpoof =
      (Boolean(actor.claimedRole) && dbRole !== null && actor.claimedRole !== dbRole) ||
      (!actor.userId && Boolean(actor.claimedRole));

    return {
      userId: null,
      userDisplay: "غير مصرح",
      userRole: "EXTERNAL_AUDITOR",
      user: null,
      sessionVerified: false,
      authenticated: false,
      ...(roleSpoof ? { spoofAttempt: true } : {}),
    };
  }

  let dbUser = null;

  if (tokenTenantId !== activeTenantId) {
    // Only a live, active root ("default") SUPER_ADMIN may operate across provisioned tenants.
    // Tenant-scoped tokens (even tenant SUPER_ADMINs) are strictly confined to their own `tid`.
    if (tokenTenantId !== "default") {
      return {
        userId: null,
        userDisplay: "غير مصرح",
        userRole: "EXTERNAL_AUDITOR",
        user: null,
        sessionVerified: false,
        authenticated: false,
        tenantMismatch: true,
      };
    }

    const rootUser = await defaultPrisma.user.findFirst({
      where: {
        OR: [{ id: actor.userId }, { username: actor.userId }],
      },
      select: USER_AUTH_SELECT,
    });

    if (!rootUser) {
      return {
        userId: null,
        userDisplay: "غير مصرح",
        userRole: "EXTERNAL_AUDITOR",
        user: null,
        sessionVerified: false,
        authenticated: false,
      };
    }

    if (rootUser.active === false || rootUser.isActive === false || Boolean(rootUser.archivedAt)) {
      return {
        userId: rootUser.id,
        userDisplay: `${rootUser.displayName || rootUser.name} (${normalizeRole(rootUser.role)})`,
        userRole: normalizeRole(rootUser.role),
        user: null,
        sessionVerified: true,
        authenticated: false,
        inactive: true,
      };
    }

    if (normalizeRole(rootUser.role) !== "SUPER_ADMIN") {
      return {
        userId: rootUser.id,
        userDisplay: `${rootUser.displayName || rootUser.name} (${normalizeRole(rootUser.role)})`,
        userRole: normalizeRole(rootUser.role),
        user: null,
        sessionVerified: true,
        authenticated: false,
        tenantMismatch: true,
      };
    }

    dbUser = rootUser;
  } else {
    dbUser = await prisma.user.findFirst({
      where: {
        OR: [{ id: actor.userId }, { username: actor.userId }],
      },
      select: USER_AUTH_SELECT,
    });
  }

  if (!dbUser) {
    return {
      userId: null,
      userDisplay: "غير مصرح",
      userRole: "EXTERNAL_AUDITOR",
      user: null,
      sessionVerified: false,
      authenticated: false,
    };
  }

  const role = normalizeRole(dbUser.role);
  const displayLabel = `${dbUser.displayName || dbUser.name} (${role})`;

  if (actor.sessionVerified && isUserSessionRevoked(tokenTenantId, dbUser.id, actor.sessionIat)) {
    return {
      userId: null,
      userDisplay: displayLabel,
      userRole: role,
      user: null,
      sessionVerified: false,
      authenticated: false,
      invalidToken: true,
      sessionRevoked: true,
    };
  }

  const requestDeviceId =
    (actor.sessionDeviceId || req?.headers?.get?.("x-uas-device-id") || "").trim() || undefined;

  if (
    actor.sessionVerified &&
    requestDeviceId &&
    isDeviceSessionRevoked(tokenTenantId, requestDeviceId, actor.sessionIat)
  ) {
    return {
      userId: null,
      userDisplay: displayLabel,
      userRole: role,
      user: null,
      sessionVerified: false,
      authenticated: false,
      invalidToken: true,
      deviceRevoked: true,
    };
  }

  if (requestDeviceId) {
    try {
      const devRow = await prisma.tenantDevice.findUnique({
        where: { deviceId: requestDeviceId },
        select: { status: true },
      });
      if (devRow?.status === "REVOKED") {
        return {
          userId: null,
          userDisplay: displayLabel,
          userRole: role,
          user: null,
          sessionVerified: false,
          authenticated: false,
          invalidToken: true,
          deviceRevoked: true,
        };
      }
    } catch {
      // Ignore if TenantDevice table is unavailable in isolated unit tests
    }
  }

  if (dbUser.active === false || dbUser.isActive === false || Boolean(dbUser.archivedAt)) {
    return {
      userId: dbUser.id,
      userDisplay: displayLabel,
      userRole: role,
      user: null,
      sessionVerified: actor.sessionVerified,
      authenticated: false,
      inactive: true,
    };
  }

  // Reject unverified role escalation / spoofing when no signed session token was presented
  if (!actor.sessionVerified && actor.claimedRole && actor.claimedRole !== role) {
    return {
      userId: dbUser.id,
      userDisplay: displayLabel,
      userRole: role,
      user: null,
      sessionVerified: false,
      authenticated: false,
      spoofAttempt: true,
    };
  }

  let customAllowedGroups: string[] = [];
  try {
    if (dbUser.customAllowedGroups) {
      const parsed = JSON.parse(dbUser.customAllowedGroups);
      if (Array.isArray(parsed)) customAllowedGroups = parsed.map(String);
    }
  } catch {
    customAllowedGroups = [];
  }

  let customPermissionsJson: Record<string, boolean> = {};
  try {
    if (dbUser.customPermissionsJson) {
      const parsed = JSON.parse(dbUser.customPermissionsJson);
      if (parsed && typeof parsed === "object") customPermissionsJson = parsed;
    }
  } catch {
    customPermissionsJson = {};
  }

  const uasUser: UasUser = {
    id: dbUser.id,
    username: dbUser.username,
    name: dbUser.name,
    fullName: dbUser.fullName,
    displayName: dbUser.displayName ?? "",
    phone: "",
    email: dbUser.email ?? "",
    role,
    department: dbUser.department,
    active: dbUser.active && (dbUser.isActive ?? true),
    isActive: dbUser.isActive ?? dbUser.active,
    avatarChar: dbUser.avatarChar,
    avatarColor: dbUser.avatarColor ?? "#059669",
    useCustomPermissions: Boolean(dbUser.useCustomPermissions),
    customAllowedGroups,
    customPermissionsJson,
    mustChangePassword: Boolean(dbUser.mustChangePassword),
    passwordUpdatedAt: dbUser.passwordUpdatedAt ? dbUser.passwordUpdatedAt.toISOString() : null,
    assignedProjects: parseAssignedProjects(dbUser.assignedProjects),
  };

  return {
    userId: dbUser.id,
    userDisplay: displayLabel,
    userRole: role,
    user: uasUser,
    sessionDeviceId: requestDeviceId,
    sessionVerified: actor.sessionVerified,
    authenticated: true,
  };
}

export interface ApiAuthCheck {
  moduleId?: ModuleIdentifier;
  action?: "view" | "create" | "edit" | "delete" | "approve" | "post" | "treasury" | "cms" | "settings";
  dateChanged?: boolean;
}

export async function authorizeApiAction(
  body: Record<string, unknown>,
  req: NextRequest | undefined,
  check: ApiAuthCheck
): Promise<
  | { ok: true; actor: ResolvedActor }
  | { ok: false; response: NextResponse }
> {
  const actor = await resolveVerifiedActor(body, req);

  if (actor.spoofAttempt) {
    return {
      ok: false,
      response: forbiddenError(
        "⛔ رفض أمني: عدم تطابق الصلاحية المرسلة مع الصلاحية المسجلة / Role spoofing detected"
      ),
    };
  }

  if (actor.tenantMismatch) {
    return {
      ok: false,
      response: forbiddenError(
        "⛔ رفض أمني: الرمز غير مصرح للوصول إلى بيانات هذه المنشأة / Cross-tenant session denied"
      ),
    };
  }

  if (actor.deviceRevoked) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            "🔒 تم إلغاء صلاحية هذا الجهاز نهائياً — يرجى إعادة التفعيل أو مراجعة مدير النظام / Device revoked by administrator",
          code: "DEVICE_REVOKED",
          clearCredentials: true,
        },
        { status: 403 }
      ),
    };
  }

  if (actor.sessionRevoked) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "🔒 تم إنهاء الجلسة وإلغاء صلاحية الدخول لهذا الحساب / Session revoked by administrator",
          code: "SESSION_REVOKED",
        },
        { status: 401 }
      ),
    };
  }

  if (actor.inactive) {
    return {
      ok: false,
      response: forbiddenError("🔒 الحساب موقوف أو مؤرشف — لا يمكن تنفيذ الإجراء المطلوب"),
    };
  }

  if (!actor.authenticated || !actor.userId || !actor.user) {
    return {
      ok: false,
      response: unauthorizedError(),
    };
  }

  if (actor.user.mustChangePassword) {
    let pathname = "";
    try {
      pathname = req?.nextUrl?.pathname || (req?.url ? new URL(req.url, "http://localhost").pathname : "");
    } catch {
      pathname = "";
    }
    const isPasswordChangeExempt =
      pathname === "/api/users/me/password" ||
      pathname === "/api/auth/change-password" ||
      pathname === "/api/auth/logout" ||
      pathname === "/api/auth/login" ||
      pathname.startsWith("/api/licensing/");
    if (!isPasswordChangeExempt) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error:
              "🔒 يجب تغيير كلمة المرور المؤقتة أولاً قبل الوصول إلى عمليات النظام / Mandatory password change required before accessing workspace",
            code: "MUST_CHANGE_PASSWORD",
            mustChangePassword: true,
          },
          { status: 403 }
        ),
      };
    }
  }

  // Licensing & Monotonic Clock & LAN Seat check on mutations (Fail Closed)
  if (req && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method.toUpperCase())) {
    try {
      const runtimeConfig = getRuntimeConfig();
      const seatToken = req.headers.get("x-uas-seat-token") || undefined;
      const clientIp = extractTrustedClientIp(req, "local");
      const deviceName = req.headers.get("x-uas-device-name") || undefined;
      const guard = await checkLicenseAndClock(runtimeConfig.mode, seatToken, clientIp, deviceName);
      if (!guard.allowed) {
        return {
          ok: false,
          response: NextResponse.json(
            {
              error: guard.error,
              code: guard.code || `LICENSE_${guard.status}`,
              status: guard.status,
            },
            { status: 402 } // Payment Required / License Tamper Lock
          ),
        };
      }
    } catch (e) {
      console.error("[Licensing Check in authorizeApiAction Error]:", e);
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "تعذر التحقق من صلاحية الترخيص وساعة النظام / License verification failed",
            code: "LICENSE_VERIFICATION_FAILED",
          },
          { status: 403 }
        ),
      };
    }
  }

  const target = actor.user;
  const httpMethod = req ? req.method.toUpperCase() : "GET";
  const isMutatingMethod = ["POST", "PUT", "PATCH", "DELETE"].includes(httpMethod);

  // Fail closed: read-only roles (e.g. EXTERNAL_AUDITOR) cannot perform any mutating HTTP request
  // even when a caller invokes authorizeApiAction(body, req, {}) without an explicit check.action.
  if (
    ((check.action && check.action !== "view") || (!check.action && isMutatingMethod)) &&
    isReadOnly(target)
  ) {
    return {
      ok: false,
      response: forbiddenError("🔒 حساب المدقق المالي للقراءة فقط — لا يمكن إجراء تعديلات أو إضافات"),
    };
  }
  if ((!check.action || check.action === "view") && check.moduleId && !canAccessModule(target, check.moduleId)) {
    return {
      ok: false,
      response: forbiddenError("⛔ ليس لديك صلاحية الاطلاع على هذا القسم"),
    };
  }
  if (check.dateChanged && !canEditDate(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ صلاحية تعديل تواريخ المعاملات محصورة بمدير النظام، مدير المشاريع، ورئيس الحسابات"),
    };
  }
  if (check.action === "create" && !canCreate(target, check.moduleId)) {
    return {
      ok: false,
      response: forbiddenError("⛔ ليس لديك صلاحية الإضافة في هذا القسم"),
    };
  }
  if (check.action === "edit" && !canEdit(target, check.moduleId)) {
    return {
      ok: false,
      response: forbiddenError("⛔ ليس لديك صلاحية التعديل في هذا القسم"),
    };
  }
  if (check.action === "delete" && !canDeleteVoid(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ صلاحية الحذف أو العكس محصورة بالإدارة العليا ورئيس الحسابات"),
    };
  }
  if (check.action === "approve" && !canApprove(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ ليس لديك صلاحية الاعتماد المالي"),
    };
  }
  if (check.action === "post" && !canPostLedger(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ ترحيل وتعديل القيود المحاسبية محصور بمدير النظام ورئيس الحسابات"),
    };
  }
  if (check.action === "treasury" && !canManageTreasury(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ إدارة الخزائن والبنوك والمحافظ والتحويلات محصورة بالإدارة المالية"),
    };
  }
  if (check.action === "cms" && !canManageLandingCms(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ تعديل الهوية البصرية وبوابة CMS محصور بمدير النظام العام"),
    };
  }
  if (check.action === "settings" && !canManageSettings(target)) {
    return {
      ok: false,
      response: forbiddenError("⛔ تعديل إعدادات المنشأة والهوية البصرية يتطلب صلاحية إدارة الإعدادات / Settings management permission required"),
    };
  }

  return { ok: true, actor };
}

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

const INTERNAL_ERROR_LEAK_RE =
  /(prisma|sqlstate|postgres|sqlite|syntax error|unique constraint|foreign key constraint|stack\s*trace|at\s+\S+\s*\(|\/var\/www\/|\/srv\/|\/opt\/|passwordhash|sessionsecret)/i;

/**
 * Strips raw Prisma/SQL/stack/path internals from 5xx messages while preserving safe domain errors.
 */
export function sanitizeApiErrorMessage(
  err: unknown,
  fallback = "حدث خطأ داخلي في الخادم / Internal server error"
): string {
  const raw = err instanceof Error ? err.message : String(err || "");
  if (!raw.trim()) return fallback;
  if (raw.includes("\n    at ") || INTERNAL_ERROR_LEAK_RE.test(raw)) {
    return fallback;
  }
  return raw.slice(0, 300);
}

export function safeJsonError(
  err: unknown,
  fallback = "حدث خطأ داخلي في الخادم / Internal server error",
  status = 500
) {
  const message = sanitizeApiErrorMessage(err, fallback);
  return NextResponse.json({ error: message, code: "INTERNAL_ERROR" }, { status });
}

export function requireNonEmptyString(
  value: unknown,
  fieldName: string,
  maxLength = 500
): string {
  if (typeof value !== "string") {
    throw new Error(`VALIDATION_ERROR: ${fieldName} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`VALIDATION_ERROR: ${fieldName} is required`);
  }
  if (trimmed.length > maxLength) {
    throw new Error(`VALIDATION_ERROR: ${fieldName} exceeds max length ${maxLength}`);
  }
  return trimmed;
}

export function requireFinitePositiveNumber(value: unknown, fieldName: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`VALIDATION_ERROR: ${fieldName} must be a finite positive number`);
  }
  return n;
}

export function unauthorizedError(
  message = "غير مصرح: يرجى تسجيل الدخول أولاً / Unauthorized: authentication required"
) {
  return NextResponse.json({ error: message, code: "UNAUTHORIZED" }, { status: 401 });
}

export function forbiddenError(message = "⛔ غير مصرح لك بهذا الإجراء") {
  return NextResponse.json({ error: message, code: "FORBIDDEN" }, { status: 403 });
}

export function lockedError() {
  return NextResponse.json(
    {
      error: "🔒 هذه الفترة المحاسبية مغلقة! لا يمكن التعديل أو الحذف إلا بعد فتح الفترة أو عبر قيد تسوية",
      code: "HARVEST_LOCKED",
    },
    { status: 423 }
  );
}

export function isCommercialPeriodLockError(message: string): boolean {
  const m = String(message || "");
  return (
    m.includes("PERIOD_LOCKED") ||
    m.includes("PERIOD_HARD_CLOSED") ||
    m.includes("PERIOD_SOFT_CLOSED") ||
    m.includes("FISCAL_YEAR_CLOSED")
  );
}

export function periodLockedError(
  message = "🔒 هذه الفترة المحاسبية مقفلة! لا يمكن الترحيل أو التعديل أو الحذف إلا بعد إعادة فتح الفترة أو عبر قيد تسوية معتمد",
  code = "PERIOD_LOCKED"
) {
  return NextResponse.json(
    {
      error: message,
      code,
    },
    { status: 423 }
  );
}

