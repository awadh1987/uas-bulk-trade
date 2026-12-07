import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { ensureSqliteDatabaseReady } from "@/lib/sqliteBootstrap";
import { authorizeApiAction, jsonError } from "@/lib/apiHelpers";
import {
  listNotifications,
  markAllNotificationsRead,
  markChatChannelNotificationsRead,
  markNotificationRead,
} from "@/lib/notifications/notificationService";

export const dynamic = "force-dynamic";

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  try {
    await ensureSqliteDatabaseReady();
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, req, {
      moduleId: "dashboard",
      action: "view",
    });
    if (!auth.ok) return auth.response;
    const actorUserId = auth.actor.userId || "";

    let updatedCount = 0;
    const channelId = typeof body.channelId === "string" ? body.channelId.trim() : "";
    const singleId = typeof body.id === "string" ? body.id.trim() : "";
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
      : [];

    if (channelId) {
      updatedCount = await markChatChannelNotificationsRead({
        channelId,
        userId: actorUserId,
      });
    } else if (singleId) {
      const marked = await markNotificationRead(singleId, undefined, actorUserId || undefined);
      updatedCount = marked ? 1 : 0;
    } else if (ids.length > 0) {
      for (const notifId of ids.slice(0, 100)) {
        const marked = await markNotificationRead(notifId, undefined, actorUserId || undefined);
        if (marked) updatedCount++;
      }
    } else if (body.markAll === true || body.all === true || body.action === "mark_all_read") {
      updatedCount = await markAllNotificationsRead(actorUserId || undefined);
    } else {
      return jsonError("يرجى تحديد معرف الإشعار أو القناة أو خيار markAll / Provide id, ids, channelId, or markAll", 400);
    }

    const summary = await listNotifications({
      recipientUserId: actorUserId || undefined,
      unreadOnly: true,
      limit: 1,
    });

    return NextResponse.json({
      success: true,
      updatedCount,
      unreadCount: summary.unreadCount,
    });
  } catch (err) {
    console.error("POST /api/notifications/mark-read error:", err);
    return jsonError("تعذر تحديث حالة الإشعارات / Failed to mark notifications read", 500);
  }
});
