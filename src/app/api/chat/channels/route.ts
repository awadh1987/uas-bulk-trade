import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import {
  createOrOpenTeamChatChannel,
  listTeamChatChannels,
  toggleChannelMute,
} from "@/lib/chat/teamChatService";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const auth = await authorizeApiAction({}, req, {
      moduleId: "dashboard",
      action: "view",
    });
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const includeReferences = searchParams.get("includeReferences") !== "0";
    const referenceQuery = searchParams.get("q") || undefined;

    const result = await listTeamChatChannels({
      tenantSlug: getActiveTenantSlug(),
      userId: auth.actor.userId || "",
      includeReferences,
      referenceQuery,
    });

    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err) {
    console.error("GET /api/chat/channels error:", err);
    return jsonError("تعذر تحميل قنوات المحادثة / Failed to load team chat channels", 500);
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    let body: Record<string, unknown>;
    try {
      body = (await req.clone().json()) as Record<string, unknown>;
    } catch {
      return jsonError("تنسيق JSON غير صالح / Invalid JSON payload", 400);
    }

    const actionType = body.action === "toggle_mute" ? "view" : "create";
    const auth = await authorizeApiAction(body, req, {
      moduleId: "dashboard",
      action: actionType,
    });
    if (!auth.ok) return auth.response;

    if (body.action === "toggle_mute") {
      const channelId = typeof body.channelId === "string" ? body.channelId.trim() : "";
      if (!channelId) {
        return jsonError("channelId مطلوب / channelId is required", 400);
      }
      const muteRes = await toggleChannelMute({
        tenantSlug: getActiveTenantSlug(),
        channelId,
        userId: auth.actor.userId || "",
        muted: Boolean(body.muted),
      });
      if (!muteRes.ok) {
        return NextResponse.json(
          { success: false, code: muteRes.code, error: muteRes.error },
          { status: muteRes.status }
        );
      }
      return NextResponse.json({ success: true, muted: muteRes.muted });
    }

    return withIdempotency(
      req,
      async () => {
        const res = await createOrOpenTeamChatChannel({
          tenantSlug: getActiveTenantSlug(),
          actor: {
            userId: auth.actor.userId || "",
            userDisplay: auth.actor.userDisplay,
            userRole: auth.actor.userRole,
          },
          channelType: typeof body.channelType === "string" ? body.channelType : undefined,
          nameAr: typeof body.nameAr === "string" ? body.nameAr : undefined,
          nameEn: typeof body.nameEn === "string" ? body.nameEn : undefined,
          code: typeof body.code === "string" ? body.code : undefined,
          memberUserIds: Array.isArray(body.memberUserIds)
            ? body.memberUserIds.filter((x): x is string => typeof x === "string")
            : undefined,
          targetUserId: typeof body.targetUserId === "string" ? body.targetUserId : undefined,
          linkedEntityType: typeof body.linkedEntityType === "string" ? body.linkedEntityType : undefined,
          linkedEntityId: typeof body.linkedEntityId === "string" ? body.linkedEntityId : undefined,
          linkedEntityRef: typeof body.linkedEntityRef === "string" ? body.linkedEntityRef : undefined,
        });

        if (!res.ok) {
          return NextResponse.json(
            { success: false, code: res.code, error: res.error },
            { status: res.status }
          );
        }

        return NextResponse.json(
          { success: true, channel: res.channel, created: res.created },
          { status: res.created ? 201 : 200 }
        );
      },
      { userId: auth.actor.userId }
    );
  } catch (err) {
    console.error("POST /api/chat/channels error:", err);
    return jsonError("تعذر إنشاء قناة المحادثة / Failed to create team chat channel", 500);
  }
});
