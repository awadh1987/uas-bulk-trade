import type { Account, Prisma } from "@prisma/client";
import { STANDARD_COA_NODES } from "./coaCatalog";

/**
 * Ensures a standard COA account code exists in the active tenant database/schema,
 * recursively creating any missing parent header accounts along its hierarchy chain.
 */
export async function ensureStandardCoaAccountTx(
  tx: Prisma.TransactionClient,
  code: string
): Promise<Account> {
  const cleanCode = String(code || "").trim();
  const node = STANDARD_COA_NODES.find((n) => n.code === cleanCode);
  const existing = await tx.account.findUnique({ where: { code: cleanCode } });
  if (existing) {
    if (existing.parentId === null && node?.parentCode) {
      const parent = await ensureStandardCoaAccountTx(tx, node.parentCode);
      return tx.account.update({
        where: { id: existing.id },
        data: {
          parentId: parent.id,
          parentAccountId: parent.id,
          parentCode: existing.parentCode ?? node.parentCode,
          generation: existing.level || node.level,
        },
      });
    }
    return existing;
  }

  if (!node) {
    throw new Error(`STANDARD_COA_CODE_NOT_FOUND: ${cleanCode}`);
  }

  let parentId: string | null = null;
  if (node.parentCode) {
    const parent = await ensureStandardCoaAccountTx(tx, node.parentCode);
    parentId = parent.id;
  }

  return tx.account.upsert({
    where: { code: node.code },
    update: {},
    create: {
      code: node.code,
      nameAr: node.nameAr,
      nameEn: node.nameEn,
      type: node.type,
      level: node.level,
      generation: node.level,
      isPosting: node.isPosting,
      isPostable: node.isPosting,
      parentCode: node.parentCode,
      parentId,
      parentAccountId: parentId,
      isActive: true,
    },
  });
}
