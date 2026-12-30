import { NextRequest, NextResponse } from "next/server";
import { enforceCmsRateLimit, listPolicyPages, toPolicySummary } from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

const PUBLIC_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "pub-policies", 120, 60_000);
  if (limited) return limited;

  const pages = await listPolicyPages(true);
  return NextResponse.json(
    {
      success: true,
      policies: pages.map(toPolicySummary),
    },
    { headers: PUBLIC_CACHE_HEADERS }
  );
}
