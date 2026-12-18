import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { resolveServerContextEnvelope } from "@/lib/ai/contextEnvelope";
import { buildContextGroundedChips, TRADING_SUBAGENTS } from "@/lib/ai/teacherSubagent";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const envelope = await resolveServerContextEnvelope(req, {
      route: sp.get("route") || "/",
      screen: sp.get("screen") || undefined,
      locale: sp.get("lang") || "ar",
      dialect: sp.get("accent") || undefined,
      currency: sp.get("currency") || undefined,
    });

    const chips = buildContextGroundedChips(envelope, envelope.dialect);
    return NextResponse.json({
      success: true,
      contextEnvelope: envelope,
      subagents: envelope.allowedSubagents.map((id) => TRADING_SUBAGENTS[id]),
      followUpChips: chips.followUpChips,
      actionChips: chips.actionChips,
    });
  } catch (err) {
    console.error("GET /api/ai/context error:", err);
    return NextResponse.json(
      { success: false, error: "Unable to resolve AI context envelope." },
      { status: 500 }
    );
  }
});
