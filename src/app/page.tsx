import { headers } from "next/headers";
import { UasAppShell } from "@/components/UasAppShell";
import { extractSubdomainSlugFromHost } from "@/lib/tenant/edgeHostRouting";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const reqHeaders = await headers();
  const resolvedHeader = (reqHeaders.get("x-uas-resolved-tenant") || "").trim().toLowerCase();
  const forwardedHost = reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";
  const hostSlug = extractSubdomainSlugFromHost(forwardedHost);
  const rawSlug = resolvedHeader && resolvedHeader !== "default" ? resolvedHeader : hostSlug;
  const initialTenantSlug = rawSlug && rawSlug !== "default" ? rawSlug : null;

  return <UasAppShell initialTenantSlug={initialTenantSlug} />;
}
