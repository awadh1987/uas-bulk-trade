import type { Metadata } from "next";
import { ClientPortalApp } from "@/components/client-portal/ClientPortalApp";
import { buildTenantPageMetadata } from "@/lib/seo/tenantMetadata";

export async function generateMetadata(): Promise<Metadata> {
  return buildTenantPageMetadata({ routeKind: "portal", pathname: "/client/portal" });
}

/** Canonical Client Portal entry: https://<slug>.trading-ye.online/client/portal/ (`/portal` stays as a compatible alias). */
export default function ClientPortalCanonicalPage() {
  return <ClientPortalApp />;
}
