import { NextRequest, NextResponse } from "next/server";
import { enforceCmsRateLimit, getPolicyPageBySlug } from "@/lib/cms/cmsService";

export const dynamic = "force-dynamic";

const PUBLIC_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const limited = enforceCmsRateLimit(req, "pub-policy-slug", 120, 60_000);
  if (limited) return limited;

  const { slug } = await context.params;
  const policy = await getPolicyPageBySlug(slug, true);
  if (!policy) {
    return NextResponse.json(
      { success: false, code: "POLICY_NOT_FOUND", error: "Policy page not found" },
      { status: 404, headers: { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } }
    );
  }

  const publicPolicy = { ...policy } as Record<string, unknown>;
  delete publicPolicy.updatedBy;

  return NextResponse.json(
    {
      success: true,
      policy: publicPolicy,
    },
    { headers: PUBLIC_CACHE_HEADERS }
  );
}
