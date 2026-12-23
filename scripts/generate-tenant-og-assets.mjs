#!/usr/bin/env node
/**
 * Generates crisp 1200x630 Open Graph social cards (og-image.png) and 512x512 square
 * icons (icon-512.png) for each trading-ye tenant under public/og/<slug>/.
 * Uses sharp (zero external network calls) so crawlers (WhatsApp, Facebook, Telegram, X)
 * always receive fast HTTP 200 image/png assets.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const PUBLIC_OG_DIR = path.join(ROOT, "public", "og");
const DEFAULT_UAS_LOGO = path.join(ROOT, "public", "uas-logo.png");

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Generates a bright, high-contrast executive 1200x630 OG card & 512x512 icon
 * for a tenant with a custom transparent logo lockup (such as alnsyry).
 */
async function buildLightLogoCard({
  slug,
  logoPath,
  domain,
  subtitleEn,
  primaryHex = "#047857",
  accentHex = "#d4af37",
}) {
  const outDir = path.join(PUBLIC_OG_DIR, slug);
  fs.mkdirSync(outDir, { recursive: true });

  // Trim excess transparent padding from the source logo
  const trimmedBuf = await sharp(logoPath).trim({ threshold: 10 }).png().toBuffer();

  // 1) 1200x630 OG Card (clean light-ivory gradient with emerald + gold brand bars)
  const bgSvg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
      <defs>
        <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="55%" stop-color="#f7faf8"/>
          <stop offset="100%" stop-color="#edf5f1"/>
        </linearGradient>
        <linearGradient id="topBar" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="${escapeXml(primaryHex)}"/>
          <stop offset="50%" stop-color="${escapeXml(accentHex)}"/>
          <stop offset="100%" stop-color="${escapeXml(primaryHex)}"/>
        </linearGradient>
        <radialGradient id="glow1" cx="12%" cy="15%" r="45%">
          <stop offset="0%" stop-color="${escapeXml(primaryHex)}" stop-opacity="0.09"/>
          <stop offset="100%" stop-color="${escapeXml(primaryHex)}" stop-opacity="0"/>
        </radialGradient>
        <radialGradient id="glow2" cx="88%" cy="85%" r="45%">
          <stop offset="0%" stop-color="${escapeXml(accentHex)}" stop-opacity="0.14"/>
          <stop offset="100%" stop-color="${escapeXml(accentHex)}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="1200" height="630" fill="url(#bg)"/>
      <rect width="1200" height="630" fill="url(#glow1)"/>
      <rect width="1200" height="630" fill="url(#glow2)"/>
      <rect x="0" y="0" width="1200" height="12" fill="url(#topBar)"/>
      <rect x="0" y="618" width="1200" height="12" fill="url(#topBar)"/>
      <rect x="44" y="42" width="1112" height="546" rx="28" fill="#ffffff" fill-opacity="0.88" stroke="${escapeXml(primaryHex)}" stroke-opacity="0.18" stroke-width="2"/>
      <rect x="64" y="62" width="6" height="90" rx="3" fill="${escapeXml(accentHex)}"/>
      <rect x="1130" y="478" width="6" height="90" rx="3" fill="${escapeXml(primaryHex)}"/>
      <line x1="160" y1="518" x2="1040" y2="518" stroke="${escapeXml(accentHex)}" stroke-opacity="0.35" stroke-width="1.5"/>
      <text x="600" y="553" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="23" font-weight="700" fill="#0f172a" letter-spacing="0.6">
        ${escapeXml(domain)}
      </text>
      <text x="600" y="578" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="15" font-weight="600" fill="${escapeXml(primaryHex)}" letter-spacing="0.8">
        ${escapeXml(subtitleEn)}
      </text>
    </svg>
  `);

  const logoForOg = await sharp(trimmedBuf)
    .resize({ width: 760, height: 410, fit: "inside", withoutEnlargement: false })
    .png()
    .toBuffer();
  const logoOgMeta = await sharp(logoForOg).metadata();
  const left = Math.round((1200 - (logoOgMeta.width || 0)) / 2);
  const top = Math.round((508 - (logoOgMeta.height || 0)) / 2) + 22;

  const ogOut = path.join(outDir, "og-image.png");
  await sharp(bgSvg)
    .composite([{ input: logoForOg, left, top }])
    .png({ compressionLevel: 9, palette: false })
    .toFile(ogOut);

  // 2) 512x512 Square Icon (clean white card with subtle emerald/gold border + full lockup)
  const iconBgSvg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
      <defs>
        <linearGradient id="ibg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ffffff"/>
          <stop offset="100%" stop-color="#f1f7f4"/>
        </linearGradient>
        <linearGradient id="iborder" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="${escapeXml(primaryHex)}"/>
          <stop offset="50%" stop-color="${escapeXml(accentHex)}"/>
          <stop offset="100%" stop-color="${escapeXml(primaryHex)}"/>
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="96" fill="url(#ibg)"/>
      <rect x="10" y="10" width="492" height="492" rx="86" fill="none" stroke="url(#iborder)" stroke-width="8"/>
    </svg>
  `);

  const logoForIcon = await sharp(trimmedBuf)
    .resize({ width: 410, height: 410, fit: "inside", withoutEnlargement: false })
    .png()
    .toBuffer();
  const logoIconMeta = await sharp(logoForIcon).metadata();
  const iLeft = Math.round((512 - (logoIconMeta.width || 0)) / 2);
  const iTop = Math.round((512 - (logoIconMeta.height || 0)) / 2);

  const iconOut = path.join(outDir, "icon-512.png");
  await sharp(iconBgSvg)
    .composite([{ input: logoForIcon, left: iLeft, top: iTop }])
    .png({ compressionLevel: 9 })
    .toFile(iconOut);

  console.log(`[og-gen] Built custom-logo OG assets for ${slug}: ${ogOut}, ${iconOut}`);
}

/**
 * Generates a sleek dark-emerald/navy 1200x630 OG card & 512x512 icon
 * for tenants using the commercial UAS platform identity or monogram.
 */
async function buildDarkBrandCard({
  slug,
  titleEn,
  subtitleEn,
  domain,
  monogram,
  useUasLogo = false,
  primaryHex = "#059669",
  accentHex = "#d4af37",
}) {
  const outDir = path.join(PUBLIC_OG_DIR, slug);
  fs.mkdirSync(outDir, { recursive: true });

  const bgSvg = Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
      <defs>
        <linearGradient id="dbg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#07131e"/>
          <stop offset="55%" stop-color="#082423"/>
          <stop offset="100%" stop-color="#0a1628"/>
        </linearGradient>
        <linearGradient id="dbar" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="${escapeXml(primaryHex)}"/>
          <stop offset="50%" stop-color="${escapeXml(accentHex)}"/>
          <stop offset="100%" stop-color="${escapeXml(primaryHex)}"/>
        </linearGradient>
        <radialGradient id="dglow" cx="50%" cy="35%" r="55%">
          <stop offset="0%" stop-color="${escapeXml(primaryHex)}" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="${escapeXml(primaryHex)}" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="1200" height="630" fill="url(#dbg)"/>
      <rect width="1200" height="630" fill="url(#dglow)"/>
      <rect x="0" y="0" width="1200" height="10" fill="url(#dbar)"/>
      <rect x="0" y="620" width="1200" height="10" fill="url(#dbar)"/>
      <rect x="52" y="48" width="1096" height="534" rx="28" fill="#0d1b2a" fill-opacity="0.55" stroke="${escapeXml(primaryHex)}" stroke-opacity="0.4" stroke-width="2"/>
      ${
        !useUasLogo
          ? `
      <rect x="504" y="92" width="192" height="192" rx="44" fill="${escapeXml(primaryHex)}" fill-opacity="0.18" stroke="${escapeXml(accentHex)}" stroke-width="4"/>
      <text x="600" y="216" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="84" font-weight="800" fill="#ffffff" letter-spacing="2">
        ${escapeXml(monogram)}
      </text>`
          : ""
      }
      <text x="600" y="366" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="46" font-weight="800" fill="#ffffff">
        ${escapeXml(titleEn)}
      </text>
      <text x="600" y="422" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="22" font-weight="500" fill="#cbd5e1">
        ${escapeXml(subtitleEn)}
      </text>
      <line x1="260" y1="472" x2="940" y2="472" stroke="${escapeXml(accentHex)}" stroke-opacity="0.45" stroke-width="1.5"/>
      <text x="600" y="522" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="24" font-weight="700" fill="${escapeXml(accentHex)}" letter-spacing="0.8">
        ${escapeXml(domain)}
      </text>
    </svg>
  `);

  const ogOut = path.join(outDir, "og-image.png");
  if (useUasLogo && fs.existsSync(DEFAULT_UAS_LOGO)) {
    const uasMark = await sharp(DEFAULT_UAS_LOGO)
      .resize({ width: 200, height: 200, fit: "contain" })
      .png()
      .toBuffer();
    await sharp(bgSvg)
      .composite([{ input: uasMark, left: 500, top: 88 }])
      .png({ compressionLevel: 9 })
      .toFile(ogOut);
  } else {
    await sharp(bgSvg).png({ compressionLevel: 9 }).toFile(ogOut);
  }

  const iconOut = path.join(outDir, "icon-512.png");
  if (useUasLogo && fs.existsSync(DEFAULT_UAS_LOGO)) {
    await sharp(DEFAULT_UAS_LOGO)
      .resize(512, 512, { fit: "contain", background: { r: 7, g: 19, b: 30, alpha: 1 } })
      .png({ compressionLevel: 9 })
      .toFile(iconOut);
  } else {
    const iconSvg = Buffer.from(`
      <svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
        <defs>
          <linearGradient id="mbg" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#062820"/>
            <stop offset="100%" stop-color="#0a1628"/>
          </linearGradient>
        </defs>
        <rect width="512" height="512" rx="96" fill="url(#mbg)"/>
        <rect x="14" y="14" width="484" height="484" rx="84" fill="none" stroke="${escapeXml(accentHex)}" stroke-width="8"/>
        <text x="256" y="302" text-anchor="middle" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="188" font-weight="800" fill="#ffffff" letter-spacing="4">
          ${escapeXml(monogram)}
        </text>
      </svg>
    `);
    await sharp(iconSvg).png({ compressionLevel: 9 }).toFile(iconOut);
  }

  console.log(`[og-gen] Built brand OG assets for ${slug}: ${ogOut}, ${iconOut}`);
}

async function main() {
  fs.mkdirSync(PUBLIC_OG_DIR, { recursive: true });

  const alnsyryLogo = path.join(ROOT, "data", "branding", "alnsyry", "logo.png");
  if (fs.existsSync(alnsyryLogo)) {
    await buildLightLogoCard({
      slug: "alnsyry",
      logoPath: alnsyryLogo,
      domain: "alnsyry.trading-ye.online",
      subtitleEn: "WHOLESALE & GENERAL TRADING  •  CLIENT PORTAL & ERP",
      primaryHex: "#047857",
      accentHex: "#d4af37",
    });
  }

  await buildDarkBrandCard({
    slug: "default",
    titleEn: "UAS | Trading Online",
    subtitleEn: "Wholesale & Partial Goods ERP  •  Warehouses  •  Client Portals",
    domain: "trading-ye.online",
    monogram: "YE",
    useUasLogo: true,
    primaryHex: "#059669",
    accentHex: "#d4af37",
  });

  const kamelLogo = path.join(ROOT, "data", "branding", "kamel", "logo.png");
  if (fs.existsSync(kamelLogo)) {
    await buildLightLogoCard({
      slug: "kamel",
      logoPath: kamelLogo,
      domain: "kamel.trading-ye.online",
      subtitleEn: "WHOLESALE & GENERAL TRADING  •  CLIENT PORTAL & ERP",
    });
  } else {
    await buildDarkBrandCard({
      slug: "kamel",
      titleEn: "Kamel General Trading",
      subtitleEn: "Wholesale & General Trading  •  Client Portal & ERP",
      domain: "kamel.trading-ye.online",
      monogram: "KT",
      useUasLogo: false,
      primaryHex: "#059669",
      accentHex: "#d4af37",
    });
  }

  const alqtamyLogo = path.join(ROOT, "data", "branding", "alqtamy", "logo.png");
  if (fs.existsSync(alqtamyLogo)) {
    await buildLightLogoCard({
      slug: "alqtamy",
      logoPath: alqtamyLogo,
      domain: "alqtamy.trading-ye.online",
      subtitleEn: "WHOLESALE & GENERAL TRADING  •  CLIENT PORTAL & ERP",
    });
  } else {
    await buildDarkBrandCard({
      slug: "alqtamy",
      titleEn: "Alqtamy Trading",
      subtitleEn: "Wholesale & Commercial Supplies  •  Client Portal & ERP",
      domain: "alqtamy.trading-ye.online",
      monogram: "AT",
      useUasLogo: false,
      primaryHex: "#059669",
      accentHex: "#d4af37",
    });
  }
}

main().catch((err) => {
  console.error("[og-gen] Error:", err);
  process.exit(1);
});
