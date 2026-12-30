import crypto from "node:crypto";
import { prisma, runWithTenant } from "@/lib/prisma";
import {
  createVendorWithAccountTx,
  ensureCustomerWithAccountTx,
} from "@/lib/accounting/ledgerService";
import { ensureDefaultCommercialProjectTx } from "@/lib/ops/core2OpsService";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import {
  createPortalSubmission,
  type PortalClientContext,
} from "@/lib/clientPortal/portalTradeService";
import { appendAuditLogTx, hashPassword } from "@/lib/serverBootstrap";
import {
  buildTenantWorkspaceUrl,
  findTenantBySlug,
  resolveTenantBySlugAsync,
} from "@/lib/tenant";

export interface B2bOrderLineInput {
  itemId: string;
  boardItemId?: string | null;
  unitCode?: string | null;
  quantity: number;
  notes?: string | null;
}

export interface B2bOrderActor {
  userId: string;
  userName: string;
  userRole: string;
}

export interface B2bCreatedOrderReceipt {
  buyerTenantSlug: string;
  sellerTenantSlug: string;
  sellerNameAr: string;
  sellerNameEn: string;
  vendorId: string;
  purchaseOrderId: string;
  poNumber: string;
  linkedClientRequestId: string;
  sellerRequestNumber: string;
  b2bStatus: string;
  grandTotal: number;
  currency: string;
  lineCount: number;
}

export interface B2bOutgoingOrderSummary {
  purchaseOrderId: string;
  poNumber: string;
  date: string;
  status: string;
  workflowStatus: string;
  b2bStatus: string;
  sourceTenantSlug: string;
  sellerNameAr: string;
  sellerUrl: string;
  linkedClientRequestId: string | null;
  sellerRequestNumber: string | null;
  sellerOrderStatus: string | null;
  sellerLifecycleStatus: string | null;
  grandTotal: number;
  currency: string;
  itemCount: number;
}

function deterministicB2bPhone(buyerSlug: string): string {
  const hash = crypto.createHash("sha256").update(`B2B_TENANT_PHONE|${buyerSlug}`).digest("hex");
  const digits = BigInt(`0x${hash.slice(0, 12)}`).toString().slice(0, 7).padStart(7, "0");
  return `77${digits}`;
}

export async function createB2bMarketplaceOrder(params: {
  buyerTenantSlug: string;
  sellerTenantSlug: string;
  actor: B2bOrderActor;
  lines: B2bOrderLineInput[];
  fulfillmentPreference?: "delivery" | "branch_pickup";
  deliveryAddress?: string | null;
  notes?: string | null;
}): Promise<B2bCreatedOrderReceipt> {
  const buyerSlug = String(params.buyerTenantSlug || "").trim().toLowerCase();
  const sellerSlug = String(params.sellerTenantSlug || "").trim().toLowerCase();

  if (!buyerSlug || !sellerSlug) {
    throw new Error("معرف المشتري والتاجر البائع مطلوبان");
  }
  if (buyerSlug === sellerSlug) {
    throw new Error("لا يمكن إنشاء أمر شراء B2B من نفس المنشأة");
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new Error("يرجى إضافة صنف واحد على الأقل لأمر الشراء");
  }
  if (params.lines.length > 100) {
    throw new Error("الحد الأقصى 100 سطر في أمر الشراء الواحد");
  }

  const [buyerMeta, sellerMeta] = await Promise.all([
    Promise.resolve(findTenantBySlug(buyerSlug)).then((m) => m || resolveTenantBySlugAsync(buyerSlug).catch(() => null)),
    Promise.resolve(findTenantBySlug(sellerSlug)).then((m) => m || resolveTenantBySlugAsync(sellerSlug).catch(() => null)),
  ]);

  if (!sellerMeta && sellerSlug !== "default") {
    throw new Error(`التاجر البائع "${sellerSlug}" غير مسجل`);
  }
  if (sellerMeta && sellerMeta.status !== "ACTIVE") {
    throw new Error(`التاجر البائع "${sellerSlug}" غير نشط حالياً`);
  }

  const canonicalBuyer = (buyerMeta?.slug || buyerSlug).trim().toLowerCase();
  const canonicalSeller = (sellerMeta?.slug || sellerSlug).trim().toLowerCase();

  // 1. Read buyer profile metadata for B2B customer identity on seller side
  const buyerProfile = await runWithTenant(canonicalBuyer, async () => {
    return prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: { legalNameAr: true, legalNameEn: true, contactPhone: true, supportEmail: true, contactAddress: true },
      })
      .catch(() => null);
  });
  const buyerNameAr = buyerProfile?.legalNameAr || buyerMeta?.nameAr || buyerMeta?.companyName || canonicalBuyer;
  const buyerNameEn = buyerProfile?.legalNameEn || buyerMeta?.nameEn || buyerMeta?.companyName || canonicalBuyer;

  // 2. Inspect seller profile & resolve canonical item details/prices inside seller DB
  const sellerPreview = await runWithTenant(canonicalSeller, async () => {
    await ensurePortalSchemaReady(canonicalSeller);
    const prof = await prisma.enterpriseProfile
      .findUnique({
        where: { id: "default" },
        select: { legalNameAr: true, legalNameEn: true, contactPhone: true, supportEmail: true, contactAddress: true },
      })
      .catch(() => null);

    const sellerNameAr = prof?.legalNameAr || sellerMeta?.nameAr || sellerMeta?.companyName || canonicalSeller;
    const sellerNameEn = prof?.legalNameEn || sellerMeta?.nameEn || sellerMeta?.companyName || canonicalSeller;
    const sellerPhone = prof?.contactPhone?.trim() || deterministicB2bPhone(canonicalSeller);
    const sellerEmail = prof?.supportEmail?.trim() || `b2b@${canonicalSeller}.trading-ye.online`;

    const resolvedLines: Array<{
      itemId: string | null;
      boardItemId: string | null;
      description: string;
      unit: string;
      unitCode: string;
      multiplierToBase: number;
      quantity: number;
      unitPrice: number;
      totalPrice: number;
      notes: string | null;
    }> = [];

    for (const raw of params.lines) {
      const qty = Number(raw.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error("الكمية يجب أن تكون أكبر من صفر");
      }

      const board = raw.boardItemId
        ? await prisma.portalCatalogBoardItem.findFirst({
            where: { id: raw.boardItemId, isPublished: true },
          })
        : null;
      const inv = raw.itemId
        ? await prisma.inventoryItem.findFirst({
            where: { id: raw.itemId, isActive: true, archivedAt: null },
            include: {
              baseUnit: true,
              conversions: { where: { isActive: true }, include: { unit: true } },
            },
          })
        : null;

      if (!board && !inv) {
        throw new Error(`الصنف غير متاح لدى التاجر "${canonicalSeller}"`);
      }

      const matchedConv =
        inv && raw.unitCode
          ? inv.conversions.find(
              (c) => (c.unitCode || c.unit?.code || "").toUpperCase() === raw.unitCode!.trim().toUpperCase()
            )
          : inv?.conversions[0] || null;

      const unitCode =
        raw.unitCode?.trim().toUpperCase() ||
        matchedConv?.unitCode ||
        matchedConv?.unit?.code ||
        board?.unitCode ||
        inv?.baseUnit?.code ||
        "PIECE";
      const unitLabel =
        matchedConv?.customUnitLabel ||
        matchedConv?.unitName ||
        matchedConv?.unit?.nameAr ||
        board?.bulkUnitLabel ||
        board?.unitLabel ||
        inv?.baseUnit?.nameAr ||
        unitCode;
      const mult = Math.max(
        0.0001,
        Number(matchedConv?.factorToBase || matchedConv?.multiplierToBase || board?.multiplierToBase || 1)
      );
      const unitPrice =
        Number(matchedConv?.bulkUnitPrice || matchedConv?.sellPrice || 0) ||
        Number(board?.unitPrice || 0) ||
        Number(inv?.wholesalePrice || inv?.retailPrice || 0) * mult;
      const totalPrice = Math.round(qty * unitPrice * 100) / 100;

      resolvedLines.push({
        itemId: inv?.id || board?.inventoryItemId || null,
        boardItemId: board?.id || null,
        description: board?.titleAr || inv?.nameAr || "صنف تجاري B2B",
        unit: unitLabel,
        unitCode,
        multiplierToBase: mult,
        quantity: qty,
        unitPrice: Math.round(unitPrice * 100) / 100,
        totalPrice,
        notes: raw.notes?.trim() || null,
      });
    }

    return {
      sellerNameAr,
      sellerNameEn,
      sellerPhone,
      sellerEmail,
      resolvedLines,
    };
  });

  // 3. On Buyer Tenant: ensure Vendor (linkedTenantSlug = sellerSlug) + create PurchaseOrder (po_sent)
  const buyerResult = await runWithTenant(canonicalBuyer, async () => {
    return prisma.$transaction(async (tx) => {
      let vendor = await tx.vendor.findFirst({
        where: { tenantSlug: canonicalBuyer, linkedTenantSlug: canonicalSeller, archivedAt: null },
      });
      if (!vendor) {
        const createdVendor = await createVendorWithAccountTx(tx, {
          nameAr: sellerPreview.sellerNameAr,
          nameEn: sellerPreview.sellerNameEn,
          phone: sellerPreview.sellerPhone,
          email: sellerPreview.sellerEmail,
        });
        vendor = await tx.vendor.update({
          where: { id: createdVendor.id },
          data: {
            tenantSlug: canonicalBuyer,
            linkedTenantSlug: canonicalSeller,
          },
        });
      }

      const defaultProject = await ensureDefaultCommercialProjectTx(tx);
      const subTotal =
        Math.round(sellerPreview.resolvedLines.reduce((s, l) => s + l.totalPrice, 0) * 100) / 100;
      const count = await tx.purchaseOrder.count();
      const poNumber = `PO-B2B-${new Date().getFullYear()}-${String(count + 1).padStart(4, "0")}-${Date.now().toString().slice(-3)}`;

      const po = await tx.purchaseOrder.create({
        data: {
          tenantSlug: canonicalBuyer,
          poNumber,
          vendorId: vendor.id,
          projectId: defaultProject.id,
          status: "APPROVED",
          workflowStatus: "po_sent",
          sentAt: new Date(),
          subTotal,
          taxTotal: 0,
          grandTotal: subTotal,
          currency: "YER",
          notes:
            params.notes?.trim() ||
            `أمر شراء B2B عبر السوق المفتوح من ${sellerPreview.sellerNameAr} (${canonicalSeller})`,
          sourceTenantSlug: canonicalSeller,
          b2bStatus: "SENT_TO_SELLER",
          items: {
            create: sellerPreview.resolvedLines.map((l) => ({
              description: l.description,
              unit: l.unit,
              unitCode: l.unitCode,
              multiplierToBase: l.multiplierToBase,
              orderedBaseQty: Math.round(l.quantity * l.multiplierToBase * 10000) / 10000,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              totalPrice: l.totalPrice,
            })),
          },
        },
        include: { items: true },
      });

      return { vendorId: vendor.id, po };
    });
  });

  // 4. On Seller Tenant: ensure B2B Customer + ClientPortalAccount + create ClientGoodsRequest + Audit Log
  const sellerOrder = await runWithTenant(canonicalSeller, async () => {
    await ensurePortalSchemaReady(canonicalSeller);
    const b2bEmail = `b2b.${canonicalBuyer}@trading-ye.internal`;
    const b2bPhone = deterministicB2bPhone(canonicalBuyer);

    const customer = await prisma.$transaction(async (tx) => {
      const c = await ensureCustomerWithAccountTx(tx, {
        name: buyerNameAr,
        nameEn: buyerNameEn,
        phone: b2bPhone,
        address: buyerProfile?.contactAddress || undefined,
        tenantSlug: canonicalSeller,
      });
      if (c.pricingTier !== "BULK_WHOLESALE") {
        return tx.customer.update({
          where: { id: c.id },
          data: { pricingTier: "BULK_WHOLESALE" },
        });
      }
      return c;
    });

    let portalAcc = await prisma.clientPortalAccount.findFirst({
      where: {
        tenantSlug: canonicalSeller,
        OR: [{ normalizedEmail: b2bEmail }, { normalizedPhone: b2bPhone }],
      },
    });
    if (!portalAcc) {
      portalAcc = await prisma.clientPortalAccount.create({
        data: {
          tenantSlug: canonicalSeller,
          customerId: customer.id,
          fullName: buyerNameAr,
          tradeName: buyerNameAr,
          phone: b2bPhone,
          normalizedPhone: b2bPhone,
          email: b2bEmail,
          normalizedEmail: b2bEmail,
          passwordHash: hashPassword(crypto.randomBytes(24).toString("hex")),
          clientType: "B2B_TENANT",
          sectorMode: "COMMERCIAL_ONLY",
          status: "ACTIVE",
          approvedAt: new Date(),
          approvedByName: "B2B Marketplace Auto-Provision",
          notes: `B2B Tenant Account: ${canonicalBuyer}`,
        },
      });
    } else if (portalAcc.customerId !== customer.id || portalAcc.status !== "ACTIVE") {
      portalAcc = await prisma.clientPortalAccount.update({
        where: { id: portalAcc.id },
        data: {
          customerId: customer.id,
          clientType: "B2B_TENANT",
          status: "ACTIVE",
        },
      });
    }

    const ctx: PortalClientContext = {
      tenantSlug: canonicalSeller,
      account: {
        id: portalAcc.id,
        customerId: portalAcc.customerId,
        fullName: portalAcc.fullName,
        tradeName: portalAcc.tradeName,
        phone: portalAcc.phone,
        status: portalAcc.status,
        clientType: portalAcc.clientType,
        sectorMode: portalAcc.sectorMode,
        preferredPickup: portalAcc.preferredPickup,
      },
    };

    const submissionLines = sellerPreview.resolvedLines.map((l) =>
      l.boardItemId
        ? { catalogBoardItemId: l.boardItemId, qty: l.quantity, saleMode: "BULK", notes: l.notes || undefined }
        : { inventoryItemId: l.itemId, unitCode: l.unitCode, qty: l.quantity, saleMode: "BULK", notes: l.notes || undefined }
    );

    const created = await createPortalSubmission(ctx, {
      submissionType: "catalog_order",
      mode: "SUBMIT",
      sectorType: "COMMERCIAL",
      fulfillmentPreference: params.fulfillmentPreference || "delivery",
      deliveryAddress: params.deliveryAddress || buyerProfile?.contactAddress || buyerNameAr,
      pickupLocation: "المستودع الرئيسي",
      clientNotes:
        params.notes?.trim() ||
        `طلب شراء B2B مرتبط بأمر الشراء ${buyerResult.po.poNumber} من المنشأة ${buyerNameAr} (${canonicalBuyer})`,
      lines: submissionLines,
    });

    await prisma.$transaction(async (tx) => {
      await tx.clientGoodsRequest.update({
        where: { id: created.submission.id },
        data: {
          buyerTenantSlug: canonicalBuyer,
          buyerPurchaseOrderId: buyerResult.po.id,
        },
      });
      await appendAuditLogTx(tx, {
        userId: `b2b:${canonicalBuyer}`,
        userDisplay: `${buyerNameAr} (B2B)`,
        userRole: "B2B_TENANT",
        actionType: "B2B_INCOMING_ORDER_CREATED",
        entityReference: `ClientGoodsRequest:${created.submission.id}`,
        details: `استلام طلب B2B رقم ${created.submission.requestNumber} من المنشأة ${canonicalBuyer} (PO: ${buyerResult.po.poNumber})`,
      });
    });

    return created.submission;
  });

  // 5. Back-link `linkedClientRequestId` + record immutable audit entry on Buyer Tenant DB
  await runWithTenant(canonicalBuyer, async () => {
    await prisma.$transaction(async (tx) => {
      await tx.purchaseOrder.update({
        where: { id: buyerResult.po.id },
        data: {
          linkedClientRequestId: sellerOrder.id,
          b2bStatus: "RECEIVED_BY_SELLER",
        },
      });
      await appendAuditLogTx(tx, {
        userId: params.actor.userId,
        userDisplay: params.actor.userName,
        userRole: params.actor.userRole,
        actionType: "B2B_PURCHASE_ORDER_DISPATCHED",
        entityReference: `PurchaseOrder:${buyerResult.po.id}`,
        details: `إرسال أمر شراء B2B رقم ${buyerResult.po.poNumber} إلى المنشأة ${canonicalSeller} (الطلب المرتبط: ${sellerOrder.requestNumber})`,
      });
    });
  });

  return {
    buyerTenantSlug: canonicalBuyer,
    sellerTenantSlug: canonicalSeller,
    sellerNameAr: sellerPreview.sellerNameAr,
    sellerNameEn: sellerPreview.sellerNameEn,
    vendorId: buyerResult.vendorId,
    purchaseOrderId: buyerResult.po.id,
    poNumber: buyerResult.po.poNumber,
    linkedClientRequestId: sellerOrder.id,
    sellerRequestNumber: sellerOrder.requestNumber,
    b2bStatus: "RECEIVED_BY_SELLER",
    grandTotal: Number(buyerResult.po.grandTotal || 0),
    currency: buyerResult.po.currency || "YER",
    lineCount: buyerResult.po.items.length,
  };
}

export async function listB2bOutgoingOrders(
  rawBuyerTenantSlug: string
): Promise<B2bOutgoingOrderSummary[]> {
  const buyerSlug = String(rawBuyerTenantSlug || "").trim().toLowerCase();
  if (!buyerSlug) return [];

  const pos = await runWithTenant(buyerSlug, async () => {
    return prisma.purchaseOrder.findMany({
      where: {
        tenantSlug: buyerSlug,
        sourceTenantSlug: { not: null },
      },
      include: {
        vendor: { select: { nameAr: true, nameEn: true } },
        items: { select: { id: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  });

  // Group linked request IDs by seller tenant for efficient read-only status lookup
  const idsBySeller = new Map<string, string[]>();
  for (const po of pos) {
    if (po.sourceTenantSlug && po.linkedClientRequestId) {
      const s = po.sourceTenantSlug.toLowerCase();
      const arr = idsBySeller.get(s) || [];
      arr.push(po.linkedClientRequestId);
      idsBySeller.set(s, arr);
    }
  }

  const sellerRequestMap = new Map<
    string,
    { requestNumber: string; status: string; lifecycleStatus: string }
  >();

  for (const [sellerSlug, reqIds] of idsBySeller.entries()) {
    try {
      const rows = await runWithTenant(sellerSlug, async () => {
        return prisma.clientGoodsRequest.findMany({
          where: { id: { in: reqIds } },
          select: { id: true, requestNumber: true, status: true, lifecycleStatus: true },
        });
      });
      for (const r of rows) {
        sellerRequestMap.set(`${sellerSlug}:${r.id}`, {
          requestNumber: r.requestNumber,
          status: r.status,
          lifecycleStatus: r.lifecycleStatus,
        });
      }
    } catch {
      // Skip unreachable seller tenant without breaking buyer PO listing
    }
  }

  return pos.map((po) => {
    const sellerSlug = (po.sourceTenantSlug || "").toLowerCase();
    const meta = findTenantBySlug(sellerSlug);
    const live = po.linkedClientRequestId
      ? sellerRequestMap.get(`${sellerSlug}:${po.linkedClientRequestId}`)
      : undefined;
    const sellerUrl =
      sellerSlug === "default"
        ? "https://trading-ye.online"
        : meta?.tenantUrl || buildTenantWorkspaceUrl(sellerSlug, "trading-ye.online");

    return {
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      date: po.date.toISOString(),
      status: po.status,
      workflowStatus: po.workflowStatus,
      b2bStatus: po.b2bStatus || "SENT_TO_SELLER",
      sourceTenantSlug: sellerSlug,
      sellerNameAr: po.vendor?.nameAr || meta?.nameAr || sellerSlug,
      sellerUrl,
      linkedClientRequestId: po.linkedClientRequestId,
      sellerRequestNumber: live?.requestNumber ?? null,
      sellerOrderStatus: live?.status ?? null,
      sellerLifecycleStatus: live?.lifecycleStatus ?? null,
      grandTotal: Number(po.grandTotal || 0),
      currency: po.currency || "YER",
      itemCount: po.items.length,
    };
  });
}
