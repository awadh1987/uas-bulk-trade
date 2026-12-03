#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

const EMERALD_BG = { r: 6, g: 78, b: 59, alpha: 1 }; // #064E3B

/**
 * Builds an SVG overlay with an amber-gold ring and a bold "YE" badge in the bottom-right corner.
 * Uses only SVG vector primitives (no external fonts required) so librsvg renders crisply everywhere.
 */
function buildBadgeOverlaySvg(size, { roundMask = false, safeZoneScale = 1 } = {}) {
  const cx = size / 2;
  const cy = size / 2;
  const rOuter = (size * 0.47) * safeZoneScale;
  const strokeW = Math.max(2, Math.round(size * 0.032 * safeZoneScale));

  const badgeW = Math.round(size * 0.42 * safeZoneScale);
  const badgeH = Math.round(size * 0.28 * safeZoneScale);
  const margin = Math.round(size * (safeZoneScale < 1 ? 0.19 : 0.05));
  const bx = size - badgeW - margin;
  const by = size - badgeH - margin;
  const rx = Math.max(3, Math.round(badgeH * 0.32));

  // Vector paths for "Y" and "E" inside badge bounds
  const padX = badgeW * 0.19;
  const padY = badgeH * 0.22;
  const innerW = badgeW - padX * 2;
  const innerH = badgeH - padY * 2;
  const letterW = innerW * 0.42;
  const gap = innerW * 0.16;
  const letterStroke = Math.max(1.8, badgeH * 0.14);

  const yx = bx + padX;
  const yy = by + padY;
  const yMidX = yx + letterW / 2;
  const yMidY = yy + innerH * 0.52;

  const ex = yx + letterW + gap;
  const ey = yy;
  const eMidY = ey + innerH * 0.5;

  const ringMarkup = roundMask
    ? `<circle cx="${cx}" cy="${cy}" r="${rOuter.toFixed(1)}" fill="none" stroke="#F59E0B" stroke-width="${strokeW}" />`
    : `<rect x="${(size * (1 - safeZoneScale) / 2 + strokeW / 2).toFixed(1)}" y="${(size * (1 - safeZoneScale) / 2 + strokeW / 2).toFixed(1)}" width="${(size * safeZoneScale - strokeW).toFixed(1)}" height="${(size * safeZoneScale - strokeW).toFixed(1)}" rx="${Math.round(size * 0.18 * safeZoneScale)}" fill="none" stroke="#F59E0B" stroke-width="${strokeW}" stroke-opacity="0.92" />`;

  return Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  ${ringMarkup}
  <rect x="${bx}" y="${by}" width="${badgeW}" height="${badgeH}" rx="${rx}" fill="#F59E0B" stroke="#064E3B" stroke-width="${Math.max(1.5, Math.round(size * 0.02))}" />
  <g stroke="#064E3B" stroke-width="${letterStroke.toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <path d="M ${yx.toFixed(1)} ${yy.toFixed(1)} L ${yMidX.toFixed(1)} ${yMidY.toFixed(1)} L ${(yx + letterW).toFixed(1)} ${yy.toFixed(1)} M ${yMidX.toFixed(1)} ${yMidY.toFixed(1)} L ${yMidX.toFixed(1)} ${(yy + innerH).toFixed(1)}" />
    <path d="M ${(ex + letterW).toFixed(1)} ${ey.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)} L ${ex.toFixed(1)} ${(ey + innerH).toFixed(1)} L ${(ex + letterW).toFixed(1)} ${(ey + innerH).toFixed(1)} M ${ex.toFixed(1)} ${eMidY.toFixed(1)} L ${(ex + letterW * 0.85).toFixed(1)} ${eMidY.toFixed(1)}" />
  </g>
</svg>`);
}

function buildRoundMaskSvg(size) {
  const r = size / 2;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${r}" cy="${r}" r="${r}" fill="#ffffff"/></svg>`
  );
}

function buildRoundedRectMaskSvg(size, radiusRatio = 0.2) {
  const rx = Math.round(size * radiusRatio);
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect x="0" y="0" width="${size}" height="${size}" rx="${rx}" fill="#ffffff"/></svg>`
  );
}

/**
 * Generates an emerald + gold-badged "YE" icon buffer at `size x size`.
 */
async function renderTradingYeIcon(srcLogoBuffer, size, { round = false, roundedSquare = false, adaptiveForeground = false } = {}) {
  const emblemRatio = adaptiveForeground ? 0.56 : 0.72;
  const emblemDim = Math.max(12, Math.round(size * emblemRatio));
  const safeZoneScale = adaptiveForeground ? 0.66 : 1;

  // Mask source logo into a clean circle so dark #0B1120 corners don't show on #064E3B emerald canvas
  const emblemCircleMask = buildRoundMaskSvg(emblemDim);
  const emblemBuf = await sharp(srcLogoBuffer)
    .resize(emblemDim, emblemDim, { fit: "cover" })
    .ensureAlpha()
    .composite([{ input: emblemCircleMask, blend: "dest-in" }])
    .png()
    .toBuffer();

  const overlaySvg = buildBadgeOverlaySvg(size, {
    roundMask: round || adaptiveForeground,
    safeZoneScale,
  });

  const base = sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: EMERALD_BG,
    },
  });

  const composed = await base
    .composite([
      { input: emblemBuf, gravity: "centre" },
      { input: overlaySvg, top: 0, left: 0 },
    ])
    .png()
    .toBuffer();

  if (round) {
    return sharp(composed)
      .composite([{ input: buildRoundMaskSvg(size), blend: "dest-in" }])
      .png()
      .toBuffer();
  }
  if (roundedSquare) {
    return sharp(composed)
      .composite([{ input: buildRoundedRectMaskSvg(size, 0.18), blend: "dest-in" }])
      .png()
      .toBuffer();
  }
  return composed;
}

/**
 * Packs multiple PNG frames into a standard Windows multi-resolution .ico file.
 * @param {Array<{ size: number, pngBuffer: Buffer }>} frames
 */
function buildIcoBuffer(frames) {
  const count = frames.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);

  // ICONDIR header
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  for (let i = 0; i < count; i++) {
    const { size, pngBuffer } = frames[i];
    const entryOffset = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entryOffset + 0); // width (0 = 256)
    header.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1); // height (0 = 256)
    header.writeUInt8(0, entryOffset + 2); // color count
    header.writeUInt8(0, entryOffset + 3); // reserved
    header.writeUInt16LE(1, entryOffset + 4); // planes
    header.writeUInt16LE(32, entryOffset + 6); // bpp
    header.writeUInt32LE(pngBuffer.length, entryOffset + 8); // bytes in res
    header.writeUInt32LE(offset, entryOffset + 12); // image offset
    offset += pngBuffer.length;
  }

  return Buffer.concat([header, ...frames.map((f) => f.pngBuffer)]);
}

async function main() {
  const srcLogoPath = path.join(PROJECT_ROOT, "public", "icons", "uas-logo.png");
  if (!fs.existsSync(srcLogoPath)) {
    throw new Error(`Missing source logo at ${srcLogoPath}`);
  }
  const srcLogoBuffer = fs.readFileSync(srcLogoPath);

  // 1. Android tradingye flavor resources
  const flavorResDir = path.join(PROJECT_ROOT, "android", "app", "src", "tradingye", "res");
  const valuesDir = path.join(flavorResDir, "values");
  const anyDpiDir = path.join(flavorResDir, "mipmap-anydpi-v26");
  fs.mkdirSync(valuesDir, { recursive: true });
  fs.mkdirSync(anyDpiDir, { recursive: true });

  fs.writeFileSync(
    path.join(valuesDir, "ic_launcher_background.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#064E3B</color>\n</resources>\n`,
    "utf8"
  );

  fs.writeFileSync(
    path.join(valuesDir, "strings.xml"),
    `<?xml version='1.0' encoding='utf-8'?>\n<resources>\n    <string name="app_name">UAS Trading-YE</string>\n    <string name="title_activity_main">UAS Trading-YE</string>\n    <string name="package_name">com.uas.accounting.tradingye</string>\n    <string name="custom_url_scheme">com.uas.accounting.tradingye</string>\n</resources>\n`,
    "utf8"
  );

  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/ic_launcher_background"/>\n    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n</adaptive-icon>\n`;
  fs.writeFileSync(path.join(anyDpiDir, "ic_launcher.xml"), adaptiveXml, "utf8");
  fs.writeFileSync(path.join(anyDpiDir, "ic_launcher_round.xml"), adaptiveXml, "utf8");

  const densities = {
    "mipmap-mdpi": { legacy: 48, fg: 108 },
    "mipmap-hdpi": { legacy: 72, fg: 162 },
    "mipmap-xhdpi": { legacy: 96, fg: 216 },
    "mipmap-xxhdpi": { legacy: 144, fg: 324 },
    "mipmap-xxxhdpi": { legacy: 192, fg: 432 },
  };

  for (const [folder, dim] of Object.entries(densities)) {
    const outDir = path.join(flavorResDir, folder);
    fs.mkdirSync(outDir, { recursive: true });

    const sq = await renderTradingYeIcon(srcLogoBuffer, dim.legacy, { roundedSquare: true });
    const rd = await renderTradingYeIcon(srcLogoBuffer, dim.legacy, { round: true });
    const fg = await renderTradingYeIcon(srcLogoBuffer, dim.fg, { adaptiveForeground: true });

    fs.writeFileSync(path.join(outDir, "ic_launcher.png"), sq);
    fs.writeFileSync(path.join(outDir, "ic_launcher_round.png"), rd);
    fs.writeFileSync(path.join(outDir, "ic_launcher_foreground.png"), fg);
    console.log(`[icons] Generated Android tradingye ${folder} (${dim.legacy}px / fg ${dim.fg}px)`);
  }

  // 2. Tauri desktop icons under src-tauri/icons/
  const tauriIconsDir = path.join(PROJECT_ROOT, "src-tauri", "icons");
  fs.mkdirSync(tauriIconsDir, { recursive: true });

  const icon32 = await renderTradingYeIcon(srcLogoBuffer, 32, { roundedSquare: true });
  const icon128 = await renderTradingYeIcon(srcLogoBuffer, 128, { roundedSquare: true });
  const icon256 = await renderTradingYeIcon(srcLogoBuffer, 256, { roundedSquare: true });
  const icon512 = await renderTradingYeIcon(srcLogoBuffer, 512, { roundedSquare: true });

  fs.writeFileSync(path.join(tauriIconsDir, "32x32.png"), icon32);
  fs.writeFileSync(path.join(tauriIconsDir, "128x128.png"), icon128);
  fs.writeFileSync(path.join(tauriIconsDir, "128x128@2x.png"), icon256);
  fs.writeFileSync(path.join(tauriIconsDir, "icon.png"), icon512);

  const icoFrames = [];
  for (const size of [16, 32, 48, 64, 128, 256]) {
    const pngBuffer = await renderTradingYeIcon(srcLogoBuffer, size, { roundedSquare: true });
    icoFrames.push({ size, pngBuffer });
  }
  const icoBuffer = buildIcoBuffer(icoFrames);
  fs.writeFileSync(path.join(tauriIconsDir, "icon.ico"), icoBuffer);
  fs.writeFileSync(path.join(PROJECT_ROOT, "public", "uas-tradingye.ico"), icoBuffer);
  console.log(`[icons] Generated Tauri icons (32x32, 128x128, 128x128@2x, 512x512, icon.ico = ${icoBuffer.length} bytes)`);
}

main().catch((err) => {
  console.error("[icons] Failed:", err);
  process.exit(1);
});
