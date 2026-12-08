import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_UOMS,
  DEFAULT_WAREHOUSES,
} from "@/lib/multiUnitInventoryEngine";

type Db = Prisma.TransactionClient | typeof prisma;

export async function ensureDefaultCategoriesSeeded(client: Db = prisma) {
  const existing = await client.itemCategory.findMany({ select: { code: true } });
  const existingCodes = new Set(existing.map((c) => c.code.trim().toUpperCase()));
  for (const c of DEFAULT_CATEGORIES) {
    if (existingCodes.has(c.code.trim().toUpperCase())) continue;
    await client.itemCategory.upsert({
      where: { code: c.code },
      update: {},
      create: c,
    });
  }
}

export async function ensureDefaultUomsSeeded(client: Db = prisma) {
  const existing = await client.unitOfMeasure.findMany({ select: { code: true } });
  const existingCodes = new Set(existing.map((u) => u.code.trim().toUpperCase()));
  for (const u of DEFAULT_UOMS) {
    if (existingCodes.has(u.code.trim().toUpperCase())) continue;
    await client.unitOfMeasure.upsert({
      where: { code: u.code },
      update: {},
      create: u,
    });
  }
}

export async function ensureDefaultWarehousesSeeded(client: Db = prisma) {
  const existing = await client.warehouse.findMany({ select: { code: true } });
  const existingCodes = new Set(existing.map((w) => w.code.trim().toUpperCase()));
  for (const w of DEFAULT_WAREHOUSES) {
    if (existingCodes.has(w.code.trim().toUpperCase())) continue;
    await client.warehouse.upsert({
      where: { code: w.code },
      update: {},
      create: w,
    });
  }
}
