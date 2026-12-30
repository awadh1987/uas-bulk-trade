import { NextRequest, NextResponse } from "next/server";
import { enforceCmsRateLimit, listActiveBroadcasts } from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "pub-broadcasts", 120, 60_000);
  if (limited) return limited;

  const rawScope = (req.nextUrl.searchParams.get("scope") || "public").trim().toLowerCase();
  const scope =
    rawScope === "tenants" ? "tenants" : rawScope === "all" ? "all" : "public";

  const broadcasts = await listActiveBroadcasts(scope);
  return NextResponse.json(
    {
      success: true,
      broadcasts,
    },
    {
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    }
  );
}
