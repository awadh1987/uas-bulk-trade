import * as XLSX from "xlsx";

const DEFAULT_MAX_RAW_BYTES = 10 * 1024 * 1024; // 10 MB
const HARD_MAX_RAW_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_ZIP_ENTRIES = 250;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_COMPRESSION_RATIO = 100;
const DEFAULT_MAX_SHEET_ROWS = 20_000;
const MAX_SHEETS_ALLOWED = 20;

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const XXE_MARKER_RE = /<!\s*(?:ENTITY|DOCTYPE)\b/i;

function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

/**
 * Pure browser-safe (zero Node `Buffer`) ZIP/XML bounds validator before passing uploads to SheetJS.
 */
export function validateXlsxBytesInBrowser(
  bytes: Uint8Array,
  options?: { maxBytes?: number }
): void {
  const maxBytes = Math.min(
    HARD_MAX_RAW_BYTES,
    Math.max(1024, options?.maxBytes ?? DEFAULT_MAX_RAW_BYTES)
  );
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new Error("SAFE_XLSX_EMPTY: Empty spreadsheet payload");
  }
  if (bytes.length > maxBytes) {
    throw new Error(
      `SAFE_XLSX_TOO_LARGE: Spreadsheet exceeds maximum allowed size (${maxBytes} bytes)`
    );
  }

  if (!isZipBytes(bytes)) {
    const preview = new TextDecoder("utf-8").decode(bytes.subarray(0, Math.min(bytes.length, 64 * 1024)));
    if (XXE_MARKER_RE.test(preview)) {
      throw new Error("SAFE_XLSX_UNSAFE_XML: Disallowed DOCTYPE/ENTITY declaration detected");
    }
    return;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.length - 65_557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minEocdOffset; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("SAFE_XLSX_INVALID_ZIP: Missing ZIP End of Central Directory record");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(
      `SAFE_XLSX_ZIP_ENTRIES_EXCEEDED: Archive contains ${totalEntries} entries (max ${MAX_ZIP_ENTRIES})`
    );
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new Error("SAFE_XLSX_INVALID_ZIP: Corrupted ZIP Central Directory bounds");
  }

  const decoder = new TextDecoder("utf-8");
  let cursor = cdOffset;
  let totalUncompressed = 0;
  let totalCompressed = 0;
  for (let idx = 0; idx < totalEntries && cursor + 46 <= bytes.length; idx += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error("SAFE_XLSX_INVALID_ZIP: Unexpected Central Directory entry signature");
    }
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > bytes.length) {
      throw new Error("SAFE_XLSX_INVALID_ZIP: Truncated ZIP entry name");
    }
    const entryName = decoder.decode(bytes.subarray(cursor + 46, nameEnd));
    if (entryName.includes("..") || entryName.startsWith("/") || entryName.startsWith("\\")) {
      throw new Error(`SAFE_XLSX_PATH_TRAVERSAL: Unsafe archive entry name (${entryName.slice(0, 60)})`);
    }

    totalCompressed += compressedSize;
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error(
        `SAFE_XLSX_ZIP_BOMB: Uncompressed size exceeds ${MAX_TOTAL_UNCOMPRESSED_BYTES} bytes`
      );
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO) {
      throw new Error("SAFE_XLSX_ZIP_BOMB: Excessive ZIP entry compression ratio detected");
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  if (totalCompressed > 0 && totalUncompressed / totalCompressed > MAX_COMPRESSION_RATIO) {
    throw new Error("SAFE_XLSX_ZIP_BOMB: Excessive aggregate ZIP compression ratio detected");
  }
}

function sanitizeClientValue(value: unknown, depth: number): unknown {
  if (depth > 8 || value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeClientValue(item, depth + 1));
  }
  const clean: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    clean[k] = sanitizeClientValue(v, depth + 1);
  }
  return clean;
}

export function sanitizeClientSpreadsheetMatrix(matrix: unknown[][]): unknown[][] {
  if (!Array.isArray(matrix)) return [];
  return matrix.map((row) =>
    Array.isArray(row) ? row.map((cell) => sanitizeClientValue(cell, 1)) : []
  );
}

/**
 * Browser-safe hardened wrapper around `XLSX.read` (no Node `Buffer` dependency).
 */
export function safeReadWorkbookInBrowser(
  input: Uint8Array | string,
  options?: { maxBytes?: number; maxRows?: number; raw?: boolean }
): XLSX.WorkBook {
  const maxRows = Math.min(50_000, Math.max(100, options?.maxRows ?? DEFAULT_MAX_SHEET_ROWS));
  const parseOpts: XLSX.ParsingOptions = {
    type: typeof input === "string" ? "string" : "array",
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    bookVBA: false,
    sheetRows: maxRows,
    ...(options?.raw !== undefined ? { raw: options.raw } : {}),
  };

  let wb: XLSX.WorkBook;
  if (typeof input === "string") {
    const byteLen = new TextEncoder().encode(input).byteLength;
    const maxBytes = Math.min(HARD_MAX_RAW_BYTES, Math.max(1024, options?.maxBytes ?? DEFAULT_MAX_RAW_BYTES));
    if (byteLen > maxBytes) {
      throw new Error(`SAFE_XLSX_TOO_LARGE: CSV/text exceeds ${maxBytes} bytes`);
    }
    if (XXE_MARKER_RE.test(input.slice(0, 64 * 1024))) {
      throw new Error("SAFE_XLSX_UNSAFE_XML: Disallowed DOCTYPE/ENTITY declaration detected");
    }
    wb = XLSX.read(input, parseOpts);
  } else {
    validateXlsxBytesInBrowser(input, { maxBytes: options?.maxBytes });
    wb = XLSX.read(input, parseOpts);
  }

  if (wb.SheetNames.length > MAX_SHEETS_ALLOWED) {
    throw new Error(
      `SAFE_XLSX_TOO_MANY_SHEETS: Workbook contains ${wb.SheetNames.length} sheets (max ${MAX_SHEETS_ALLOWED})`
    );
  }
  return wb;
}
