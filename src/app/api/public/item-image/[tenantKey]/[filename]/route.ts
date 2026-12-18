import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { resolveItemMediaFileLocation } from "@/lib/itemImageAssets";
import { buildCleanItemDownloadFilename } from "@/lib/itemMediaFilename";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantKey: string; filename: string }> }
) {
  const { tenantKey, filename } = await context.params;
  const loc = resolveItemMediaFileLocation(tenantKey, filename);
  if (!loc) {
    return new NextResponse(null, { status: 404 });
  }

  const isDownload = req.nextUrl.searchParams.get("download") === "1";
  const requestedName = req.nextUrl.searchParams.get("name") || "";
  const extFromMime =
    loc.contentType === "image/png"
      ? "png"
      : loc.contentType === "image/webp"
        ? "webp"
        : loc.contentType === "image/gif"
          ? "gif"
          : loc.contentType === "video/mp4"
            ? "mp4"
            : loc.contentType === "video/webm"
              ? "webm"
              : "jpg";

  const baseHeaders: Record<string, string> = {
    "Content-Type": loc.contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": isDownload ? "private, max-age=3600" : "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  };

  if (isDownload) {
    const { filenameUtf8, filenameAscii } = buildCleanItemDownloadFilename({
      itemName: requestedName || filename.replace(/\.[^.]+$/, ""),
      ext: extFromMime,
    });
    const encodedUtf8 = encodeURIComponent(filenameUtf8).replace(/'/g, "%27");
    baseHeaders["Content-Disposition"] =
      `attachment; filename="${filenameAscii}"; filename*=UTF-8''${encodedUtf8}`;
  }

  const rangeHeader = req.headers.get("range");
  if (rangeHeader && !isDownload) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const total = loc.sizeBytes;
      let start = match[1] ? Number.parseInt(match[1], 10) : 0;
      let end = match[2] ? Number.parseInt(match[2], 10) : total - 1;
      if (!match[1] && match[2]) {
        const suffixLen = Number.parseInt(match[2], 10);
        start = Math.max(0, total - suffixLen);
        end = total - 1;
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        return new NextResponse(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${total}` },
        });
      }
      end = Math.min(end, total - 1);
      const chunkSize = end - start + 1;
      const fd = fs.openSync(loc.filePath, "r");
      try {
        const chunk = Buffer.alloc(chunkSize);
        fs.readSync(fd, chunk, 0, chunkSize, start);
        return new NextResponse(new Uint8Array(chunk), {
          status: 206,
          headers: {
            ...baseHeaders,
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": String(chunkSize),
          },
        });
      } finally {
        fs.closeSync(fd);
      }
    }
  }

  const buffer = fs.readFileSync(loc.filePath);
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(buffer.byteLength),
    },
  });
}
