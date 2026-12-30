import { NextRequest, NextResponse } from "next/server";
import {
  enforceCmsRateLimit,
  getOrSeedMasterSettings,
  toPublicMasterSettings,
} from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

const PUBLIC_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "pub-settings", 120, 60_000);
  if (limited) return limited;

  const settings = toPublicMasterSettings(await getOrSeedMasterSettings());
  return NextResponse.json(
    {
      success: true,
      settings,
    },
    { headers: PUBLIC_CACHE_HEADERS }
  );
}
