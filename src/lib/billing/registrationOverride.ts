import { appendControlPanelAudit } from "@/lib/controlPanel/governanceStore";
import {
  SubscriptionError,
  confirmPaymentAndIssueLicense,
  createSubscriptionOrder,
  type SubscriptionOrder,
} from "./subscriptionService";

export interface RegistrationOverrideInput {
  idempotencyKey: string;
  plan: string;
  companyName: string;
  nameAr?: string;
  nameEn?: string;
  preferredSlug?: string;
  adminEmail: string;
  /** Mandatory audit justification (10–500 chars). */
  reason: string;
  validityDays?: number;
  users?: number;
  branches?: number;
}

export interface OverrideActor {
  email: string;
  role: string;
}

function optInt(v: unknown, min: number, max: number, label: string): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new SubscriptionError(`${label} must be ${min}..${max}`, "INVALID_OVERRIDE");
  }
  return n;
}

/**
 * Registers a tenant without payment (platform admin only — caller must have passed
 * `requireSuperadminRootAuth`). Idempotent per idempotency key: replays return the same order and
 * never issue a second license. Every override is audited with the mandatory reason.
 */
export async function registerTenantWithoutPayment(
  input: RegistrationOverrideInput,
  actor: OverrideActor
): Promise<{ order: SubscriptionOrder; created: boolean }> {
  const reason = String(input.reason || "").replace(/\s+/g, " ").trim();
  if (reason.length < 10 || reason.length > 500) {
    throw new SubscriptionError("A reason of 10-500 characters is required", "REASON_REQUIRED");
  }
  const validityDays = optInt(input.validityDays, 1, 3650, "Validity days");
  const users = optInt(input.users, 1, 10000, "Users");
  const branches = optInt(input.branches, 1, 1000, "Branches");

  const { order: created, created: isNew } = await createSubscriptionOrder(
    {
      idempotencyKey: input.idempotencyKey,
      plan: input.plan,
      method: "ADMIN_OVERRIDE",
      currency: "USD",
      companyName: input.companyName,
      nameAr: input.nameAr,
      nameEn: input.nameEn,
      preferredSlug: input.preferredSlug,
      contactEmail: input.adminEmail,
      adminEmail: input.adminEmail,
    },
    {
      override: {
        reason,
        actorEmail: actor.email,
        actorRole: actor.role,
        at: new Date().toISOString(),
        validityDays,
        users,
        branches,
      },
    }
  );

  if (isNew) {
    appendControlPanelAudit({
      actorEmail: actor.email,
      actorRole: actor.role,
      actionType: "REGISTRATION_OVERRIDE_REQUESTED",
      targetTenantSlug: created.slug,
      targetEntityType: "LICENSE",
      targetEntityId: created.id,
      details: `No-payment registration for ${created.companyName}: ${reason}`,
      metadata: { plan: created.plan, validityDays, users, branches },
    });
  }

  const order = await confirmPaymentAndIssueLicense(created.id, "ADMIN_OVERRIDE", (issued) => {
    appendControlPanelAudit({
      actorEmail: actor.email,
      actorRole: actor.role,
      actionType: "REGISTRATION_OVERRIDE_LICENSE_ISSUED",
      targetTenantSlug: issued.slug,
      targetEntityType: "LICENSE",
      targetEntityId: issued.licenseId || issued.id,
      details: `License issued without payment (order ${issued.id}): ${reason}`,
    });
  });
  return { order, created: isNew };
}
