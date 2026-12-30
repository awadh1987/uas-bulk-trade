import { notFound } from "next/navigation";
import {
  getOrSeedMasterSettings,
  getPolicyPageBySlug,
  listPolicyPages,
  toPolicySummary,
} from "@/lib/cms/cmsService";
import { PolicyDocumentView } from "@/components/cms/PolicyDocumentView";

export const dynamic = "force-dynamic";

export default async function DynamicPolicyPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [policy, allPolicies, settings] = await Promise.all([
    getPolicyPageBySlug(slug, true),
    listPolicyPages(true),
    getOrSeedMasterSettings(),
  ]);

  if (!policy) {
    notFound();
  }

  return (
    <PolicyDocumentView
      policy={policy}
      allPolicies={allPolicies.map(toPolicySummary)}
      settings={settings}
    />
  );
}
