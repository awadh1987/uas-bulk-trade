import type { Metadata } from "next";
import { headers } from "next/headers";
import {
  getPublicMarketplaceItemByKey,
  queryPublicMarketplace,
  resolveTenantStorefrontBranding,
} from "@/lib/marketplace/marketplaceService";
import { extractCloudRootDomainFromOriginOrHost } from "@/lib/serverConnection";
import {
  buildMarketplaceHubUrl,
  extractSubdomainSlugFromHost,
  resolveMarketplaceHostInfo,
} from "@/lib/tenant/tenantSlug";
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

function normalizeTenantSlug(raw?: string | null): string {
  const clean = String(raw || "").trim().toLowerCase();
  if (!clean || clean === "default") return "";
  return /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(clean) ? clean : "";
}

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
  const isLocalHost =
    hostNoPort === "localhost" ||
    hostNoPort === "127.0.0.1" ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostNoPort);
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

  const marketHostInfo = resolveMarketplaceHostInfo(hostNoPort, rootDomain);
  const hostSubSlug = marketHostInfo.isMarketplaceHost
    ? null
    : extractSubdomainSlugFromHost(hostNoPort, rootDomain);

  const isMarketSubdomain =
    marketHostInfo.isMarketplaceHost ||
    hostNoPort.startsWith("market.") ||
    hostNoPort.startsWith("market-") ||
    reqHeaders.get("x-uas-market-host") === "1";

  const headerMarketTenant = normalizeTenantSlug(reqHeaders.get("x-uas-market-tenant"));
  const headerResolvedTenant = normalizeTenantSlug(reqHeaders.get("x-uas-resolved-tenant"));

  const hostLockedTenant =
    headerMarketTenant ||
    normalizeTenantSlug(marketHostInfo.tenantSlug) ||
    headerResolvedTenant ||
    normalizeTenantSlug(hostSubSlug);

  const origin = isLocalHost
    ? `http://${rawHost || "127.0.0.1:3010"}`
    : isMarketSubdomain && hostLockedTenant
      ? `https://market-${hostLockedTenant}.${rootDomain}`
      : isMarketSubdomain
        ? `https://market.${rootDomain}`
        : hostSubSlug
          ? `https://${hostSubSlug}.${rootDomain}`
          : `https://${rootDomain}`;

  return {
    rootDomain,
    origin,
    isMarketSubdomain,
    isLocalHost,
    hostLockedTenant,
    hubUrl: buildMarketplaceHubUrl(rootDomain, { isLocalHost }),
  };
}

function toAbsoluteAssetUrl(raw: string | null | undefined, origin: string): string {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return `${origin}/og/default/og-image.png`;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (trimmed.startsWith("data:")) return `${origin}/og/default/og-image.png`;
  return `${origin}${trimmed.startsWith("/") ? "" : "/"}${trimmed}`;
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams: MarketplaceSearchParams;
}): Promise<Metadata> {
  const sp = await searchParams;
  const ctx = await resolveMarketContext();
  const itemKey = (sp.item || "").trim();
  const queryTenantSlug = normalizeTenantSlug(sp.tenant || sp.tenantSlug || sp.merchant);
  const lockedTenantSlug = queryTenantSlug || ctx.hostLockedTenant;

  const branding = lockedTenantSlug
    ? await resolveTenantStorefrontBranding(lockedTenantSlug, ctx.rootDomain)
    : null;

  const defaultTitle = "السوق التجاري المباشر | عروض الجملة والمخزون المعتمد";
  const defaultDesc =
    "تصفح أحدث عروض الجملة والتجزئة مباشرة من التجار المعتمدين على منصة trading-ye بواجهة بانورامية وتحويل فوري للوحدات والطلب عبر واتساب.";
  const defaultOg = `${ctx.origin}/og/default/og-image.png`;
  const canonicalBase = branding
    ? ctx.isLocalHost
      ? `${ctx.origin}/marketplace?tenant=${encodeURIComponent(branding.tenantSlug)}`
      : branding.marketplaceUrl
    : ctx.isMarketSubdomain
      ? ctx.origin
      : `${ctx.origin}/marketplace`;

  const storeTitle = branding
    ? `متجر ${branding.nameAr} | عروض الجملة والطلب المباشر`
    : defaultTitle;
  const storeDesc = branding ? branding.descriptionAr : defaultDesc;
  const storeSiteName = branding ? `متجر ${branding.nameAr}` : "السوق التجاري المباشر";
  const storeOgImage = branding
    ? `${ctx.origin}/api/public/tenant/og-image?slug=${encodeURIComponent(branding.tenantSlug)}`
    : defaultOg;
  const storeIcons = branding
    ? {
        icon: [{ url: branding.effectiveFaviconUrl }],
        shortcut: [{ url: branding.effectiveFaviconUrl }],
        apple: [{ url: branding.effectiveFaviconUrl }],
      }
    : undefined;

  if (itemKey) {
    try {
      const item = await getPublicMarketplaceItemByKey({
        rootDomain: ctx.rootDomain,
        itemKey,
        tenantSlug: lockedTenantSlug || null,
      });
      if (item) {
        const primaryUnit = item.units[0];
        const price = primaryUnit?.wholesalePrice || primaryUnit?.retailPrice || 0;
        const unitLabel = primaryUnit?.labelAr || item.baseUnit;
        const priceText =
          price > 0
            ? `${price.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${item.currency}`
            : "";
        const merchantDisplay = branding?.nameAr || item.tenantNameAr;
        const title = priceText
          ? `${item.nameAr} — ${priceText} | ${merchantDisplay}`
          : `${item.nameAr} | ${merchantDisplay}`;
        const description = `متوفر لدى ${merchantDisplay} (${item.category})${
          priceText ? ` بسعر ${priceText} لكل ${unitLabel}` : ""
        }. اطلب الآن مباشرة عبر المتجر الإلكتروني أو واتساب.`;
        const ogImage = item.imageUrl
          ? toAbsoluteAssetUrl(item.imageUrl, ctx.origin)
          : `${ctx.origin}/api/public/tenant/og-image?slug=${encodeURIComponent(item.tenantSlug)}`;
        const sep = canonicalBase.includes("?") ? "&" : "?";
        const canonical = branding
          ? `${canonicalBase}${sep}item=${encodeURIComponent(item.sku || item.itemId)}`
          : `${canonicalBase}?item=${encodeURIComponent(
              item.sku || item.itemId
            )}&tenant=${encodeURIComponent(item.tenantSlug)}`;

        return {
          title,
          description,
          ...(storeIcons ? { icons: storeIcons } : {}),
          alternates: { canonical },
          openGraph: {
            type: "website",
            locale: "ar_YE",
            url: canonical,
            siteName: storeSiteName,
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
      // Fallback to store/default marketplace metadata
    }
  }

  return {
    title: storeTitle,
    description: storeDesc,
    ...(storeIcons ? { icons: storeIcons } : {}),
    alternates: { canonical: canonicalBase },
    openGraph: {
      type: "website",
      locale: "ar_YE",
      url: canonicalBase,
      siteName: storeSiteName,
      title: storeTitle,
      description: storeDesc,
      images: [
        {
          url: storeOgImage,
          secureUrl: storeOgImage,
          width: 1200,
          height: 630,
          alt: storeTitle,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: storeTitle,
      description: storeDesc,
      images: [storeOgImage],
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

  const queryTenantSlug = normalizeTenantSlug(sp.tenant || sp.tenantSlug || sp.merchant);
  const lockedTenantSlug = queryTenantSlug || ctx.hostLockedTenant;
  const category = (sp.category || "").trim();
  const q = (sp.q || sp.search || "").trim();
  const itemKey = (sp.item || "").trim();
  const page = Math.max(1, Number.parseInt(sp.page || "1", 10) || 1);
  const initialB2bMode = sp.mode === "b2b";

  const [data, featuredItem, storefrontBranding] = await Promise.all([
    queryPublicMarketplace({
      rootDomain: ctx.rootDomain,
      q: q || null,
      tenantSlug: lockedTenantSlug || null,
      lockedTenantSlug: lockedTenantSlug || null,
      category: category || null,
      page,
      pageSize: 24,
    }),
    itemKey
      ? getPublicMarketplaceItemByKey({
          rootDomain: ctx.rootDomain,
          itemKey,
          tenantSlug: lockedTenantSlug || null,
        })
      : Promise.resolve(null),
    lockedTenantSlug
      ? resolveTenantStorefrontBranding(lockedTenantSlug, ctx.rootDomain)
      : Promise.resolve(null),
  ]);

  const canonicalStoreUrl = storefrontBranding
    ? ctx.isLocalHost
      ? `${ctx.origin}/marketplace?tenant=${encodeURIComponent(storefrontBranding.tenantSlug)}`
      : storefrontBranding.marketplaceUrl
    : ctx.isMarketSubdomain
      ? ctx.origin
      : `${ctx.origin}/marketplace`;

  // Valid Schema.org JSON-LD: Product (deep link), Store (dedicated trader storefront), or ItemList (central hub)
  const jsonLd = featuredItem
    ? {
        "@context": "https://schema.org",
        "@type": "Product",
        name: featuredItem.nameAr,
        sku: featuredItem.sku,
        category: featuredItem.category,
        ...(featuredItem.imageUrl
          ? { image: toAbsoluteAssetUrl(featuredItem.imageUrl, ctx.origin) }
          : {}),
        brand: {
          "@type": "Organization",
          name: storefrontBranding?.nameAr || featuredItem.tenantNameAr,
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
          url: `${canonicalStoreUrl}${canonicalStoreUrl.includes("?") ? "&" : "?"}item=${encodeURIComponent(
            featuredItem.sku || featuredItem.itemId
          )}`,
          seller: {
            "@type": "Store",
            name: storefrontBranding?.nameAr || featuredItem.tenantNameAr,
            ...(storefrontBranding?.contactPhone || storefrontBranding?.whatsappPhone
              ? {
                  telephone:
                    storefrontBranding.contactPhone ||
                    `+${storefrontBranding.whatsappPhone}`,
                }
              : {}),
            url: canonicalStoreUrl,
          },
        },
      }
    : storefrontBranding
      ? {
          "@context": "https://schema.org",
          "@type": "Store",
          name: `متجر ${storefrontBranding.nameAr}`,
          alternateName: storefrontBranding.nameEn,
          description: storefrontBranding.descriptionAr,
          url: canonicalStoreUrl,
          image: toAbsoluteAssetUrl(
            storefrontBranding.logoUrl || storefrontBranding.effectiveLogoUrl,
            ctx.origin
          ),
          ...(storefrontBranding.contactPhone || storefrontBranding.whatsappPhone
            ? {
                telephone:
                  storefrontBranding.contactPhone ||
                  `+${storefrontBranding.whatsappPhone}`,
              }
            : {}),
          ...(storefrontBranding.contactAddress
            ? {
                address: {
                  "@type": "PostalAddress",
                  streetAddress: storefrontBranding.contactAddress,
                  addressCountry: "YE",
                },
              }
            : {}),
          hasOfferCatalog: {
            "@type": "OfferCatalog",
            name: `كتالوج ${storefrontBranding.nameAr}`,
            numberOfItems: data.pagination.total,
            itemListElement: data.items.slice(0, 12).map((it, idx) => ({
              "@type": "ListItem",
              position: idx + 1,
              item: {
                "@type": "Product",
                name: it.nameAr,
                sku: it.sku,
                category: it.category,
                ...(it.imageUrl ? { image: toAbsoluteAssetUrl(it.imageUrl, ctx.origin) } : {}),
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
          },
        }
      : {
          "@context": "https://schema.org",
          "@type": "ItemList",
          name: `السوق التجاري المباشر — ${ctx.rootDomain}`,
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
        hubUrl={ctx.hubUrl}
        lockedTenantSlug={lockedTenantSlug || null}
        storefrontBranding={storefrontBranding}
        initialMerchants={data.merchants}
        initialCategories={data.categories}
        initialItems={data.items}
        initialPagination={data.pagination}
        initialTenantSlug={lockedTenantSlug}
        initialCategory={category}
        initialQuery={q}
        initialItemKey={itemKey}
        initialFeaturedItem={featuredItem}
        initialB2bMode={initialB2bMode}
      />
    </>
  );
}
