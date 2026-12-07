import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Prisma } from "@prisma/client";
import { resolveDataRootDirectory, sanitizeTenantAssetKey } from "@/lib/brandingAssets";
import { emitNotification, markChatChannelNotificationsRead } from "@/lib/notifications/notificationService";
import { prisma } from "@/lib/prisma";
import { normalizeTenantId } from "@/lib/tenant/tenantContext";

export const MAX_TEAM_CHAT_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB

export type TeamChatChannelType = "PUBLIC" | "PRIVATE" | "DIRECT" | "DOCUMENT";
export type TeamChatLinkedEntityType = "ORDER" | "INVOICE" | "BILL" | "DISPATCH" | "RETURN";
export type TeamChatAttachmentKind = "PDF" | "CSV" | "SPREADSHEET" | "IMAGE" | "CAMERA";

export interface TeamChatCsvSummary {
  rowCount: number;
  columnCount: number;
  headers: string[];
  sampleRows: string[][];
}

export interface SerializedTeamChatAttachment {
  id: string;
  tenantSlug: string;
  channelId: string | null;
  messageId: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  attachmentKind: TeamChatAttachmentKind | string;
  sha256: string;
  summary: TeamChatCsvSummary | null;
  uploadedById: string;
  url: string;
  downloadUrl: string;
  createdAt: string;
}

export interface SerializedTeamChatMessage {
  id: string;
  tenantSlug: string;
  channelId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  body: string;
  mentionUserIds: string[];
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  linkedEntityRef: string | null;
  replyToMessageId: string | null;
  editedAt: string | null;
  createdAt: string;
  attachments: SerializedTeamChatAttachment[];
}

export interface SerializedTeamChatChannel {
  id: string;
  tenantSlug: string;
  code: string;
  nameAr: string;
  nameEn: string;
  channelType: TeamChatChannelType | string;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  linkedEntityRef: string | null;
  createdById: string | null;
  isArchived: boolean;
  memberCount: number;
  unreadCount: number;
  muted: boolean;
  lastReadAt: string | null;
  lastMessage: {
    id: string;
    senderId: string;
    senderName: string;
    body: string;
    createdAt: string;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamChatDocumentReference {
  entityType: TeamChatLinkedEntityType;
  entityId: string;
  entityRef: string;
  labelAr: string;
  labelEn: string;
  targetTab: string;
}

export interface TeamChatActor {
  userId: string;
  userDisplay: string;
  userRole: string;
}

export const DEFAULT_COMMERCIAL_CHANNELS: ReadonlyArray<{
  code: string;
  nameAr: string;
  nameEn: string;
}> = [
  { code: "general", nameAr: "العامة والإعلانات", nameEn: "General & Announcements" },
  { code: "sales-ar", nameAr: "المبيعات والذمم المدينة", nameEn: "Sales & Accounts Receivable" },
  { code: "procurement-ap", nameAr: "المشتريات والموردون", nameEn: "Procurement & Payables" },
  { code: "warehouse-dispatch", nameAr: "المستودعات والتوصيل", nameEn: "Warehouse & Dispatch" },
  { code: "finance-approvals", nameAr: "المالية والاعتمادات", nameEn: "Finance & Approvals" },
];

const ALLOWED_LINKED_ENTITY_TYPES = new Set<TeamChatLinkedEntityType>([
  "ORDER",
  "INVOICE",
  "BILL",
  "DISPATCH",
  "RETURN",
]);

const EXT_SPEC: Record<string, { contentType: string; kind: TeamChatAttachmentKind }> = {
  pdf: { contentType: "application/pdf", kind: "PDF" },
  csv: { contentType: "text/csv; charset=utf-8", kind: "CSV" },
  xlsx: {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "SPREADSHEET",
  },
  jpg: { contentType: "image/jpeg", kind: "IMAGE" },
  jpeg: { contentType: "image/jpeg", kind: "IMAGE" },
  png: { contentType: "image/png", kind: "IMAGE" },
  webp: { contentType: "image/webp", kind: "IMAGE" },
};

const MIME_TO_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "text/csv": "csv",
  "application/csv": "csv",
  "application/vnd.ms-excel": "csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export function resolveTeamChatTenantAttachmentsDir(tenantSlug: string): string {
  const safeTenant = sanitizeTenantAssetKey(tenantSlug || "default").replace(/_/g, "-");
  return path.join(/*turbopackIgnore: true*/ resolveDataRootDirectory(), "tenants", safeTenant, "chat-attachments");
}

function cleanDisplayFilename(rawName: string, fallbackExt: string): string {
  const base = path
    .basename(String(rawName || "").trim())
    .replace(/[\r\n\0/\\<>:"|?*]+/g, "_")
    .slice(0, 120);
  if (base) return base;
  return `chat-attachment.${fallbackExt}`;
}

function parseJsonStringArray(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function parseCsvPreviewSummary(buffer: Buffer): TeamChatCsvSummary | null {
  try {
    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length === 0) return null;

    const splitCsvLine = (line: string): string[] => {
      const cols: string[] = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        const next = i + 1 < line.length ? line[i + 1] : "";
        if (ch === '"') {
          if (inQuotes && next === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === "," && !inQuotes) {
          cols.push(cur.trim().slice(0, 64));
          cur = "";
        } else {
          cur += ch;
        }
      }
      cols.push(cur.trim().slice(0, 64));
      return cols.slice(0, 12);
    };

    const headers = splitCsvLine(lines[0]);
    const dataLines = lines.slice(1);
    const sampleRows = dataLines.slice(0, 5).map(splitCsvLine);
    return {
      rowCount: dataLines.length,
      columnCount: headers.length,
      headers,
      sampleRows,
    };
  } catch {
    return null;
  }
}

function validateAttachmentBytes(buffer: Buffer, ext: string): boolean {
  if (buffer.length === 0 || buffer.length > MAX_TEAM_CHAT_ATTACHMENT_BYTES) return false;

  if (ext === "png") {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (ext === "jpg" || ext === "jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (ext === "webp") {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
      buffer.subarray(8, 12).toString("ascii") === "WEBP"
    );
  }
  if (ext === "pdf") {
    return buffer.subarray(0, Math.min(32, buffer.length)).toString("ascii").includes("%PDF-");
  }
  if (ext === "xlsx") {
    return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  }
  if (ext === "csv") {
    if (buffer.includes(0x00)) return false;
    if (buffer[0] === 0x4d && buffer[1] === 0x5a) return false; // PE executable
    const head = buffer.subarray(0, Math.min(1024, buffer.length)).toString("utf8").trim().toLowerCase();
    if (!head) return false;
    if (head.startsWith("<!doctype html") || head.startsWith("<html") || head.includes("<script")) {
      return false;
    }
    return true;
  }
  return false;
}

export function validateTeamChatAttachmentUpload(params: {
  buffer: Buffer;
  filename: string;
  mimeType?: string | null;
  source?: string | null;
}):
  | {
      ok: true;
      ext: string;
      contentType: string;
      kind: TeamChatAttachmentKind;
      displayName: string;
      summary: TeamChatCsvSummary | null;
    }
  | { ok: false; status: number; code: string; error: string } {
  if (!params.buffer || params.buffer.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "EMPTY_ATTACHMENT",
      error: "ملف المرفق فارغ / Attachment file is empty.",
    };
  }
  if (params.buffer.length > MAX_TEAM_CHAT_ATTACHMENT_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "ATTACHMENT_TOO_LARGE",
      error: "حجم المرفق يتجاوز الحد الأقصى المسموح (15 ميجابايت) / Attachment exceeds 15 MB limit.",
    };
  }

  const extFromName = path.extname(params.filename || "").replace(/^\./, "").toLowerCase();
  const cleanMime = String(params.mimeType || "").trim().toLowerCase().split(";")[0];
  const extFromMime = cleanMime ? MIME_TO_EXT[cleanMime] || "" : "";
  const candidateExt = extFromName || extFromMime;
  const spec = candidateExt ? EXT_SPEC[candidateExt] : undefined;

  if (!spec) {
    return {
      ok: false,
      status: 400,
      code: "UNSUPPORTED_ATTACHMENT_TYPE",
      error:
        "نوع الملف غير مدعوم (المسموح: PDF, CSV, XLSX, JPG, PNG, WEBP بحد 15 ميجابايت) / Unsupported attachment file type.",
    };
  }

  if (cleanMime && cleanMime !== "application/octet-stream") {
    const mapped = MIME_TO_EXT[cleanMime];
    const normCand = candidateExt === "jpeg" ? "jpg" : candidateExt;
    const normMapped = mapped === "jpeg" ? "jpg" : mapped;
    if (!normMapped || normMapped !== normCand) {
      return {
        ok: false,
        status: 400,
        code: "MIME_EXTENSION_MISMATCH",
        error: "صيغة MIME للملف لا تطابق امتداده / File MIME type does not match extension.",
      };
    }
  }

  if (!validateAttachmentBytes(params.buffer, candidateExt)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ATTACHMENT_CONTENT",
      error: "محتوى الملف غير صالح أو لا يطابق الصيغة المعلنة / Invalid or disguised attachment content.",
    };
  }

  const normalizedExt = candidateExt === "jpeg" ? "jpg" : candidateExt;
  const isCameraSource = String(params.source || "").trim().toLowerCase() === "camera";
  const resolvedKind: TeamChatAttachmentKind =
    spec.kind === "IMAGE" && isCameraSource ? "CAMERA" : spec.kind;
  const summary = normalizedExt === "csv" ? parseCsvPreviewSummary(params.buffer) : null;

  return {
    ok: true,
    ext: normalizedExt,
    contentType: spec.contentType,
    kind: resolvedKind,
    displayName: cleanDisplayFilename(params.filename, normalizedExt),
    summary,
  };
}

export function serializeTeamChatAttachment(row: {
  id: string;
  tenantSlug: string;
  channelId: string | null;
  messageId: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  attachmentKind: string;
  sha256: string;
  summaryJson: string | null;
  uploadedById: string;
  createdAt: Date;
}): SerializedTeamChatAttachment {
  let summary: TeamChatCsvSummary | null = null;
  if (row.summaryJson) {
    try {
      summary = JSON.parse(row.summaryJson) as TeamChatCsvSummary;
    } catch {
      summary = null;
    }
  }
  const encodedId = encodeURIComponent(row.id);
  const url = `/api/chat/attachments/${encodedId}`;
  return {
    id: row.id,
    tenantSlug: row.tenantSlug,
    channelId: row.channelId,
    messageId: row.messageId,
    fileName: row.fileName,
    mimeType: row.mimeType,
    fileSizeBytes: row.fileSizeBytes,
    attachmentKind: row.attachmentKind,
    sha256: row.sha256,
    summary,
    uploadedById: row.uploadedById,
    url,
    downloadUrl: `${url}?download=1`,
    createdAt: row.createdAt.toISOString(),
  };
}

function serializeTeamChatMessage(row: {
  id: string;
  tenantSlug: string;
  channelId: string;
  senderId: string;
  senderName: string;
  senderRole: string;
  body: string;
  mentionsJson: string | null;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  linkedEntityRef: string | null;
  replyToMessageId: string | null;
  editedAt: Date | null;
  createdAt: Date;
  attachments?: Array<{
    id: string;
    tenantSlug: string;
    channelId: string | null;
    messageId: string | null;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
    attachmentKind: string;
    sha256: string;
    summaryJson: string | null;
    uploadedById: string;
    createdAt: Date;
  }>;
}): SerializedTeamChatMessage {
  return {
    id: row.id,
    tenantSlug: row.tenantSlug,
    channelId: row.channelId,
    senderId: row.senderId,
    senderName: row.senderName,
    senderRole: row.senderRole,
    body: row.body,
    mentionUserIds: parseJsonStringArray(row.mentionsJson),
    linkedEntityType: row.linkedEntityType,
    linkedEntityId: row.linkedEntityId,
    linkedEntityRef: row.linkedEntityRef,
    replyToMessageId: row.replyToMessageId,
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    attachments: (row.attachments || []).map(serializeTeamChatAttachment),
  };
}

function resolveTabForLinkedEntity(entityType?: string | null): string {
  switch (entityType) {
    case "ORDER":
    case "DISPATCH":
    case "RETURN":
      return "commercial";
    case "INVOICE":
      return "sales";
    case "BILL":
      return "procurement";
    default:
      return "dashboard";
  }
}

export async function ensureDefaultTeamChatChannels(
  tenantSlug: string,
  actorUserId?: string | null
): Promise<void> {
  const cleanSlug = normalizeTenantId(tenantSlug || "default");
  const defaultCodes = DEFAULT_COMMERCIAL_CHANNELS.map((d) => d.code);

  const [activeUsers, existingDefaults] = await Promise.all([
    prisma.user.findMany({
      where: { archivedAt: null, active: true, isActive: true },
      select: { id: true },
    }),
    prisma.teamChatChannel.findMany({
      where: {
        tenantSlug: cleanSlug,
        code: { in: defaultCodes },
      },
      select: { id: true, code: true },
    }),
  ]);

  const memberIds = Array.from(
    new Set([
      ...activeUsers.map((u) => u.id),
      ...(actorUserId && actorUserId.trim() ? [actorUserId.trim()] : []),
    ])
  );

  const channelIdByCode = new Map<string, string>(
    existingDefaults.map((ch) => [ch.code, ch.id])
  );

  for (const def of DEFAULT_COMMERCIAL_CHANNELS) {
    if (channelIdByCode.has(def.code)) continue;
    try {
      const channel = await prisma.teamChatChannel.upsert({
        where: { tenantSlug_code: { tenantSlug: cleanSlug, code: def.code } },
        update: {},
        create: {
          tenantSlug: cleanSlug,
          code: def.code,
          nameAr: def.nameAr,
          nameEn: def.nameEn,
          channelType: "PUBLIC",
          createdById: actorUserId || null,
        },
        select: { id: true, code: true },
      });
      channelIdByCode.set(channel.code, channel.id);
    } catch (err) {
      const fallback = await prisma.teamChatChannel.findUnique({
        where: { tenantSlug_code: { tenantSlug: cleanSlug, code: def.code } },
        select: { id: true, code: true },
      });
      if (!fallback) throw err;
      channelIdByCode.set(fallback.code, fallback.id);
    }
  }

  if (memberIds.length > 0 && channelIdByCode.size > 0) {
    const channelIds = Array.from(channelIdByCode.values());
    const allChannelMemberRows = channelIds.flatMap((channelId) =>
      memberIds.map((uid) => ({
        channelId,
        userId: uid,
        role: uid === actorUserId ? "OWNER" : "MEMBER",
      }))
    );
    await prisma.teamChatMember.createMany({
      data: allChannelMemberRows,
      skipDuplicates: true,
    });
  }
}

export async function listRecentDocumentReferences(params: {
  tenantSlug: string;
  query?: string;
}): Promise<TeamChatDocumentReference[]> {
  const cleanSlug = normalizeTenantId(params.tenantSlug || "default");
  const q = (params.query || "").trim().toLowerCase();
  const refs: TeamChatDocumentReference[] = [];

  try {
    const [orders, invoices, bills, dispatches, returns] = await Promise.all([
      prisma.clientGoodsRequest.findMany({
        where: {
          tenantSlug: cleanSlug,
          ...(q ? { requestNumber: { contains: q, mode: "insensitive" } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 6,
        select: { id: true, requestNumber: true, status: true },
      }),
      prisma.salesInvoice.findMany({
        where: {
          tenantSlug: cleanSlug,
          ...(q ? { invoiceNumber: { contains: q, mode: "insensitive" } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 6,
        select: { id: true, invoiceNumber: true, totalAmount: true },
      }),
      prisma.vendorBill.findMany({
        where: {
          tenantSlug: cleanSlug,
          ...(q ? { billNumber: { contains: q, mode: "insensitive" } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 6,
        select: { id: true, billNumber: true, totalAmount: true },
      }),
      prisma.commercialDispatchOrder.findMany({
        where: q ? { dispatchNumber: { contains: q, mode: "insensitive" } } : undefined,
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, dispatchNumber: true, tripStatus: true },
      }),
      prisma.clientReturnRequest.findMany({
        where: {
          tenantSlug: cleanSlug,
          ...(q ? { returnNumber: { contains: q, mode: "insensitive" } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, returnNumber: true, status: true },
      }),
    ]);

    for (const o of orders) {
      refs.push({
        entityType: "ORDER",
        entityId: o.id,
        entityRef: o.requestNumber,
        labelAr: `طلب عميل ${o.requestNumber}`,
        labelEn: `Order ${o.requestNumber}`,
        targetTab: "commercial",
      });
    }
    for (const inv of invoices) {
      refs.push({
        entityType: "INVOICE",
        entityId: inv.id,
        entityRef: inv.invoiceNumber,
        labelAr: `فاتورة مبيعات ${inv.invoiceNumber}`,
        labelEn: `Invoice ${inv.invoiceNumber}`,
        targetTab: "sales",
      });
    }
    for (const b of bills) {
      refs.push({
        entityType: "BILL",
        entityId: b.id,
        entityRef: b.billNumber,
        labelAr: `فاتورة مشتريات ${b.billNumber}`,
        labelEn: `Vendor Bill ${b.billNumber}`,
        targetTab: "procurement",
      });
    }
    for (const d of dispatches) {
      refs.push({
        entityType: "DISPATCH",
        entityId: d.id,
        entityRef: d.dispatchNumber,
        labelAr: `رحلة توصيل ${d.dispatchNumber}`,
        labelEn: `Dispatch ${d.dispatchNumber}`,
        targetTab: "commercial",
      });
    }
    for (const r of returns) {
      refs.push({
        entityType: "RETURN",
        entityId: r.id,
        entityRef: r.returnNumber,
        labelAr: `مرتجع ${r.returnNumber}`,
        labelEn: `Return ${r.returnNumber}`,
        targetTab: "commercial",
      });
    }
  } catch {
    // Non-fatal in minimal test fixtures
  }

  return refs;
}

export async function listTeamChatChannels(params: {
  tenantSlug: string;
  userId: string;
  includeReferences?: boolean;
  referenceQuery?: string;
}) {
  const cleanSlug = normalizeTenantId(params.tenantSlug || "default");
  await ensureDefaultTeamChatChannels(cleanSlug, params.userId);

  const [channels, staffDirectory] = await Promise.all([
    prisma.teamChatChannel.findMany({
      where: {
        tenantSlug: cleanSlug,
        isArchived: false,
        OR: [
          { channelType: { in: ["PUBLIC", "DOCUMENT"] } },
          { members: { some: { userId: params.userId } } },
        ],
      },
      include: {
        members: true,
        messages: {
          where: { deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            senderId: true,
            senderName: true,
            body: true,
            createdAt: true,
          },
        },
      },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "asc" }],
    }),
    prisma.user.findMany({
      where: { archivedAt: null, active: true, isActive: true },
      select: {
        id: true,
        username: true,
        name: true,
        fullName: true,
        displayName: true,
        role: true,
        department: true,
      },
      orderBy: { name: "asc" },
    }),
  ]);

  const unreadCounts = await Promise.all(
    channels.map(async (ch) => {
      const me = ch.members.find((m) => m.userId === params.userId);
      const count = await prisma.teamChatMessage.count({
        where: {
          channelId: ch.id,
          deletedAt: null,
          senderId: { not: params.userId },
          ...(me?.lastReadAt ? { createdAt: { gt: me.lastReadAt } } : {}),
        },
      });
      return count;
    })
  );

  const serialized: SerializedTeamChatChannel[] = channels.map((ch, idx) => {
    const me = ch.members.find((m) => m.userId === params.userId);
    const last = ch.messages[0] || null;
    return {
      id: ch.id,
      tenantSlug: ch.tenantSlug,
      code: ch.code,
      nameAr: ch.nameAr,
      nameEn: ch.nameEn,
      channelType: ch.channelType,
      linkedEntityType: ch.linkedEntityType,
      linkedEntityId: ch.linkedEntityId,
      linkedEntityRef: ch.linkedEntityRef,
      createdById: ch.createdById,
      isArchived: ch.isArchived,
      memberCount: ch.members.length,
      unreadCount: unreadCounts[idx] || 0,
      muted: me?.muted ?? false,
      lastReadAt: me?.lastReadAt ? me.lastReadAt.toISOString() : null,
      lastMessage: last
        ? {
            id: last.id,
            senderId: last.senderId,
            senderName: last.senderName,
            body: last.body,
            createdAt: last.createdAt.toISOString(),
          }
        : null,
      createdAt: ch.createdAt.toISOString(),
      updatedAt: ch.updatedAt.toISOString(),
    };
  });

  const orderRank = new Map(DEFAULT_COMMERCIAL_CHANNELS.map((c, idx) => [c.code, idx]));
  serialized.sort((a, b) => {
    const ra = orderRank.has(a.code) ? (orderRank.get(a.code) as number) : 100;
    const rb = orderRank.has(b.code) ? (orderRank.get(b.code) as number) : 100;
    if (ra !== rb) return ra - rb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  const totalUnreadCount = serialized.reduce((acc, ch) => acc + ch.unreadCount, 0);
  const documentReferences = params.includeReferences
    ? await listRecentDocumentReferences({
        tenantSlug: cleanSlug,
        query: params.referenceQuery,
      })
    : [];

  return {
    channels: serialized,
    totalUnreadCount,
    staffDirectory,
    documentReferences,
  };
}

export async function assertChannelAccess(params: {
  tenantSlug: string;
  channelId: string;
  userId: string;
}) {
  const cleanSlug = normalizeTenantId(params.tenantSlug || "default");
  const channel = await prisma.teamChatChannel.findUnique({
    where: { id: params.channelId },
    include: { members: true },
  });
  if (!channel || channel.isArchived) {
    return {
      ok: false as const,
      status: 404,
      code: "CHAT_CHANNEL_NOT_FOUND",
      error: "قناة المحادثة غير موجودة / Chat channel not found",
    };
  }
  if (normalizeTenantId(channel.tenantSlug) !== cleanSlug) {
    return {
      ok: false as const,
      status: 403,
      code: "CHAT_CROSS_TENANT_FORBIDDEN",
      error: "⛔ لا يمكن الوصول إلى محادثات منشأة أخرى / Cross-tenant chat access denied",
    };
  }

  let membership = channel.members.find((m) => m.userId === params.userId) || null;
  if (!membership) {
    if (channel.channelType === "PRIVATE" || channel.channelType === "DIRECT") {
      return {
        ok: false as const,
        status: 403,
        code: "CHAT_CHANNEL_FORBIDDEN",
        error: "⛔ هذه القناة خاصة بالمشتركين المصرح لهم فقط / You are not a member of this channel",
      };
    }
    membership = await prisma.teamChatMember.upsert({
      where: { channelId_userId: { channelId: channel.id, userId: params.userId } },
      update: {},
      create: {
        channelId: channel.id,
        userId: params.userId,
        role: "MEMBER",
      },
    });
  }

  return {
    ok: true as const,
    channel,
    membership,
  };
}

export async function createOrOpenTeamChatChannel(params: {
  tenantSlug: string;
  actor: TeamChatActor;
  channelType?: string;
  nameAr?: string;
  nameEn?: string;
  code?: string;
  memberUserIds?: string[];
  targetUserId?: string;
  linkedEntityType?: string;
  linkedEntityId?: string;
  linkedEntityRef?: string;
}): Promise<
  | { ok: true; channel: SerializedTeamChatChannel; created: boolean }
  | { ok: false; status: number; code: string; error: string }
> {
  const cleanSlug = normalizeTenantId(params.tenantSlug || "default");
  await ensureDefaultTeamChatChannels(cleanSlug, params.actor.userId);

  const rawType = String(params.channelType || "PUBLIC").trim().toUpperCase();
  const channelType: TeamChatChannelType =
    rawType === "DIRECT" || rawType === "PRIVATE" || rawType === "DOCUMENT" ? rawType : "PUBLIC";

  if (channelType === "DIRECT") {
    const targetUserId = String(params.targetUserId || "").trim();
    if (!targetUserId) {
      return {
        ok: false,
        status: 400,
        code: "TARGET_USER_REQUIRED",
        error: "يرجى تحديد الموظف المستهدف للمحادثة المباشرة / targetUserId is required for DIRECT chat",
      };
    }
    const targetUser = await prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, name: true, displayName: true, fullName: true, archivedAt: true, isActive: true },
    });
    if (!targetUser || targetUser.archivedAt || !targetUser.isActive) {
      return {
        ok: false,
        status: 404,
        code: "TARGET_USER_NOT_FOUND",
        error: "الموظف المحدد غير موجود أو غير نشط / Target user not found or inactive",
      };
    }

    const pair = [params.actor.userId, targetUserId].sort();
    const dmCode = `dm:${pair[0]}:${pair[1]}`;
    const targetLabel = targetUser.displayName || targetUser.name || targetUser.fullName;
    const existing = await prisma.teamChatChannel.findUnique({
      where: { tenantSlug_code: { tenantSlug: cleanSlug, code: dmCode } },
      include: { members: true },
    });

    if (existing) {
      return {
        ok: true,
        created: false,
        channel: {
          id: existing.id,
          tenantSlug: existing.tenantSlug,
          code: existing.code,
          nameAr: existing.nameAr,
          nameEn: existing.nameEn,
          channelType: existing.channelType,
          linkedEntityType: existing.linkedEntityType,
          linkedEntityId: existing.linkedEntityId,
          linkedEntityRef: existing.linkedEntityRef,
          createdById: existing.createdById,
          isArchived: existing.isArchived,
          memberCount: existing.members.length,
          unreadCount: 0,
          muted: false,
          lastReadAt: null,
          lastMessage: null,
          createdAt: existing.createdAt.toISOString(),
          updatedAt: existing.updatedAt.toISOString(),
        },
      };
    }

    const createdCh = await prisma.teamChatChannel.create({
      data: {
        tenantSlug: cleanSlug,
        code: dmCode,
        nameAr: `محادثة مباشرة: ${targetLabel}`,
        nameEn: `Direct: ${targetLabel}`,
        channelType: "DIRECT",
        createdById: params.actor.userId,
        members: {
          create: Array.from(new Set([params.actor.userId, targetUserId])).map((uid) => ({
            userId: uid,
            role: uid === params.actor.userId ? "OWNER" : "MEMBER",
          })),
        },
      },
      include: { members: true },
    });

    return {
      ok: true,
      created: true,
      channel: {
        id: createdCh.id,
        tenantSlug: createdCh.tenantSlug,
        code: createdCh.code,
        nameAr: createdCh.nameAr,
        nameEn: createdCh.nameEn,
        channelType: createdCh.channelType,
        linkedEntityType: createdCh.linkedEntityType,
        linkedEntityId: createdCh.linkedEntityId,
        linkedEntityRef: createdCh.linkedEntityRef,
        createdById: createdCh.createdById,
        isArchived: createdCh.isArchived,
        memberCount: createdCh.members.length,
        unreadCount: 0,
        muted: false,
        lastReadAt: null,
        lastMessage: null,
        createdAt: createdCh.createdAt.toISOString(),
        updatedAt: createdCh.updatedAt.toISOString(),
      },
    };
  }

  if (channelType === "DOCUMENT") {
    const entityType = String(params.linkedEntityType || "").trim().toUpperCase() as TeamChatLinkedEntityType;
    if (!ALLOWED_LINKED_ENTITY_TYPES.has(entityType)) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_DOCUMENT_TYPE",
        error: "نوع المستند غير مدعوم (ORDER | INVOICE | BILL | DISPATCH | RETURN) / Unsupported linkedEntityType",
      };
    }
    const entityId = String(params.linkedEntityId || "").trim() || null;
    const entityRef = String(params.linkedEntityRef || "").trim() || null;
    if (!entityId && !entityRef) {
      return {
        ok: false,
        status: 400,
        code: "DOCUMENT_IDENTIFIER_REQUIRED",
        error: "يرجى تحديد معرف المستند أو رقمه / linkedEntityId or linkedEntityRef is required",
      };
    }

    const docKey = (entityId || entityRef || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);
    const docCode = `doc:${entityType}:${docKey}`;
    const displayRef = entityRef || entityId || docKey;

    const existing = await prisma.teamChatChannel.findUnique({
      where: { tenantSlug_code: { tenantSlug: cleanSlug, code: docCode } },
      include: { members: true },
    });
    if (existing) {
      await prisma.teamChatMember.upsert({
        where: { channelId_userId: { channelId: existing.id, userId: params.actor.userId } },
        update: {},
        create: { channelId: existing.id, userId: params.actor.userId, role: "MEMBER" },
      });
      return {
        ok: true,
        created: false,
        channel: {
          id: existing.id,
          tenantSlug: existing.tenantSlug,
          code: existing.code,
          nameAr: existing.nameAr,
          nameEn: existing.nameEn,
          channelType: existing.channelType,
          linkedEntityType: existing.linkedEntityType,
          linkedEntityId: existing.linkedEntityId,
          linkedEntityRef: existing.linkedEntityRef,
          createdById: existing.createdById,
          isArchived: existing.isArchived,
          memberCount: existing.members.length,
          unreadCount: 0,
          muted: false,
          lastReadAt: null,
          lastMessage: null,
          createdAt: existing.createdAt.toISOString(),
          updatedAt: existing.updatedAt.toISOString(),
        },
      };
    }

    const createdDoc = await prisma.teamChatChannel.create({
      data: {
        tenantSlug: cleanSlug,
        code: docCode,
        nameAr: params.nameAr?.trim() || `مناقشة مستند ${displayRef}`,
        nameEn: params.nameEn?.trim() || `Document ${displayRef}`,
        channelType: "DOCUMENT",
        linkedEntityType: entityType,
        linkedEntityId: entityId,
        linkedEntityRef: displayRef,
        createdById: params.actor.userId,
        members: {
          create: Array.from(new Set([params.actor.userId, ...(params.memberUserIds || [])])).map((uid) => ({
            userId: uid,
            role: uid === params.actor.userId ? "OWNER" : "MEMBER",
          })),
        },
      },
      include: { members: true },
    });

    return {
      ok: true,
      created: true,
      channel: {
        id: createdDoc.id,
        tenantSlug: createdDoc.tenantSlug,
        code: createdDoc.code,
        nameAr: createdDoc.nameAr,
        nameEn: createdDoc.nameEn,
        channelType: createdDoc.channelType,
        linkedEntityType: createdDoc.linkedEntityType,
        linkedEntityId: createdDoc.linkedEntityId,
        linkedEntityRef: createdDoc.linkedEntityRef,
        createdById: createdDoc.createdById,
        isArchived: createdDoc.isArchived,
        memberCount: createdDoc.members.length,
        unreadCount: 0,
        muted: false,
        lastReadAt: null,
        lastMessage: null,
        createdAt: createdDoc.createdAt.toISOString(),
        updatedAt: createdDoc.updatedAt.toISOString(),
      },
    };
  }

  // PUBLIC or PRIVATE custom channel
  const nameAr = String(params.nameAr || params.nameEn || "").trim();
  const nameEn = String(params.nameEn || params.nameAr || "").trim();
  if (!nameAr) {
    return {
      ok: false,
      status: 400,
      code: "CHANNEL_NAME_REQUIRED",
      error: "اسم القناة مطلوب / Channel name is required",
    };
  }

  const rawCode = String(params.code || nameEn || nameAr)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  const channelCode = rawCode || `ch-${Date.now().toString(36)}`;

  const existing = await prisma.teamChatChannel.findUnique({
    where: { tenantSlug_code: { tenantSlug: cleanSlug, code: channelCode } },
  });
  if (existing) {
    return {
      ok: false,
      status: 409,
      code: "CHANNEL_CODE_CONFLICT",
      error: `رمز القناة (${channelCode}) مستخدم مسبقاً / Channel code already exists`,
    };
  }

  const requestedMembers = (params.memberUserIds || []).filter((x) => typeof x === "string" && x.trim());
  const validRequested = requestedMembers.length
    ? (
        await prisma.user.findMany({
          where: { id: { in: requestedMembers }, archivedAt: null, active: true, isActive: true },
          select: { id: true },
        })
      ).map((u) => u.id)
    : [];
  const finalMemberIds = Array.from(new Set([params.actor.userId, ...validRequested]));

  const created = await prisma.teamChatChannel.create({
    data: {
      tenantSlug: cleanSlug,
      code: channelCode,
      nameAr,
      nameEn,
      channelType,
      createdById: params.actor.userId,
      members: {
        create: finalMemberIds.map((uid) => ({
          userId: uid,
          role: uid === params.actor.userId ? "OWNER" : "MEMBER",
        })),
      },
    },
    include: { members: true },
  });

  return {
    ok: true,
    created: true,
    channel: {
      id: created.id,
      tenantSlug: created.tenantSlug,
      code: created.code,
      nameAr: created.nameAr,
      nameEn: created.nameEn,
      channelType: created.channelType,
      linkedEntityType: created.linkedEntityType,
      linkedEntityId: created.linkedEntityId,
      linkedEntityRef: created.linkedEntityRef,
      createdById: created.createdById,
      isArchived: created.isArchived,
      memberCount: created.members.length,
      unreadCount: 0,
      muted: false,
      lastReadAt: null,
      lastMessage: null,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    },
  };
}

export async function toggleChannelMute(params: {
  tenantSlug: string;
  channelId: string;
  userId: string;
  muted: boolean;
}) {
  const access = await assertChannelAccess(params);
  if (!access.ok) return access;

  const updated = await prisma.teamChatMember.update({
    where: { id: access.membership.id },
    data: { muted: params.muted },
  });
  return { ok: true as const, muted: updated.muted };
}

export async function markChannelRead(params: {
  tenantSlug: string;
  channelId: string;
  userId: string;
}) {
  const access = await assertChannelAccess(params);
  if (!access.ok) return access;

  const now = new Date();
  await prisma.teamChatMember.update({
    where: { id: access.membership.id },
    data: { lastReadAt: now },
  });
  await markChatChannelNotificationsRead({
    channelId: params.channelId,
    userId: params.userId,
  });
  return { ok: true as const, lastReadAt: now.toISOString() };
}

export async function listChannelMessages(params: {
  tenantSlug: string;
  channelId: string;
  userId: string;
  before?: string | null;
  limit?: number;
  markRead?: boolean;
}) {
  const access = await assertChannelAccess({
    tenantSlug: params.tenantSlug,
    channelId: params.channelId,
    userId: params.userId,
  });
  if (!access.ok) return access;

  const take = Math.min(100, Math.max(1, Number(params.limit || 50)));
  const where: Prisma.TeamChatMessageWhereInput = {
    channelId: access.channel.id,
    deletedAt: null,
  };
  if (params.before) {
    const beforeDate = new Date(params.before);
    if (!Number.isNaN(beforeDate.getTime())) {
      where.createdAt = { lt: beforeDate };
    }
  }

  const rows = await prisma.teamChatMessage.findMany({
    where,
    include: { attachments: { orderBy: { createdAt: "asc" } } },
    orderBy: { createdAt: "desc" },
    take: take + 1,
  });

  const hasMore = rows.length > take;
  const pageRows = rows.slice(0, take).reverse();

  if (params.markRead !== false) {
    await prisma.teamChatMember.update({
      where: { id: access.membership.id },
      data: { lastReadAt: new Date() },
    });
    await markChatChannelNotificationsRead({
      channelId: access.channel.id,
      userId: params.userId,
    });
  }

  return {
    ok: true as const,
    channel: {
      id: access.channel.id,
      code: access.channel.code,
      nameAr: access.channel.nameAr,
      nameEn: access.channel.nameEn,
      channelType: access.channel.channelType,
      linkedEntityType: access.channel.linkedEntityType,
      linkedEntityId: access.channel.linkedEntityId,
      linkedEntityRef: access.channel.linkedEntityRef,
    },
    hasMore,
    messages: pageRows.map(serializeTeamChatMessage),
  };
}

function inferInlineDocumentReference(body: string): {
  entityType: TeamChatLinkedEntityType;
  entityRef: string;
} | null {
  const match = body.match(/@((?:CREQ|REQ|ORD|INV|SO|BILL|PO|TRIP|DSP|CRET|RET)-[A-Za-z0-9-]+)/i);
  if (!match) return null;
  const ref = match[1].toUpperCase();
  if (ref.startsWith("CREQ-") || ref.startsWith("REQ-") || ref.startsWith("ORD-")) {
    return { entityType: "ORDER", entityRef: ref };
  }
  if (ref.startsWith("INV-") || ref.startsWith("SO-")) {
    return { entityType: "INVOICE", entityRef: ref };
  }
  if (ref.startsWith("BILL-") || ref.startsWith("PO-")) {
    return { entityType: "BILL", entityRef: ref };
  }
  if (ref.startsWith("TRIP-") || ref.startsWith("DSP-")) {
    return { entityType: "DISPATCH", entityRef: ref };
  }
  if (ref.startsWith("CRET-") || ref.startsWith("RET-")) {
    return { entityType: "RETURN", entityRef: ref };
  }
  return null;
}

export async function postChannelMessage(params: {
  tenantSlug: string;
  channelId: string;
  actor: TeamChatActor;
  body: string;
  mentionUserIds?: string[];
  attachmentIds?: string[];
  linkedEntityType?: string | null;
  linkedEntityId?: string | null;
  linkedEntityRef?: string | null;
  replyToMessageId?: string | null;
}) {
  const access = await assertChannelAccess({
    tenantSlug: params.tenantSlug,
    channelId: params.channelId,
    userId: params.actor.userId,
  });
  if (!access.ok) return access;

  const cleanBody = String(params.body || "").trim();
  const cleanAttachmentIds = Array.from(
    new Set(
      (params.attachmentIds || [])
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim())
    )
  );

  if (!cleanBody && cleanAttachmentIds.length === 0) {
    return {
      ok: false as const,
      status: 400,
      code: "EMPTY_MESSAGE",
      error: "يجب كتابة رسالة أو إرفاق ملف قبل الإرسال / Message body or attachment is required",
    };
  }

  const cleanSlug = normalizeTenantId(params.tenantSlug || "default");
  const stagedAttachments =
    cleanAttachmentIds.length > 0
      ? await prisma.teamChatAttachment.findMany({
          where: {
            id: { in: cleanAttachmentIds },
            tenantSlug: cleanSlug,
            uploadedById: params.actor.userId,
            messageId: null,
          },
        })
      : [];

  if (cleanAttachmentIds.length > 0 && stagedAttachments.length === 0) {
    return {
      ok: false as const,
      status: 400,
      code: "INVALID_ATTACHMENTS",
      error: "المرفقات المحددة غير صالحة أو تابعة لمنشأة أخرى / Selected attachments are invalid or unavailable",
    };
  }

  // Parse @username / @userId mentions from body + merge explicit mentionUserIds
  const activeUsers = await prisma.user.findMany({
    where: { archivedAt: null, active: true, isActive: true },
    select: { id: true, username: true },
  });
  const activeUserIdSet = new Set(activeUsers.map((u) => u.id));
  const usernameMap = new Map(activeUsers.map((u) => [u.username.toLowerCase(), u.id]));
  const mentionSet = new Set<string>();
  for (const uid of params.mentionUserIds || []) {
    if (typeof uid === "string" && activeUserIdSet.has(uid.trim())) {
      mentionSet.add(uid.trim());
    }
  }
  for (const m of cleanBody.matchAll(/@([A-Za-z0-9_.-]{2,40})/g)) {
    const token = m[1].toLowerCase();
    const mappedId = usernameMap.get(token);
    if (mappedId) mentionSet.add(mappedId);
    else if (activeUserIdSet.has(m[1])) mentionSet.add(m[1]);
  }

  // Restrict notifications on private/direct channels strictly to channel members
  const memberIdsSet = new Set(access.channel.members.map((m) => m.userId));
  const restrictedToMembers =
    access.channel.channelType === "PRIVATE" || access.channel.channelType === "DIRECT";
  const resolvedMentions = Array.from(mentionSet).filter(
    (uid) => !restrictedToMembers || memberIdsSet.has(uid)
  );

  // Document linkage (explicit or parsed @INV-..., @CREQ-..., etc.)
  const inferredRef = inferInlineDocumentReference(cleanBody);
  const rawLinkedType = params.linkedEntityType
    ? String(params.linkedEntityType).trim().toUpperCase()
    : inferredRef?.entityType || null;
  const linkedEntityType =
    rawLinkedType && ALLOWED_LINKED_ENTITY_TYPES.has(rawLinkedType as TeamChatLinkedEntityType)
      ? rawLinkedType
      : null;
  const linkedEntityRef = (params.linkedEntityRef || inferredRef?.entityRef || "").trim() || null;
  const linkedEntityId = (params.linkedEntityId || "").trim() || null;

  const createdMsg = await prisma.$transaction(async (tx) => {
    const msg = await tx.teamChatMessage.create({
      data: {
        tenantSlug: cleanSlug,
        channelId: access.channel.id,
        senderId: params.actor.userId,
        senderName: params.actor.userDisplay,
        senderRole: params.actor.userRole,
        body: cleanBody || (stagedAttachments.length > 0 ? "📎 مرفق جديد / Shared attachment" : ""),
        mentionsJson: JSON.stringify(resolvedMentions),
        linkedEntityType,
        linkedEntityId,
        linkedEntityRef,
        replyToMessageId: params.replyToMessageId?.trim() || null,
      },
    });

    if (stagedAttachments.length > 0) {
      await tx.teamChatAttachment.updateMany({
        where: { id: { in: stagedAttachments.map((a) => a.id) } },
        data: { messageId: msg.id, channelId: access.channel.id },
      });
    }

    await tx.teamChatChannel.update({
      where: { id: access.channel.id },
      data: { updatedAt: new Date() },
    });

    await tx.teamChatMember.update({
      where: { id: access.membership.id },
      data: { lastReadAt: new Date() },
    });

    const preview = (cleanBody || stagedAttachments[0]?.fileName || "").slice(0, 140);
    const targetTab = resolveTabForLinkedEntity(linkedEntityType || access.channel.linkedEntityType);
    const baseMetadata = {
      channelId: access.channel.id,
      channelCode: access.channel.code,
      messageId: msg.id,
      linkedEntityType,
      linkedEntityId,
      linkedEntityRef,
    };

    const notifiedMentioned = new Set<string>();
    for (const targetUid of resolvedMentions) {
      if (targetUid === params.actor.userId) continue;
      notifiedMentioned.add(targetUid);
      await emitNotification(
        {
          eventType: "CHAT_MENTION",
          channel: "chat",
          severity: "WARNING",
          titleAr: `إشارة إليك في ${access.channel.nameAr}`,
          titleEn: `Mention in ${access.channel.nameEn}`,
          messageAr: `${params.actor.userDisplay}: ${preview}`,
          messageEn: `${params.actor.userDisplay}: ${preview}`,
          targetTab,
          targetEntityType: "TeamChatChannel",
          targetEntityId: access.channel.id,
          recipientUserId: targetUid,
          actorUserId: params.actor.userId,
          metadata: baseMetadata,
        },
        tx
      );
    }

    const otherMembers = access.channel.members.filter(
      (m) =>
        m.userId !== params.actor.userId &&
        !m.muted &&
        !notifiedMentioned.has(m.userId)
    );
    const hasAttachment = stagedAttachments.length > 0;
    for (const m of otherMembers) {
      await emitNotification(
        {
          eventType: hasAttachment ? "CHAT_ATTACHMENT" : "CHAT_MESSAGE",
          channel: "chat",
          severity: "INFO",
          titleAr: hasAttachment
            ? `مرفق جديد في ${access.channel.nameAr}`
            : `رسالة جديدة في ${access.channel.nameAr}`,
          titleEn: hasAttachment
            ? `New attachment in ${access.channel.nameEn}`
            : `New message in ${access.channel.nameEn}`,
          messageAr: `${params.actor.userDisplay}: ${preview}`,
          messageEn: `${params.actor.userDisplay}: ${preview}`,
          targetTab,
          targetEntityType: "TeamChatChannel",
          targetEntityId: access.channel.id,
          recipientUserId: m.userId,
          actorUserId: params.actor.userId,
          metadata: baseMetadata,
        },
        tx
      );
    }

    return tx.teamChatMessage.findUniqueOrThrow({
      where: { id: msg.id },
      include: { attachments: { orderBy: { createdAt: "asc" } } },
    });
  });

  return {
    ok: true as const,
    message: serializeTeamChatMessage(createdMsg),
  };
}

export async function saveTeamChatAttachment(params: {
  tenantSlug: string;
  channelId?: string | null;
  messageId?: string | null;
  uploadedById: string;
  buffer: Buffer;
  filename: string;
  mimeType?: string | null;
  source?: string | null;
}): Promise<
  | { ok: true; attachment: SerializedTeamChatAttachment }
  | { ok: false; status: number; code: string; error: string }
> {
  const cleanSlug = normalizeTenantId(params.tenantSlug || "default");
  const cleanChannelId = params.channelId?.trim() || null;

  if (cleanChannelId) {
    const access = await assertChannelAccess({
      tenantSlug: cleanSlug,
      channelId: cleanChannelId,
      userId: params.uploadedById,
    });
    if (!access.ok) return access;
  }

  const checked = validateTeamChatAttachmentUpload({
    buffer: params.buffer,
    filename: params.filename,
    mimeType: params.mimeType,
    source: params.source,
  });
  if (!checked.ok) return checked;

  const sha256 = crypto.createHash("sha256").update(params.buffer).digest("hex");
  const ym = new Date().toISOString().slice(0, 7); // YYYY-MM
  const rand = crypto.randomBytes(12).toString("hex");
  const fileKey = `chat_${Date.now()}_${rand}.${checked.ext}`;
  const relativePath = path.posix.join(ym, fileKey);

  const tenantRoot = resolveTeamChatTenantAttachmentsDir(cleanSlug);
  const absDir = path.join(/*turbopackIgnore: true*/ tenantRoot, ym);
  const absFile = path.resolve(/*turbopackIgnore: true*/ absDir, fileKey);
  const resolvedRoot = path.resolve(/*turbopackIgnore: true*/ tenantRoot);
  if (!absFile.startsWith(`${resolvedRoot}${path.sep}`)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_STORAGE_PATH",
      error: "مسار التخزين غير صالح / Invalid storage path",
    };
  }

  fs.mkdirSync(/*turbopackIgnore: true*/ absDir, { recursive: true });
  fs.writeFileSync(/*turbopackIgnore: true*/ absFile, params.buffer);

  const created = await prisma.teamChatAttachment.create({
    data: {
      tenantSlug: cleanSlug,
      channelId: cleanChannelId,
      messageId: params.messageId?.trim() || null,
      fileName: checked.displayName,
      storedPath: relativePath,
      mimeType: checked.contentType,
      fileSizeBytes: params.buffer.length,
      attachmentKind: checked.kind,
      sha256,
      summaryJson: checked.summary ? JSON.stringify(checked.summary) : null,
      uploadedById: params.uploadedById,
    },
  });

  return {
    ok: true,
    attachment: serializeTeamChatAttachment(created),
  };
}

export async function readTeamChatAttachmentForUser(params: {
  attachmentId: string;
  activeTenantSlug: string;
  activeTenantId: string;
  userId: string;
}): Promise<
  | {
      ok: true;
      attachment: SerializedTeamChatAttachment;
      buffer: Buffer;
    }
  | { ok: false; status: number; code: string; error: string }
> {
  const row = await prisma.teamChatAttachment.findUnique({
    where: { id: params.attachmentId },
    include: {
      message: {
        select: { id: true, channelId: true, deletedAt: true },
      },
    },
  });
  if (!row) {
    return {
      ok: false,
      status: 404,
      code: "ATTACHMENT_NOT_FOUND",
      error: "المرفق غير موجود / Attachment not found",
    };
  }

  const attTenant = normalizeTenantId(row.tenantSlug);
  const curSlug = normalizeTenantId(params.activeTenantSlug);
  const curId = normalizeTenantId(params.activeTenantId);
  if (attTenant !== curSlug && attTenant !== curId) {
    return {
      ok: false,
      status: 403,
      code: "CROSS_TENANT_ATTACHMENT_FORBIDDEN",
      error: "⛔ لا يمكن الوصول إلى مرفقات منشأة أخرى / Cross-tenant attachment denied",
    };
  }

  if (row.message?.deletedAt) {
    return {
      ok: false,
      status: 404,
      code: "ATTACHMENT_DELETED",
      error: "تم حذف الرسالة المرتبطة بالمرفق / Parent message was deleted",
    };
  }

  const effectiveChannelId = row.message?.channelId || row.channelId;
  if (effectiveChannelId) {
    const access = await assertChannelAccess({
      tenantSlug: attTenant,
      channelId: effectiveChannelId,
      userId: params.userId,
    });
    if (!access.ok) return access;
  } else if (row.uploadedById !== params.userId) {
    return {
      ok: false,
      status: 403,
      code: "STAGED_ATTACHMENT_FORBIDDEN",
      error: "⛔ المرفق غير منشور في قناة ولا تملك صلاحية تنزيله / Unstaged attachment belongs to another user",
    };
  }

  if (row.storedPath.includes("..")) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ATTACHMENT_PATH",
      error: "مسار المرفق غير صالح / Invalid stored path",
    };
  }

  const tenantRoot = path.resolve(/*turbopackIgnore: true*/ resolveTeamChatTenantAttachmentsDir(row.tenantSlug));
  const absFile = path.resolve(/*turbopackIgnore: true*/ tenantRoot, row.storedPath);
  if (!absFile.startsWith(`${tenantRoot}${path.sep}`)) {
    return {
      ok: false,
      status: 403,
      code: "INVALID_ATTACHMENT_PATH",
      error: "مسار المرفق خارج نطاق المنشأة / Path traversal rejected",
    };
  }

  if (!fs.existsSync(/*turbopackIgnore: true*/ absFile)) {
    return {
      ok: false,
      status: 404,
      code: "ATTACHMENT_FILE_MISSING",
      error: "ملف المرفق غير موجود على القرص / Attachment file missing from storage",
    };
  }

  const buffer = fs.readFileSync(/*turbopackIgnore: true*/ absFile);
  return {
    ok: true,
    attachment: serializeTeamChatAttachment(row),
    buffer,
  };
}
