import { NextRequest, NextResponse } from "next/server";
import { defaultPrisma, prisma, withTenantRoute } from "@/lib/prisma";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { recordAuditDiffTx } from "@/lib/accounting/ledgerService";
import { appendAuditLogTx } from "@/lib/serverBootstrap";
import { ensureCentralPostgresRegistryReady } from "@/lib/clientPortal/ensurePortalSchema";
import { ensureSqliteDatabaseReady, isSqliteRuntime } from "@/lib/sqliteBootstrap";
import {
  generateDomainVerificationToken,
  getActiveTenantSlug,
  getDefaultCnameTarget,
  getDefaultServerIp,
  getTenantContext,
  listTenantCustomDomains,
  normalizeAndValidateCustomDomain,
  serializeCustomDomainForApi,
} from "@/lib/tenant";
import { emitWorkspaceWebhookEventBackground } from "@/lib/workspaceWebhooks";
import { getOrSeedMasterSettings } from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

async function ensureCentralDomainSchema() {
  if (isSqliteRuntime()) {
    await ensureSqliteDatabaseReady();
  } else {
    await ensureCentralPostgresRegistryReady();
  }
}

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, {
      moduleId: "system",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    await ensureCentralDomainSchema();
    const tenantSlug = getActiveTenantSlug();
    const [rows, master] = await Promise.all([
      tenantSlug === "default" ? Promise.resolve([]) : listTenantCustomDomains(tenantSlug),
      getOrSeedMasterSettings(),
    ]);
    const platformCustomDomainsEnabled = master.allowTenantCustomDomains;

    return NextResponse.json({
      success: true,
      tenantSlug,
      platformCustomDomainsEnabled,
      canConfigureCustomDomains: tenantSlug !== "default" && platformCustomDomainsEnabled,
      dnsDefaults: {
        cnameTarget: getDefaultCnameTarget(),
        serverIp: getDefaultServerIp(),
        txtPrefix: "_uas-verify",
      },
      domains: rows.map(serializeCustomDomainForApi),
    });
  } catch (err) {
    console.error("GET /api/tenant/domains error:", err);
    return jsonError("تعذر تحميل النطاقات المخصصة / Failed to load tenant custom domains", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureCentralDomainSchema();

    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("تنسيق JSON غير صالح / Invalid JSON payload", 400);
    }

    const auth = await authorizeApiAction(body, req, {
      moduleId: "system",
      action: "settings",
    });
    if (!auth.ok) return auth.response;

    return withIdempotency(
      req,
      async () => {
        const tenantSlug = getActiveTenantSlug();
        const tenantId = getTenantContext()?.tenantId || "default";
        if (!tenantSlug || tenantSlug === "default" || tenantId === "default") {
          return NextResponse.json(
            {
              error:
                "لا يمكن ربط نطاق مخصص بنطاق المنصة الافتراضي؛ نفّذ الطلب داخل مساحة المنشأة / Custom domains cannot be claimed on the default platform workspace",
              code: "DEFAULT_TENANT_CANNOT_CLAIM_CUSTOM_DOMAIN",
            },
            { status: 400 }
          );
        }

        const master = await getOrSeedMasterSettings();
        if (!master.allowTenantCustomDomains) {
          return NextResponse.json(
            {
              error:
                "النطاقات المخصصة معطلة على مستوى المنصة / Tenant custom domains are disabled by platform policy",
              code: "CUSTOM_DOMAINS_DISABLED",
            },
            { status: 403 }
          );
        }

        const validation = normalizeAndValidateCustomDomain(
          typeof body.domain === "string" ? body.domain : ""
        );
        if (!validation.valid) {
          return NextResponse.json(
            {
              error: validation.error,
              code: "INVALID_CUSTOM_DOMAIN",
            },
            { status: 400 }
          );
        }

        const existing = await defaultPrisma.tenantCustomDomain.findUnique({
          where: { domain: validation.domain },
        });
        if (existing) {
          return NextResponse.json(
            {
              error:
                existing.tenantSlug === tenantSlug
                  ? `النطاق ${validation.domain} مضاف مسبقاً لهذه المنشأة / Domain is already registered to this tenant`
                  : `النطاق ${validation.domain} محجوز لمنشأة أخرى / Domain is already claimed by another workspace`,
              code: "CUSTOM_DOMAIN_CONFLICT",
            },
            { status: 409 }
          );
        }

        const existingForTenant = await defaultPrisma.tenantCustomDomain.count({
          where: { tenantSlug },
        });
        const isPrimary =
          typeof body.isPrimary === "boolean"
            ? body.isPrimary
            : existingForTenant === 0;

        if (isPrimary) {
          await defaultPrisma.tenantCustomDomain.updateMany({
            where: { tenantSlug, isPrimary: true },
            data: { isPrimary: false },
          });
        }

        const created = await defaultPrisma.tenantCustomDomain.create({
          data: {
            tenantSlug,
            domain: validation.domain,
            verificationToken: generateDomainVerificationToken(),
            status: "PENDING_DNS",
            sslStatus: "PENDING",
            isPrimary,
          },
        });

        await prisma.$transaction(async (tx) => {
          await recordAuditDiffTx(tx, {
            userId: auth.actor.userId,
            action: "CREATE",
            entity: "TenantCustomDomain",
            entityId: created.id,
            before: null,
            after: {
              tenantSlug: created.tenantSlug,
              domain: created.domain,
              status: created.status,
              isPrimary: created.isPrimary,
            },
            note: `Registered custom domain ${created.domain}`,
          });

          await appendAuditLogTx(tx, {
            ...auth.actor,
            actionType: "إضافة نطاق مخصص للمنشأة",
            entityReference: `TenantCustomDomain:${created.id}`,
            details: `تسجيل النطاق المخصص (${created.domain}) لمساحة المنشأة (${tenantSlug}) بانتظار التحقق من DNS`,
          });
        });

        emitWorkspaceWebhookEventBackground({
          workspaceSlug: tenantSlug,
          eventType: "domain.linked",
          data: {
            domainId: created.id,
            domain: created.domain,
            status: created.status,
            isPrimary: created.isPrimary,
          },
        });

        return NextResponse.json(
          {
            success: true,
            domain: serializeCustomDomainForApi(created),
          },
          { status: 201 }
        );
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("POST /api/tenant/domains error:", err);
    return jsonError("تعذر تسجيل النطاق المخصص / Failed to register custom domain", 500);
  }
});
