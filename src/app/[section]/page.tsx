import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { UasAppShell } from "@/components/UasAppShell";
import { WORKSPACE_ROUTE_SECTIONS } from "@/lib/tenant/workspaceRoutes";
import { buildTenantPageMetadata } from "@/lib/seo/tenantMetadata";

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(WORKSPACE_ROUTE_SECTIONS)
    .filter((section) => section !== "sales")
    .map((section) => ({ section }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string }>;
}): Promise<Metadata> {
  const { section } = await params;
  return buildTenantPageMetadata({
    routeKind: section === "commercial" ? "commercial" : "workspace",
    pathname: `/${section}`,
  });
}

/** Dedicated tenant workspace sub-paths: /dashboard, /commercial, /inbound-outbound, /payments, etc. */
export default async function WorkspaceSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (!WORKSPACE_ROUTE_SECTIONS[section]) notFound();
  return <UasAppShell />;
}
