import { PrismaClient } from "@prisma/client";
import { assertNotProdDatabaseInTest } from "@/lib/testDbGuard";
import { normalizeTenantId } from "@/lib/tenant/tenantContext";

export const TRIAL_DURATION_DAYS = 30;
export const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 24 * 60 * 60 * 1000;
export const TRIAL_EXPIRED_CODE = "TRIAL_EXPIRED_PAYMENT_REQUIRED";

export type TenantSubscriptionStatus = "TRIALING" | "ACTIVE" | "SUSPENDED";

const globalForTrialPrisma = globalThis as unknown as { __trialLifecyclePrisma?: PrismaClient };

function getTrialDb(): PrismaClient {
  if (!globalForTrialPrisma.__trialLifecyclePrisma) {
    assertNotProdDatabaseInTest(process.env.DATABASE_URL);
    globalForTrialPrisma.__trialLifecyclePrisma = new PrismaClient();
  }
  return globalForTrialPrisma.__trialLifecyclePrisma;
}

export interface TrialStartResult {
  started: boolean;
  alreadyUsedTrial: boolean;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  subscriptionStatus: TenantSubscriptionStatus;
}

/**
 * Starts a 30-day free trial without requiring upfront payment.
 * Enforces at most one free trial per normalized tenantId / slug so re-registering
 * an existing or previously trialed tenant cannot reset the 30-day clock.
 */
export async function startThirtyDayTrial(params: {
  tenantId: string;
  slug: string;
  companyName: string;
  nameAr?: string | null;
  nameEn?: string | null;
  plan?: string | null;
}): Promise<TrialStartResult> {
  const db = getTrialDb();
  const normTenantId = normalizeTenantId(params.tenantId);
  const normSlug = String(params.slug || normTenantId).trim().toLowerCase();
  const now = new Date();
  const trialEndsAt = new Date(now.getTime() + TRIAL_DURATION_MS);

  const existing = await db.tenantRegistry.findFirst({
    where: {
      OR: [{ tenantId: normTenantId }, { slug: normSlug }],
    },
  });

  if (existing) {
    if (existing.subscriptionStatus === "ACTIVE") {
      return {
        started: false,
        alreadyUsedTrial: Boolean(existing.trialUsedAt || existing.trialStartedAt),
        trialStartedAt: existing.trialStartedAt,
        trialEndsAt: existing.trialEndsAt,
        subscriptionStatus: "ACTIVE",
      };
    }

    const hadTrial = Boolean(existing.trialUsedAt || existing.trialStartedAt || existing.trialEndsAt);
    if (hadTrial) {
      const evaluated = await evaluateAndEnforceTrialStatus(existing.tenantId);
      return {
        started: false,
        alreadyUsedTrial: true,
        trialStartedAt: evaluated?.trialStartedAt ?? existing.trialStartedAt,
        trialEndsAt: evaluated?.trialEndsAt ?? existing.trialEndsAt,
        subscriptionStatus: (evaluated?.subscriptionStatus as TenantSubscriptionStatus) ?? "SUSPENDED",
      };
    }
  }

  const updated = await db.tenantRegistry.upsert({
    where: { tenantId: normTenantId },
    create: {
      tenantId: normTenantId,
      slug: normSlug,
      companyName: params.companyName,
      nameAr: params.nameAr ?? params.companyName,
      nameEn: params.nameEn ?? params.companyName,
      plan: params.plan ?? null,
      selectedPlan: params.plan ?? null,
      schemaOrDb: normSlug,
      status: "ACTIVE",
      subscriptionStatus: "TRIALING",
      trialStartedAt: now,
      trialEndsAt,
      trialUsedAt: now,
      suspendedAt: null,
      suspensionReason: null,
    },
    update: {
      slug: existing?.slug || normSlug,
      companyName: existing?.companyName || params.companyName,
      selectedPlan: params.plan ?? existing?.selectedPlan ?? null,
      status: "ACTIVE",
      subscriptionStatus: "TRIALING",
      trialStartedAt: now,
      trialEndsAt,
      trialUsedAt: now,
      suspendedAt: null,
      suspensionReason: null,
    },
  });

  return {
    started: true,
    alreadyUsedTrial: false,
    trialStartedAt: updated.trialStartedAt,
    trialEndsAt: updated.trialEndsAt,
    subscriptionStatus: "TRIALING",
  };
}

/**
 * Evaluates whether a trial has reached Day 30. If `subscriptionStatus === "TRIALING"`
 * and `now >= trialEndsAt`, transitions the tenant to `"SUSPENDED"`.
 */
export async function evaluateAndEnforceTrialStatus(rawTenantOrSlug?: string | null) {
  const key = String(rawTenantOrSlug || "").trim().toLowerCase();
  if (!key || key === "default") return null;

  const db = getTrialDb();
  const normId = normalizeTenantId(key);
  const row = await db.tenantRegistry.findFirst({
    where: { OR: [{ tenantId: normId }, { slug: key }] },
  });
  if (!row) return null;

  const now = new Date();
  if (
    row.subscriptionStatus === "TRIALING" &&
    row.trialEndsAt &&
    now.getTime() >= new Date(row.trialEndsAt).getTime()
  ) {
    return db.tenantRegistry.update({
      where: { id: row.id },
      data: {
        subscriptionStatus: "SUSPENDED",
        suspendedAt: row.suspendedAt ?? now,
        suspensionReason: row.suspensionReason ?? TRIAL_EXPIRED_CODE,
      },
    });
  }

  return row;
}

/**
 * Registers or updates a tenant as permanently active without a 30-day trial expiration.
 */
export async function registerPaidPermanentTenant(params: {
  tenantId: string;
  slug: string;
  companyName: string;
  nameAr?: string | null;
  nameEn?: string | null;
  plan?: string | null;
}): Promise<void> {
  const db = getTrialDb();
  const normTenantId = normalizeTenantId(params.tenantId);
  const normSlug = String(params.slug || normTenantId).trim().toLowerCase();
  await db.tenantRegistry.upsert({
    where: { tenantId: normTenantId },
    create: {
      tenantId: normTenantId,
      slug: normSlug,
      companyName: params.companyName,
      nameAr: params.nameAr ?? params.companyName,
      nameEn: params.nameEn ?? params.companyName,
      plan: params.plan ?? null,
      selectedPlan: params.plan ?? null,
      schemaOrDb: normSlug,
      status: "ACTIVE",
      subscriptionStatus: "ACTIVE",
      trialStartedAt: null,
      trialEndsAt: null,
      suspendedAt: null,
      suspensionReason: null,
    },
    update: {
      slug: normSlug,
      plan: params.plan ?? undefined,
      selectedPlan: params.plan ?? undefined,
      status: "ACTIVE",
      subscriptionStatus: "ACTIVE",
      trialStartedAt: null,
      trialEndsAt: null,
      suspendedAt: null,
      suspensionReason: null,
    },
  });
}

/**
 * Restores access once a tier is selected and payment is confirmed.
 */
export async function activateTenantAfterPayment(params: {
  tenantIdOrSlug: string;
  planId: string;
}): Promise<void> {
  const key = String(params.tenantIdOrSlug || "").trim().toLowerCase();
  if (!key || key === "default") return;

  const db = getTrialDb();
  const normId = normalizeTenantId(key);
  const existing = await db.tenantRegistry.findFirst({
    where: { OR: [{ tenantId: normId }, { slug: key }] },
  });
  if (!existing) return;

  await db.tenantRegistry.update({
    where: { id: existing.id },
    data: {
      plan: params.planId || existing.plan,
      selectedPlan: params.planId || existing.selectedPlan,
      status: "ACTIVE",
      subscriptionStatus: "ACTIVE",
      suspendedAt: null,
      suspensionReason: null,
    },
  });
}

/**
 * Checks if a tenant is currently suspended due to trial expiration.
 * Billing/subscription/payment/webhook routes should bypass this block so the tenant
 * can choose a tier and submit payment to unlock.
 */
export async function isTenantTrialSuspended(rawTenantOrSlug?: string | null): Promise<{
  suspended: boolean;
  code?: string;
  trialEndsAt?: Date | null;
}> {
  const row = await evaluateAndEnforceTrialStatus(rawTenantOrSlug);
  if (!row) return { suspended: false };
  if (row.subscriptionStatus === "SUSPENDED") {
    return {
      suspended: true,
      code: row.suspensionReason || TRIAL_EXPIRED_CODE,
      trialEndsAt: row.trialEndsAt,
    };
  }
  return { suspended: false, trialEndsAt: row.trialEndsAt };
}
