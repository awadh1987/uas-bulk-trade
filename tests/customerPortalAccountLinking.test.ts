import test from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import {
  authenticateClientPortalAccount,
  listUnifiedClientsDirectory,
  staffProvisionPortalAccountForCustomer,
  staffReviewClientRegistration,
  staffSyncAndLinkClientAccount,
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

test("ensureCustomerWithAccountTx and staffSyncAndLinkClientAccount deduplicate normalized phone variants and backfill orders", async () => {
  // 1) Create ERP customer with international format phone
  const erpCust = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    return ensureCustomerWithAccountTx(tx, {
      name: "شركة النور للتجارة",
      phone: "+967 773 555 111",
      tenantSlug: "default",
    });
  });

  const beforeCustomers = await prisma.customer.count();
  const beforeArAccounts = await prisma.account.count({
    where: { code: { startsWith: "112190" } },
  });

  // 2) Calling ensureCustomerWithAccountTx with slightly different name & local phone reuses same Customer & COA
  const reused = await prisma.$transaction(async (tx) =>
    ensureCustomerWithAccountTx(tx, {
      name: "شركة النور التجارية",
      phone: "773555111",
      tenantSlug: "default",
    })
  );
  assert.equal(reused.id, erpCust.id);
  assert.equal(await prisma.customer.count(), beforeCustomers);
  assert.equal(
    await prisma.account.count({ where: { code: { startsWith: "112190" } } }),
    beforeArAccounts
  );

  // 3) Create unlinked portal signup + orphan ClientGoodsRequest (customerId = null)
  const portalAcc = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      customerId: null,
      fullName: "شركة النور",
      phone: "773555111",
      normalizedPhone: "773555111",
      email: "noor.portal@example.com",
      normalizedEmail: "noor.portal@example.com",
      passwordHash: hashPassword("Noor1234!"),
      status: "PENDING_APPROVAL",
    },
  });

  const orphanReq = await prisma.clientGoodsRequest.create({
    data: {
      requestNumber: `CREQ-SYNC-${Date.now()}`,
      clientAccountId: portalAcc.id,
      customerId: null,
      sectorType: "COMMERCIAL",
      pickupLocation: "المستودع",
      status: "PENDING_REVIEW",
      totalEstimated: 1500,
    },
  });

  // 4) Sync from clientAccountId side: matches erpCust by normalized phone, backfills orphanReq, writes audit log
  const synced = await staffSyncAndLinkClientAccount({
    clientAccountId: portalAcc.id,
    tenantSlug: "default",
    tenantId: "default",
    actor: { userId: "admin-1", userDisplay: "مدير النظام", userRole: "SUPER_ADMIN" },
  });

  assert.equal(synced.linkedExisting, true);
  assert.equal(synced.client.customerId, erpCust.id);
  assert.equal(synced.client.status, "ACTIVE");
  assert.equal(synced.backfilledRequestsCount, 1);
  assert.equal(await prisma.customer.count(), beforeCustomers);
  assert.equal(
    await prisma.account.count({ where: { code: { startsWith: "112190" } } }),
    beforeArAccounts
  );

  const refreshedReq = await prisma.clientGoodsRequest.findUnique({ where: { id: orphanReq.id } });
  assert.equal(refreshedReq?.customerId, erpCust.id);

  const syncAudit = await prisma.immutableAuditLog.findFirst({
    where: {
      actionType: "CLIENT_UNIFIED_LINK_SYNCED",
      entityReference: portalAcc.id,
    },
  });
  assert.ok(syncAudit, "Expected CLIENT_UNIFIED_LINK_SYNCED audit record");

  // 5) Unified directory lists BOTH 0-order customers and clients with orders
  const zeroOrderCust = await prisma.$transaction(async (tx) =>
    ensureCustomerWithAccountTx(tx, {
      name: "عميل بدون طلبات بعد",
      phone: "778899001",
      tenantSlug: "default",
    })
  );
  const directory = await listUnifiedClientsDirectory("default");
  const syncedEntry = directory.find((d) => d.customerId === erpCust.id);
  const zeroOrderEntry = directory.find((d) => d.customerId === zeroOrderCust.id);

  assert.ok(syncedEntry, "Expected synced customer in unified directory");
  assert.equal(syncedEntry.portalStatus, "ACTIVE");
  assert.equal(syncedEntry.orderCount, 1);
  assert.ok(syncedEntry.accountCode?.startsWith("112190"));

  assert.ok(zeroOrderEntry, "Expected 0-order ERP customer in unified directory");
  assert.equal(zeroOrderEntry.orderCount, 0);
  assert.equal(zeroOrderEntry.portalStatus, null);
  assert.equal(zeroOrderEntry.needsSync, true);
  assert.ok(zeroOrderEntry.accountCode?.startsWith("112190"));
});

test("staffReviewClientRegistration APPROVE auto-links matching ERP Customer by normalized phone without duplicate COA", async () => {
  const erpCust = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);
    return ensureCustomerWithAccountTx(tx, {
      name: "مؤسسة الأفق",
      phone: "00967774112233",
      tenantSlug: "default",
    });
  });

  const beforeCustomers = await prisma.customer.count();
  const pending = await prisma.clientPortalAccount.create({
    data: {
      tenantSlug: "default",
      customerId: null,
      fullName: "مؤسسة الأفق للتجارة",
      phone: "774112233",
      normalizedPhone: "774112233",
      email: "ofoq@example.com",
      normalizedEmail: "ofoq@example.com",
      passwordHash: hashPassword("Ofoq1234!"),
      status: "PENDING_APPROVAL",
    },
  });

  const approved = await staffReviewClientRegistration({
    clientAccountId: pending.id,
    action: "APPROVE",
    actor: { userId: "admin-1", userDisplay: "مدير النظام", userRole: "SUPER_ADMIN" },
  });

  assert.equal(approved.status, "ACTIVE");
  assert.equal(approved.customerId, erpCust.id);
  assert.equal(await prisma.customer.count(), beforeCustomers);
});
