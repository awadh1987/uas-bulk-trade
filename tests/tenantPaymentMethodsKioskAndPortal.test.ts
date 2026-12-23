import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { ensure6GenerationCoaHierarchy } from "../src/lib/accountingCoreEngine";
import { ensureCustomerWithAccountTx } from "../src/lib/accounting/ledgerService";
import { recordStockLayerInTx } from "../src/lib/inventoryGlBridge";
import {
  pairKioskDevice,
  setKioskDeviceStatus,
} from "../src/lib/kiosk/kioskDeviceService";
import { confirmWalkInTicketToDraft } from "../src/lib/kiosk/walkInGateEngine";
import { getDraftSalesInvoice } from "../src/lib/sales/directSalesDraftEngine";
import { saveTenantPaymentChannel } from "../src/lib/clientPortal/paymentGateService";
import { issueClientPortalToken } from "../src/lib/clientPortal/clientAuth";
import {
  saveTenantPaymentMethodVisibilityConfig,
} from "../src/lib/payments/tenantPaymentMethodProjection";
import {
  GET as kioskApiGet,
  POST as kioskApiPost,
} from "../src/app/api/portal/kiosk/route";
import {
  GET as statementApiGet,
  POST as statementApiPost,
} from "../src/app/api/client-portal/statement/route";
import { GET as portalPaymentsApiGet } from "../src/app/api/client-portal/payments/route";

const ADMIN_ACTOR = {
  userId: "u-pm-admin",
  userRole: "SUPER_ADMIN",
  userDisplay: "مدير المنشأة",
};

const FORBIDDEN_INTERNAL_KEYS = [
  "treasuryAccountId",
  "glAccountId",
  "glAccountCode",
  "glAccountNameAr",
  "treasuryNameAr",
  "balanceYER",
  "dailyLimit",
  "dailyUsedAmount",
  "gatewayCredentialsEnc",
  "purchasePrice",
  "avgUnitCostBase",
  "minSellPrice",
  "margin",
];

function assertNoForbiddenLeakage(payload: unknown, forbiddenStrings: string[] = []) {
  const json = JSON.stringify(payload);
  for (const key of FORBIDDEN_INTERNAL_KEYS) {
    assert.equal(
      json.includes(`"${key}"`),
      false,
      `Found forbidden internal key "${key}" in public response payload`
    );
  }
  for (const secret of forbiddenStrings) {
    if (!secret) continue;
    assert.equal(
      json.includes(secret),
      false,
      `Found forbidden internal value "${secret}" in public response payload`
    );
  }
}

async function seedPaymentMethodTestWorld(suffix: string) {
  const noCreditPhone = `7711${suffix}`;
  const creditPhone = `7799${suffix}`;
  const seeded = await prisma.$transaction(async (tx) => {
    await ensure6GenerationCoaHierarchy(tx);

    const wh =
      (await tx.warehouse.findFirst({ orderBy: { isDefault: "desc" } })) ||
      (await tx.warehouse.create({
        data: {
          code: "WH-PM",
          nameAr: "المستودع الرئيسي",
          nameEn: "Main Warehouse",
          isDefault: true,
        },
      }));

    const pieceUnit =
      (await tx.unitOfMeasure.findFirst({ where: { code: "PIECE" } })) ||
      (await tx.unitOfMeasure.create({
        data: { code: "PIECE", nameAr: "حبة", nameEn: "Piece", isBaseDefault: true },
      }));

    const item = await tx.inventoryItem.create({
      data: {
        tenantSlug: "default",
        sku: `PM-SKU-${suffix}-${Date.now()}`,
        nameAr: "سكر تجاري فاخر",
        nameEn: "Commercial Sugar",
        sectorType: "COMMERCIAL",
        itemType: "STOCKABLE",
        status: "ACTIVE",
        isActive: true,
        baseUnitId: pieceUnit.id,
        defaultWarehouseId: wh.id,
        purchasePrice: 4321,
        wholesalePrice: 6000,
        retailPrice: 6500,
        minSellPrice: 5500,
      },
    });

    await recordStockLayerInTx(tx, {
      itemId: item.id,
      warehouseId: wh.id,
      enteredQty: 50,
      enteredUnitId: pieceUnit.id,
      factorToBase: 1,
      qtyBase: 50,
      unitCostBase: 4321,
      movementType: "OPENING",
      referenceType: "OPENING",
      referenceId: `OPEN-PM-TEST-${suffix}`,
      postGl: false,
    });

    const treasury = await tx.treasuryAccount.findFirst({
      where: { isActive: true },
      include: { account: { select: { code: true } } },
      orderBy: { code: "asc" },
    });
    assert.ok(treasury, "Expected active TreasuryAccount");

    // Set a distinct non-zero balance on treasury so we can prove zero balance leakage & zero mutation
    await tx.treasuryAccount.update({
      where: { id: treasury.id },
      data: {
        balance: 987654.32,
        balanceYER: 987654.32,
      },
    });

    const noCreditCustomer = await ensureCustomerWithAccountTx(tx, {
      name: `عميل نقدي بدون حد ائتماني ${suffix}`,
      phone: noCreditPhone,
      tenantSlug: "default",
    });
    await tx.customer.update({
      where: { id: noCreditCustomer.id },
      data: { creditLimit: 0 },
    });

    const creditCustomer = await ensureCustomerWithAccountTx(tx, {
      name: `تاجر جملة معتمد آجل ${suffix}`,
      phone: creditPhone,
      tenantSlug: "default",
    });
    await tx.customer.update({
      where: { id: creditCustomer.id },
      data: { creditLimit: 500000 },
    });

    const portalAccNoCredit = await tx.clientPortalAccount.create({
      data: {
        tenantSlug: "default",
        customerId: noCreditCustomer.id,
        fullName: `عميل البوابة النقدي ${suffix}`,
        phone: noCreditPhone,
        normalizedPhone: noCreditPhone,
        email: `nocredit-${suffix}-${Date.now()}@example.com`,
        normalizedEmail: `nocredit-${suffix}-${Date.now()}@example.com`,
        passwordHash: "hash-test",
        status: "ACTIVE",
        sectorMode: "COMMERCIAL_ONLY",
      },
    });

    const portalAccCredit = await tx.clientPortalAccount.create({
      data: {
        tenantSlug: "default",
        customerId: creditCustomer.id,
        fullName: `عميل البوابة الآجل ${suffix}`,
        phone: creditPhone,
        normalizedPhone: creditPhone,
        email: `credit-${suffix}-${Date.now()}@example.com`,
        normalizedEmail: `credit-${suffix}-${Date.now()}@example.com`,
        passwordHash: "hash-test",
        status: "ACTIVE",
        sectorMode: "COMMERCIAL_ONLY",
      },
    });

    return {
      wh,
      item,
      treasury,
      noCreditCustomer,
      creditCustomer,
      portalAccNoCredit,
      portalAccCredit,
    };
  });

  const walletChannel = await saveTenantPaymentChannel({
    tenantSlug: "default",
    category: "WALLET",
    providerCode: "JAWALI",
    displayNameAr: "محفظة جوالي التجارية",
    displayNameEn: "Jawali Business Wallet",
    currency: "YER",
    accountOrWalletNumber: "770123456",
    beneficiaryName: "شركة التجارة الموحدة",
    instructionsAr: "يرجى ذكر رقم الدور في وصف الحوالة",
    treasuryAccountId: seeded.treasury.id,
    displayOrder: 1,
    isActive: true,
    actor: ADMIN_ACTOR,
  });

  const bankChannelPortalOnly = await saveTenantPaymentChannel({
    tenantSlug: "default",
    category: "BANK",
    providerCode: "KURAIMI_BANK",
    displayNameAr: "بنك الكريمي - بوابة فقط",
    displayNameEn: "Al-Kuraimi Portal Only",
    currency: "SAR",
    accountOrWalletNumber: "3011223344",
    beneficiaryName: "شركة التجارة الموحدة",
    ibanOrBranch: "فرع الستين",
    instructionsAr: "تحويل بنكي لحساب المنشأة",
    treasuryAccountId: seeded.treasury.id,
    displayOrder: 2,
    isActive: true,
    actor: ADMIN_ACTOR,
  });

  await saveTenantPaymentMethodVisibilityConfig({
    tenantSlug: "default",
    patch: {
      channelOverrides: {
        [bankChannelPortalOnly.id]: {
          showInKiosk: false,
          showInClientPortal: true,
        },
      },
    },
    actor: ADMIN_ACTOR,
  });

  return { ...seeded, walletChannel, bankChannelPortalOnly };
}

test("Kiosk payment-method projection has zero treasury/balance/GL leakage, enforces 403 DEVICE_REVOKED, blocks WALKIN-CASH-GUEST credit, and hands off preference to drafts", async () => {
  const { item, treasury, walletChannel, bankChannelPortalOnly, creditCustomer, noCreditCustomer } =
    await seedPaymentMethodTestWorld("10001");

  const paired = await pairKioskDevice({
    tenantSlug: "default",
    label: "شاشة تسجيل طلبات 1",
    mode: "PAIRED_KIOSK",
    screenMode: "GOODS_REGISTRATION_SCREEN",
    actor: ADMIN_ACTOR,
  });

  const kioskHeaders = {
    "x-kiosk-device-id": paired.device.deviceId,
    "x-kiosk-token": paired.pairingToken,
    "content-type": "application/json",
  };

  // 1) GET /api/portal/kiosk?action=status returns safe kiosk-enabled payment methods with ZERO internal leakage
  const statusRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=status", {
      method: "GET",
      headers: kioskHeaders,
    })
  );
  assert.equal(statusRes.status, 200);
  const statusData = (await statusRes.json()) as {
    success: boolean;
    paymentMethods: Array<{
      id: string;
      labelAr: string;
      labelEn: string;
      channelType: string;
      currencies: string[];
      instructions: string | null;
      requiresReference: boolean;
      showInKiosk: boolean;
      showInClientPortal: boolean;
    }>;
  };
  assert.equal(statusData.success, true);
  assert.ok(Array.isArray(statusData.paymentMethods) && statusData.paymentMethods.length >= 2);
  assert.ok(statusData.paymentMethods.some((m) => m.id === "pm:cash" && m.channelType === "CASH"));
  assert.ok(
    statusData.paymentMethods.some(
      (m) => m.id === walletChannel.id && m.channelType === "WALLET" && m.requiresReference === true
    )
  );
  // Visibility toggle respected: portal-only bank channel MUST NOT appear in kiosk!
  assert.equal(
    statusData.paymentMethods.some((m) => m.id === bankChannelPortalOnly.id),
    false,
    "Channel with showInKiosk=false must not appear on kiosk"
  );
  // Strictly zero treasury balance, GL code, internal treasury ID, or cost leakage
  assertNoForbiddenLeakage(statusData, [
    "987654.32",
    "987654",
    treasury.account?.code || "",
    "4321",
  ]);

  // 2) Anonymous WALKIN-CASH-GUEST selecting CREDIT_ELIGIBLE (`pm:credit`) MUST be blocked with 403
  const anonCreditRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: { ...kioskHeaders, "x-idempotency-key": `kiosk-anon-credit-${Date.now()}` },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        preferredPaymentMethodId: "pm:credit",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 1 }],
      }),
    })
  );
  assert.equal(anonCreditRes.status, 403);
  const anonCreditBody = (await anonCreditRes.json()) as { code?: string };
  assert.equal(anonCreditBody.code, "CREDIT_NOT_ALLOWED_FOR_WALKIN_GUEST");

  // 3) Customer without active credit terms (`creditLimit = 0`) selecting `pm:credit` MUST also be blocked
  const zeroCreditRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: { ...kioskHeaders, "x-idempotency-key": `kiosk-zero-credit-${Date.now()}` },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        customerName: noCreditCustomer.nameAr,
        customerPhone: noCreditCustomer.phone,
        preferredPaymentMethodId: "pm:credit",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 1 }],
      }),
    })
  );
  assert.equal(zeroCreditRes.status, 403);
  const zeroCreditBody = (await zeroCreditRes.json()) as { code?: string };
  assert.equal(zeroCreditBody.code, "CREDIT_NOT_ALLOWED_FOR_WALKIN_GUEST");

  // 4) Anonymous walk-in selecting wallet preference + reference succeeds (201) without mutating GL/Treasury,
  //    and hands off cleanly to Gate Queue ticket & DirectSalesInvoiceComposer draft
  const jeCountBefore = await prisma.journalEntry.count();
  const rvCountBefore = await prisma.receiptVoucher.count();

  const walkInRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: { ...kioskHeaders, "x-idempotency-key": `kiosk-wallet-ok-${Date.now()}` },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        preferredPaymentMethodId: walletChannel.id,
        paymentReference: "JWL-778899",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 2 }],
      }),
    })
  );
  assert.equal(walkInRes.status, 201);
  const walkInBody = (await walkInRes.json()) as {
    success: boolean;
    ticket: {
      id: string;
      preferredPaymentMethodId: string | null;
      preferredPaymentMethodLabelAr: string | null;
      preferredPaymentMethodChannelType: string | null;
      paymentReference: string | null;
    };
  };
  assert.equal(walkInBody.success, true);
  assert.equal(walkInBody.ticket.preferredPaymentMethodId, walletChannel.id);
  assert.equal(walkInBody.ticket.preferredPaymentMethodLabelAr, "محفظة جوالي التجارية");
  assert.equal(walkInBody.ticket.preferredPaymentMethodChannelType, "WALLET");
  assert.equal(walkInBody.ticket.paymentReference, "JWL-778899");
  assertNoForbiddenLeakage(walkInBody, ["987654.32", treasury.account?.code || ""]);

  // Confirm to DirectSalesInvoiceComposer draft -> preference & internal treasury handed off, still ZERO GL/RV!
  const confirmed = await confirmWalkInTicketToDraft({
    tenantSlug: "default",
    ticketId: walkInBody.ticket.id,
    actor: ADMIN_ACTOR,
  });
  const draft = await getDraftSalesInvoice({
    tenantSlug: "default",
    draftId: confirmed.draftId,
    actor: ADMIN_ACTOR,
  });
  assert.ok(draft);
  assert.equal(draft.preferredPaymentMethodId, walletChannel.id);
  assert.equal(draft.preferredPaymentMethodLabelAr, "محفظة جوالي التجارية");
  assert.equal(draft.paymentReference, "JWL-778899");
  assert.equal(draft.treasuryAccountId, treasury.id);
  assert.equal(await prisma.journalEntry.count(), jeCountBefore);
  assert.equal(await prisma.receiptVoucher.count(), rvCountBefore);

  // 5) Permanent customer WITH active credit terms (`creditLimit > 0`) can choose `pm:credit`
  const creditOkRes = await kioskApiPost(
    new NextRequest("http://localhost:3010/api/portal/kiosk", {
      method: "POST",
      headers: { ...kioskHeaders, "x-idempotency-key": `kiosk-credit-ok-${Date.now()}` },
      body: JSON.stringify({
        action: "DIRECT_REGISTER_GOODS",
        customerName: creditCustomer.nameAr,
        customerPhone: creditCustomer.phone,
        preferredPaymentMethodId: "pm:credit",
        items: [{ itemId: item.id, description: item.nameAr, unitCode: "PIECE", quantity: 1 }],
      }),
    })
  );
  assert.equal(creditOkRes.status, 201);
  const creditOkBody = (await creditOkRes.json()) as { ticket: { id: string; preferredPaymentMethodChannelType: string } };
  assert.equal(creditOkBody.ticket.preferredPaymentMethodChannelType, "CREDIT_ELIGIBLE");
  const creditDraftRes = await confirmWalkInTicketToDraft({
    tenantSlug: "default",
    ticketId: creditOkBody.ticket.id,
    actor: ADMIN_ACTOR,
  });
  const creditDraft = await getDraftSalesInvoice({
    tenantSlug: "default",
    draftId: creditDraftRes.draftId,
    actor: ADMIN_ACTOR,
  });
  assert.equal(creditDraft?.settlementMode, "CREDIT");

  // 6) Revoking the kiosk device immediately returns 403 DEVICE_REVOKED
  await setKioskDeviceStatus({
    deviceId: paired.device.deviceId,
    action: "REVOKE",
    reason: "test revocation",
    actor: ADMIN_ACTOR,
  });
  const revokedRes = await kioskApiGet(
    new NextRequest("http://localhost:3010/api/portal/kiosk?action=payment_methods", {
      method: "GET",
      headers: kioskHeaders,
    })
  );
  assert.equal(revokedRes.status, 403);
  const revokedBody = (await revokedRes.json()) as { code?: string };
  assert.equal(revokedBody.code, "DEVICE_REVOKED");
});

test("Client Portal exposes portal-enabled payment methods with credit gating and idempotent staff-verified payment declarations (zero GL/Treasury mutation)", async () => {
  const {
    treasury,
    walletChannel,
    bankChannelPortalOnly,
    portalAccNoCredit,
    portalAccCredit,
  } = await seedPaymentMethodTestWorld("20002");

  const tokenNoCredit = issueClientPortalToken({
    clientAccountId: portalAccNoCredit.id,
    customerId: portalAccNoCredit.customerId,
    tenantId: "default",
    tenantSlug: "default",
    phone: portalAccNoCredit.phone,
    displayName: portalAccNoCredit.fullName,
  });

  const tokenCredit = issueClientPortalToken({
    clientAccountId: portalAccCredit.id,
    customerId: portalAccCredit.customerId,
    tenantId: "default",
    tenantSlug: "default",
    phone: portalAccCredit.phone,
    displayName: portalAccCredit.fullName,
  });

  // 1) Client WITHOUT active credit terms sees wallet + portal-only bank channel, NO `pm:credit`, and ZERO leakage
  const stmtNoCreditRes = await statementApiGet(
    new NextRequest("http://localhost:3010/api/client-portal/statement", {
      method: "GET",
      headers: { "x-uas-client-token": tokenNoCredit },
    })
  );
  assert.equal(stmtNoCreditRes.status, 200);
  const stmtNoCredit = (await stmtNoCreditRes.json()) as {
    success: boolean;
    creditEligible: boolean;
    paymentMethods: Array<{ id: string; channelType: string; instructions: string | null }>;
  };
  assert.equal(stmtNoCredit.success, true);
  assert.equal(stmtNoCredit.creditEligible, false);
  assert.ok(stmtNoCredit.paymentMethods.some((m) => m.id === walletChannel.id));
  assert.ok(
    stmtNoCredit.paymentMethods.some(
      (m) => m.id === bankChannelPortalOnly.id && Boolean(m.instructions?.includes("3011223344"))
    )
  );
  assert.equal(
    stmtNoCredit.paymentMethods.some((m) => m.channelType === "CREDIT_ELIGIBLE"),
    false,
    "CREDIT_ELIGIBLE must be hidden when customer lacks active credit terms"
  );
  assertNoForbiddenLeakage(stmtNoCredit, [
    "987654.32",
    "987654",
    treasury.account?.code || "",
  ]);

  // Also verify /api/client-portal/payments never leaks treasuryAccountId or GL codes
  const paymentsGetRes = await portalPaymentsApiGet(
    new NextRequest("http://localhost:3010/api/client-portal/payments", {
      method: "GET",
      headers: { "x-uas-client-token": tokenNoCredit },
    })
  );
  assert.equal(paymentsGetRes.status, 200);
  const paymentsGetBody = await paymentsGetRes.json();
  assertNoForbiddenLeakage(paymentsGetBody, [
    "987654.32",
    treasury.account?.code || "",
  ]);

  // 2) Client WITHOUT credit terms cannot declare CREDIT_ELIGIBLE (403)
  const badCreditDeclRes = await statementApiPost(
    new NextRequest("http://localhost:3010/api/client-portal/statement", {
      method: "POST",
      headers: {
        "x-uas-client-token": tokenNoCredit,
        "content-type": "application/json",
        "x-idempotency-key": `decl-bad-credit-${Date.now()}`,
      },
      body: JSON.stringify({
        action: "SUBMIT_PAYMENT_DECLARATION",
        paymentMethodId: "pm:credit",
        note: "طلب آجل بدون حد ائتماني",
      }),
    })
  );
  assert.equal(badCreditDeclRes.status, 403);

  // 3) Client submits staff-verified payment declaration -> PENDING_STAFF_APPROVAL, logged to ImmutableAuditLog,
  //    strictly idempotent on replay, and ZERO JournalEntry / TreasuryAccount balance mutations
  const jeBefore = await prisma.journalEntry.count();
  const trBefore = await prisma.treasuryAccount.findUniqueOrThrow({
    where: { id: treasury.id },
    select: { balance: true, balanceYER: true },
  });

  const idemKey = `decl-idem-${Date.now()}`;
  const firstDeclRes = await statementApiPost(
    new NextRequest("http://localhost:3010/api/client-portal/statement", {
      method: "POST",
      headers: {
        "x-uas-client-token": tokenNoCredit,
        "content-type": "application/json",
        "x-idempotency-key": idemKey,
      },
      body: JSON.stringify({
        action: "SUBMIT_PAYMENT_DECLARATION",
        paymentMethodId: bankChannelPortalOnly.id,
        transferReference: "KRM-2026-554433",
        amount: 25000,
        currency: "SAR",
        note: "حوالة سداد فواتير الشهر",
        idempotencyKey: idemKey,
      }),
    })
  );
  assert.equal(firstDeclRes.status, 201);
  const firstDeclBody = (await firstDeclRes.json()) as {
    success: boolean;
    idempotentReplay: boolean;
    declaration: {
      id: string;
      declarationNumber: string;
      status: string;
      paymentMethodId: string;
      transferReference: string;
    };
  };
  assert.equal(firstDeclBody.success, true);
  assert.equal(firstDeclBody.idempotentReplay, false);
  assert.equal(firstDeclBody.declaration.status, "PENDING_STAFF_APPROVAL");
  assert.equal(firstDeclBody.declaration.paymentMethodId, bankChannelPortalOnly.id);
  assert.equal(firstDeclBody.declaration.transferReference, "KRM-2026-554433");

  // Replay with SAME idempotency key -> idempotent replay (200), same ID
  const replaySameKeyRes = await statementApiPost(
    new NextRequest("http://localhost:3010/api/client-portal/statement", {
      method: "POST",
      headers: {
        "x-uas-client-token": tokenNoCredit,
        "content-type": "application/json",
        "x-idempotency-key": idemKey,
      },
      body: JSON.stringify({
        action: "SUBMIT_PAYMENT_DECLARATION",
        paymentMethodId: bankChannelPortalOnly.id,
        transferReference: "KRM-2026-554433",
        amount: 25000,
        currency: "SAR",
        note: "حوالة سداد فواتير الشهر",
        idempotencyKey: idemKey,
      }),
    })
  );
  assert.ok(replaySameKeyRes.status === 200 || replaySameKeyRes.status === 201);
  const replaySameKeyBody = (await replaySameKeyRes.json()) as {
    declaration: { id: string };
  };
  assert.equal(replaySameKeyBody.declaration.id, firstDeclBody.declaration.id);

  // Replay with DIFFERENT idempotency key but SAME normalized reference -> domain-level idempotent deduplication!
  const replayDiffKeyRes = await statementApiPost(
    new NextRequest("http://localhost:3010/api/client-portal/statement", {
      method: "POST",
      headers: {
        "x-uas-client-token": tokenNoCredit,
        "content-type": "application/json",
        "x-idempotency-key": `${idemKey}-retry2`,
      },
      body: JSON.stringify({
        action: "SUBMIT_PAYMENT_DECLARATION",
        paymentMethodId: bankChannelPortalOnly.id,
        transferReference: "krm 2026 554433",
        amount: 25000,
        currency: "SAR",
      }),
    })
  );
  assert.equal(replayDiffKeyRes.status, 200);
  const replayDiffKeyBody = (await replayDiffKeyRes.json()) as {
    idempotentReplay: boolean;
    declaration: { id: string };
  };
  assert.equal(replayDiffKeyBody.idempotentReplay, true);
  assert.equal(replayDiffKeyBody.declaration.id, firstDeclBody.declaration.id);

  // Assert strictly 1 declaration row, logged in ImmutableAuditLog, ZERO JournalEntry & ZERO Treasury balance mutations!
  const declCount = await prisma.clientGoodsRequest.count({
    where: {
      tenantSlug: "default",
      clientAccountId: portalAccNoCredit.id,
      submissionType: "client_payment_declaration",
    },
  });
  assert.equal(declCount, 1);

  const auditRows = await prisma.immutableAuditLog.findMany({
    where: {
      actionType: "CLIENT_PAYMENT_DECLARATION_SUBMITTED",
      entityReference: firstDeclBody.declaration.declarationNumber,
    },
  });
  assert.equal(auditRows.length, 1);

  assert.equal(await prisma.journalEntry.count(), jeBefore);
  const trAfter = await prisma.treasuryAccount.findUniqueOrThrow({
    where: { id: treasury.id },
    select: { balance: true, balanceYER: true },
  });
  assert.equal(Number(trAfter.balance), Number(trBefore.balance));
  assert.equal(Number(trAfter.balanceYER), Number(trBefore.balanceYER));

  // 4) Client WITH active credit terms sees `CREDIT_ELIGIBLE` (`pm:credit`) on GET /api/client-portal/statement
  const stmtCreditRes = await statementApiGet(
    new NextRequest("http://localhost:3010/api/client-portal/statement", {
      method: "GET",
      headers: { "x-uas-client-token": tokenCredit },
    })
  );
  assert.equal(stmtCreditRes.status, 200);
  const stmtCredit = (await stmtCreditRes.json()) as {
    creditEligible: boolean;
    paymentMethods: Array<{ id: string; channelType: string }>;
  };
  assert.equal(stmtCredit.creditEligible, true);
  assert.ok(
    stmtCredit.paymentMethods.some((m) => m.id === "pm:credit" && m.channelType === "CREDIT_ELIGIBLE"),
    "CREDIT_ELIGIBLE must be visible for customers with active credit terms"
  );
});
