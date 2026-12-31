import { notFound } from "next/navigation";
import { ClientPortalApp } from "@/components/client-portal/ClientPortalApp";
import { CLIENT_PORTAL_ROUTE_SECTIONS } from "@/lib/clientPortal/portalRoutes";

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(CLIENT_PORTAL_ROUTE_SECTIONS).map((section) => ({ section }));
}

/** Dedicated sub-paths: /client/portal/commercial, /inbound-outbound, /payments, /requests, ... */
export default async function ClientPortalSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const routeSpec = CLIENT_PORTAL_ROUTE_SECTIONS[section];
  if (!routeSpec) notFound();
  return (
    <ClientPortalApp
      initialPortalSection={routeSpec.tab}
      initialSector={routeSpec.sector}
      initialStmtTab={routeSpec.stmtTab}
      initialTier={routeSpec.tier ?? null}
    />
  );
}
