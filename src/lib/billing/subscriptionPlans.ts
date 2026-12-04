import type { SuperadminLicensePlan } from "@/lib/licensing/superadminLicenseService";

export type SubscriptionPlanId = "starter" | "pro" | "enterprise";

export interface SubscriptionPlanDef {
  id: SubscriptionPlanId;
  nameAr: string;
  nameEn: string;
  /** Annual price in USD. */
  priceUsd: number;
  currency: "USD";
  validityDays: number;
  users: number;
  branches: number;
}

/** Commercial (trading-first) subscription plans offered on the landing page. */
export const SUBSCRIPTION_PLANS: readonly SubscriptionPlanDef[] = [
  { id: "starter", nameAr: "الأساسية", nameEn: "Starter", priceUsd: 250, currency: "USD", validityDays: 365, users: 2, branches: 1 },
  { id: "pro", nameAr: "الاحترافية", nameEn: "Professional", priceUsd: 600, currency: "USD", validityDays: 365, users: 5, branches: 2 },
  { id: "enterprise", nameAr: "المؤسسية", nameEn: "Enterprise", priceUsd: 1200, currency: "USD", validityDays: 365, users: 7, branches: 3 },
];

export function getSubscriptionPlan(id: unknown): SubscriptionPlanDef | null {
  const key = String(id || "").trim().toLowerCase();
  return SUBSCRIPTION_PLANS.find((p) => p.id === key) || null;
}

export function toLicensePlan(id: SubscriptionPlanId): SuperadminLicensePlan {
  return id as SuperadminLicensePlan;
}
