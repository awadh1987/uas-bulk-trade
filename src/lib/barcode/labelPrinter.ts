/**
 * Multi-Transport Thermal & Sheet Barcode Label Designer & Exporter
 * ---------------------------------------------------------------------------
 * Supports:
 *  - Label Presets: 50x30mm, 60x40mm, 100x50mm, ITF-14 (100x50mm), A4 Sheets (24-up & 40-up)
 *  - RBAC-gated price / internal cost visibility (never leaks cost when unauthorized)
 *  - Exporters: Browser Print / PDF (isolated light-mode HTML with zero-network SVG),
 *    ZPL II (Zebra), TSPL (TSC/Xprinter/Gprinter), and ESC/POS (80mm/58mm thermal).
 *  - Transports: Browser Print/PDF, Web Serial direct raw send, LAN relay POST, file download.
 */
import {
  detectBarcodeSymbology,
  renderBarcodeSvg,
  type BarcodeSymbology,
} from "@/lib/barcode/barcodeEngine";

export type LabelPresetId =
  | "50x30mm"
  | "60x40mm"
  | "100x50mm"
  | "ITF14_100x50mm"
  | "A4_24UP"
  | "A4_40UP";

export type LabelExportFormat = "PRINT_HTML" | "ZPL" | "TSPL" | "ESCPOS";

export interface LabelPresetSpec {
  id: LabelPresetId;
  labelAr: string;
  labelEn: string;
  widthMm: number;
  heightMm: number;
  dpi: number;
  isSheet: boolean;
  cols: number;
  rows: number;
  defaultSymbology: BarcodeSymbology;
}

export const LABEL_PRESETS: Record<LabelPresetId, LabelPresetSpec> = {
  "50x30mm": {
    id: "50x30mm",
    labelAr: "ملصق حراري 50×30 مم (تجزئة / رف)",
    labelEn: "Thermal 50×30mm (Retail / Shelf)",
    widthMm: 50,
    heightMm: 30,
    dpi: 203,
    isSheet: false,
    cols: 1,
    rows: 1,
    defaultSymbology: "EAN13",
  },
  "60x40mm": {
    id: "60x40mm",
    labelAr: "ملصق حراري 60×40 مم (قياسي)",
    labelEn: "Thermal 60×40mm (Standard)",
    widthMm: 60,
    heightMm: 40,
    dpi: 203,
    isSheet: false,
    cols: 1,
    rows: 1,
    defaultSymbology: "CODE128",
  },
  "100x50mm": {
    id: "100x50mm",
    labelAr: "ملصق مستودع 100×50 مم (تشغيلة / موقع)",
    labelEn: "Warehouse 100×50mm (Lot / Bin)",
    widthMm: 100,
    heightMm: 50,
    dpi: 203,
    isSheet: false,
    cols: 1,
    rows: 1,
    defaultSymbology: "GS1-128",
  },
  ITF14_100x50mm: {
    id: "ITF14_100x50mm",
    labelAr: "ملصق كرتون ITF-14 (100×50 مم)",
    labelEn: "Carton ITF-14 (100×50mm)",
    widthMm: 100,
    heightMm: 50,
    dpi: 203,
    isSheet: false,
    cols: 1,
    rows: 1,
    defaultSymbology: "ITF14",
  },
  A4_24UP: {
    id: "A4_24UP",
    labelAr: "ورقة A4 (24 ملصق — 3×8)",
    labelEn: "A4 Sheet (24-up — 3×8)",
    widthMm: 70,
    heightMm: 36,
    dpi: 300,
    isSheet: true,
    cols: 3,
    rows: 8,
    defaultSymbology: "CODE128",
  },
  A4_40UP: {
    id: "A4_40UP",
    labelAr: "ورقة A4 مضغوطة (40 ملصق — 4×10)",
    labelEn: "A4 Sheet Dense (40-up — 4×10)",
    widthMm: 52.5,
    heightMm: 29.7,
    dpi: 300,
    isSheet: true,
    cols: 4,
    rows: 10,
    defaultSymbology: "EAN13",
  },
};

export interface LabelItemSpec {
  sku: string;
  nameAr: string;
  nameEn?: string;
  barcode: string;
  symbology?: BarcodeSymbology;
  unitLabel?: string;
  multiplierToBase?: number;
  wholesalePrice?: number | null;
  retailPrice?: number | null;
  internalCost?: number | null;
  currency?: string;
  batchCode?: string | null;
  expiresAt?: string | null;
  locationPath?: string | null;
  copies?: number;
}

export interface LabelVisibilityOptions {
  showCompanyName?: boolean;
  companyName?: string;
  logoUrl?: string | null;
  showSku?: boolean;
  showUnitTier?: boolean;
  showWholesalePrice?: boolean;
  showRetailPrice?: boolean;
  /** Strictly enforced by RBAC caller: ignored unless `canViewCost === true` */
  showInternalCost?: boolean;
  canViewCost?: boolean;
  showBatchAndExpiry?: boolean;
  showLocation?: boolean;
}

function escapeHtml(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function asciiSafe(s: string): string {
  return String(s ?? "")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function expandCopies(items: LabelItemSpec[]): LabelItemSpec[] {
  const out: LabelItemSpec[] = [];
  for (const item of items) {
    const count = Math.min(200, Math.max(1, Math.floor(item.copies ?? 1)));
    for (let i = 0; i < count; i++) out.push(item);
  }
  return out;
}

/**
 * Generates an isolated light-mode HTML document with zero-network SVGs
 * for thermal printers or A4 adhesive sheets (Print / Save as PDF).
 */
export function buildPrintableLabelsHtml(
  items: LabelItemSpec[],
  presetId: LabelPresetId,
  visibility: LabelVisibilityOptions = {}
): string {
  const preset = LABEL_PRESETS[presetId] || LABEL_PRESETS["60x40mm"];
  const expanded = expandCopies(items);
  const allowCost = Boolean(visibility.showInternalCost && visibility.canViewCost);

  const renderCard = (item: LabelItemSpec) => {
    const sym = item.symbology || detectBarcodeSymbology(item.barcode);
    const svg = renderBarcodeSvg(item.barcode, sym, {
      height: sym === "QR" ? 68 : preset.heightMm <= 30 ? 38 : 50,
      width: sym === "QR" ? 68 : undefined,
      moduleWidth: sym === "QR" ? 3 : 1.7,
      showText: sym !== "QR",
      bearerBars: sym === "ITF14",
    });
    const cur = item.currency || "YER";
    const priceBits: string[] = [];
    if (visibility.showWholesalePrice && item.wholesalePrice !== null && item.wholesalePrice !== undefined) {
      priceBits.push(`جملة: <bdi dir="ltr">${escapeHtml(Number(item.wholesalePrice).toLocaleString("en-US"))} ${escapeHtml(cur)}</bdi>`);
    }
    if (visibility.showRetailPrice && item.retailPrice !== null && item.retailPrice !== undefined) {
      priceBits.push(`تجزئة: <bdi dir="ltr">${escapeHtml(Number(item.retailPrice).toLocaleString("en-US"))} ${escapeHtml(cur)}</bdi>`);
    }
    if (allowCost && item.internalCost !== null && item.internalCost !== undefined) {
      priceBits.push(`<bdi dir="ltr">C:${escapeHtml(Number(item.internalCost).toLocaleString("en-US"))}</bdi>`);
    }
    const metaBits: string[] = [];
    if (visibility.showSku !== false) metaBits.push(`<bdi dir="ltr">SKU: ${escapeHtml(item.sku)}</bdi>`);
    if (visibility.showUnitTier !== false && item.unitLabel) {
      metaBits.push(
        item.multiplierToBase && item.multiplierToBase > 1
          ? `${escapeHtml(item.unitLabel)} <bdi dir="ltr">(×${escapeHtml(String(item.multiplierToBase))})</bdi>`
          : escapeHtml(item.unitLabel)
      );
    }
    const lotBits: string[] = [];
    if (visibility.showBatchAndExpiry) {
      if (item.batchCode) lotBits.push(`<bdi dir="ltr">LOT: ${escapeHtml(item.batchCode)}</bdi>`);
      if (item.expiresAt) lotBits.push(`<bdi dir="ltr">EXP: ${escapeHtml(item.expiresAt)}</bdi>`);
    }
    if (visibility.showLocation && item.locationPath) {
      lotBits.push(`<bdi dir="ltr">${escapeHtml(item.locationPath)}</bdi>`);
    }

    const headerHtml =
      visibility.showCompanyName && (visibility.companyName || visibility.logoUrl)
        ? `<div class="co-row">${
            visibility.logoUrl
              ? `<img src="${escapeHtml(visibility.logoUrl)}" alt="" class="co-logo" />`
              : ""
          }${visibility.companyName ? `<span class="co">${escapeHtml(visibility.companyName)}</span>` : ""}</div>`
        : "";

    return `<div class="lbl">
      ${headerHtml}
      <div class="title">${escapeHtml(item.nameAr)}</div>
      ${metaBits.length > 0 ? `<div class="meta">${metaBits.join(" • ")}</div>` : ""}
      <div class="bc">${svg}</div>
      ${sym === "QR" ? `<div class="qr-code"><bdi dir="ltr">${escapeHtml(item.barcode)}</bdi></div>` : ""}
      ${priceBits.length > 0 ? `<div class="price">${priceBits.join(" | ")}</div>` : ""}
      ${lotBits.length > 0 ? `<div class="lot">${lotBits.join(" • ")}</div>` : ""}
    </div>`;
  };

  const pageCss = preset.isSheet
    ? `@page { size: A4 portrait; margin: 6mm; }
       .sheet { display: grid; grid-template-columns: repeat(${preset.cols}, 1fr); gap: 2mm; }
       .lbl { width: 100%; height: ${preset.heightMm}mm; border: 0.2mm dashed #cbd5e1; }`
    : `@page { size: ${preset.widthMm}mm ${preset.heightMm}mm; margin: 0; }
       .sheet { display: block; }
       .lbl { width: ${preset.widthMm}mm; height: ${preset.heightMm}mm; page-break-after: always; }`;

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8"/>
<title>UAS Barcode Labels (${preset.id})</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #fff; color: #0f172a; font-family: Tahoma, "Segoe UI", Arial, sans-serif; }
  ${pageCss}
  .lbl {
    padding: 1.5mm 2mm;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    overflow: hidden;
    text-align: center;
    background: #fff;
  }
  .co-row { display: inline-flex; align-items: center; justify-content: center; gap: 3px; max-width: 100%; }
  .co-logo { height: 10pt; width: auto; max-width: 18pt; object-fit: contain; background: transparent; }
  .co { font-size: 6.5pt; font-weight: 700; color: #475569; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
  .title { font-size: ${preset.heightMm <= 30 ? "7.5pt" : "8.5pt"}; font-weight: 800; line-height: 1.15; max-height: 2.3em; overflow: hidden; width: 100%; }
  .meta { font-size: 6.2pt; color: #334155; font-family: monospace; direction: ltr; }
  .bc { width: 100%; display: flex; justify-content: center; align-items: center; flex: 1; min-height: 0; }
  .bc svg { max-width: 100%; max-height: 100%; height: auto; }
  .qr-code { font-size: 6pt; font-family: monospace; direction: ltr; }
  .price { font-size: 7.5pt; font-weight: 800; color: #0f172a; }
  .lot { font-size: 5.8pt; color: #475569; font-family: monospace; direction: ltr; }
  @media print {
    .lbl { border-color: transparent !important; }
  }
</style>
</head>
<body>
  <div class="sheet">${expanded.map(renderCard).join("\n")}</div>
</body>
</html>`;
}

/**
 * Generates Zebra ZPL II commands (`^XA ... ^XZ`, UTF-8 `^CI28`) for thermal label printers.
 */
export function buildZplLabels(
  items: LabelItemSpec[],
  presetId: LabelPresetId,
  visibility: LabelVisibilityOptions = {}
): string {
  const preset = LABEL_PRESETS[presetId] || LABEL_PRESETS["60x40mm"];
  const dotsPerMm = Math.round(preset.dpi / 25.4);
  const pw = Math.round(preset.widthMm * dotsPerMm);
  const ll = Math.round(preset.heightMm * dotsPerMm);
  const allowCost = Boolean(visibility.showInternalCost && visibility.canViewCost);

  const blocks = items.map((item) => {
    const sym = item.symbology || detectBarcodeSymbology(item.barcode);
    const copies = Math.min(200, Math.max(1, Math.floor(item.copies ?? 1)));
    const title = (item.nameEn || item.nameAr || item.sku).slice(0, 38);
    const barH = Math.max(48, Math.round(ll * 0.36));
    const lines: string[] = [
      "^XA",
      "^CI28",
      `^PW${pw}`,
      `^LL${ll}`,
      "^LH0,0",
      `^FO16,12^A0N,22,22^FD${title}^FS`,
      `^FO16,38^A0N,18,18^FDSKU:${asciiSafe(item.sku)}${item.unitLabel ? ` ${asciiSafe(item.unitLabel)}` : ""}^FS`,
    ];

    const bcVal = item.barcode.replace(/[\^~]/g, "");
    if (sym === "EAN13") {
      lines.push(`^FO24,64^BY2,3,${barH}^BEN,${barH},Y,N^FD${bcVal}^FS`);
    } else if (sym === "EAN8") {
      lines.push(`^FO32,64^BY2,3,${barH}^B8N,${barH},Y,N^FD${bcVal}^FS`);
    } else if (sym === "UPCA") {
      lines.push(`^FO24,64^BY2,3,${barH}^BUN,${barH},Y,N,Y^FD${bcVal}^FS`);
    } else if (sym === "ITF14") {
      lines.push(`^FO20,64^BY2,3,${barH}^B2N,${barH},Y,N,N^FD${bcVal}^FS`);
    } else if (sym === "QR") {
      lines.push(`^FO24,60^BQN,2,4^FDMA,${bcVal}^FS`);
    } else {
      lines.push(`^FO18,64^BY2,3,${barH}^BCN,${barH},Y,N,N^FD${bcVal}^FS`);
    }

    const footerParts: string[] = [];
    if (visibility.showRetailPrice && item.retailPrice != null) {
      footerParts.push(`P:${item.retailPrice} ${item.currency || "YER"}`);
    } else if (visibility.showWholesalePrice && item.wholesalePrice != null) {
      footerParts.push(`W:${item.wholesalePrice} ${item.currency || "YER"}`);
    }
    if (allowCost && item.internalCost != null) {
      footerParts.push(`C:${item.internalCost}`);
    }
    if (visibility.showBatchAndExpiry && item.batchCode) {
      footerParts.push(`LOT:${asciiSafe(item.batchCode)}`);
    }
    if (visibility.showBatchAndExpiry && item.expiresAt) {
      footerParts.push(`EXP:${asciiSafe(item.expiresAt)}`);
    }
    if (footerParts.length > 0) {
      lines.push(`^FO16,${Math.max(ll - 34, 70 + barH)}^A0N,18,18^FD${footerParts.join(" | ")}^FS`);
    }
    lines.push(`^PQ${copies}`);
    lines.push("^XZ");
    return lines.join("\n");
  });

  return blocks.join("\n");
}

/**
 * Generates TSC / Xprinter TSPL2 label commands (`SIZE`, `GAP`, `BARCODE`, `QRCODE`, `PRINT`).
 */
export function buildTsplLabels(
  items: LabelItemSpec[],
  presetId: LabelPresetId,
  visibility: LabelVisibilityOptions = {}
): string {
  const preset = LABEL_PRESETS[presetId] || LABEL_PRESETS["60x40mm"];
  const allowCost = Boolean(visibility.showInternalCost && visibility.canViewCost);

  const blocks = items.map((item) => {
    const sym = item.symbology || detectBarcodeSymbology(item.barcode);
    const copies = Math.min(200, Math.max(1, Math.floor(item.copies ?? 1)));
    const title = asciiSafe(item.nameEn || item.sku).slice(0, 34);
    const tsplType =
      sym === "EAN13"
        ? "EAN13"
        : sym === "EAN8"
          ? "EAN8"
          : sym === "UPCA"
            ? "UPCA"
            : sym === "ITF14"
              ? "25"
              : "128";
    const bcVal = item.barcode.replace(/"/g, "");
    const lines: string[] = [
      `SIZE ${preset.widthMm} mm, ${preset.heightMm} mm`,
      "GAP 2 mm, 0 mm",
      "DIRECTION 1",
      "CLS",
      `TEXT 16,12,"2",0,1,1,"${title}"`,
      `TEXT 16,40,"1",0,1,1,"SKU:${asciiSafe(item.sku)}"`,
    ];
    if (sym === "QR") {
      lines.push(`QRCODE 24,68,M,4,A,0,"${bcVal}"`);
    } else {
      lines.push(`BARCODE 20,68,"${tsplType}",72,1,0,2,2,"${bcVal}"`);
    }

    const footer: string[] = [];
    if (visibility.showRetailPrice && item.retailPrice != null) footer.push(`P:${item.retailPrice}`);
    if (visibility.showWholesalePrice && item.wholesalePrice != null) footer.push(`W:${item.wholesalePrice}`);
    if (allowCost && item.internalCost != null) footer.push(`C:${item.internalCost}`);
    if (visibility.showBatchAndExpiry && item.expiresAt) footer.push(`EXP:${item.expiresAt}`);
    if (footer.length > 0) {
      lines.push(`TEXT 16,170,"1",0,1,1,"${footer.join(" | ")}"`);
    }
    lines.push(`PRINT ${copies},1`);
    return lines.join("\r\n");
  });

  return blocks.join("\r\n");
}

/**
 * Generates raw ESC/POS bytes for 58mm/80mm thermal printers (`GS k` 1D / `GS ( k` QR).
 */
export function buildEscPosLabels(
  items: LabelItemSpec[],
  visibility: LabelVisibilityOptions = {}
): Uint8Array {
  const encoder = new TextEncoder();
  const allowCost = Boolean(visibility.showInternalCost && visibility.canViewCost);
  const chunks: number[] = [];
  const pushBytes = (...b: number[]) => chunks.push(...b);
  const pushText = (txt: string) => {
    const encoded = encoder.encode(`${asciiSafe(txt)}\n`);
    for (const byte of encoded) chunks.push(byte);
  };

  for (const item of expandCopies(items)) {
    const sym = item.symbology || detectBarcodeSymbology(item.barcode);
    pushBytes(0x1b, 0x40); // ESC @ Init
    pushBytes(0x1b, 0x61, 0x01); // Center align
    pushText(item.nameEn || item.sku);
    pushText(`SKU: ${item.sku}${item.unitLabel ? ` (${item.unitLabel})` : ""}`);

    // Set HRI below & barcode height
    pushBytes(0x1d, 0x48, 0x02); // GS H 2 (HRI below)
    pushBytes(0x1d, 0x68, 0x48); // GS h 72
    pushBytes(0x1d, 0x77, 0x02); // GS w 2

    const dataBytes = Array.from(encoder.encode(item.barcode));
    if (sym === "QR") {
      const storeLen = dataBytes.length + 3;
      const pL = storeLen & 0xff;
      const pH = (storeLen >> 8) & 0xff;
      pushBytes(0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00); // Model 2
      pushBytes(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, 0x05); // Size 5
      pushBytes(0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30, ...dataBytes); // Store
      pushBytes(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30); // Print
    } else if (sym === "EAN13" && /^\d{12,13}$/.test(item.barcode)) {
      pushBytes(0x1d, 0x6b, 67, dataBytes.length, ...dataBytes);
    } else if (sym === "EAN8" && /^\d{7,8}$/.test(item.barcode)) {
      pushBytes(0x1d, 0x6b, 68, dataBytes.length, ...dataBytes);
    } else if (sym === "UPCA" && /^\d{11,12}$/.test(item.barcode)) {
      pushBytes(0x1d, 0x6b, 65, dataBytes.length, ...dataBytes);
    } else {
      // Code128 subset B ({B prefix)
      const c128 = [0x7b, 0x42, ...dataBytes];
      pushBytes(0x1d, 0x6b, 73, c128.length, ...c128);
    }

    pushText("");
    const meta: string[] = [];
    if (visibility.showRetailPrice && item.retailPrice != null) meta.push(`P:${item.retailPrice}`);
    if (visibility.showWholesalePrice && item.wholesalePrice != null) meta.push(`W:${item.wholesalePrice}`);
    if (allowCost && item.internalCost != null) meta.push(`C:${item.internalCost}`);
    if (visibility.showBatchAndExpiry && item.expiresAt) meta.push(`EXP:${item.expiresAt}`);
    if (meta.length > 0) pushText(meta.join(" | "));
    pushBytes(0x0a, 0x0a, 0x1d, 0x56, 0x41, 0x03); // Feed & partial cut
  }

  return new Uint8Array(chunks);
}

/**
 * Browser-side helpers for multi-transport thermal/sheet print dispatch.
 */
export function printLabelsInBrowserIframe(html: string): void {
  if (typeof document === "undefined") return;
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      setTimeout(() => iframe.remove(), 1500);
    }
  }, 150);
}

export function downloadLabelPayload(
  content: string | Uint8Array,
  fileName: string,
  mimeType: string
): void {
  if (typeof document === "undefined") return;
  const blobPart: BlobPart =
    content instanceof Uint8Array
      ? content.slice().buffer
      : content;
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  writable: WritableStream<Uint8Array> | null;
}

export async function sendRawLabelToWebSerial(
  payload: string | Uint8Array,
  baudRate = 9600
): Promise<{ ok: boolean; error?: string }> {
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { serial?: { requestPort: () => Promise<SerialPortLike> } }) : null;
  if (!nav?.serial) {
    return { ok: false, error: "Web Serial غير مدعوم في هذا المتصفح — استخدم Chrome أو Edge على سطح المكتب." };
  }
  let port: SerialPortLike | null = null;
  try {
    port = await nav.serial.requestPort();
    await port.open({ baudRate });
    const writer = port.writable?.getWriter();
    if (!writer) return { ok: false, error: "منفذ الطابعة التسلسلي غير قابل للكتابة." };
    const bytes = typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
    await writer.write(bytes);
    writer.releaseLock();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "فشل الإرسال عبر Web Serial" };
  } finally {
    if (port) {
      try {
        await port.close();
      } catch {
        // ignore close error
      }
    }
  }
}

export async function sendRawLabelToLanRelay(
  relayUrl: string,
  payload: string | Uint8Array,
  format: LabelExportFormat
): Promise<{ ok: boolean; error?: string }> {
  const cleanUrl = relayUrl.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { ok: false, error: "رابط مرحّل الطباعة الشبكي (LAN Relay URL) غير صالح." };
  }
  try {
    const body =
      typeof payload === "string"
        ? JSON.stringify({ format, payload })
        : JSON.stringify({
            format,
            payloadBase64: btoa(String.fromCharCode(...Array.from(payload))),
          });
    const res = await fetch(cleanUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    if (!res.ok) {
      return { ok: false, error: `رفض مرحّل الطباعة الطلب (HTTP ${res.status})` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "تعذر الاتصال بمرحّل الطباعة الشبكي" };
  }
}
