import { notFound } from "next/navigation";
import {
  getOrSeedMasterSettings,
  getPolicyPageBySlug,
  listPolicyPages,
  toPolicySummary,
  toPublicMasterSettings,
} from "@/lib/cms/cmsService";
import { PolicyDocumentView } from "@/components/cms/PolicyDocumentView";

export const dynamic = "force-dynamic";

export default async function DynamicPolicyPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ lang?: string }>;
}) {
  const [{ slug }, resolvedSearch] = await Promise.all([
    params,
    searchParams ? searchParams : Promise.resolve(undefined),
  ]);
  const initialLang: "ar" | "en" =
    String(resolvedSearch?.lang || "").toLowerCase() === "en" ? "en" : "ar";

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
      settings={toPublicMasterSettings(settings)}
      initialLang={initialLang}
    />
  );
}
