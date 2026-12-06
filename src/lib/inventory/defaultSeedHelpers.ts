import { prisma } from "@/lib/prisma";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_UOMS,
  DEFAULT_WAREHOUSES,
} from "@/lib/multiUnitInventoryEngine";

export async function ensureDefaultCategoriesSeeded() {
  const count = await prisma.itemCategory.count();
  if (count > 0) return;
  for (const c of DEFAULT_CATEGORIES) {
    await prisma.itemCategory.upsert({
      where: { code: c.code },
      update: {},
      create: c,
    });
  }
}

export async function ensureDefaultUomsSeeded() {
  const count = await prisma.unitOfMeasure.count();
  if (count > 0) return;
  for (const u of DEFAULT_UOMS) {
    await prisma.unitOfMeasure.upsert({
      where: { code: u.code },
      update: {},
      create: u,
    });
  }
}

export async function ensureDefaultWarehousesSeeded() {
  const count = await prisma.warehouse.count();
  if (count > 0) return;
  for (const w of DEFAULT_WAREHOUSES) {
    await prisma.warehouse.upsert({
      where: { code: w.code },
      update: {},
      create: w,
    });
  }
}
