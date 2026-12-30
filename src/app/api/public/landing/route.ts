import { NextRequest, NextResponse } from "next/server";
import {
  enforceCmsRateLimit,
  getLandingSections,
  getOrSeedMasterSettings,
  listActiveBroadcasts,
  listPolicyPages,
  toPolicySummary,
  toPublicMasterSettings,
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

  const publicSections = sections.map((sec) => {
    const rest = { ...sec } as Record<string, unknown>;
    delete rest.updatedBy;
    return rest;
  });

  const sectionsMap: Record<string, Record<string, unknown>> = {};
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const mapKey = locale ? sec.sectionKey : `${sec.sectionKey}:${sec.locale}`;
    sectionsMap[mapKey] = publicSections[i];
  }

  return NextResponse.json(
    {
      success: true,
      settings: toPublicMasterSettings(settings),
      sections: publicSections.filter((s) => Boolean(s.isVisible)),
      sectionsMap,
      policies: policies.map(toPolicySummary),
      broadcasts,
    },
    { headers: PUBLIC_CACHE_HEADERS }
  );
}
