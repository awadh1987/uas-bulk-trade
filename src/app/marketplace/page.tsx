import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  getPublicMarketplaceItemByKey,
  queryPublicMarketplace,
} from "@/lib/marketplace/marketplaceService";
import { extractCloudRootDomainFromOriginOrHost } from "@/lib/serverConnection";
import { MarketplacePageClient } from "@/components/marketplace/MarketplacePageClient";

export const dynamic = "force-dynamic";

type MarketplaceSearchParams = Promise<{
  item?: string;
  tenant?: string;
  tenantSlug?: string;
  merchant?: string;
  category?: string;
  q?: string;
  search?: string;
  mode?: string;
  page?: string;
}>;

async function resolveMarketContext() {
  const reqHeaders = await headers();
  const rawHost = (
    reqHeaders.get("x-forwarded-host") ||
    reqHeaders.get("host") ||
    ""
  )
    .split(",")[0]
    .trim()
    .toLowerCase();
  const hostNoPort = rawHost.split(":")[0];
  const fromHost = extractCloudRootDomainFromOriginOrHost(hostNoPort);
  const configured = (
    process.env.APP_DOMAIN ||
    process.env.NEXT_PUBLIC_APP_DOMAIN ||
    ""
  )
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  const rootDomain = fromHost || configured || "trading-ye.online";
  const isMarketSubdomain =
    hostNoPort.startsWith("market.") || reqHeaders.get("x-uas-market-host") === "1";
  const headerTenant = (reqHeaders.get("x-uas-market-tenant") || "").trim().toLowerCase() || "";
  const origin = isMarketSubdomain
    ? `https://market.${rootDomain}`
    : `https://${rootDomain}`;

  return { rootDomain, origin, isMarketSubdomain, headerTenant };
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: MarketplaceSearchParams;
}): Promise<Metadata> {
  const sp = await searchParams;
  const ctx = await resolveMarketContext();
  const itemKey = (sp.item || "").trim();
  const tenantSlug = (sp.tenant || sp.tenantSlug || sp.merchant || ctx.headerTenant || "").trim();

  const defaultTitle = "السوق التجاري المباشر | عروض الجملة والمخزون المعتمد";
  const defaultDesc =
    "تصفح أحدث عروض الجملة والتجزئة مباشرة من التجار المعتمدين على منصة trading-ye بواجهة بانورامية وتحويل فوري للوحدات والطلب عبر واتساب.";
  const defaultOg = `${ctx.origin}/og/default/og-image.png`;
  const canonicalBase = ctx.isMarketSubdomain ? ctx.origin : `${ctx.origin}/marketplace`;

  if (itemKey) {
    try {
      const item = await getPublicMarketplaceItemByKey({
        rootDomain: ctx.rootDomain,
        itemKey,
        tenantSlug: tenantSlug || null,
      });
      if (item) {
        const primaryUnit = item.units[0];
        const price = primaryUnit?.wholesalePrice || primaryUnit?.retailPrice || 0;
        const unitLabel = primaryUnit?.labelAr || item.baseUnit;
        const priceText =
          price > 0 ? `${price.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${item.currency}` : "";
        const title = priceText
          ? `${item.nameAr} — ${priceText} | ${item.tenantNameAr}`
          : `${item.nameAr} | ${item.tenantNameAr}`;
        const description = `متوفر لدى ${item.tenantNameAr} (${item.category})${
          priceText ? ` بسعر ${priceText} لكل ${unitLabel}` : ""
        }. اطلب الآن عبر السوق التجاري المباشر أو واتساب.`;
        const ogImage = item.imageUrl
          ? item.imageUrl.startsWith("http")
            ? item.imageUrl
            : `${ctx.origin}${item.imageUrl}`
          : `${ctx.origin}/api/public/tenant/og-image?slug=${encodeURIComponent(item.tenantSlug)}`;
        const canonical = `${canonicalBase}?item=${encodeURIComponent(
          item.sku || item.itemId
        )}&tenant=${encodeURIComponent(item.tenantSlug)}`;

        return {
          title,
          description,
          alternates: { canonical },
          openGraph: {
            type: "website",
            locale: "ar_YE",
            url: canonical,
            siteName: "السوق التجاري المباشر",
            title,
            description,
            images: [
              {
                url: ogImage,
                secureUrl: ogImage,
                width: 1200,
                height: 630,
                alt: item.nameAr,
              },
            ],
          },
          twitter: {
            card: "summary_large_image",
            title,
            description,
            images: [ogImage],
          },
        };
      }
    } catch {
      // Fallback to default marketplace metadata
    }
  }

  return {
    title: defaultTitle,
    description: defaultDesc,
    alternates: { canonical: canonicalBase },
    openGraph: {
      type: "website",
      locale: "ar_YE",
      url: canonicalBase,
      siteName: "السوق التجاري المباشر",
      title: defaultTitle,
      description: defaultDesc,
      images: [
        {
          url: defaultOg,
          secureUrl: defaultOg,
          width: 1200,
          height: 630,
          alt: defaultTitle,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: defaultTitle,
      description: defaultDesc,
      images: [defaultOg],
    },
  };
}

export default async function MarketplacePage({
  searchParams,
}: {
  searchParams: MarketplaceSearchParams;
}) {
  const sp = await searchParams;
  const ctx = await resolveMarketContext();

  const tenantSlug = (sp.tenant || sp.tenantSlug || sp.merchant || ctx.headerTenant || "").trim();
  const category = (sp.category || "").trim();
  const q = (sp.q || sp.search || "").trim();
  const itemKey = (sp.item || "").trim();
  const page = Math.max(1, Number.parseInt(sp.page || "1", 10) || 1);
  const initialB2bMode = sp.mode === "b2b";

  const [data, featuredItem] = await Promise.all([
    queryPublicMarketplace({
      rootDomain: ctx.rootDomain,
      q: q || null,
      tenantSlug: tenantSlug || null,
      category: category || null,
      page,
      pageSize: 24,
    }),
    itemKey
      ? getPublicMarketplaceItemByKey({
          rootDomain: ctx.rootDomain,
          itemKey,
          tenantSlug: tenantSlug || null,
        })
      : Promise.resolve(null),
  ]);

  // Valid Schema.org Product + Offer JSON-LD for deep-linked item or ItemList for storefront
  const jsonLd = featuredItem
    ? {
        "@context": "https://schema.org",
        "@type": "Product",
        name: featuredItem.nameAr,
        sku: featuredItem.sku,
        category: featuredItem.category,
        ...(featuredItem.imageUrl
          ? {
              image: featuredItem.imageUrl.startsWith("http")
                ? featuredItem.imageUrl
                : `${ctx.origin}${featuredItem.imageUrl}`,
            }
          : {}),
        brand: {
          "@type": "Organization",
          name: featuredItem.tenantNameAr,
        },
        offers: {
          "@type": "Offer",
          priceCurrency: featuredItem.currency || "YER",
          price:
            featuredItem.units[0]?.wholesalePrice ||
            featuredItem.units[0]?.retailPrice ||
            0,
          availability: featuredItem.inStock
            ? "https://schema.org/InStock"
            : "https://schema.org/OutOfStock",
          url: `${ctx.isMarketSubdomain ? ctx.origin : `${ctx.origin}/marketplace`}?item=${encodeURIComponent(
            featuredItem.sku || featuredItem.itemId
          )}&tenant=${encodeURIComponent(featuredItem.tenantSlug)}`,
          seller: {
            "@type": "Organization",
            name: featuredItem.tenantNameAr,
          },
        },
      }
    : {
        "@context": "https://schema.org",
        "@type": "ItemList",
        name: "السوق التجاري المباشر — trading-ye.online",
        numberOfItems: data.pagination.total,
        itemListElement: data.items.slice(0, 12).map((it, idx) => ({
          "@type": "ListItem",
          position: idx + 1,
          item: {
            "@type": "Product",
            name: it.nameAr,
            sku: it.sku,
            category: it.category,
            offers: {
              "@type": "Offer",
              priceCurrency: it.currency || "YER",
              price: it.units[0]?.wholesalePrice || it.units[0]?.retailPrice || 0,
              availability: it.inStock
                ? "https://schema.org/InStock"
                : "https://schema.org/OutOfStock",
            },
          },
        })),
      };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />
      <MarketplacePageClient
        displayRootDomain={ctx.rootDomain}
        initialMerchants={data.merchants}
        initialCategories={data.categories}
        initialItems={data.items}
        initialPagination={data.pagination}
        initialTenantSlug={tenantSlug}
        initialCategory={category}
        initialQuery={q}
        initialItemKey={itemKey}
        initialFeaturedItem={featuredItem}
        initialB2bMode={initialB2bMode}
      />
    </>
  );
}
