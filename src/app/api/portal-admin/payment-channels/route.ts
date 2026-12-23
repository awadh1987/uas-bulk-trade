import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, corsOptionsResponse, jsonError } from "@/lib/apiHelpers";
import { ensurePortalSchemaReady } from "@/lib/clientPortal/ensurePortalSchema";
import { resolveRequestTenantScope } from "@/lib/clientPortal/clientAuth";
import {
  deleteOrTogglePaymentChannel,
  listTenantPaymentChannels,
  PAYMENT_CHANNEL_PROVIDER_PRESETS,
  saveTenantPaymentChannel,
  type PaymentChannelCategory,
} from "@/lib/clientPortal/paymentGateService";
import {
  getTenantPaymentMethodVisibilityConfig,
  listTenantPublicPaymentMethods,
  saveTenantPaymentMethodVisibilityConfig,
  type PaymentMethodVisibilityOverride,
  type PublicPaymentChannelType,
  type TenantPaymentMethodVisibilityConfig,
} from "@/lib/payments/tenantPaymentMethodProjection";

export const dynamic = "force-dynamic";

export async function OPTIONS(req: NextRequest) {
  return corsOptionsResponse(req);
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const scope = resolveRequestTenantScope(req);
    await ensurePortalSchemaReady(scope.tenantSlug);
    const auth = await authorizeApiAction({}, req, { moduleId: "sales" });
    if (!auth.ok) return auth.response;

    const [channels, treasuries, visibilityConfig, projectedMethods] = await Promise.all([
      listTenantPaymentChannels({ tenantSlug: scope.tenantSlug }),
      prisma.treasuryAccount.findMany({
        where: { isActive: true },
        include: { account: { select: { id: true, code: true, nameAr: true } } },
        orderBy: [{ type: "asc" }, { code: "asc" }],
      }),
      getTenantPaymentMethodVisibilityConfig(),
      listTenantPublicPaymentMethods({
        tenantSlug: scope.tenantSlug,
        surface: "ALL",
        customerCreditEligible: true,
      }),
    ]);

    const channelsWithVisibility = channels.map((ch) => {
      const ov = visibilityConfig.channelOverrides[ch.id];
      const projected = projectedMethods.find((m) => m.id === ch.id);
      return {
        ...ch,
        showInKiosk: ov?.showInKiosk !== undefined ? ov.showInKiosk : projected?.showInKiosk ?? true,
        showInClientPortal:
          ov?.showInClientPortal !== undefined
            ? ov.showInClientPortal
            : projected?.showInClientPortal ?? true,
        requiresReference:
          ov?.requiresReference !== undefined
            ? ov.requiresReference
            : projected?.requiresReference ?? ch.category !== "CASH_DEPOSIT",
      };
    });

    return NextResponse.json({
      success: true,
      tenantSlug: scope.tenantSlug,
      channels: channelsWithVisibility,
      visibilityConfig,
      projectedMethods,
      presets: PAYMENT_CHANNEL_PROVIDER_PRESETS,
      treasuries: treasuries.map((t) => ({
        id: t.id,
        code: t.code,
        nameAr: t.nameAr,
        type: t.type,
        currency: t.currency,
        accountNumber: t.accountNumber,
        accountId: t.accountId,
        glAccountCode: t.account?.code || null,
        glAccountNameAr: t.account?.nameAr || null,
      })),
    });
  } catch (err) {
    console.error("GET /api/portal-admin/payment-channels error:", err);
    return jsonError("تعذر تحميل قنوات وحسابات التحصيل", 500);
  }
});

async function handleSaveChannel(req: NextRequest) {
  try {
    const scope = resolveRequestTenantScope(req);
    await ensurePortalSchemaReady(scope.tenantSlug);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "treasury",
      action: "treasury",
    });
    if (!auth.ok) return auth.response;

    const actor = {
      userId: auth.actor.userId,
      userDisplay: auth.actor.userDisplay || "مسؤول النظام",
      userRole: auth.actor.userRole,
    };

    const action = String(body.action || "").trim().toUpperCase();
    if (action === "UPDATE_VISIBILITY") {
      const patch = (
        body.visibilityConfig && typeof body.visibilityConfig === "object"
          ? body.visibilityConfig
          : body
      ) as Partial<TenantPaymentMethodVisibilityConfig>;
      const visibilityConfig = await saveTenantPaymentMethodVisibilityConfig({
        tenantSlug: scope.tenantSlug,
        patch,
        actor,
      });
      const projectedMethods = await listTenantPublicPaymentMethods({
        tenantSlug: scope.tenantSlug,
        surface: "ALL",
        customerCreditEligible: true,
      });
      return NextResponse.json({
        success: true,
        visibilityConfig,
        projectedMethods,
        message: "✅ تم تحديث إعدادات ظهور وسائل الدفع في الكشك وبوابة العملاء",
      });
    }

    const channel = await saveTenantPaymentChannel({
      id: body.id ? String(body.id) : null,
      tenantSlug: scope.tenantSlug,
      category: String(body.category || "WALLET").toUpperCase() as PaymentChannelCategory,
      providerCode: body.providerCode ? String(body.providerCode) : "CUSTOM",
      displayNameAr: String(body.displayNameAr || ""),
      displayNameEn: body.displayNameEn ? String(body.displayNameEn) : null,
      currency: body.currency ? String(body.currency) : "YER",
      accountOrWalletNumber: String(body.accountOrWalletNumber || ""),
      beneficiaryName: String(body.beneficiaryName || ""),
      ibanOrBranch: body.ibanOrBranch ? String(body.ibanOrBranch) : null,
      qrImageUrl: body.qrImageUrl !== undefined ? (body.qrImageUrl ? String(body.qrImageUrl) : null) : null,
      instructionsAr: body.instructionsAr ? String(body.instructionsAr) : null,
      treasuryAccountId: String(body.treasuryAccountId || ""),
      displayOrder: body.displayOrder !== undefined ? Number(body.displayOrder) : 1,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : true,
      actor,
    });

    if (
      typeof body.showInKiosk === "boolean" ||
      typeof body.showInClientPortal === "boolean" ||
      typeof body.requiresReference === "boolean" ||
      typeof body.channelType === "string"
    ) {
      const ov: PaymentMethodVisibilityOverride = {
        ...(typeof body.showInKiosk === "boolean" ? { showInKiosk: body.showInKiosk } : {}),
        ...(typeof body.showInClientPortal === "boolean"
          ? { showInClientPortal: body.showInClientPortal }
          : {}),
        ...(typeof body.requiresReference === "boolean"
          ? { requiresReference: body.requiresReference }
          : {}),
        ...(typeof body.channelType === "string" && body.channelType.trim()
          ? { channelType: body.channelType.trim().toUpperCase() as PublicPaymentChannelType }
          : {}),
      };
      await saveTenantPaymentMethodVisibilityConfig({
        tenantSlug: scope.tenantSlug,
        patch: { channelOverrides: { [channel.id]: ov } },
        actor,
      });
    }

    return NextResponse.json(
      {
        success: true,
        channel: {
          ...channel,
          showInKiosk: typeof body.showInKiosk === "boolean" ? body.showInKiosk : true,
          showInClientPortal:
            typeof body.showInClientPortal === "boolean" ? body.showInClientPortal : true,
          requiresReference:
            typeof body.requiresReference === "boolean"
              ? body.requiresReference
              : channel.category !== "CASH_DEPOSIT",
        },
        message: body.id
          ? "✅ تم تحديث حساب التحصيل بنجاح"
          : "✅ تم إضافة حساب التحصيل وربطه بالدليل المحاسبي بنجاح",
      },
      { status: body.id ? 200 : 201 }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر حفظ حساب التحصيل";
    return jsonError(msg, 400);
  }
}

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return handleSaveChannel(req);
});

export const PATCH = withTenantRoute(async function PATCH(req: NextRequest) {
  return handleSaveChannel(req);
});

export const DELETE = withTenantRoute(async function DELETE(req: NextRequest) {
  try {
    const scope = resolveRequestTenantScope(req);
    await ensurePortalSchemaReady(scope.tenantSlug);
    const { searchParams } = new URL(req.url);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "treasury",
      action: "treasury",
    });
    if (!auth.ok) return auth.response;

    const id = String(searchParams.get("id") || body.id || "").trim();
    if (!id) return jsonError("معرف حساب التحصيل مطلوب", 400);

    const res = await deleteOrTogglePaymentChannel({
      tenantSlug: scope.tenantSlug,
      id,
      isActive: body.isActive !== undefined ? Boolean(body.isActive) : undefined,
      remove: body.remove !== undefined ? Boolean(body.remove) : searchParams.get("remove") === "1",
      actor: {
        userId: auth.actor.userId,
        userDisplay: auth.actor.userDisplay || "مسؤول النظام",
        userRole: auth.actor.userRole,
      },
    });

    return NextResponse.json({
      success: true,
      ...res,
      message: "✅ تم تحديث حالة حساب التحصيل",
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "تعذر حذف أو تعطيل حساب التحصيل";
    return jsonError(msg, 400);
  }
});
