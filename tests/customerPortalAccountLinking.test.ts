import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import {
  authenticateClientPortalAccount,
  staffProvisionPortalAccountForCustomer,
} from "../src/lib/clientPortal/portalService";
import { hashPassword } from "../src/lib/serverBootstrap";

test("staffProvisionPortalAccountForCustomer provisions an ACTIVE portal account reusing existing Customer and COA without duplication", async () => {
  const customer = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const created = await ensureCustomerWithAccountTx(tx, {
      name: "عميل تجاري للربط بالبوابة",
      phone: "770468099",
      tenantSlug: "default",
    });
    return tx.customer.update({
      where: { id: created.id },
      data: { creditLimit: 1_000_000, pricingTier: "WHOLESALE" },
      include: { account: true },
    });
  });

  const beforeCustomerCount = await prisma.customer.count();
  const beforeArAccountsCount = await prisma.account.count({
    where: { code: { startsWith: "112190" } },
  });

  const res = await staffProvisionPortalAccountForCustomer({
    customerId: customer.id,
    tenantSlug: "default",
    tenantId: "default",
    actor: { userId: "admin-1", userDisplay: "مدير النظام", userRole: "SUPER_ADMIN" },
  });

  assert.equal(res.linkedExisting, false);
  assert.equal(res.alreadyLinked, false);
  assert.equal(res.client.status, "ACTIVE");
  assert.equal(res.client.customerId, customer.id);
  assert.equal(res.client.creditLimit, 1_000_000);
  assert.equal(res.client.mustChangePassword, true);
  assert.equal(res.linkedCustomerCode, customer.code);
  assert.equal(res.linkedAccountCode, customer.account?.code ?? null);
  assert.ok(res.temporaryPassword && res.temporaryPassword.length >= 6);

  // Zero duplicate Customer or GL Account rows created
  assert.equal(await prisma.customer.count(), beforeCustomerCount);
  assert.equal(
    await prisma.account.count({ where: { code: { startsWith: "112190" } } }),
    beforeArAccountsCount
  );

  // Append-only audit log written
  const audit = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "PORTAL_ACCOUNT_PROVISIONED_FROM_CUSTOMER",
      entityReference: res.client.id,
    },
  });
  assert.ok(audit, "Expected ImmutableAuditLog entry for portal provisioning");

  // Client can authenticate immediately using the generated temporary password
  const authView = await authenticateClientPortalAccount({
    identifier: customer.phone,
    password: res.temporaryPassword,
    tenantSlug: "default",
  });
  assert.equal(authView.id, res.client.id);
  assert.equal(authView.customerId, customer.id);

  // Idempotent re-call returns existing linked account without duplicates
  const second = await staffProvisionPortalAccountForCustomer({
    customerId: customer.id,
    tenantSlug: "default",
    tenantId: "default",
    actor: { userId: "admin-1", userDisplay: "مدير النظام", userRole: "SUPER_ADMIN" },
  });
  assert.equal(second.alreadyLinked, true);
  assert.equal(second.linkedExisting, true);
  assert.equal(second.client.id, res.client.id);
  assert.equal(await prisma.customer.count(), beforeCustomerCount);
});

test("staffProvisionPortalAccountForCustomer links an unlinked pending ClientPortalAccount matching phone without creating duplicates", async () => {
  const customer = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    return ensureCustomerWithAccountTx(tx, {
      name: "عميل بانتظار الربط",
      phone: "771234567",
      tenantSlug: "default",
    });
  });

  const pendingAcc = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      customerId: null,
      fullName: "عميل بانتظار الربط",
      phone: "771234567",
      normalizedPhone: "771234567",
      email: "pending.link@example.com",
      normalizedEmail: "pending.link@example.com",
      passwordHash: hashPassword("Test1234!"),
      status: "PENDING_APPROVAL",
    },
  });

  const beforeAccounts = await prisma.clientPortalAccount.count();
  const beforeCustomers = await prisma.customer.count();

  const linked = await staffProvisionPortalAccountForCustomer({
    customerId: customer.id,
    tenantSlug: "default",
    tenantId: "default",
    actor: { userId: "admin-1", userDisplay: "مدير النظام", userRole: "SUPER_ADMIN" },
  });

  assert.equal(linked.linkedExisting, true);
  assert.equal(linked.alreadyLinked, false);
  assert.equal(linked.client.id, pendingAcc.id);
  assert.equal(linked.client.customerId, customer.id);
  assert.equal(linked.client.status, "ACTIVE");
  assert.equal(await prisma.clientPortalAccount.count(), beforeAccounts);
  assert.equal(await prisma.customer.count(), beforeCustomers);
});

test("staffProvisionPortalAccountForCustomer rejects archived customers cleanly", async () => {
  const archived = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    const created = await ensureCustomerWithAccountTx(tx, {
      name: "عميل مؤرشف",
      phone: "779876543",
      tenantSlug: "default",
    });
    return tx.customer.update({
      where: { id: created.id },
      data: { isActive: false, archivedAt: new Date() },
    });
  });

  await assert.rejects(
    () =>
      staffProvisionPortalAccountForCustomer({
        customerId: archived.id,
        tenantSlug: "default",
        tenantId: "default",
        actor: { userId: "admin-1", userDisplay: "مدير النظام", userRole: "SUPER_ADMIN" },
      }),
    /مؤرشف/
  );
});
