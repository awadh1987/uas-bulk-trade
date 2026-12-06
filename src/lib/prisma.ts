import { PrismaClient } from "@prisma/client";
import { getTenantContext } from "./tenant/tenantContext";
import { applyPgBouncerParams } from "./tenant/tenantDbManager";
import { assertNotProdDatabaseInTest } from "./testDbGuard";

const globalForPrisma = globalThis as unknown as {
  defaultPrisma: PrismaClient | undefined;
};

function createCappedDefaultPrisma(): PrismaClient {
  const rawUrl = (process.env.DATABASE_URL || "").trim().replace(/^["']|["']$/g, "");
  assertNotProdDatabaseInTest(rawUrl);
  const isPg =
    rawUrl.toLowerCase().startsWith("postgresql://") ||
    rawUrl.toLowerCase().startsWith("postgres://");
  return new PrismaClient({
    ...(isPg ? { datasources: { db: { url: applyPgBouncerParams(rawUrl, { connectionLimit: 2 }) } } } : {}),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });
}

export const defaultPrisma = globalForPrisma.defaultPrisma ?? createCappedDefaultPrisma();

globalForPrisma.defaultPrisma = defaultPrisma;

/**
 * Dynamic multi-tenant PrismaClient proxy.
 * When executed within a `runWithTenant(...)` or `withTenantRoute(...)` context,
 * all queries, transactions, and delegates dynamically route to the isolated tenant DB.
 * When executed outside tenant context, transparently delegates to `defaultPrisma`.
 */
export const prisma = new Proxy({} as PrismaClient, {
  get(_target, prop) {
    const tenantContext = getTenantContext();
    const activeClient = tenantContext?.prisma ?? defaultPrisma;
    const value = Reflect.get(activeClient, prop, activeClient);
    if (typeof value === "function") {
      return value.bind(activeClient);
    }
    return value;
  },
});

export { getTenantPrisma, runWithTenant, withTenantRoute } from "./tenant";
