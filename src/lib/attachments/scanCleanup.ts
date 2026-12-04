import { contrastBounds, findContentBox, lumaOf, stretchValue } from "./paymentAttachment";

const MAX_SIDE = 2000;

/**
 * Browser-only scan cleanup: downscale, auto-crop to the document, grayscale and stretch contrast.
 * Returns the original file on any failure (cleanup must never block a submission).
 */
export async function cleanupScanImage(file: File): Promise<File> {
  if (typeof document === "undefined" || !file.type.startsWith("image/")) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();

    const img = ctx.getImageData(0, 0, w, h);
    const luma = new Float32Array(w * h);
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) luma[i] = lumaOf(img.data[p], img.data[p + 1], img.data[p + 2]);

    const box = findContentBox(luma, w, h);
    const [lo, hi] = contrastBounds(luma);
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      const v = stretchValue(luma[i], lo, hi);
      img.data[p] = v;
      img.data[p + 1] = v;
      img.data[p + 2] = v;
    }
    ctx.putImageData(img, 0, 0);

    let out = canvas;
    if (box) {
      out = document.createElement("canvas");
      out.width = box.w;
      out.height = box.h;
      out.getContext("2d")?.drawImage(canvas, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    }
    const blob: Blob | null = await new Promise((resolve) => out.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob || blob.size === 0) return file;
    const base = (file.name || "scan").replace(/\.[A-Za-z0-9]{1,5}$/, "");
    return new File([blob], `${base}-scan.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
