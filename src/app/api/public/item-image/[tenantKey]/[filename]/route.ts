import { NextRequest, NextResponse } from "next/server";
import { readItemImageFile } from "@/lib/itemImageAssets";
import { buildCleanItemDownloadFilename } from "@/lib/itemMediaFilename";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantKey: string; filename: string }> }
) {
  const { tenantKey, filename } = await context.params;
  const file = readItemImageFile(tenantKey, filename);
  if (!file) {
    return new NextResponse(null, { status: 404 });
  }

  const isDownload = req.nextUrl.searchParams.get("download") === "1";
  const requestedName = req.nextUrl.searchParams.get("name") || "";
  const extFromMime =
    file.contentType === "image/png"
      ? "png"
      : file.contentType === "image/webp"
        ? "webp"
        : file.contentType === "image/gif"
          ? "gif"
          : "jpg";

  const headers: Record<string, string> = {
    "Content-Type": file.contentType,
    "Cache-Control": isDownload ? "private, max-age=3600" : "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  };

  if (isDownload) {
    const { filenameUtf8, filenameAscii } = buildCleanItemDownloadFilename({
      itemName: requestedName || filename.replace(/\.[^.]+$/, ""),
      ext: extFromMime,
    });
    const encodedUtf8 = encodeURIComponent(filenameUtf8).replace(/'/g, "%27");
    headers["Content-Disposition"] =
      `attachment; filename="${filenameAscii}"; filename*=UTF-8''${encodedUtf8}`;
  }

  return new NextResponse(new Uint8Array(file.buffer), {
    status: 200,
    headers,
  });
}
