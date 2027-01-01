import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { CatalogAvailabilityStatus } from "@/lib/clientPortal/portalTypes";

type TxOrClient = Prisma.TransactionClient | typeof prisma;

export function computeBoardAvailabilityFromStock(
  remainingQty: number | null,
  lowStockThreshold = 5
): CatalogAvailabilityStatus {
  if (remainingQty === null || !Number.isFinite(remainingQty)) return "AVAILABLE";
  if (remainingQty <= 0) return "UNAVAILABLE";
  if (remainingQty <= Math.max(0, lowStockThreshold)) return "LIMITED";
  return "AVAILABLE";
}

/**
 * Synchronizes published/draft PortalCatalogBoardItem remainingQty, availabilityStatus,
 * and media from InventoryItem StockBalance (onHandBaseQty - reservedBaseQty - outboundStagedBaseQty).
 */
export async function syncPublishedCatalogStockTx(tx: TxOrClient = prisma): Promise<{
  updatedCount: number;
}> {
  const boardItems = await tx.portalCatalogBoardItem
    .findMany({
      where: {
        inventoryItemId: { not: null },
      },
    })
    .catch(() => []);

  if (boardItems.length === 0) {
    return { updatedCount: 0 };
  }

  const invItemIds = Array.from(
    new Set(boardItems.map((b) => b.inventoryItemId).filter((id): id is string => Boolean(id)))
  );
  const [stockBalances, invItemsMeta] = await Promise.all([
    tx.stockBalance.findMany({
      select: {
        itemId: true,
        qtyOnHandBase: true,
        onHandBaseQty: true,
        reservedBaseQty: true,
        outboundStagedBaseQty: true,
        availableBaseQty: true,
      },
    }),
    invItemIds.length > 0
      ? tx.inventoryItem.findMany({
          where: { id: { in: invItemIds } },
          select: {
            id: true,
            imageUrl: true,
            mediaGalleryJson: true,
            shortVideoUrl: true,
            videoPosterUrl: true,
            videoDurationSec: true,
          },
        })
      : Promise.resolve([]),
  ]);
  const invMediaByItem = new Map(invItemsMeta.map((i) => [i.id, i]));

  const inventoryAvailableByItem = new Map<string, number>();
  for (const sb of stockBalances) {
    const legacyOnHand = Number(sb.qtyOnHandBase || 0);
    const phase2OnHand = Number(sb.onHandBaseQty || 0);
    const reserved = Math.max(0, Number(sb.reservedBaseQty || 0));
    const staged = Math.max(0, Number(sb.outboundStagedBaseQty || 0));
    const effOnHand = phase2OnHand === 0 && legacyOnHand !== 0 ? legacyOnHand : phase2OnHand;
    const avail = Math.max(0, effOnHand - reserved - staged);
    inventoryAvailableByItem.set(
      sb.itemId,
      (inventoryAvailableByItem.get(sb.itemId) || 0) + avail
    );
  }

  let updatedCount = 0;
  for (const item of boardItems) {
    if (!item.inventoryItemId || !inventoryAvailableByItem.has(item.inventoryItemId)) {
      continue;
    }
    const nextRemaining = Math.max(0, inventoryAvailableByItem.get(item.inventoryItemId) || 0);
    const nextStatus = computeBoardAvailabilityFromStock(
      nextRemaining,
      Number(item.lowStockThreshold || 5)
    );
    const prevRemaining =
      item.remainingQty !== null && item.remainingQty !== undefined
        ? Number(item.remainingQty)
        : null;
    const linkedMedia = invMediaByItem.get(item.inventoryItemId);
    const shouldSyncMedia =
      linkedMedia !== undefined &&
      (linkedMedia.imageUrl !== item.imageUrl ||
        linkedMedia.mediaGalleryJson !== item.mediaGalleryJson ||
        linkedMedia.shortVideoUrl !== item.shortVideoUrl ||
        linkedMedia.videoPosterUrl !== item.videoPosterUrl ||
        linkedMedia.videoDurationSec !== item.videoDurationSec);
    if (
      prevRemaining === null ||
      Math.abs(prevRemaining - nextRemaining) > 0.0001 ||
      item.availabilityStatus !== nextStatus ||
      shouldSyncMedia
    ) {
      await tx.portalCatalogBoardItem.update({
        where: { id: item.id },
        data: {
          remainingQty: nextRemaining,
          availabilityStatus: nextStatus,
          ...(shouldSyncMedia && linkedMedia
            ? {
                imageUrl: linkedMedia.imageUrl ?? null,
                mediaGalleryJson: linkedMedia.mediaGalleryJson ?? "[]",
                shortVideoUrl: linkedMedia.shortVideoUrl ?? null,
                videoPosterUrl: linkedMedia.videoPosterUrl ?? null,
                videoDurationSec: linkedMedia.videoDurationSec ?? null,
              }
            : {}),
        },
      });
      updatedCount += 1;
    }
  }

  return { updatedCount };
}

/**
 * Deducts live published board stock when a client portal request is confirmed or handed over,
 * prioritizing items with catalogBoardItemId that carry standalone publishedQty/remainingQty.
 */
export async function deductPublishedCatalogStockForLinesTx(
  tx: TxOrClient,
  lines: Array<{
    catalogBoardItemId?: string | null;
    qty: number;
  }>
): Promise<void> {
  for (const line of lines) {
    if (!line.catalogBoardItemId || line.qty <= 0) continue;
    const board = await tx.portalCatalogBoardItem
      .findUnique({ where: { id: line.catalogBoardItemId } })
      .catch(() => null);
    if (!board) continue;
    if (board.inventoryItemId) continue;
    if (board.remainingQty === null || board.remainingQty === undefined) continue;

    const nextRemaining = Math.max(0, Number(board.remainingQty) - line.qty);
    const nextStatus = computeBoardAvailabilityFromStock(
      nextRemaining,
      Number(board.lowStockThreshold || 5)
    );
    await tx.portalCatalogBoardItem.update({
      where: { id: board.id },
      data: {
        remainingQty: nextRemaining,
        availabilityStatus: nextStatus,
      },
    });
  }
}

export async function publishHarvestBatchesToCatalogBoard(_params: {
  batchIds?: string[];
  unitPriceByBatchId?: Record<string, number>;
  publishImmediately?: boolean;
  tenantSlug?: string;
  actor: { userId?: string | null; userDisplay: string; userRole: string };
}) {
  void _params;
  return { syncedCount: 0 };
}
