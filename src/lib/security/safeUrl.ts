const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/;
const RASTER_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;,]+)?;base64,/i;
const POLICY_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * Validates navigation / CTA / legal action URLs.
 * Allows empty/null, `#anchor`, same-origin relative `/path` (excluding `//`),
 * and `http://` or `https://` URLs. Rejects `javascript:`, `vbscript:`, `data:`,
 * control characters, backslashes, and path traversal.
 */
export function isSafeActionUrl(raw?: string | null): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (CONTROL_CHARS_RE.test(trimmed) || trimmed.includes("\\")) return false;
  if (trimmed.startsWith("#")) return true;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return false;
    try {
      const decoded = decodeURIComponent(trimmed);
      if (decoded.includes("..") || decoded.includes("\\") || CONTROL_CHARS_RE.test(decoded)) {
        return false;
      }
    } catch {
      return false;
    }
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function sanitizeSafeActionUrl(
  raw: string | null | undefined,
  fallback = "#"
): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  return isSafeActionUrl(trimmed) ? trimmed : fallback;
}

/**
 * Validates image/media URLs (strictly rejects SVG paths & SVG data URLs).
 * Allows empty/null, same-origin relative `/path` (excluding `//`, `..`, `.svg`),
 * `http(s)://` (excluding `.svg`), and base64 raster data URIs (PNG/JPEG/WebP/ICO).
 */
export function isSafeMediaUrl(raw?: string | null): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (CONTROL_CHARS_RE.test(trimmed) || trimmed.includes("\\")) return false;

  if (/^data:/i.test(trimmed)) {
    if (/svg/i.test(trimmed.slice(0, 64))) return false;
    return RASTER_DATA_URL_RE.test(trimmed);
  }

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) return false;
    let decoded = trimmed;
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      return false;
    }
    if (decoded.includes("..") || decoded.includes("\\") || CONTROL_CHARS_RE.test(decoded)) {
      return false;
    }
    const pathOnly = decoded.split("?")[0].split("#")[0].toLowerCase();
    if (pathOnly.endsWith(".svg")) return false;
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.pathname.toLowerCase().endsWith(".svg")) return false;
    return true;
  } catch {
    return false;
  }
}

export function isValidHexColor(raw?: string | null): boolean {
  if (raw === null || raw === undefined) return true;
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return HEX_COLOR_RE.test(trimmed);
}

export function isValidPolicySlug(raw?: string | null): boolean {
  if (!raw || typeof raw !== "string") return false;
  return POLICY_SLUG_RE.test(raw.trim().toLowerCase());
}

/**
 * Strips raw HTML angle-bracket tags from plain-text CMS / policy strings
 * so stored content stays strictly structured text (rendered without dangerouslySetInnerHTML).
 */
export function sanitizePlainText(raw: unknown, maxLength = 2000): string {
  if (raw === null || raw === undefined) return "";
  return String(raw)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/<[^>]*>/g, "")
    .trim()
    .slice(0, maxLength);
}
