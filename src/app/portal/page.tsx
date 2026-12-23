import type { Metadata } from "next";
import { ClientPortalApp } from "@/components/client-portal/ClientPortalApp";
import { buildTenantPageMetadata } from "@/lib/seo/tenantMetadata";

export async function generateMetadata(): Promise<Metadata> {
  return buildTenantPageMetadata({ routeKind: "portal", pathname: "/portal" });
}

/** Compatible alias of /client/portal/ so existing links, QR codes and the APK keep working. */
export default function ClientPortalPage() {
  return <ClientPortalApp />;
}
