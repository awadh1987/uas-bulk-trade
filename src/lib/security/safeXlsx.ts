import * as XLSX from "xlsx";

const DEFAULT_MAX_RAW_BYTES = 10 * 1024 * 1024; // 10 MB
const HARD_MAX_RAW_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_ZIP_ENTRIES = 250;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
const MAX_COMPRESSION_RATIO = 100;
const DEFAULT_MAX_SHEET_ROWS = 20_000;

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const XXE_MARKER_RE = /<!\s*(?:ENTITY|DOCTYPE)\b/i;

export interface SafeXlsxOptions {
  maxBytes?: number;
  maxRows?: number;
  raw?: boolean;
  isCsvText?: boolean;
}

function isZipSignature(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) &&
    (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)
  );
}

/**
 * Validates an XLSX/ZIP buffer by scanning its Central Directory before passing it to SheetJS.
 * Protects against zip bombs, excessive XML entry counts, path traversal entries, and oversized uploads.
 */
export function validateXlsxBuffer(
  buffer: Buffer,
  options?: { maxBytes?: number }
): void {
  const maxBytes = Math.min(
    HARD_MAX_RAW_BYTES,
    Math.max(1024, options?.maxBytes ?? DEFAULT_MAX_RAW_BYTES)
  );
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("SAFE_XLSX_EMPTY: Empty spreadsheet payload");
  }
  if (buffer.length > maxBytes) {
    throw new Error(
      `SAFE_XLSX_TOO_LARGE: Spreadsheet exceeds maximum allowed size (${maxBytes} bytes)`
    );
  }

  if (!isZipSignature(buffer)) {
    // Reject obvious XXE markers inside non-ZIP XML/CSV buffers
    const preview = buffer.subarray(0, Math.min(buffer.length, 64 * 1024)).toString("utf8");
    if (XXE_MARKER_RE.test(preview)) {
      throw new Error("SAFE_XLSX_UNSAFE_XML: Disallowed DOCTYPE/ENTITY declaration detected");
    }
    return;
  }

  // Locate End of Central Directory (EOCD) record signature: 0x06054b50
  const minEocdOffset = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("SAFE_XLSX_INVALID_ZIP: Missing ZIP End of Central Directory record");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error(
      `SAFE_XLSX_ZIP_ENTRIES_EXCEEDED: Archive contains ${totalEntries} entries (max ${MAX_ZIP_ENTRIES})`
    );
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new Error("SAFE_XLSX_INVALID_ZIP: Corrupted ZIP Central Directory bounds");
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  let totalCompressed = 0;
  for (let idx = 0; idx < totalEntries && cursor + 46 <= buffer.length; idx += 1) {
    const sig = buffer.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      throw new Error("SAFE_XLSX_INVALID_ZIP: Unexpected Central Directory entry signature");
    }
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd > buffer.length) {
      throw new Error("SAFE_XLSX_INVALID_ZIP: Truncated ZIP entry name");
    }
    const entryName = buffer.subarray(cursor + 46, nameEnd).toString("utf8");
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

function sanitizeValue(value: unknown, depth: number): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  const clean: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    clean[k] = sanitizeValue(v, depth + 1);
  }
  return clean;
}

/**
 * Deeply copies spreadsheet row objects while stripping prototype-pollution keys.
 */
export function sanitizeSpreadsheetRow<T extends Record<string, unknown>>(row: T): T {
  const safe = sanitizeValue(row, 0);
  if (safe && typeof safe === "object" && !Array.isArray(safe)) {
    return { ...(safe as Record<string, unknown>) } as T;
  }
  return {} as T;
}

export function sanitizeSpreadsheetMatrix(matrix: unknown[][]): unknown[][] {
  if (!Array.isArray(matrix)) return [];
  return matrix.map((row) =>
    Array.isArray(row) ? row.map((cell) => sanitizeValue(cell, 1)) : []
  );
}

/**
 * Hardened wrapper around `XLSX.read` mitigating SheetJS CVE-2023-30533 / CVE-2024-22363.
 * Disables formula/HTML/style/VBA parsing and validates ZIP/XML bounds before parsing.
 */
export function safeReadWorkbook(
  input: Buffer | Uint8Array | string,
  options: SafeXlsxOptions = {}
): XLSX.WorkBook {
  const maxRows = Math.min(50_000, Math.max(100, options.maxRows ?? DEFAULT_MAX_SHEET_ROWS));
  const parseOpts: XLSX.ParsingOptions = {
    type: typeof input === "string" ? "string" : "buffer",
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    bookVBA: false,
    sheetRows: maxRows,
    ...(options.raw !== undefined ? { raw: options.raw } : {}),
  };

  if (typeof input === "string") {
    const maxBytes = Math.min(HARD_MAX_RAW_BYTES, Math.max(1024, options.maxBytes ?? DEFAULT_MAX_RAW_BYTES));
    if (Buffer.byteLength(input, "utf8") > maxBytes) {
      throw new Error(`SAFE_XLSX_TOO_LARGE: CSV/text exceeds ${maxBytes} bytes`);
    }
    if (XXE_MARKER_RE.test(input.slice(0, 64 * 1024))) {
      throw new Error("SAFE_XLSX_UNSAFE_XML: Disallowed DOCTYPE/ENTITY declaration detected");
    }
    return XLSX.read(input, parseOpts);
  }

  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  validateXlsxBuffer(buf, { maxBytes: options.maxBytes });
  return XLSX.read(buf, parseOpts);
}
