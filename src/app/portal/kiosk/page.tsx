import type { Metadata } from "next";
import { CustomerSelfServiceKioskApp } from "@/components/kiosk/CustomerSelfServiceKioskApp";
import { buildTenantPageMetadata } from "@/lib/seo/tenantMetadata";

export async function generateMetadata(): Promise<Metadata> {
  return buildTenantPageMetadata({
    routeKind: "portal",
    pathname: "/portal/kiosk",
  });
}

export default function PortalKioskPage() {
  return <CustomerSelfServiceKioskApp />;
}
