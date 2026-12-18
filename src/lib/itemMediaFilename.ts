/**
 * Client- and server-safe filename sanitizer for item picture downloads:
 * Produces `<sku-or-slug>-<item-name>.<ext>` with clean Unicode & ASCII fallbacks.
 */

export function detectImageExtensionFromUrl(imageUrl?: string | null, fallback = "jpg"): string {
  if (!imageUrl) return fallback;
  const cleanPath = imageUrl.split("?")[0].split("#")[0];
  const match = /\.([a-zA-Z0-9]{2,5})$/.exec(cleanPath);
  if (!match) return fallback;
  const ext = match[1].toLowerCase();
  if (ext === "jpeg") return "jpg";
  if (
    ext === "png" ||
    ext === "jpg" ||
    ext === "webp" ||
    ext === "gif" ||
    ext === "mp4" ||
    ext === "webm"
  ) {
    return ext;
  }
  return fallback;
}

function cleanSegment(raw?: string | null, allowUnicode = true): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (allowUnicode) {
    return s
      .replace(/[\\/:*?"<>|\u0000-\u001F]+/g, "-")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64);
  }
  return s
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 64);
}

export function buildCleanItemDownloadFilename(params: {
  sku?: string | null;
  itemName?: string | null;
  imageUrl?: string | null;
  ext?: string | null;
}): { filenameUtf8: string; filenameAscii: string; ext: string } {
  const ext = (params.ext || detectImageExtensionFromUrl(params.imageUrl, "jpg"))
    .replace(/^\./, "")
    .toLowerCase();
  const safeExt =
    ext === "png" ||
    ext === "jpg" ||
    ext === "webp" ||
    ext === "gif" ||
    ext === "mp4" ||
    ext === "webm"
      ? ext
      : "jpg";

  const skuPartUtf8 = cleanSegment(params.sku, true);
  const namePartUtf8 = cleanSegment(params.itemName, true);

  const skuPartAscii = cleanSegment(params.sku, false);
  const namePartAscii = cleanSegment(params.itemName, false);

  const stemUtf8 =
    skuPartUtf8 && namePartUtf8
      ? `${skuPartUtf8}-${namePartUtf8}`
      : skuPartUtf8 || namePartUtf8 || "item-image";

  const stemAscii =
    skuPartAscii && namePartAscii
      ? `${skuPartAscii}-${namePartAscii}`
      : skuPartAscii || namePartAscii || "item-image";

  return {
    filenameUtf8: `${stemUtf8}.${safeExt}`,
    filenameAscii: `${stemAscii}.${safeExt}`,
    ext: safeExt,
  };
}

export function buildItemImageDownloadHref(params: {
  imageUrl: string;
  sku?: string | null;
  itemName?: string | null;
}): { href: string; downloadFilename: string; isInternalPublicAsset: boolean } {
  const { filenameUtf8, ext } = buildCleanItemDownloadFilename({
    sku: params.sku,
    itemName: params.itemName,
    imageUrl: params.imageUrl,
  });

  const trimmed = params.imageUrl.trim();
  if (trimmed.startsWith("/api/public/item-image/")) {
    const base = trimmed.split("?")[0];
    const qs = new URLSearchParams({
      download: "1",
      name: filenameUtf8.replace(new RegExp(`\\.${ext}$`, "i"), ""),
    });
    return {
      href: `${base}?${qs.toString()}`,
      downloadFilename: filenameUtf8,
      isInternalPublicAsset: true,
    };
  }

  return {
    href: trimmed,
    downloadFilename: filenameUtf8,
    isInternalPublicAsset: false,
  };
}
