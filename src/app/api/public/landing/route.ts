import { NextRequest, NextResponse } from "next/server";
import {
  enforceCmsRateLimit,
  getLandingSections,
  getOrSeedMasterSettings,
  listActiveBroadcasts,
  listPolicyPages,
  toPolicySummary,
} from "@/lib/cms/cmsService";
import { PLATFORM_TENANT_SLUG, type CmsLocale } from "@/lib/cms/cmsTypes";

export const dynamic = "force-dynamic";

const PUBLIC_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(req: NextRequest) {
  const limited = enforceCmsRateLimit(req, "pub-landing", 120, 60_000);
  if (limited) return limited;

  const rawLocale = (req.nextUrl.searchParams.get("locale") || "").trim().toLowerCase();
  const locale: CmsLocale | null = rawLocale === "ar" || rawLocale === "en" ? rawLocale : null;

  const [settings, sections, policies, broadcasts] = await Promise.all([
    getOrSeedMasterSettings(),
    getLandingSections(PLATFORM_TENANT_SLUG, locale),
    listPolicyPages(true, PLATFORM_TENANT_SLUG),
    listActiveBroadcasts("public"),
  ]);

  const sectionsMap: Record<string, (typeof sections)[number]> = {};
  for (const sec of sections) {
    const mapKey = locale ? sec.sectionKey : `${sec.sectionKey}:${sec.locale}`;
    sectionsMap[mapKey] = sec;
  }

  return NextResponse.json(
    {
      success: true,
      settings,
      sections: sections.filter((s) => s.isVisible),
      sectionsMap,
      policies: policies.map(toPolicySummary),
      broadcasts,
    },
    { headers: PUBLIC_CACHE_HEADERS }
  );
}
