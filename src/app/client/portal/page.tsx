import type { Metadata } from "next";
import { ClientPortalApp } from "@/components/client-portal/ClientPortalApp";
import { buildTenantPageMetadata } from "@/lib/seo/tenantMetadata";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return buildTenantPageMetadata({ routeKind: "portal", pathname: "/client/portal" });
}

type PortalSearchParams = Promise<{
  tier?: string;
  tab?: string;
  section?: string;
}>;

/** Canonical Client Portal entry: https://<slug>.trading-ye.online/client/portal/ (`/portal` stays as a compatible alias). */
export default async function ClientPortalCanonicalPage({
  searchParams,
}: {
  searchParams: PortalSearchParams;
}) {
  const sp = await searchParams;
  const rawTier = (sp.tier || "").trim().toLowerCase();
  const initialTier =
    rawTier === "wholesale" || rawTier === "retail" ? rawTier : null;
  const rawTab = (sp.tab || "").trim().toLowerCase();
  const initialAuthTab =
    rawTab === "register" || rawTab === "forgot" || rawTab === "login"
      ? rawTab
      : undefined;
  const rawSection = (sp.section || "").trim().toLowerCase();
  const initialPortalSection =
    rawSection === "catalog" ||
    rawSection === "new_request" ||
    rawSection === "requests" ||
    rawSection === "statement" ||
    rawSection === "payments" ||
    rawSection === "profile" ||
    rawSection === "trade"
      ? rawSection
      : initialTier
        ? "catalog"
        : undefined;

  return (
    <ClientPortalApp
      initialTier={initialTier}
      initialAuthTab={initialAuthTab}
      initialPortalSection={initialPortalSection}
    />
  );
}
