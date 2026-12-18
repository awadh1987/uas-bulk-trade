import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { getTenantContext } from "@/lib/tenant/tenantContext";
import { STANDARD_COA_NODES } from "@/lib/accounting/coaCatalog";
import {
  EMBEDDED_SQLITE_MIGRATION_SQL,
  INITIAL_MIGRATION_NAME,
} from "@/lib/sqliteInitSql";

const REQUIRED_CORE_TABLES = [
  "EnterpriseProfile",
  "SystemSettings",
  "LicenseState",
  "Account",
  "Project",
  "User",
  "TreasuryAccount",
  "CurrencyRate",
  "JournalEntry",
  "ImmutableAuditLog",
  "LicenseDeviceBinding",
  "SyncChangeLog",
  "SyncConflict",
  "NotificationEvent",
  "TenantDevice",
];

const globalForSqliteInit = globalThis as unknown as {
  __uasSqliteInitReady?: boolean;
  __uasSqliteInitPromise?: Promise<void>;
  __uasSqliteInitDbUrl?: string;
};

export function isSqliteRuntime(): boolean {
  const url = (process.env.DATABASE_URL || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .toLowerCase();
  if (!url) return true;
  if (url.startsWith("postgresql://") || url.startsWith("postgres://")) {
    return false;
  }
  return url.startsWith("file:") || !url.includes("://");
}

export function resolveSqliteFilePath(): string | null {
  const raw = (process.env.DATABASE_URL || "").trim();
  if (!raw) return null;
  if (!raw.toLowerCase().startsWith("file:")) return null;

  let filePart = raw.slice(5); // strip "file:"
  const qIdx = filePart.indexOf("?");
  if (qIdx >= 0) filePart = filePart.slice(0, qIdx);
  if (!filePart || filePart === ":memory:") return null;

  // Handle file:///C:/... or file:C:/... or file:./dev.db
  if (/^\/[A-Za-z]:/.test(filePart)) {
    filePart = filePart.slice(1);
  }

  if (path.isAbsolute(filePart)) {
    return filePart;
  }

  // Relative paths in Prisma SQLite URLs are resolved relative to prisma/ when using schema,
  // or cwd depending on invocation. Ensure both parent directory candidates exist safely.
  const prismaRelative = path.resolve(/*turbopackIgnore: true*/ process.cwd(), "prisma", filePart);
  const cwdRelative = path.resolve(/*turbopackIgnore: true*/ process.cwd(), filePart);
  return fs.existsSync(/*turbopackIgnore: true*/ path.dirname(prismaRelative))
    ? prismaRelative
    : cwdRelative;
}

function ensureDatabaseDirectoryExists(): void {
  const dbPath = resolveSqliteFilePath();
  if (!dbPath) return;
  const dir = path.dirname(dbPath);
  try {
    if (!fs.existsSync(/*turbopackIgnore: true*/ dir)) {
      fs.mkdirSync(/*turbopackIgnore: true*/ dir, { recursive: true });
    }
  } catch (err) {
    console.warn("[SQLite Bootstrap] Could not create DB parent dir:", err);
  }
}

interface MigrationFile {
  name: string;
  sql: string;
}

function loadMigrationFilesFromDisk(): MigrationFile[] {
  const candidateRoots = [
    path.resolve(process.cwd(), "prisma", "migrations"),
    path.resolve(process.cwd(), "migrations"),
  ];
  if (process.platform === "win32") {
    candidateRoots.push("C:\\UAS\\app\\prisma\\migrations");
  }

  for (const root of candidateRoots) {
    try {
      if (!fs.existsSync(/*turbopackIgnore: true*/ root)) continue;
      const entries = fs
        .readdirSync(/*turbopackIgnore: true*/ root, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort(); // chronological order (YYYYMMDDHHMMSS_name)

      const migrations: MigrationFile[] = [];
      for (const dirName of entries) {
        const sqlFile = path.join(root, dirName, "migration.sql");
        if (fs.existsSync(/*turbopackIgnore: true*/ sqlFile)) {
          const sql = fs.readFileSync(/*turbopackIgnore: true*/ sqlFile, "utf8");
          if (sql.trim().length > 0) {
            migrations.push({ name: dirName, sql });
          }
        }
      }
      if (migrations.length > 0) {
        return migrations;
      }
    } catch {
      // Try next candidate
    }
  }

  // Zero-dependency embedded fallback compiled directly into the standalone bundle
  return [
    {
      name: INITIAL_MIGRATION_NAME,
      sql: EMBEDDED_SQLITE_MIGRATION_SQL,
    },
  ];
}

export function splitSqlStatements(rawSql: string): string[] {
  // Strip UTF-8 BOM if present
  const clean = rawSql.replace(/^\uFEFF/, "");
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let inLineComment = false;
  let inBlockComment = false;
  let dollarTag: string | null = null;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = i + 1 < clean.length ? clean[i + 1] : "";

    if (inLineComment) {
      current += ch;
      if (ch === "\n") inLineComment = false;
      continue;
    }

    if (inBlockComment) {
      current += ch;
      if (ch === "*" && next === "/") {
        current += "/";
        i++;
        inBlockComment = false;
      }
      continue;
    }

    if (dollarTag !== null) {
      if (ch === "$" && clean.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length - 1;
        dollarTag = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += "'";
          i++;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '"') {
        if (next === '"') {
          current += '"';
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      current += "--";
      i++;
      continue;
    }

    if (ch === "/" && next === "*") {
      inBlockComment = true;
      current += "/*";
      i++;
      continue;
    }

    if (ch === "$") {
      const rest = clean.slice(i);
      const tagMatch = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tagMatch) {
        dollarTag = tagMatch[0];
        current += dollarTag;
        i += dollarTag.length - 1;
        continue;
      }
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }

    if (ch === ";") {
      const stmt = current.trim();
      if (stmt) statements.push(stmt);
      current = "";
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function stripLeadingSqlComments(stmt: string): string {
  let s = stmt.trim();
  for (; ;) {
    if (s.startsWith("--")) {
      const nl = s.indexOf("\n");
      if (nl < 0) return "";
      s = s.slice(nl + 1).trim();
      continue;
    }
    if (s.startsWith("/*")) {
      const end = s.indexOf("*/");
      if (end < 0) return "";
      s = s.slice(end + 2).trim();
      continue;
    }
    break;
  }
  return s;
}

const SQLITE_RESERVED_BUILTIN_TYPES = new Set([
  "TEXT",
  "INTEGER",
  "INT",
  "BIGINT",
  "SMALLINT",
  "REAL",
  "FLOAT",
  "DOUBLE",
  "DECIMAL",
  "NUMERIC",
  "BOOLEAN",
  "DATETIME",
  "DATE",
  "TIME",
  "BLOB",
  "SERIAL",
  "BIGSERIAL",
  "SMALLSERIAL",
]);

function mapUnquotedSqlSegments(sql: string, transform: (unquoted: string) => string): string {
  const parts: string[] = [];
  let buf = "";
  let inSingle = false;
  let inDouble = false;

  const flushUnquoted = () => {
    if (buf) {
      parts.push(transform(buf));
      buf = "";
    }
  };

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = i + 1 < sql.length ? sql[i + 1] : "";

    if (!inDouble && ch === "'") {
      if (!inSingle) {
        flushUnquoted();
        inSingle = true;
        buf = "'";
      } else {
        buf += "'";
        if (next === "'") {
          buf += "'";
          i++;
        } else {
          parts.push(buf);
          buf = "";
          inSingle = false;
        }
      }
      continue;
    }

    if (!inSingle && ch === '"') {
      if (!inDouble) {
        flushUnquoted();
        inDouble = true;
        buf = '"';
      } else {
        buf += '"';
        if (next === '"') {
          buf += '"';
          i++;
        } else {
          parts.push(buf);
          buf = "";
          inDouble = false;
        }
      }
      continue;
    }

    buf += ch;
  }

  if (inSingle || inDouble) {
    parts.push(buf);
  } else {
    flushUnquoted();
  }
  return parts.join("");
}

/**
 * Splits PostgreSQL multi-clause `ALTER TABLE "T" ADD COLUMN ..., ADD COLUMN ..., ALTER COLUMN ...`
 * statements into single-action `ALTER TABLE` statements so SQLite can apply each `ADD COLUMN`
 * individually while PostgreSQL-only clauses (e.g., `ALTER COLUMN`) are dropped safely.
 */
export function expandAlterTableClausesForSqlite(rawStmt: string): string[] {
  const s = stripLeadingSqlComments(rawStmt);
  if (!s) return [];

  const match = s.match(
    /^(ALTER\s+TABLE)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?((?:"[^"]+"\s*\.\s*|[A-Za-z_][A-Za-z0-9_]*\s*\.\s*)?(?:"[^"]+"|[A-Za-z_][A-Za-z0-9_]*))\s+([\s\S]+)$/i
  );
  if (!match) return [s];

  const prefix = `ALTER TABLE ${match[2].replace(/\s+/g, "")}`;
  const actionsBody = match[3];
  const clauses: string[] = [];
  let current = "";
  let parenDepth = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < actionsBody.length; i++) {
    const ch = actionsBody[i];
    const next = i + 1 < actionsBody.length ? actionsBody[i + 1] : "";

    if (!inDouble && ch === "'") {
      current += ch;
      if (inSingle && next === "'") {
        current += "'";
        i++;
      } else {
        inSingle = !inSingle;
      }
      continue;
    }
    if (!inSingle && ch === '"') {
      current += ch;
      if (inDouble && next === '"') {
        current += '"';
        i++;
      } else {
        inDouble = !inDouble;
      }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === "(") parenDepth++;
      else if (ch === ")" && parenDepth > 0) parenDepth--;
      else if (ch === "," && parenDepth === 0) {
        const trimmed = current.trim();
        if (trimmed) clauses.push(trimmed);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) clauses.push(tail);

  if (
    clauses.length <= 1 ||
    !clauses.every((c) => /^(?:ADD|DROP|ALTER|RENAME|OWNER|ENABLE|DISABLE|(?:NO\s+)?FORCE)\b/i.test(c))
  ) {
    return [s];
  }

  return clauses.map((c) => `${prefix} ${c.replace(/^ADD\s+(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\s+/i, "ADD COLUMN ")}`);
}

/**
 * Converts a single PostgreSQL DDL/DML statement into a SQLite-compatible statement,
 * or returns `null` when the statement is PostgreSQL-only (SCHEMA, POLICY, RLS, GRANT,
 * REVOKE, TYPE/ENUM, DO $$, CONSTRAINT-altering DDL, etc.).
 */
export function sanitizePostgresStatementForSqlite(rawStmt: string): string | null {
  const s = stripLeadingSqlComments(rawStmt);
  if (!s) return null;

  // Skip PostgreSQL-only administrative, RLS, enum, function, trigger, and constraint statements
  if (
    /^(?:CREATE|ALTER|DROP)\s+SCHEMA\b/i.test(s) ||
    /^(?:CREATE|ALTER|DROP)\s+POLICY\b/i.test(s) ||
    /^(?:CREATE|ALTER|DROP)\s+TYPE\b/i.test(s) ||
    /^(?:CREATE|DROP)\s+EXTENSION\b/i.test(s) ||
    /^(?:CREATE|ALTER|DROP)\s+ROLE\b/i.test(s) ||
    /^(?:CREATE(?:\s+OR\s+REPLACE)?|DROP)\s+FUNCTION\b/i.test(s) ||
    /^(?:CREATE|DROP)\s+TRIGGER\b/i.test(s) ||
    /^(?:CREATE|DROP)\s+(?:CONSTRAINT\s+)?TRIGGER\b/i.test(s) ||
    /^DO\s+\$/i.test(s) ||
    /^(?:GRANT|REVOKE)\b/i.test(s) ||
    /^COMMENT\s+ON\b/i.test(s) ||
    /^SET\b/i.test(s) ||
    /^SELECT\s+pg_catalog\.set_config\b/i.test(s) ||
    /^ALTER\s+TABLE\b[\s\S]*\b(?:ENABLE|DISABLE|NO\s+FORCE|FORCE)\s+ROW\s+LEVEL\s+SECURITY\b/i.test(s) ||
    /^ALTER\s+TABLE\b[\s\S]*\b(?:ADD|DROP)\s+CONSTRAINT\b/i.test(s) ||
    /^ALTER\s+TABLE\b[\s\S]*\bALTER\s+COLUMN\b/i.test(s) ||
    /^ALTER\s+TABLE\b[\s\S]*\bOWNER\s+TO\b/i.test(s)
  ) {
    return null;
  }

  let out = s
    // Strip explicit public schema prefixes
    .replace(/"public"\./g, "")
    .replace(/\bpublic\.(?="[A-Za-z_])/g, "")
    // SQLite ALTER TABLE ADD COLUMN does not accept IF NOT EXISTS
    .replace(/^(ALTER\s+TABLE\s+\S+\s+ADD\s+(?:COLUMN\s+)?)IF\s+NOT\s+EXISTS\s+/i, "$1")
    // Strip PostgreSQL type casts such as 'VIEWER'::"Role" or '{}'::jsonb
    .replace(/::"[A-Za-z0-9_]+"/g, "")
    .replace(/::[a-zA-Z0-9_]+(?:\[\])?/g, "")
    // Convert quoted enum/custom type references on columns: "col" "Role" -> "col" TEXT
    .replace(/("[^"]+"\s+)"([A-Za-z_][A-Za-z0-9_]*)"/g, (match, colPart: string, typeName: string) => {
      return SQLITE_RESERVED_BUILTIN_TYPES.has(typeName.toUpperCase())
        ? match
        : `${colPart}TEXT`;
    });

  // Transform unquoted PostgreSQL DDL type keywords/clauses only (never mutate quoted column names like "timestamp")
  out = mapUnquotedSqlSegments(out, (seg) =>
    seg
      .replace(/\bUSING\s+(?:BTREE|HASH|GIN|GIST|SPGIST|BRIN)\b/gi, "")
      .replace(/\bTIMESTAMPTZ\b/gi, "DATETIME")
      .replace(
        /\bTIMESTAMP\b(?:\s*\(\s*\d+\s*\))?(?:\s+(?:WITH|WITHOUT)\s+TIME\s+ZONE)?/gi,
        "DATETIME"
      )
      .replace(/\b(?:DECIMAL|NUMERIC)\b\s*\(\s*\d+\s*,\s*\d+\s*\)/gi, "DECIMAL")
      .replace(/\bDOUBLE\s+PRECISION\b/gi, "REAL")
      .replace(/\bFLOAT8\b/gi, "REAL")
      .replace(/\bJSONB?\b/gi, "TEXT")
      .replace(/\bBYTEA\b/gi, "BLOB")
  );

  // Handle SERIAL / BIGSERIAL primary keys in CREATE TABLE
  if (/^CREATE\s+TABLE\b/i.test(out)) {
    const serialCols: string[] = [];
    out = out.replace(
      /"([A-Za-z_][A-Za-z0-9_]*)"\s+(?:BIG|SMALL)?SERIAL\s+NOT\s+NULL/gi,
      (_match, colName: string) => {
        serialCols.push(colName);
        return `"${colName}" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT`;
      }
    );

    for (const colName of serialCols) {
      const esc = colName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(
        new RegExp(
          `,?\\s*(?:CONSTRAINT\\s+"[^"]+"\\s+)?PRIMARY\\s+KEY\\s*\\(\\s*"${esc}"\\s*\\)`,
          "gi"
        ),
        ""
      );
    }

    // Remove any trailing comma left directly before the closing parenthesis of CREATE TABLE
    out = out.replace(/,(\s*\))$/m, "$1");
  }

  return makeStatementIdempotent(out);
}

export function prepareSqliteMigrationStatements(rawSql: string): string[] {
  const rawStatements = splitSqlStatements(rawSql);
  const prepared: string[] = [];
  for (const raw of rawStatements) {
    for (const expanded of expandAlterTableClausesForSqlite(raw)) {
      const sanitized = sanitizePostgresStatementForSqlite(expanded);
      if (sanitized) prepared.push(sanitized);
    }
  }
  return prepared;
}

function makeStatementIdempotent(stmt: string): string {
  return stmt
    .replace(/^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/i, "CREATE TABLE IF NOT EXISTS ")
    .replace(
      /^CREATE\s+UNIQUE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS)/i,
      "CREATE UNIQUE INDEX IF NOT EXISTS "
    )
    .replace(/^CREATE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS)/i, "CREATE INDEX IF NOT EXISTS ");
}

async function applyMigrationsIfNeeded(missingCoreTables: boolean): Promise<void> {
  // Ensure _prisma_migrations tracking table exists
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "checksum" TEXT NOT NULL,
      "finished_at" DATETIME,
      "migration_name" TEXT NOT NULL,
      "logs" TEXT,
      "rolled_back_at" DATETIME,
      "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    )
  `);

  const appliedRows = await prisma.$queryRawUnsafe<Array<{ migration_name: string }>>(
    `SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL`
  );
  const appliedSet = new Set(appliedRows.map((r) => r.migration_name));
  const migrations = loadMigrationFilesFromDisk();

  for (const migration of migrations) {
    if (!missingCoreTables && appliedSet.has(migration.name)) {
      continue;
    }

    const statements = prepareSqliteMigrationStatements(migration.sql);
    let appliedSteps = 0;

    for (const idempotentStmt of statements) {
      try {
        await prisma.$executeRawUnsafe(idempotentStmt);
        appliedSteps++;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        // Ignore already-exists errors during idempotent self-healing
        if (
          msg.includes("already exists") ||
          msg.includes("duplicate column name")
        ) {
          appliedSteps++;
          continue;
        }
        throw err;
      }
    }

    if (!appliedSet.has(migration.name)) {
      const checksum = crypto
        .createHash("sha256")
        .update(migration.sql, "utf8")
        .digest("hex");
      const id = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      await prisma.$executeRawUnsafe(
        `INSERT OR IGNORE INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "started_at", "applied_steps_count") VALUES (?, ?, ?, ?, NULL, ?, ?)`,
        id,
        checksum,
        nowIso,
        migration.name,
        nowIso,
        appliedSteps
      );
      appliedSet.add(migration.name);
    }

    console.log(
      `[SQLite Bootstrap] Applied migration ${migration.name} (${appliedSteps} statements).`
    );
  }
}

async function seedDefaultBaselineRecords(): Promise<void> {
  // 1. EnterpriseProfile (id: "default")
  await prisma.enterpriseProfile.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      legalNameAr: "اسم المنشأة",
      legalNameEn: "Enterprise Name",
      taxNumber: "",
      commercialReg: "",
      currencyCode: "YER",
      isConfigured: false,
      address: "",
      phone: "",
      email: "",
      logoUrl: "/uas-logo.png",
      faviconUrl: null,
      brandColor: "#059669",
      taglineAr: "",
      taglineEn: "",
      showUasLogo: true,
      uasLogoStyle: "official-brand",
      showEnterpriseLogo: false,
      contactPhone: "",
      contactWhatsApp: "",
      contactAddress: "",
    },
  });

  // 2. SystemSettings (id: "default")
  await prisma.systemSettings.upsert({
    where: { id: "default" },
    update: {},
    create: {
      id: "default",
      orgName: "النظام المحاسبي الموحد (UAS Enterprise)",
      logoText: "UAS",
      defaultLang: "ar",
      defaultTheme: "emerald",
      defaultCurrency: "YER",
    },
  });

  // 3. LicenseState (id: "active")
  await prisma.licenseState.upsert({
    where: { id: "active" },
    update: {},
    create: {
      id: "active",
      status: "UNLICENSED",
      seatRegistryJson: "[]",
    },
  });

  // 4. Default Exchange Rates (only if empty)
  const ratesCount = await prisma.currencyRate.count();
  if (ratesCount === 0) {
    await prisma.currencyRate.createMany({
      data: [
        { currencyCode: "YER", rateToYER: 1 },
        { currencyCode: "SAR", rateToYER: 425 },
        { currencyCode: "USD", rateToYER: 1620 },
      ],
    });
  }

  // 5. Complete 6-Generation Chart of Accounts (only if empty)
  const accountCount = await prisma.account.count();
  if (accountCount === 0) {
    const accountIdByCode = new Map<string, string>();
    for (const level of [1, 2, 3, 4, 5, 6] as const) {
      const nodes = STANDARD_COA_NODES.filter((n) => n.level === level);
      for (const node of nodes) {
        const parentId = node.parentCode
          ? (accountIdByCode.get(node.parentCode) ?? null)
          : null;
        const created = await prisma.account.create({
          data: {
            code: node.code,
            nameAr: node.nameAr,
            nameEn: node.nameEn,
            level: node.level,
            type: node.type,
            isPosting: node.isPosting,
            parentCode: node.parentCode,
            parentId,
            generation: node.level,
            isPostable: node.isPosting,
            parentAccountId: parentId,
          },
        });
        accountIdByCode.set(node.code, created.id);
      }
    }

    // 6. Main Cash Vault linked to COA 111101 (only if empty)
    const treasuryCount = await prisma.treasuryAccount.count();
    const cashAccId = accountIdByCode.get("111101");
    if (treasuryCount === 0 && cashAccId) {
      await prisma.treasuryAccount.create({
        data: {
          id: "t1",
          code: "TR-VAULT-YER",
          name: "الصندوق الرئيسي - يمني (Main Cash Vault - YER)",
          nameAr: "الصندوق الرئيسي - يمني",
          nameEn: "Main Cash Vault - YER",
          type: "VAULT",
          providerNameAr: "الخزينة النقدية الرئيسية",
          providerNameEn: "Main Cash Vault",
          accountHolderName: "الإدارة المالية",
          accountNumber: "CASH-01",
          branchOrAgent: "المركز الرئيسي",
          transferFeePercent: 0,
          dailyLimit: 0,
          isDefaultReceipts: true,
          isDefaultPayments: true,
          isActive: true,
          accountId: cashAccId,
          currency: "YER",
          currencyCode: "YER",
          balance: 0,
          balanceYER: 0,
        },
      });
    }
  }

  // 7. Initial ImmutableAuditLog entry (only if empty)
  const auditCount = await prisma.immutableAuditLog.count();
  if (auditCount === 0) {
    const nowStr = new Date().toISOString().slice(0, 16).replace("T", " ");
    const hash =
      "SHA256-" +
      crypto
        .createHash("sha256")
        .update("UAS-ZERO-BASELINE-2026")
        .digest("hex")
        .slice(0, 12)
        .toUpperCase();

    await prisma.immutableAuditLog.create({
      data: {
        id: "aud-zero-init",
        timestamp: nowStr,
        userId: "u1",
        userDisplay: "مدير النظام العام (SUPER_ADMIN)",
        userRole: "SUPER_ADMIN",
        actionType: "تهيئة النظام المحاسبي (وضع البداية الصفرية)",
        entityReference: "COA-6GEN-ZERO",
        details:
          "تم تهيئة شجرة الحسابات سداسية الأجيال (6-Generation COA) والصندوق الرئيسي (0.00) بنجاح عبر التهيئة الذاتية.",
        sha256Hash: hash,
      },
    });
  }
}

async function ensureAdditiveColumns(client: {
  $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<unknown>;
}): Promise<void> {
  const specs: Array<{ table: string; columns: Array<{ name: string; ddl: string }> }> = [
    {
      table: "EnterpriseProfile",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "tenantSlug" TEXT' },
        {
          name: "welcomeNoticeAr",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "welcomeNoticeAr" TEXT NOT NULL DEFAULT \'\'',
        },
        {
          name: "welcomeNoticeEn",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "welcomeNoticeEn" TEXT NOT NULL DEFAULT \'\'',
        },
        {
          name: "supportEmail",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "supportEmail" TEXT NOT NULL DEFAULT \'\'',
        },
        {
          name: "faviconUrl",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "faviconUrl" TEXT',
        },
        {
          name: "taglineAr",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "taglineAr" TEXT NOT NULL DEFAULT \'\'',
        },
        {
          name: "taglineEn",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "taglineEn" TEXT NOT NULL DEFAULT \'\'',
        },
        {
          name: "whiteLabelEnabled",
          ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "whiteLabelEnabled" INTEGER NOT NULL DEFAULT 0',
        },
        { name: "brandDisplayNameAr", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "brandDisplayNameAr" TEXT' },
        { name: "brandDisplayNameEn", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "brandDisplayNameEn" TEXT' },
        { name: "brandShortMark", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "brandShortMark" TEXT' },
        { name: "primaryColor", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "primaryColor" TEXT' },
        { name: "accentColor", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "accentColor" TEXT' },
        { name: "surfaceThemeDefault", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "surfaceThemeDefault" TEXT' },
        { name: "logoLightUrl", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "logoLightUrl" TEXT' },
        { name: "logoDarkUrl", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "logoDarkUrl" TEXT' },
        { name: "loginBannerUrl", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "loginBannerUrl" TEXT' },
        { name: "loginHeadlineAr", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "loginHeadlineAr" TEXT' },
        { name: "loginHeadlineEn", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "loginHeadlineEn" TEXT' },
        { name: "loginSubtitleAr", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "loginSubtitleAr" TEXT' },
        { name: "loginSubtitleEn", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "loginSubtitleEn" TEXT' },
        { name: "footerCopyrightAr", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "footerCopyrightAr" TEXT' },
        { name: "footerCopyrightEn", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "footerCopyrightEn" TEXT' },
        { name: "documentFooterNoteAr", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "documentFooterNoteAr" TEXT' },
        { name: "documentFooterNoteEn", ddl: 'ALTER TABLE "EnterpriseProfile" ADD COLUMN "documentFooterNoteEn" TEXT' },
      ],
    },
    {
      table: "SystemSettings",
      columns: [
        {
          name: "autoSyncEnabled",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "autoSyncEnabled" INTEGER NOT NULL DEFAULT 1',
        },
        {
          name: "autoSyncIntervalSec",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "autoSyncIntervalSec" INTEGER NOT NULL DEFAULT 60',
        },
        {
          name: "defaultDeviceSyncMode",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "defaultDeviceSyncMode" TEXT NOT NULL DEFAULT \'AUTO\'',
        },
        {
          name: "requireDeviceApproval",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "requireDeviceApproval" INTEGER NOT NULL DEFAULT 0',
        },
        {
          name: "tenantAdminConfigJson",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "tenantAdminConfigJson" TEXT NOT NULL DEFAULT \'{}\'',
        },
        {
          name: "enforceThreeWayMatch",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "enforceThreeWayMatch" INTEGER NOT NULL DEFAULT 1',
        },
        {
          name: "threeWayTolerancePct",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "threeWayTolerancePct" REAL NOT NULL DEFAULT 0',
        },
        {
          name: "threeWayToleranceAmount",
          ddl: 'ALTER TABLE "SystemSettings" ADD COLUMN "threeWayToleranceAmount" REAL NOT NULL DEFAULT 0.01',
        },
      ],
    },
    {
      table: "JournalEntry",
      columns: [
        {
          name: "isReversed",
          ddl: 'ALTER TABLE "JournalEntry" ADD COLUMN "isReversed" INTEGER NOT NULL DEFAULT 0',
        },
        {
          name: "reversedByEntryId",
          ddl: 'ALTER TABLE "JournalEntry" ADD COLUMN "reversedByEntryId" TEXT',
        },
      ],
    },
    {
      table: "GoodsReceipt",
      columns: [
        { name: "warehouseId", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "warehouseId" TEXT' },
        { name: "journalEntryId", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "journalEntryId" TEXT' },
        { name: "itemsJson", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "itemsJson" TEXT' },
      ],
    },
    {
      table: "VendorBill",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "billType", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "billType" TEXT NOT NULL DEFAULT \'BILL\'' },
        { name: "originalBillId", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "originalBillId" TEXT' },
        { name: "allocationsJson", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "allocationsJson" TEXT' },
        { name: "unappliedAmount", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "unappliedAmount" REAL NOT NULL DEFAULT 0' },
        { name: "subTotal", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "subTotal" REAL NOT NULL DEFAULT 0' },
        { name: "taxAmount", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "taxAmount" REAL NOT NULL DEFAULT 0' },
        { name: "whtAmount", ddl: 'ALTER TABLE "VendorBill" ADD COLUMN "whtAmount" REAL NOT NULL DEFAULT 0' },
      ],
    },
    {
      table: "PaymentVoucher",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "PaymentVoucher" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "allocationsJson", ddl: 'ALTER TABLE "PaymentVoucher" ADD COLUMN "allocationsJson" TEXT' },
        { name: "unappliedAmount", ddl: 'ALTER TABLE "PaymentVoucher" ADD COLUMN "unappliedAmount" REAL NOT NULL DEFAULT 0' },
      ],
    },
    {
      table: "Customer",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "Customer" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "pricingTier", ddl: 'ALTER TABLE "Customer" ADD COLUMN "pricingTier" TEXT NOT NULL DEFAULT \'WHOLESALE\'' },
      ],
    },
    {
      table: "WhatsAppOutboxMessage",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "idempotencyKey", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "idempotencyKey" TEXT' },
        { name: "direction", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "direction" TEXT NOT NULL DEFAULT \'OUTBOUND\'' },
        { name: "externalMessageId", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "externalMessageId" TEXT' },
        { name: "retryCount", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "retryCount" INTEGER NOT NULL DEFAULT 0' },
        { name: "lastError", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "lastError" TEXT' },
        { name: "deliveredAt", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "deliveredAt" DATETIME' },
        { name: "readAt", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "readAt" DATETIME' },
        { name: "mediaUrl", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "mediaUrl" TEXT' },
        { name: "metadataJson", ddl: 'ALTER TABLE "WhatsAppOutboxMessage" ADD COLUMN "metadataJson" TEXT NOT NULL DEFAULT \'{}\'' },
      ],
    },
    {
      table: "SalesInvoice",
      columns: [
        { name: "invoiceType", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "invoiceType" TEXT NOT NULL DEFAULT \'INVOICE\'' },
        { name: "originalInvoiceId", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "originalInvoiceId" TEXT' },
        { name: "dueDate", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "dueDate" DATETIME' },
        { name: "subTotal", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "subTotal" REAL NOT NULL DEFAULT 0' },
        { name: "taxAmount", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "taxAmount" REAL NOT NULL DEFAULT 0' },
        { name: "whtAmount", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "whtAmount" REAL NOT NULL DEFAULT 0' },
        { name: "cogsJournalEntryId", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "cogsJournalEntryId" TEXT' },
        { name: "tenantSlug", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "allocationsJson", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "allocationsJson" TEXT' },
        { name: "unappliedAmount", ddl: 'ALTER TABLE "SalesInvoice" ADD COLUMN "unappliedAmount" REAL NOT NULL DEFAULT 0' },
      ],
    },
    {
      table: "ReceiptVoucher",
      columns: [
        { name: "allocationsJson", ddl: 'ALTER TABLE "ReceiptVoucher" ADD COLUMN "allocationsJson" TEXT' },
        { name: "unappliedAmount", ddl: 'ALTER TABLE "ReceiptVoucher" ADD COLUMN "unappliedAmount" REAL NOT NULL DEFAULT 0' },
        { name: "referenceNumber", ddl: 'ALTER TABLE "ReceiptVoucher" ADD COLUMN "referenceNumber" TEXT' },
        { name: "tenantSlug", ddl: 'ALTER TABLE "ReceiptVoucher" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "linkedPaymentReceiptId", ddl: 'ALTER TABLE "ReceiptVoucher" ADD COLUMN "linkedPaymentReceiptId" TEXT' },
      ],
    },
    {
      table: "InventoryLot",
      columns: [
        { name: "itemId", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "itemId" TEXT' },
        { name: "warehouseId", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "warehouseId" TEXT' },
        { name: "receivedDate", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "receivedDate" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP' },
        { name: "batchCode", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "batchCode" TEXT' },
        { name: "supplierBatchCode", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "supplierBatchCode" TEXT' },
        { name: "manufacturedAt", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "manufacturedAt" TEXT' },
        { name: "expiresAt", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "expiresAt" TEXT' },
        { name: "whZone", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "whZone" TEXT' },
        { name: "zoneLocation", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "zoneLocation" TEXT' },
        { name: "zoneBin", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "zoneBin" TEXT' },
        { name: "shipmentRef", ddl: 'ALTER TABLE "InventoryLot" ADD COLUMN "shipmentRef" TEXT' },
      ],
    },
    {
      table: "OperatingExpense",
      columns: [
        { name: "taxCodeId", ddl: 'ALTER TABLE "OperatingExpense" ADD COLUMN "taxCodeId" TEXT' },
        { name: "netAmount", ddl: 'ALTER TABLE "OperatingExpense" ADD COLUMN "netAmount" REAL NOT NULL DEFAULT 0' },
        { name: "taxAmount", ddl: 'ALTER TABLE "OperatingExpense" ADD COLUMN "taxAmount" REAL NOT NULL DEFAULT 0' },
        { name: "whtAmount", ddl: 'ALTER TABLE "OperatingExpense" ADD COLUMN "whtAmount" REAL NOT NULL DEFAULT 0' },
        { name: "documentStatus", ddl: 'ALTER TABLE "OperatingExpense" ADD COLUMN "documentStatus" TEXT NOT NULL DEFAULT \'POSTED\'' },
      ],
    },
    {
      table: "WorkerWageEntry",
      columns: [
        { name: "documentStatus", ddl: 'ALTER TABLE "WorkerWageEntry" ADD COLUMN "documentStatus" TEXT NOT NULL DEFAULT \'POSTED\'' },
      ],
    },
    {
      table: "TenantDevice",
      columns: [
        { name: "activationKey", ddl: 'ALTER TABLE "TenantDevice" ADD COLUMN "activationKey" TEXT' },
      ],
    },
    {
      table: "User",
      columns: [
        { name: "displayName", ddl: 'ALTER TABLE "User" ADD COLUMN "displayName" TEXT' },
        { name: "phone", ddl: 'ALTER TABLE "User" ADD COLUMN "phone" TEXT' },
        { name: "isActive", ddl: 'ALTER TABLE "User" ADD COLUMN "isActive" INTEGER NOT NULL DEFAULT 1' },
        { name: "archivedAt", ddl: 'ALTER TABLE "User" ADD COLUMN "archivedAt" DATETIME' },
        { name: "avatarUrl", ddl: 'ALTER TABLE "User" ADD COLUMN "avatarUrl" TEXT' },
        { name: "avatarColor", ddl: 'ALTER TABLE "User" ADD COLUMN "avatarColor" TEXT NOT NULL DEFAULT \'#059669\'' },
        { name: "preferredLang", ddl: 'ALTER TABLE "User" ADD COLUMN "preferredLang" TEXT NOT NULL DEFAULT \'ar\'' },
        { name: "preferredCurrency", ddl: 'ALTER TABLE "User" ADD COLUMN "preferredCurrency" TEXT NOT NULL DEFAULT \'YER\'' },
        { name: "preferredTheme", ddl: 'ALTER TABLE "User" ADD COLUMN "preferredTheme" TEXT NOT NULL DEFAULT \'emerald\'' },
        { name: "defaultModule", ddl: 'ALTER TABLE "User" ADD COLUMN "defaultModule" TEXT' },
        { name: "lastLoginAt", ddl: 'ALTER TABLE "User" ADD COLUMN "lastLoginAt" DATETIME' },
        { name: "useCustomPermissions", ddl: 'ALTER TABLE "User" ADD COLUMN "useCustomPermissions" INTEGER NOT NULL DEFAULT 0' },
        { name: "customAllowedGroups", ddl: 'ALTER TABLE "User" ADD COLUMN "customAllowedGroups" TEXT NOT NULL DEFAULT \'[]\'' },
        { name: "customPermissionsJson", ddl: 'ALTER TABLE "User" ADD COLUMN "customPermissionsJson" TEXT NOT NULL DEFAULT \'{}\'' },
        { name: "mustChangePassword", ddl: 'ALTER TABLE "User" ADD COLUMN "mustChangePassword" INTEGER NOT NULL DEFAULT 0' },
        { name: "passwordUpdatedAt", ddl: 'ALTER TABLE "User" ADD COLUMN "passwordUpdatedAt" DATETIME' },
        { name: "assignedProjects", ddl: 'ALTER TABLE "User" ADD COLUMN "assignedProjects" TEXT NOT NULL DEFAULT \'[]\'' },
      ],
    },
    {
      table: "ClientGoodsRequest",
      columns: [
        { name: "linkedSalesRecordId", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "linkedSalesRecordId" TEXT' },
        { name: "linkedDraftId", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "linkedDraftId" TEXT' },
        { name: "creditPaidPlanned", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "creditPaidPlanned" DECIMAL NOT NULL DEFAULT 0' },
        { name: "debitPlanned", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "debitPlanned" DECIMAL NOT NULL DEFAULT 0' },
        { name: "approvedByUserId", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "approvedByUserId" TEXT' },
        { name: "approvedByName", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "approvedByName" TEXT' },
        { name: "approvedAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "approvedAt" DATETIME' },
        { name: "reviewerRemarks", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "reviewerRemarks" TEXT' },
        { name: "amendmentDiffJson", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "amendmentDiffJson" TEXT NOT NULL DEFAULT \'[]\'' },
        { name: "beforeSnapshotJson", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "beforeSnapshotJson" TEXT' },
        { name: "afterSnapshotJson", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "afterSnapshotJson" TEXT' },
        { name: "revisionNumber", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "revisionNumber" INTEGER NOT NULL DEFAULT 1' },
        { name: "returnedToClientAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "returnedToClientAt" DATETIME' },
        { name: "returnedByUserId", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "returnedByUserId" TEXT' },
        { name: "returnedByName", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "returnedByName" TEXT' },
        { name: "clientResponseStatus", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "clientResponseStatus" TEXT' },
        { name: "clientResponseNote", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "clientResponseNote" TEXT' },
        { name: "clientRespondedAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "clientRespondedAt" DATETIME' },
        { name: "sectorType", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "sectorType" TEXT NOT NULL DEFAULT \'HARVEST\'' },
        { name: "submissionType", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "submissionType" TEXT NOT NULL DEFAULT \'catalog_order\'' },
        { name: "isArchived", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "isArchived" BOOLEAN NOT NULL DEFAULT false' },
        { name: "archivedAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "archivedAt" DATETIME' },
        { name: "archivedBy", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "archivedBy" TEXT' },
        { name: "isArchivedByClient", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "isArchivedByClient" BOOLEAN NOT NULL DEFAULT false' },
        { name: "archivedByClientAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "archivedByClientAt" DATETIME' },
        { name: "isHiddenByClient", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "isHiddenByClient" BOOLEAN NOT NULL DEFAULT false' },
        { name: "hiddenByClientAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "hiddenByClientAt" DATETIME' },
        { name: "isHiddenByStaff", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "isHiddenByStaff" BOOLEAN NOT NULL DEFAULT false' },
        { name: "hiddenByStaffAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "hiddenByStaffAt" DATETIME' },
        { name: "tenantSlug", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
      ],
    },
    {
      table: "ClientGoodsRequestLine",
      columns: [
        { name: "catalogBoardItemId", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "catalogBoardItemId" TEXT' },
        { name: "saleMode", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "saleMode" TEXT NOT NULL DEFAULT \'BULK\'' },
        { name: "variantId", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "variantId" TEXT' },
        { name: "optionValuesJson", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "optionValuesJson" TEXT NOT NULL DEFAULT \'{}\'' },
        { name: "multiplierToBase", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "multiplierToBase" DECIMAL NOT NULL DEFAULT 1' },
        { name: "baseQty", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "baseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "appliedOfferId", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "appliedOfferId" TEXT' },
        { name: "discountTotal", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "discountTotal" DECIMAL NOT NULL DEFAULT 0' },
        { name: "bonusQty", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "bonusQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "deliveredQty", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "deliveredQty" DECIMAL' },
      ],
    },
    {
      table: "ClientGoodsRequest",
      columns: [
        { name: "fulfillmentPreference", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "fulfillmentPreference" TEXT NOT NULL DEFAULT \'branch_pickup\'' },
        { name: "requestedDeliveryDate", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "requestedDeliveryDate" TEXT' },
        { name: "deliveryAddress", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "deliveryAddress" TEXT' },
        { name: "lifecycleStatus", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "lifecycleStatus" TEXT NOT NULL DEFAULT \'submitted\'' },
        { name: "submittedAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "submittedAt" DATETIME' },
        { name: "dispatchedAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "dispatchedAt" DATETIME' },
        { name: "deliveredAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "deliveredAt" DATETIME' },
        { name: "podConfirmedAt", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "podConfirmedAt" DATETIME' },
        { name: "podConfirmedByName", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "podConfirmedByName" TEXT' },
        { name: "podOutcome", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "podOutcome" TEXT' },
        { name: "podNotes", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "podNotes" TEXT' },
      ],
    },
    {
      table: "InventoryItem",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "brand", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "brand" TEXT' },
        { name: "subCategory", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "subCategory" TEXT' },
        { name: "tagsJson", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "tagsJson" TEXT NOT NULL DEFAULT \'[]\'' },
        { name: "substituteItemIdsJson", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "substituteItemIdsJson" TEXT NOT NULL DEFAULT \'[]\'' },
        { name: "sectorType", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "sectorType" TEXT NOT NULL DEFAULT \'COMMERCIAL\'' },
        { name: "producerCompany", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "producerCompany" TEXT' },
        { name: "countryOfOrigin", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "countryOfOrigin" TEXT' },
        { name: "productionDate", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "productionDate" TEXT' },
        { name: "expiryDate", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "expiryDate" TEXT' },
        { name: "trackBatchOrLot", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "trackBatchOrLot" BOOLEAN NOT NULL DEFAULT false' },
        { name: "trackExpiry", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "trackExpiry" BOOLEAN NOT NULL DEFAULT false' },
        { name: "status", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "status" TEXT NOT NULL DEFAULT \'ACTIVE\'' },
        { name: "minOrderQty", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "minOrderQty" DECIMAL NOT NULL DEFAULT 1' },
        { name: "stepQty", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "stepQty" DECIMAL NOT NULL DEFAULT 1' },
        { name: "allowBulk", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "allowBulk" BOOLEAN NOT NULL DEFAULT true' },
        { name: "allowPartial", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "allowPartial" BOOLEAN NOT NULL DEFAULT true' },
        { name: "dispatchCost", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "dispatchCost" DECIMAL NOT NULL DEFAULT 0' },
        { name: "taxRate", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "taxRate" DECIMAL NOT NULL DEFAULT 0' },
        { name: "imageUrl", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "imageUrl" TEXT' },
        { name: "mediaGalleryJson", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "mediaGalleryJson" TEXT NOT NULL DEFAULT \'[]\'' },
        { name: "shortVideoUrl", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "shortVideoUrl" TEXT' },
        { name: "videoPosterUrl", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "videoPosterUrl" TEXT' },
        { name: "videoDurationSec", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "videoDurationSec" REAL' },
        { name: "whZone", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "whZone" TEXT' },
        { name: "zoneLocation", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "zoneLocation" TEXT' },
        { name: "zoneBin", ddl: 'ALTER TABLE "InventoryItem" ADD COLUMN "zoneBin" TEXT' },
      ],
    },
    {
      table: "ItemUnitConversion",
      columns: [
        { name: "unitCode", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "unitCode" TEXT' },
        { name: "unitName", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "unitName" TEXT' },
        { name: "multiplierToBase", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "multiplierToBase" DECIMAL NOT NULL DEFAULT 1' },
        { name: "allowBulk", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "allowBulk" BOOLEAN NOT NULL DEFAULT true' },
        { name: "allowPartial", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "allowPartial" BOOLEAN NOT NULL DEFAULT false' },
        { name: "bulkUnitPrice", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "bulkUnitPrice" DECIMAL' },
        { name: "partialUnitPrice", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "partialUnitPrice" DECIMAL' },
        { name: "minOrderQty", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "minOrderQty" DECIMAL NOT NULL DEFAULT 1' },
        { name: "stepQty", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "stepQty" DECIMAL NOT NULL DEFAULT 1' },
        { name: "sortOrder", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0' },
        { name: "isActive", ddl: 'ALTER TABLE "ItemUnitConversion" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true' },
      ],
    },
    {
      table: "StockBalance",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "onHandBaseQty", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "onHandBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "reservedBaseQty", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "reservedBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "outboundStagedBaseQty", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "outboundStagedBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "availableBaseQty", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "availableBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "whZone", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "whZone" TEXT' },
        { name: "zoneLocation", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "zoneLocation" TEXT' },
        { name: "zoneBin", ddl: 'ALTER TABLE "StockBalance" ADD COLUMN "zoneBin" TEXT' },
      ],
    },
    {
      table: "PortalCatalogBoardItem",
      columns: [
        { name: "harvestBatchId", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "harvestBatchId" TEXT' },
        { name: "projectId", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "projectId" TEXT' },
        { name: "harvestName", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "harvestName" TEXT' },
        { name: "sectorType", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "sectorType" TEXT NOT NULL DEFAULT \'HARVEST\'' },
        { name: "categoryGroup", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "categoryGroup" TEXT NOT NULL DEFAULT \'HARVEST\'' },
        { name: "saleMode", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "saleMode" TEXT NOT NULL DEFAULT \'BOTH\'' },
        { name: "producerCompany", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "producerCompany" TEXT' },
        { name: "countryOfOrigin", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "countryOfOrigin" TEXT' },
        { name: "productionDate", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "productionDate" TEXT' },
        { name: "expiryDate", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "expiryDate" TEXT' },
        { name: "taxRate", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "taxRate" DECIMAL NOT NULL DEFAULT 0' },
        { name: "bulkUnitLabel", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "bulkUnitLabel" TEXT' },
        { name: "partialUnitLabel", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "partialUnitLabel" TEXT' },
        { name: "partialUnitPrice", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "partialUnitPrice" DECIMAL NOT NULL DEFAULT 0' },
        { name: "multiplierToBase", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "multiplierToBase" DECIMAL NOT NULL DEFAULT 1' },
        { name: "publishedQty", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "publishedQty" DECIMAL' },
        { name: "remainingQty", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "remainingQty" DECIMAL' },
        { name: "lowStockThreshold", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "lowStockThreshold" DECIMAL NOT NULL DEFAULT 5' },
        { name: "imageUrl", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "imageUrl" TEXT' },
        { name: "mediaGalleryJson", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "mediaGalleryJson" TEXT NOT NULL DEFAULT \'[]\'' },
        { name: "shortVideoUrl", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "shortVideoUrl" TEXT' },
        { name: "videoPosterUrl", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "videoPosterUrl" TEXT' },
        { name: "videoDurationSec", ddl: 'ALTER TABLE "PortalCatalogBoardItem" ADD COLUMN "videoDurationSec" REAL' },
      ],
    },
    {
      table: "ClientPortalAccount",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "globalClientId", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "globalClientId" TEXT' },
        { name: "normalizedPhone", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "normalizedPhone" TEXT NOT NULL DEFAULT \'\'' },
        { name: "normalizedEmail", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "normalizedEmail" TEXT NOT NULL DEFAULT \'\'' },
        { name: "deviceLimit", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "deviceLimit" INTEGER NOT NULL DEFAULT 3' },
        { name: "avatarUrl", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "avatarUrl" TEXT' },
        { name: "avatarColor", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "avatarColor" TEXT NOT NULL DEFAULT \'#059669\'' },
        { name: "mustChangePassword", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "mustChangePassword" INTEGER NOT NULL DEFAULT 0' },
        { name: "passwordUpdatedAt", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "passwordUpdatedAt" DATETIME' },
        { name: "sessionVersion", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 1' },
        { name: "sectorMode", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "sectorMode" TEXT NOT NULL DEFAULT \'INHERIT\'' },
        { name: "suspendedAt", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "suspendedAt" DATETIME' },
        { name: "archivedAt", ddl: 'ALTER TABLE "ClientPortalAccount" ADD COLUMN "archivedAt" DATETIME' },
      ],
    },
    {
      table: "ClientGoodsRequest",
      columns: [
        { name: "returnEditPermissionsJson", ddl: 'ALTER TABLE "ClientGoodsRequest" ADD COLUMN "returnEditPermissionsJson" TEXT NOT NULL DEFAULT \'{}\'' },
      ],
    },
    {
      table: "Vendor",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "Vendor" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
      ],
    },
    {
      table: "PurchaseOrder",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "PurchaseOrder" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "workflowStatus", ddl: 'ALTER TABLE "PurchaseOrder" ADD COLUMN "workflowStatus" TEXT NOT NULL DEFAULT \'po_draft\'' },
        { name: "warehouseId", ddl: 'ALTER TABLE "PurchaseOrder" ADD COLUMN "warehouseId" TEXT' },
        { name: "expectedDate", ddl: 'ALTER TABLE "PurchaseOrder" ADD COLUMN "expectedDate" TEXT' },
        { name: "sentAt", ddl: 'ALTER TABLE "PurchaseOrder" ADD COLUMN "sentAt" DATETIME' },
      ],
    },
    {
      table: "PurchaseOrderItem",
      columns: [
        { name: "itemId", ddl: 'ALTER TABLE "PurchaseOrderItem" ADD COLUMN "itemId" TEXT' },
        { name: "variantId", ddl: 'ALTER TABLE "PurchaseOrderItem" ADD COLUMN "variantId" TEXT' },
        { name: "unitCode", ddl: 'ALTER TABLE "PurchaseOrderItem" ADD COLUMN "unitCode" TEXT' },
        { name: "multiplierToBase", ddl: 'ALTER TABLE "PurchaseOrderItem" ADD COLUMN "multiplierToBase" DECIMAL NOT NULL DEFAULT 1' },
        { name: "orderedBaseQty", ddl: 'ALTER TABLE "PurchaseOrderItem" ADD COLUMN "orderedBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "receivedBaseQty", ddl: 'ALTER TABLE "PurchaseOrderItem" ADD COLUMN "receivedBaseQty" DECIMAL NOT NULL DEFAULT 0' },
      ],
    },
    {
      table: "GoodsReceipt",
      columns: [
        { name: "tenantSlug", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "tenantSlug" TEXT NOT NULL DEFAULT \'default\'' },
        { name: "status", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "status" TEXT NOT NULL DEFAULT \'grn_posted\'' },
        { name: "qualityStatus", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "qualityStatus" TEXT NOT NULL DEFAULT \'PASSED\'' },
        { name: "receivedById", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "receivedById" TEXT' },
        { name: "receivedByName", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "receivedByName" TEXT' },
        { name: "postedAt", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "postedAt" DATETIME' },
        { name: "orderedTotalQty", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "orderedTotalQty" DECIMAL' },
        { name: "receivedTotalQty", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "receivedTotalQty" DECIMAL' },
        { name: "invoicedTotalQty", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "invoicedTotalQty" DECIMAL' },
        { name: "qtyVariance", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "qtyVariance" DECIMAL' },
        { name: "deliveryNoteRef", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "deliveryNoteRef" TEXT' },
        { name: "shipmentRef", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "shipmentRef" TEXT' },
        { name: "grossWeightKg", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "grossWeightKg" DECIMAL' },
        { name: "volumeCbm", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "volumeCbm" DECIMAL' },
        { name: "palletCount", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "palletCount" INTEGER' },
        { name: "cartonCount", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "cartonCount" INTEGER' },
        { name: "whZone", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "whZone" TEXT' },
        { name: "zoneLocation", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "zoneLocation" TEXT' },
        { name: "zoneBin", ddl: 'ALTER TABLE "GoodsReceipt" ADD COLUMN "zoneBin" TEXT' },
      ],
    },
    {
      table: "StockMovement",
      columns: [
        { name: "batchCode", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "batchCode" TEXT' },
        { name: "expiresAt", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "expiresAt" TEXT' },
        { name: "whZone", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "whZone" TEXT' },
        { name: "zoneLocation", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "zoneLocation" TEXT' },
        { name: "zoneBin", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "zoneBin" TEXT' },
        { name: "shipmentRef", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "shipmentRef" TEXT' },
        { name: "deliveryNoteRef", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "deliveryNoteRef" TEXT' },
        { name: "orderedQty", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "orderedQty" DECIMAL' },
        { name: "receivedQty", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "receivedQty" DECIMAL' },
        { name: "qtyVariance", ddl: 'ALTER TABLE "StockMovement" ADD COLUMN "qtyVariance" DECIMAL' },
      ],
    },
    {
      table: "ClientGoodsRequestLine",
      columns: [
        { name: "referenceImageUrl", ddl: 'ALTER TABLE "ClientGoodsRequestLine" ADD COLUMN "referenceImageUrl" TEXT' },
      ],
    },
    {
      table: "ClientReturnRequest",
      columns: [
        { name: "qcStatus", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "qcStatus" TEXT NOT NULL DEFAULT \'PENDING_QC\'' },
        { name: "warehouseId", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "warehouseId" TEXT' },
        { name: "restockBaseQty", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "restockBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "scrapBaseQty", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "scrapBaseQty" DECIMAL NOT NULL DEFAULT 0' },
        { name: "qcNotes", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "qcNotes" TEXT' },
        { name: "inspectedByName", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "inspectedByName" TEXT' },
        { name: "inspectedAt", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "inspectedAt" DATETIME' },
        { name: "approvedAmount", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "approvedAmount" DECIMAL NOT NULL DEFAULT 0' },
        { name: "settlementStatus", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "settlementStatus" TEXT NOT NULL DEFAULT \'PENDING\'' },
        { name: "creditNoteInvoiceId", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "creditNoteInvoiceId" TEXT' },
        { name: "refundJournalEntryId", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "refundJournalEntryId" TEXT' },
        { name: "restockJournalEntryId", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "restockJournalEntryId" TEXT' },
        { name: "treasuryAccountId", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "treasuryAccountId" TEXT' },
        { name: "replacementRequestId", ddl: 'ALTER TABLE "ClientReturnRequest" ADD COLUMN "replacementRequestId" TEXT' },
      ],
    },
  ];

  const additiveTables = [
    `CREATE TABLE IF NOT EXISTS "VendorBillItem" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "billId" TEXT NOT NULL,
      "itemId" TEXT,
      "warehouseId" TEXT,
      "taxCodeId" TEXT,
      "description" TEXT NOT NULL,
      "unitId" TEXT,
      "quantity" DECIMAL NOT NULL,
      "unitPrice" DECIMAL NOT NULL,
      "netAmount" DECIMAL NOT NULL,
      "taxAmount" DECIMAL NOT NULL DEFAULT 0,
      "whtAmount" DECIMAL NOT NULL DEFAULT 0,
      "totalAmount" DECIMAL NOT NULL,
      CONSTRAINT "VendorBillItem_billId_fkey" FOREIGN KEY ("billId") REFERENCES "VendorBill" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "VendorBillItem_billId_idx" ON "VendorBillItem"("billId")`,
    `CREATE TABLE IF NOT EXISTS "SalesInvoiceItem" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "invoiceId" TEXT NOT NULL,
      "itemId" TEXT,
      "warehouseId" TEXT,
      "taxCodeId" TEXT,
      "description" TEXT NOT NULL,
      "unitId" TEXT,
      "quantity" DECIMAL NOT NULL,
      "unitPrice" DECIMAL NOT NULL,
      "netAmount" DECIMAL NOT NULL,
      "taxAmount" DECIMAL NOT NULL DEFAULT 0,
      "whtAmount" DECIMAL NOT NULL DEFAULT 0,
      "totalAmount" DECIMAL NOT NULL,
      "costOfGoodsSold" DECIMAL NOT NULL DEFAULT 0,
      CONSTRAINT "SalesInvoiceItem_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "SalesInvoice" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "SalesInvoiceItem_invoiceId_idx" ON "SalesInvoiceItem"("invoiceId")`,
    `CREATE TABLE IF NOT EXISTS "AccountingPeriod" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "fiscalYearId" TEXT,
      "year" INTEGER NOT NULL,
      "month" INTEGER NOT NULL,
      "code" TEXT NOT NULL,
      "nameAr" TEXT NOT NULL,
      "nameEn" TEXT NOT NULL,
      "startDate" DATETIME NOT NULL,
      "endDate" DATETIME NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'OPEN',
      "closedById" TEXT,
      "closedAt" DATETIME,
      "notes" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL,
      CONSTRAINT "AccountingPeriod_fiscalYearId_fkey" FOREIGN KEY ("fiscalYearId") REFERENCES "FiscalYear" ("id") ON DELETE SET NULL ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "AccountingPeriod_code_key" ON "AccountingPeriod"("code")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "AccountingPeriod_year_month_key" ON "AccountingPeriod"("year", "month")`,
    `CREATE TABLE IF NOT EXISTS "TaxCode" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "code" TEXT NOT NULL,
      "nameAr" TEXT NOT NULL,
      "nameEn" TEXT NOT NULL,
      "taxType" TEXT NOT NULL DEFAULT 'VAT',
      "ratePct" DECIMAL NOT NULL DEFAULT 0,
      "isCompound" INTEGER NOT NULL DEFAULT 0,
      "isInclusive" INTEGER NOT NULL DEFAULT 0,
      "salesTaxAccountCode" TEXT DEFAULT '214101',
      "purchaseTaxAccountCode" TEXT DEFAULT '114301',
      "whtAccountCode" TEXT DEFAULT '214201',
      "isActive" INTEGER NOT NULL DEFAULT 1,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "TaxCode_code_key" ON "TaxCode"("code")`,
    `CREATE TABLE IF NOT EXISTS "TaxRate" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "taxCodeId" TEXT NOT NULL,
      "ratePct" DECIMAL NOT NULL,
      "effectiveFrom" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "effectiveTo" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "TaxRate_taxCodeId_fkey" FOREIGN KEY ("taxCodeId") REFERENCES "TaxCode" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS "ClientPortalAccount" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "globalClientId" TEXT,
      "customerId" TEXT,
      "fullName" TEXT NOT NULL,
      "tradeName" TEXT,
      "phone" TEXT NOT NULL,
      "normalizedPhone" TEXT NOT NULL DEFAULT '',
      "email" TEXT NOT NULL,
      "normalizedEmail" TEXT NOT NULL DEFAULT '',
      "passwordHash" TEXT NOT NULL,
      "avatarUrl" TEXT,
      "avatarColor" TEXT NOT NULL DEFAULT '#059669',
      "mustChangePassword" INTEGER NOT NULL DEFAULT 0,
      "passwordUpdatedAt" DATETIME,
      "sessionVersion" INTEGER NOT NULL DEFAULT 1,
      "sectorMode" TEXT NOT NULL DEFAULT 'INHERIT',
      "suspendedAt" DATETIME,
      "archivedAt" DATETIME,
      "deviceLimit" INTEGER NOT NULL DEFAULT 3,
      "clientType" TEXT NOT NULL DEFAULT 'DIRECT_CLIENT',
      "customClientType" TEXT,
      "preferredPickup" TEXT NOT NULL DEFAULT 'السوق',
      "customFieldsJson" TEXT NOT NULL DEFAULT '{}',
      "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
      "notes" TEXT,
      "approvedById" TEXT,
      "approvedByName" TEXT,
      "approvedAt" DATETIME,
      "rejectedReason" TEXT,
      "lastLoginAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalAccount_status_createdAt_idx" ON "ClientPortalAccount"("status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalAccount_customerId_idx" ON "ClientPortalAccount"("customerId")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalAccount_globalClientId_idx" ON "ClientPortalAccount"("globalClientId")`,
    `CREATE TABLE IF NOT EXISTS "ClientPasswordResetToken" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "clientAccountId" TEXT NOT NULL,
      "codeHash" TEXT NOT NULL,
      "initiatedBy" TEXT NOT NULL DEFAULT 'SELF',
      "staffUserId" TEXT,
      "staffUserName" TEXT,
      "expiresAt" DATETIME NOT NULL,
      "usedAt" DATETIME,
      "attempts" INTEGER NOT NULL DEFAULT 0,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ClientPasswordResetToken_clientAccountId_fkey" FOREIGN KEY ("clientAccountId") REFERENCES "ClientPortalAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "ClientPasswordResetToken_clientAccountId_createdAt_idx" ON "ClientPasswordResetToken"("clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPasswordResetToken_expiresAt_idx" ON "ClientPasswordResetToken"("expiresAt")`,
    `CREATE TABLE IF NOT EXISTS "ClientGoodsRequest" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "requestNumber" TEXT NOT NULL,
      "clientAccountId" TEXT NOT NULL,
      "customerId" TEXT,
      "status" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
      "pickupType" TEXT NOT NULL DEFAULT 'MARKET',
      "pickupLocation" TEXT NOT NULL DEFAULT 'السوق',
      "pickupNotes" TEXT,
      "customDataJson" TEXT NOT NULL DEFAULT '{}',
      "reserveStock" BOOLEAN NOT NULL DEFAULT false,
      "reservedSummaryJson" TEXT NOT NULL DEFAULT '[]',
      "totalEstimated" DECIMAL NOT NULL DEFAULT 0,
      "totalConfirmed" DECIMAL NOT NULL DEFAULT 0,
      "currency" TEXT NOT NULL DEFAULT 'YER',
      "projectId" TEXT,
      "subProjectId" TEXT,
      "harvestName" TEXT,
      "linkedInvoiceId" TEXT,
      "linkedSaleId" TEXT,
      "linkedReceiptId" TEXT,
      "linkedSalesRecordId" TEXT,
      "linkedDraftId" TEXT,
      "creditPaidPlanned" DECIMAL NOT NULL DEFAULT 0,
      "debitPlanned" DECIMAL NOT NULL DEFAULT 0,
      "approvedByUserId" TEXT,
      "approvedByName" TEXT,
      "approvedAt" DATETIME,
      "reviewedById" TEXT,
      "reviewedByName" TEXT,
      "reviewedAt" DATETIME,
      "readyAt" DATETIME,
      "handedOverById" TEXT,
      "handedOverByName" TEXT,
      "handedOverAt" DATETIME,
      "staffNotes" TEXT,
      "reviewerRemarks" TEXT,
      "amendmentDiffJson" TEXT NOT NULL DEFAULT '[]',
      "beforeSnapshotJson" TEXT,
      "afterSnapshotJson" TEXT,
      "revisionNumber" INTEGER NOT NULL DEFAULT 1,
      "returnedToClientAt" DATETIME,
      "returnedByUserId" TEXT,
      "returnedByName" TEXT,
      "returnEditPermissionsJson" TEXT NOT NULL DEFAULT '{}',
      "clientResponseStatus" TEXT,
      "clientResponseNote" TEXT,
      "clientRespondedAt" DATETIME,
      "sectorType" TEXT NOT NULL DEFAULT 'HARVEST',
      "submissionType" TEXT NOT NULL DEFAULT 'catalog_order',
      "isArchived" BOOLEAN NOT NULL DEFAULT false,
      "archivedAt" DATETIME,
      "archivedBy" TEXT,
      "isArchivedByClient" BOOLEAN NOT NULL DEFAULT false,
      "archivedByClientAt" DATETIME,
      "isHiddenByClient" BOOLEAN NOT NULL DEFAULT false,
      "hiddenByClientAt" DATETIME,
      "isHiddenByStaff" BOOLEAN NOT NULL DEFAULT false,
      "hiddenByStaffAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ClientGoodsRequest_clientAccountId_fkey" FOREIGN KEY ("clientAccountId") REFERENCES "ClientPortalAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ClientGoodsRequest_requestNumber_key" ON "ClientGoodsRequest"("requestNumber")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_clientAccountId_createdAt_idx" ON "ClientGoodsRequest"("clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_customerId_status_idx" ON "ClientGoodsRequest"("customerId", "status")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_status_createdAt_idx" ON "ClientGoodsRequest"("status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_linkedSalesRecordId_idx" ON "ClientGoodsRequest"("linkedSalesRecordId")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_sectorType_status_idx" ON "ClientGoodsRequest"("sectorType", "status")`,
    `CREATE TABLE IF NOT EXISTS "ClientGoodsRequestLine" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "requestId" TEXT NOT NULL,
      "lineOrder" INTEGER NOT NULL DEFAULT 1,
      "itemId" TEXT,
      "catalogBoardItemId" TEXT,
      "itemTitle" TEXT NOT NULL,
      "requestedQty" DECIMAL NOT NULL,
      "confirmedQty" DECIMAL,
      "unitCode" TEXT NOT NULL DEFAULT 'CARTON',
      "unitLabel" TEXT NOT NULL DEFAULT 'كرتون',
      "customUnitLabel" TEXT,
      "unitPrice" DECIMAL NOT NULL DEFAULT 0,
      "lineTotal" DECIMAL NOT NULL DEFAULT 0,
      "saleMode" TEXT NOT NULL DEFAULT 'BULK',
      "notes" TEXT,
      CONSTRAINT "ClientGoodsRequestLine_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ClientGoodsRequest" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequestLine_requestId_idx" ON "ClientGoodsRequestLine"("requestId")`,
    `CREATE TABLE IF NOT EXISTS "WhatsAppOutboxMessage" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "draftNumber" TEXT NOT NULL,
      "eventType" TEXT NOT NULL,
      "clientAccountId" TEXT,
      "customerId" TEXT,
      "requestId" TEXT,
      "recipientName" TEXT NOT NULL,
      "recipientPhone" TEXT NOT NULL,
      "templateKey" TEXT,
      "originalMessageText" TEXT NOT NULL,
      "finalMessageText" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
      "dispatchChannel" TEXT NOT NULL DEFAULT 'WHATSAPP_LINK',
      "approvedByUserId" TEXT,
      "approvedByName" TEXT,
      "approvedAt" DATETIME,
      "sentAt" DATETIME,
      "skippedReason" TEXT,
      "providerResponseJson" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_draftNumber_key" ON "WhatsAppOutboxMessage"("draftNumber")`,
    `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_status_createdAt_idx" ON "WhatsAppOutboxMessage"("status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_clientAccountId_createdAt_idx" ON "WhatsAppOutboxMessage"("clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_customerId_createdAt_idx" ON "WhatsAppOutboxMessage"("customerId", "createdAt")`,
    `CREATE TABLE IF NOT EXISTS "TenantIntegrationSetting" (
      "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'whatsapp',
      "provider" TEXT NOT NULL DEFAULT 'WHATSAPP_WEB_LINK',
      "gatewayUrl" TEXT,
      "credentialsEnc" TEXT,
      "senderPhone" TEXT,
      "defaultCountryCode" TEXT NOT NULL DEFAULT '967',
      "autoDraftEventsJson" TEXT NOT NULL DEFAULT '{}',
      "templatesJson" TEXT NOT NULL DEFAULT '{}',
      "configJson" TEXT NOT NULL DEFAULT '{}',
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "updatedById" TEXT,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS "PortalCatalogBoardItem" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "inventoryItemId" TEXT,
      "harvestBatchId" TEXT,
      "projectId" TEXT,
      "harvestName" TEXT,
      "sku" TEXT,
      "titleAr" TEXT NOT NULL,
      "titleEn" TEXT,
      "gradeLabel" TEXT NOT NULL DEFAULT 'درجة أولى',
      "categoryLabel" TEXT NOT NULL DEFAULT 'أصناف عامة',
      "sectorType" TEXT NOT NULL DEFAULT 'COMMERCIAL',
      "categoryGroup" TEXT NOT NULL DEFAULT 'GENERAL_COMMERCIAL',
      "saleMode" TEXT NOT NULL DEFAULT 'BOTH',
      "producerCompany" TEXT,
      "countryOfOrigin" TEXT,
      "productionDate" TEXT,
      "expiryDate" TEXT,
      "taxRate" DECIMAL NOT NULL DEFAULT 0,
      "unitCode" TEXT NOT NULL DEFAULT 'CARTON',
      "unitLabel" TEXT NOT NULL DEFAULT 'كرتون',
      "customUnitLabel" TEXT,
      "unitPrice" DECIMAL NOT NULL DEFAULT 0,
      "bulkUnitLabel" TEXT,
      "partialUnitLabel" TEXT,
      "partialUnitPrice" DECIMAL NOT NULL DEFAULT 0,
      "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
      "publishedQty" DECIMAL,
      "remainingQty" DECIMAL,
      "lowStockThreshold" DECIMAL NOT NULL DEFAULT 5,
      "currency" TEXT NOT NULL DEFAULT 'YER',
      "availabilityStatus" TEXT NOT NULL DEFAULT 'AVAILABLE',
      "pickupLocation" TEXT,
      "freshnessLabel" TEXT NOT NULL DEFAULT 'قائمة أسعار اليوم',
      "effectiveDate" TEXT,
      "validityNote" TEXT,
      "displayOrder" INTEGER NOT NULL DEFAULT 1,
      "isPublished" INTEGER NOT NULL DEFAULT 0,
      "publishedAt" DATETIME,
      "publishedById" TEXT,
      "publishedByName" TEXT,
      "notes" TEXT,
      "createdById" TEXT,
      "createdByName" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS "PortalCatalogBoardItem_isPublished_displayOrder_idx" ON "PortalCatalogBoardItem"("isPublished", "displayOrder")`,
    `CREATE INDEX IF NOT EXISTS "PortalCatalogBoardItem_gradeLabel_availabilityStatus_idx" ON "PortalCatalogBoardItem"("gradeLabel", "availabilityStatus")`,
    `CREATE INDEX IF NOT EXISTS "PortalCatalogBoardItem_sectorType_isPublished_idx" ON "PortalCatalogBoardItem"("sectorType", "isPublished")`,
    `CREATE TABLE IF NOT EXISTS "CommercialDispatchOrder" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "dispatchNumber" TEXT NOT NULL,
      "requestId" TEXT,
      "sectorType" TEXT NOT NULL DEFAULT 'COMMERCIAL',
      "warehouseId" TEXT,
      "driverName" TEXT,
      "vehicleInfo" TEXT,
      "tripStatus" TEXT NOT NULL DEFAULT 'PENDING_PICK',
      "podNotes" TEXT,
      "pickedAt" DATETIME,
      "packedAt" DATETIME,
      "dispatchedAt" DATETIME,
      "deliveredAt" DATETIME,
      "itemsJson" TEXT NOT NULL DEFAULT '[]',
      "createdById" TEXT,
      "createdByName" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CommercialDispatchOrder_dispatchNumber_key" ON "CommercialDispatchOrder"("dispatchNumber")`,
    `CREATE INDEX IF NOT EXISTS "CommercialDispatchOrder_tripStatus_createdAt_idx" ON "CommercialDispatchOrder"("tripStatus", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "CommercialDispatchOrder_requestId_idx" ON "CommercialDispatchOrder"("requestId")`,
    `CREATE TABLE IF NOT EXISTS "tenants" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantId" TEXT NOT NULL,
      "slug" TEXT NOT NULL,
      "companyName" TEXT NOT NULL,
      "nameAr" TEXT,
      "nameEn" TEXT,
      "tenantUrl" TEXT,
      "licenseId" TEXT,
      "plan" TEXT,
      "isolationMode" TEXT NOT NULL DEFAULT 'DEDICATED_DB',
      "postgresDb" TEXT,
      "sqliteDbPath" TEXT,
      "localDbHost" TEXT,
      "schemaOrDb" TEXT NOT NULL,
      "allowedModesJson" TEXT NOT NULL DEFAULT '["local","lan","cloud"]',
      "maxSeats" INTEGER NOT NULL DEFAULT 10,
      "status" TEXT NOT NULL DEFAULT 'ACTIVE',
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "tenants_tenantId_key" ON "tenants"("tenantId")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "tenants_slug_key" ON "tenants"("slug")`,
    `CREATE INDEX IF NOT EXISTS "tenants_status_updatedAt_idx" ON "tenants"("status", "updatedAt")`,
    `CREATE INDEX IF NOT EXISTS "tenants_slug_status_idx" ON "tenants"("slug", "status")`,
    `CREATE TABLE IF NOT EXISTS "TenantCustomDomain" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL,
      "domain" TEXT NOT NULL,
      "verificationToken" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'PENDING_DNS',
      "sslStatus" TEXT NOT NULL DEFAULT 'PENDING',
      "isPrimary" BOOLEAN NOT NULL DEFAULT false,
      "lastCheckedAt" DATETIME,
      "verifiedAt" DATETIME,
      "lastError" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "TenantCustomDomain_domain_key" ON "TenantCustomDomain"("domain")`,
    `CREATE INDEX IF NOT EXISTS "TenantCustomDomain_tenantSlug_status_idx" ON "TenantCustomDomain"("tenantSlug", "status")`,
    `CREATE INDEX IF NOT EXISTS "TenantCustomDomain_status_updatedAt_idx" ON "TenantCustomDomain"("status", "updatedAt")`,
    `CREATE TABLE IF NOT EXISTS "TenantDatabaseConfig" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL,
      "dbMode" TEXT NOT NULL DEFAULT 'DEDICATED_DB',
      "localDbHost" TEXT,
      "host" TEXT,
      "port" INTEGER NOT NULL DEFAULT 5432,
      "database" TEXT,
      "username" TEXT,
      "sslMode" TEXT NOT NULL DEFAULT 'require',
      "encryptedCredentials" TEXT,
      "connectionStatus" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
      "lastTestedAt" DATETIME,
      "lastHealthAt" DATETIME,
      "lastError" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "TenantDatabaseConfig_tenantSlug_key" ON "TenantDatabaseConfig"("tenantSlug")`,
    `CREATE INDEX IF NOT EXISTS "TenantDatabaseConfig_dbMode_connectionStatus_idx" ON "TenantDatabaseConfig"("dbMode", "connectionStatus")`,
    `CREATE TABLE IF NOT EXISTS "GlobalClientIdentity" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "normalizedPhone" TEXT NOT NULL,
      "normalizedEmail" TEXT NOT NULL,
      "fullName" TEXT NOT NULL,
      "tradeName" TEXT,
      "passwordHash" TEXT NOT NULL,
      "avatarUrl" TEXT,
      "avatarColor" TEXT NOT NULL DEFAULT '#059669',
      "sessionVersion" INTEGER NOT NULL DEFAULT 1,
      "lastLoginAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "GlobalClientIdentity_normalizedPhone_key" ON "GlobalClientIdentity"("normalizedPhone")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "GlobalClientIdentity_normalizedEmail_key" ON "GlobalClientIdentity"("normalizedEmail")`,
    `CREATE TABLE IF NOT EXISTS "GlobalClientMembership" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "globalClientId" TEXT NOT NULL,
      "tenantSlug" TEXT NOT NULL,
      "tenantId" TEXT NOT NULL,
      "tenantName" TEXT,
      "clientAccountId" TEXT NOT NULL,
      "customerId" TEXT,
      "normalizedPhone" TEXT NOT NULL,
      "normalizedEmail" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
      "creditLimit" DECIMAL NOT NULL DEFAULT 0,
      "balance" DECIMAL NOT NULL DEFAULT 0,
      "deviceLimit" INTEGER NOT NULL DEFAULT 3,
      "lastSyncedAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "GlobalClientMembership_globalClientId_fkey" FOREIGN KEY ("globalClientId") REFERENCES "GlobalClientIdentity" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "GlobalClientMembership_tenantSlug_normalizedPhone_key" ON "GlobalClientMembership"("tenantSlug", "normalizedPhone")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "GlobalClientMembership_tenantSlug_normalizedEmail_key" ON "GlobalClientMembership"("tenantSlug", "normalizedEmail")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "GlobalClientMembership_tenantSlug_clientAccountId_key" ON "GlobalClientMembership"("tenantSlug", "clientAccountId")`,
    `CREATE INDEX IF NOT EXISTS "GlobalClientMembership_globalClientId_status_idx" ON "GlobalClientMembership"("globalClientId", "status")`,
    `CREATE INDEX IF NOT EXISTS "GlobalClientMembership_tenantSlug_status_createdAt_idx" ON "GlobalClientMembership"("tenantSlug", "status", "createdAt")`,
    `CREATE TABLE IF NOT EXISTS "TenantPaymentChannel" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "category" TEXT NOT NULL,
      "providerCode" TEXT NOT NULL DEFAULT 'CUSTOM',
      "displayNameAr" TEXT NOT NULL,
      "displayNameEn" TEXT,
      "currency" TEXT NOT NULL DEFAULT 'YER',
      "accountOrWalletNumber" TEXT NOT NULL,
      "beneficiaryName" TEXT NOT NULL,
      "ibanOrBranch" TEXT,
      "qrImageUrl" TEXT,
      "instructionsAr" TEXT,
      "treasuryAccountId" TEXT NOT NULL,
      "glAccountId" TEXT,
      "displayOrder" INTEGER NOT NULL DEFAULT 1,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdById" TEXT,
      "createdByName" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS "TenantPaymentChannel_tenantSlug_isActive_displayOrder_idx" ON "TenantPaymentChannel"("tenantSlug", "isActive", "displayOrder")`,
    `CREATE INDEX IF NOT EXISTS "TenantPaymentChannel_treasuryAccountId_idx" ON "TenantPaymentChannel"("treasuryAccountId")`,
    `CREATE TABLE IF NOT EXISTS "ClientPaymentReceipt" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "submissionNumber" TEXT NOT NULL,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "clientAccountId" TEXT NOT NULL,
      "customerId" TEXT,
      "channelId" TEXT NOT NULL,
      "channelCategory" TEXT NOT NULL,
      "channelNameAr" TEXT NOT NULL,
      "treasuryAccountId" TEXT NOT NULL,
      "amount" DECIMAL NOT NULL,
      "currency" TEXT NOT NULL DEFAULT 'YER',
      "transferReference" TEXT NOT NULL,
      "normalizedReference" TEXT NOT NULL,
      "transferAt" DATETIME NOT NULL,
      "transferDateDmy" TEXT NOT NULL,
      "transferTimeHm" TEXT NOT NULL,
      "linkedInvoiceIdsJson" TEXT NOT NULL DEFAULT '[]',
      "linkedRequestIdsJson" TEXT NOT NULL DEFAULT '[]',
      "clientNotes" TEXT,
      "receiptFileName" TEXT,
      "receiptFilePath" TEXT,
      "receiptMimeType" TEXT,
      "receiptFileSize" INTEGER,
      "status" TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION',
      "staffNotes" TEXT,
      "clarificationReason" TEXT,
      "rejectionReason" TEXT,
      "reviewedByUserId" TEXT,
      "reviewedByName" TEXT,
      "reviewedAt" DATETIME,
      "linkedReceiptVoucherId" TEXT,
      "linkedJournalEntryId" TEXT,
      "auditHistoryJson" TEXT NOT NULL DEFAULT '[]',
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ClientPaymentReceipt_clientAccountId_fkey" FOREIGN KEY ("clientAccountId") REFERENCES "ClientPortalAccount" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ClientPaymentReceipt_submissionNumber_key" ON "ClientPaymentReceipt"("submissionNumber")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ClientPaymentReceipt_tenantSlug_channelId_normalizedReference_key" ON "ClientPaymentReceipt"("tenantSlug", "channelId", "normalizedReference")`,
    `CREATE INDEX IF NOT EXISTS "ClientPaymentReceipt_tenantSlug_clientAccountId_createdAt_idx" ON "ClientPaymentReceipt"("tenantSlug", "clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPaymentReceipt_tenantSlug_status_createdAt_idx" ON "ClientPaymentReceipt"("tenantSlug", "status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPaymentReceipt_customerId_status_idx" ON "ClientPaymentReceipt"("customerId", "status")`,
    `CREATE TABLE IF NOT EXISTS "ItemOptionGroup" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "itemId" TEXT NOT NULL,
      "code" TEXT NOT NULL,
      "nameAr" TEXT NOT NULL,
      "nameEn" TEXT,
      "isCustom" BOOLEAN NOT NULL DEFAULT false,
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ItemOptionGroup_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "ItemOptionGroup_itemId_sortOrder_idx" ON "ItemOptionGroup"("itemId", "sortOrder")`,
    `CREATE TABLE IF NOT EXISTS "ItemOptionValue" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "groupId" TEXT NOT NULL,
      "valueCode" TEXT NOT NULL,
      "labelAr" TEXT NOT NULL,
      "labelEn" TEXT,
      "isCustom" BOOLEAN NOT NULL DEFAULT false,
      "priceDelta" DECIMAL NOT NULL DEFAULT 0,
      "sortOrder" INTEGER NOT NULL DEFAULT 0,
      CONSTRAINT "ItemOptionValue_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ItemOptionGroup" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "ItemOptionValue_groupId_sortOrder_idx" ON "ItemOptionValue"("groupId", "sortOrder")`,
    `CREATE TABLE IF NOT EXISTS "ItemVariant" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "itemId" TEXT NOT NULL,
      "sku" TEXT NOT NULL,
      "barcode" TEXT,
      "titleAr" TEXT NOT NULL,
      "titleEn" TEXT,
      "optionValuesJson" TEXT NOT NULL DEFAULT '{}',
      "unitCode" TEXT,
      "multiplierToBase" DECIMAL NOT NULL DEFAULT 1,
      "allowBulk" BOOLEAN NOT NULL DEFAULT true,
      "allowPartial" BOOLEAN NOT NULL DEFAULT true,
      "bulkPriceOverride" DECIMAL,
      "partialPriceOverride" DECIMAL,
      "purchaseCostOverride" DECIMAL,
      "minOrderQty" DECIMAL NOT NULL DEFAULT 1,
      "stepQty" DECIMAL NOT NULL DEFAULT 1,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ItemVariant_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ItemVariant_tenantSlug_sku_key" ON "ItemVariant"("tenantSlug", "sku")`,
    `CREATE INDEX IF NOT EXISTS "ItemVariant_itemId_isActive_idx" ON "ItemVariant"("itemId", "isActive")`,
    `CREATE TABLE IF NOT EXISTS "VariantStockBalance" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "itemId" TEXT NOT NULL,
      "variantId" TEXT NOT NULL,
      "warehouseId" TEXT NOT NULL,
      "onHandBaseQty" DECIMAL NOT NULL DEFAULT 0,
      "reservedBaseQty" DECIMAL NOT NULL DEFAULT 0,
      "outboundStagedBaseQty" DECIMAL NOT NULL DEFAULT 0,
      "availableBaseQty" DECIMAL NOT NULL DEFAULT 0,
      "avgUnitCostBase" DECIMAL NOT NULL DEFAULT 0,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "VariantStockBalance_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "VariantStockBalance_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ItemVariant" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "VariantStockBalance_warehouseId_fkey" FOREIGN KEY ("warehouseId") REFERENCES "Warehouse" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "VariantStockBalance_variantId_warehouseId_key" ON "VariantStockBalance"("variantId", "warehouseId")`,
    `CREATE INDEX IF NOT EXISTS "VariantStockBalance_tenantSlug_itemId_warehouseId_idx" ON "VariantStockBalance"("tenantSlug", "itemId", "warehouseId")`,
    `CREATE TABLE IF NOT EXISTS "ItemSpecialOffer" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "itemId" TEXT NOT NULL,
      "variantId" TEXT,
      "titleAr" TEXT NOT NULL,
      "titleEn" TEXT,
      "offerType" TEXT NOT NULL DEFAULT 'PERCENTAGE',
      "saleModeTarget" TEXT NOT NULL DEFAULT 'BOTH',
      "clientTier" TEXT,
      "discountPct" DECIMAL NOT NULL DEFAULT 0,
      "discountAmount" DECIMAL NOT NULL DEFAULT 0,
      "specialUnitPrice" DECIMAL,
      "minQty" DECIMAL NOT NULL DEFAULT 1,
      "unitCode" TEXT,
      "buyQty" DECIMAL,
      "bonusQty" DECIMAL,
      "bonusUnitCode" TEXT,
      "slabRulesJson" TEXT NOT NULL DEFAULT '[]',
      "startsAt" DATETIME,
      "endsAt" DATETIME,
      "badgeLabelAr" TEXT,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdById" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ItemSpecialOffer_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE INDEX IF NOT EXISTS "ItemSpecialOffer_tenantSlug_itemId_isActive_idx" ON "ItemSpecialOffer"("tenantSlug", "itemId", "isActive")`,
    `CREATE TABLE IF NOT EXISTS "CatalogImportBatch" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "batchNumber" TEXT NOT NULL,
      "idempotencyKey" TEXT,
      "fileName" TEXT NOT NULL,
      "fileFormat" TEXT NOT NULL DEFAULT 'XLSX',
      "mode" TEXT NOT NULL DEFAULT 'DRY_RUN',
      "status" TEXT NOT NULL DEFAULT 'VALIDATED',
      "totalRows" INTEGER NOT NULL DEFAULT 0,
      "validRows" INTEGER NOT NULL DEFAULT 0,
      "invalidRows" INTEGER NOT NULL DEFAULT 0,
      "committedItems" INTEGER NOT NULL DEFAULT 0,
      "columnMappingJson" TEXT NOT NULL DEFAULT '{}',
      "errorsJson" TEXT NOT NULL DEFAULT '[]',
      "summaryJson" TEXT NOT NULL DEFAULT '{}',
      "createdById" TEXT,
      "createdByName" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CatalogImportBatch_batchNumber_key" ON "CatalogImportBatch"("batchNumber")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CatalogImportBatch_idempotencyKey_key" ON "CatalogImportBatch"("idempotencyKey")`,
    `CREATE INDEX IF NOT EXISTS "CatalogImportBatch_tenantSlug_createdAt_idx" ON "CatalogImportBatch"("tenantSlug", "createdAt")`,
    `CREATE TABLE IF NOT EXISTS "ClientPortalThreadMessage" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "clientAccountId" TEXT NOT NULL,
      "requestId" TEXT,
      "returnRequestId" TEXT,
      "contextType" TEXT NOT NULL DEFAULT 'ORDER',
      "senderType" TEXT NOT NULL DEFAULT 'CLIENT',
      "senderId" TEXT,
      "senderName" TEXT NOT NULL,
      "messageType" TEXT NOT NULL DEFAULT 'TEXT',
      "body" TEXT NOT NULL,
      "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
      "offerJson" TEXT,
      "offerStatus" TEXT,
      "offerRespondedAt" DATETIME,
      "readByClientAt" DATETIME,
      "readByStaffAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalThreadMessage_tenantSlug_clientAccountId_create_idx" ON "ClientPortalThreadMessage"("tenantSlug", "clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalThreadMessage_tenantSlug_requestId_createdAt_idx" ON "ClientPortalThreadMessage"("tenantSlug", "requestId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalThreadMessage_tenantSlug_returnRequestId_create_idx" ON "ClientPortalThreadMessage"("tenantSlug", "returnRequestId", "createdAt")`,
    `CREATE TABLE IF NOT EXISTS "ClientReturnRequest" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "returnNumber" TEXT NOT NULL,
      "clientAccountId" TEXT NOT NULL,
      "customerId" TEXT,
      "requestId" TEXT NOT NULL,
      "requestKind" TEXT NOT NULL DEFAULT 'RETURN',
      "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
      "settlementPreference" TEXT NOT NULL DEFAULT 'billing_deduction',
      "reasonCode" TEXT NOT NULL DEFAULT 'OTHER',
      "reasonNote" TEXT,
      "linesJson" TEXT NOT NULL DEFAULT '[]',
      "totalRequested" DECIMAL NOT NULL DEFAULT 0,
      "currency" TEXT NOT NULL DEFAULT 'YER',
      "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
      "staffNotes" TEXT,
      "reviewedByName" TEXT,
      "reviewedAt" DATETIME,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ClientReturnRequest_returnNumber_key" ON "ClientReturnRequest"("returnNumber")`,
    `CREATE INDEX IF NOT EXISTS "ClientReturnRequest_tenantSlug_clientAccountId_createdAt_idx" ON "ClientReturnRequest"("tenantSlug", "clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientReturnRequest_tenantSlug_requestId_idx" ON "ClientReturnRequest"("tenantSlug", "requestId")`,
    `CREATE INDEX IF NOT EXISTS "ClientReturnRequest_tenantSlug_status_createdAt_idx" ON "ClientReturnRequest"("tenantSlug", "status", "createdAt")`,
    `CREATE TABLE IF NOT EXISTS "CommercialOutboundOrder" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "outboundNumber" TEXT NOT NULL,
      "requestId" TEXT NOT NULL,
      "warehouseId" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'pending_pick',
      "hasUnitSplit" BOOLEAN NOT NULL DEFAULT false,
      "hasShortPick" BOOLEAN NOT NULL DEFAULT false,
      "shortPickReason" TEXT,
      "splitNotesJson" TEXT NOT NULL DEFAULT '[]',
      "linesJson" TEXT NOT NULL DEFAULT '[]',
      "dispatchTripId" TEXT,
      "pickedByName" TEXT,
      "pickedAt" DATETIME,
      "packedByName" TEXT,
      "stagedAt" DATETIME,
      "notes" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CommercialOutboundOrder_outboundNumber_key" ON "CommercialOutboundOrder"("outboundNumber")`,
    `CREATE INDEX IF NOT EXISTS "CommercialOutboundOrder_tenantSlug_status_createdAt_idx" ON "CommercialOutboundOrder"("tenantSlug", "status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "CommercialOutboundOrder_tenantSlug_requestId_idx" ON "CommercialOutboundOrder"("tenantSlug", "requestId")`,
    `CREATE INDEX IF NOT EXISTS "CommercialOutboundOrder_dispatchTripId_idx" ON "CommercialOutboundOrder"("dispatchTripId")`,
    `CREATE TABLE IF NOT EXISTS "CommercialDispatchTrip" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "tripNumber" TEXT NOT NULL,
      "manifestNumber" TEXT NOT NULL,
      "warehouseId" TEXT,
      "status" TEXT NOT NULL DEFAULT 'trip_planned',
      "driverName" TEXT NOT NULL,
      "driverPhone" TEXT,
      "vehicleInfo" TEXT NOT NULL,
      "plateNumber" TEXT,
      "routeNotes" TEXT,
      "outboundOrderIdsJson" TEXT NOT NULL DEFAULT '[]',
      "manifestJson" TEXT NOT NULL DEFAULT '{}',
      "podSummaryJson" TEXT NOT NULL DEFAULT '{}',
      "plannedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "departedAt" DATETIME,
      "completedAt" DATETIME,
      "createdById" TEXT,
      "createdByName" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CommercialDispatchTrip_tripNumber_key" ON "CommercialDispatchTrip"("tripNumber")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "CommercialDispatchTrip_manifestNumber_key" ON "CommercialDispatchTrip"("manifestNumber")`,
    `CREATE INDEX IF NOT EXISTS "CommercialDispatchTrip_tenantSlug_status_createdAt_idx" ON "CommercialDispatchTrip"("tenantSlug", "status", "createdAt")`,
    `CREATE TABLE IF NOT EXISTS "FixedAsset" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "assetCode" TEXT NOT NULL,
      "nameAr" TEXT NOT NULL,
      "nameEn" TEXT NOT NULL DEFAULT '',
      "category" TEXT NOT NULL DEFAULT 'EQUIPMENT',
      "acquisitionDate" DATETIME NOT NULL,
      "inServiceDate" DATETIME NOT NULL,
      "acquisitionCost" DECIMAL NOT NULL,
      "salvageValue" DECIMAL NOT NULL DEFAULT 0,
      "usefulLifeMonths" INTEGER NOT NULL DEFAULT 60,
      "depreciationMethod" TEXT NOT NULL DEFAULT 'STRAIGHT_LINE',
      "accumulatedDepreciation" DECIMAL NOT NULL DEFAULT 0,
      "netBookValue" DECIMAL NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'ACTIVE',
      "assetAccountCode" TEXT NOT NULL DEFAULT '121201',
      "accumDeprAccountCode" TEXT NOT NULL DEFAULT '122101',
      "deprExpenseAccountCode" TEXT NOT NULL DEFAULT '533101',
      "costCenterId" TEXT,
      "projectId" TEXT,
      "vendorId" TEXT,
      "treasuryId" TEXT,
      "acquisitionJournalEntryId" TEXT,
      "disposedAt" DATETIME,
      "disposalProceeds" DECIMAL,
      "disposalJournalEntryId" TEXT,
      "notes" TEXT,
      "createdById" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "FixedAsset_assetCode_key" ON "FixedAsset"("assetCode")`,
    `CREATE INDEX IF NOT EXISTS "FixedAsset_tenantSlug_status_category_idx" ON "FixedAsset"("tenantSlug", "status", "category")`,
    `CREATE TABLE IF NOT EXISTS "FixedAssetDepreciation" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL DEFAULT 'default',
      "assetId" TEXT NOT NULL,
      "periodCode" TEXT NOT NULL,
      "depreciationDate" DATETIME NOT NULL,
      "amount" DECIMAL NOT NULL,
      "accumulatedAfter" DECIMAL NOT NULL,
      "netBookValueAfter" DECIMAL NOT NULL,
      "journalEntryId" TEXT,
      "status" TEXT NOT NULL DEFAULT 'POSTED',
      "createdById" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "FixedAssetDepreciation_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset" ("id") ON DELETE CASCADE ON UPDATE CASCADE
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "FixedAssetDepreciation_assetId_periodCode_key" ON "FixedAssetDepreciation"("assetId", "periodCode")`,
    `CREATE INDEX IF NOT EXISTS "FixedAssetDepreciation_tenantSlug_periodCode_idx" ON "FixedAssetDepreciation"("tenantSlug", "periodCode")`,
    `CREATE TABLE IF NOT EXISTS "TenantDatabaseConfig" (
      "id" TEXT NOT NULL PRIMARY KEY,
      "tenantSlug" TEXT NOT NULL,
      "dbMode" TEXT NOT NULL DEFAULT 'DEDICATED_DB',
      "localDbHost" TEXT,
      "host" TEXT,
      "port" INTEGER NOT NULL DEFAULT 5432,
      "database" TEXT,
      "username" TEXT,
      "sslMode" TEXT NOT NULL DEFAULT 'require',
      "encryptedCredentials" TEXT,
      "connectionStatus" TEXT NOT NULL DEFAULT 'UNCONFIGURED',
      "lastTestedAt" DATETIME,
      "lastHealthAt" DATETIME,
      "lastError" TEXT,
      "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "TenantDatabaseConfig_tenantSlug_key" ON "TenantDatabaseConfig"("tenantSlug")`,
    `CREATE INDEX IF NOT EXISTS "TenantDatabaseConfig_dbMode_connectionStatus_idx" ON "TenantDatabaseConfig"("dbMode", "connectionStatus")`,
  ];

  for (const ddl of additiveTables) {
    try {
      await client.$executeRawUnsafe(ddl);
    } catch {
      // Ignore table already exists / lock
    }
  }

  try {
    const tCols = (await client.$queryRawUnsafe<Array<{ name: string }>>(
      `PRAGMA table_info("tenants");`
    )) as Array<{ name: string }>;
    if (!tCols.some((c) => c.name === "localDbHost")) {
      await client.$executeRawUnsafe(`ALTER TABLE "tenants" ADD COLUMN "localDbHost" TEXT;`);
    }
  } catch {
    // Non-fatal SQLite column migration check
  }

  for (const spec of specs) {
    try {
      const info = (await client.$queryRawUnsafe<Array<{ name: string }>>(
        `PRAGMA table_info("${spec.table}");`
      )) as Array<{ name: string }>;
      const existingCols = new Set(info.map((c) => c.name));
      for (const col of spec.columns) {
        if (!existingCols.has(col.name)) {
          try {
            await client.$executeRawUnsafe(col.ddl);
          } catch {
            // Ignore duplicate column error if raced
          }
        }
      }
    } catch {
      // Ignore if table doesn't exist yet
    }
  }

  // Post-column additive backfill & Phase 21/22 composite indexes
  const postColumnSql = [
    `UPDATE "ClientPortalAccount" SET "tenantSlug" = 'default' WHERE "tenantSlug" IS NULL OR "tenantSlug" = ''`,
    `UPDATE "ClientPortalAccount" SET "normalizedPhone" = TRIM("phone") WHERE "normalizedPhone" IS NULL OR "normalizedPhone" = ''`,
    `UPDATE "ClientPortalAccount" SET "normalizedEmail" = LOWER(TRIM("email")) WHERE "normalizedEmail" IS NULL OR "normalizedEmail" = ''`,
    `DROP INDEX IF EXISTS "ClientPortalAccount_phone_key"`,
    `DROP INDEX IF EXISTS "ClientPortalAccount_email_key"`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ClientPortalAccount_tenantSlug_normalizedPhone_key" ON "ClientPortalAccount"("tenantSlug", "normalizedPhone")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ClientPortalAccount_tenantSlug_normalizedEmail_key" ON "ClientPortalAccount"("tenantSlug", "normalizedEmail")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalAccount_tenantSlug_status_createdAt_idx" ON "ClientPortalAccount"("tenantSlug", "status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalAccount_tenantSlug_normalizedPhone_idx" ON "ClientPortalAccount"("tenantSlug", "normalizedPhone")`,
    `CREATE INDEX IF NOT EXISTS "ClientPortalAccount_tenantSlug_normalizedEmail_idx" ON "ClientPortalAccount"("tenantSlug", "normalizedEmail")`,
    `CREATE INDEX IF NOT EXISTS "Customer_tenantSlug_phone_idx" ON "Customer"("tenantSlug", "phone")`,
    `CREATE INDEX IF NOT EXISTS "Customer_tenantSlug_isActive_idx" ON "Customer"("tenantSlug", "isActive")`,
    `CREATE INDEX IF NOT EXISTS "SalesInvoice_tenantSlug_customerId_createdAt_idx" ON "SalesInvoice"("tenantSlug", "customerId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "SalesInvoice_tenantSlug_status_idx" ON "SalesInvoice"("tenantSlug", "status")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "ReceiptVoucher_linkedPaymentReceiptId_key" ON "ReceiptVoucher"("linkedPaymentReceiptId")`,
    `CREATE INDEX IF NOT EXISTS "ReceiptVoucher_tenantSlug_customerId_createdAt_idx" ON "ReceiptVoucher"("tenantSlug", "customerId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ReceiptVoucher_tenantSlug_referenceNumber_idx" ON "ReceiptVoucher"("tenantSlug", "referenceNumber")`,
    `CREATE INDEX IF NOT EXISTS "VendorBill_tenantSlug_vendorId_date_idx" ON "VendorBill"("tenantSlug", "vendorId", "date")`,
    `CREATE INDEX IF NOT EXISTS "PaymentVoucher_tenantSlug_vendorId_date_idx" ON "PaymentVoucher"("tenantSlug", "vendorId", "date")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_tenantSlug_clientAccountId_createdAt_idx" ON "ClientGoodsRequest"("tenantSlug", "clientAccountId", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "ClientGoodsRequest_tenantSlug_status_createdAt_idx" ON "ClientGoodsRequest"("tenantSlug", "status", "createdAt")`,
    `UPDATE "StockBalance" SET "onHandBaseQty" = "qtyOnHandBase", "availableBaseQty" = "qtyOnHandBase" - "reservedBaseQty" - "outboundStagedBaseQty" WHERE "onHandBaseQty" = 0 AND "qtyOnHandBase" <> 0`,
    `UPDATE "ItemUnitConversion" SET "multiplierToBase" = "factorToBase", "bulkUnitPrice" = COALESCE("bulkUnitPrice", "sellPrice") WHERE "multiplierToBase" = 1 AND "factorToBase" <> 1`,
    `CREATE INDEX IF NOT EXISTS "InventoryItem_tenantSlug_sectorType_isActive_idx" ON "InventoryItem"("tenantSlug", "sectorType", "isActive")`,
    `CREATE INDEX IF NOT EXISTS "InventoryItem_tenantSlug_status_idx" ON "InventoryItem"("tenantSlug", "status")`,
    `CREATE INDEX IF NOT EXISTS "StockBalance_tenantSlug_itemId_warehouseId_idx" ON "StockBalance"("tenantSlug", "itemId", "warehouseId")`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_idempotencyKey_key" ON "WhatsAppOutboxMessage"("idempotencyKey")`,
    `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_tenantSlug_status_createdAt_idx" ON "WhatsAppOutboxMessage"("tenantSlug", "status", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_tenantSlug_direction_createdAt_idx" ON "WhatsAppOutboxMessage"("tenantSlug", "direction", "createdAt")`,
    `CREATE INDEX IF NOT EXISTS "WhatsAppOutboxMessage_externalMessageId_idx" ON "WhatsAppOutboxMessage"("externalMessageId")`,
  ];
  for (const sql of postColumnSql) {
    try {
      await client.$executeRawUnsafe(sql);
    } catch {
      // Non-fatal idempotent index guard
    }
  }

  // Wave 4 additive SQLite schema parity (load Wave 4 migration file if present and apply sanitized DDL)
  try {
    const wave4MigPath = path.resolve(
      /*turbopackIgnore: true*/ process.cwd(),
      "prisma",
      "migrations",
      "20261206180000_wave4_commercial_controls_and_extensions",
      "migration.sql"
    );
    if (fs.existsSync(/*turbopackIgnore: true*/ wave4MigPath)) {
      const wave4Raw = fs.readFileSync(/*turbopackIgnore: true*/ wave4MigPath, "utf8");
      const wave4Stmts = prepareSqliteMigrationStatements(wave4Raw);
      for (const stmt of wave4Stmts) {
        try {
          await client.$executeRawUnsafe(stmt);
        } catch {
          // Non-fatal idempotent guard
        }
      }
    }
  } catch {
    // Non-fatal
  }
}

export async function ensureSqliteAdditiveSchema(client: {
  $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<unknown>;
}): Promise<void> {
  await ensureAdditiveColumns(client);
}

async function runSelfHealingBootstrap(): Promise<void> {
  if (!isSqliteRuntime()) return;

  ensureDatabaseDirectoryExists();

  // Enable foreign keys & WAL journal mode for reliability under concurrent LAN access
  try {
    await prisma.$executeRawUnsafe("PRAGMA foreign_keys = ON;");
    await prisma.$queryRawUnsafe("PRAGMA journal_mode = WAL;");
    await prisma.$queryRawUnsafe("PRAGMA busy_timeout = 5000;");
  } catch {
    // Some SQLite environments may restrict WAL; non-fatal
  }

  const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table'"
  );
  const existingTableNames = new Set(tables.map((t) => t.name));
  const missingTables = REQUIRED_CORE_TABLES.filter(
    (table) => !existingTableNames.has(table)
  );

  if (missingTables.length > 0) {
    console.log(
      `[SQLite Bootstrap] Missing core tables detected (${missingTables.join(", ")}). Running zero-CLI pure-runtime schema initialization...`
    );
    await applyMigrationsIfNeeded(true);
    await ensureAdditiveColumns(prisma);
    await seedDefaultBaselineRecords();
    console.log("[SQLite Bootstrap] Self-healing SQLite initialization completed successfully.");
  } else {
    // Check if any new migration files need to be applied, and ensure baseline singletons exist
    await applyMigrationsIfNeeded(false);
    await ensureAdditiveColumns(prisma);
    await seedDefaultBaselineRecords();
  }

  // Automated rolling SQLite backup (at most once per 24 hours)
  try {
    const { performDailyAutoBackupIfNeeded } = await import("./backupService");
    await performDailyAutoBackupIfNeeded();
  } catch (backupErr) {
    console.warn("[SQLite Bootstrap] Daily auto-backup notice:", backupErr);
  }
}

export async function ensureSqliteDatabaseReady(): Promise<void> {
  if (!isSqliteRuntime()) return;

  const tenantCtx = getTenantContext();
  if (tenantCtx && tenantCtx.tenantId !== "default") {
    // Isolated tenant databases are initialized upon resolution by getTenantPrisma()
    return;
  }

  const currentDbUrl = process.env.DATABASE_URL || "";
  if (
    globalForSqliteInit.__uasSqliteInitReady &&
    globalForSqliteInit.__uasSqliteInitDbUrl === currentDbUrl
  ) {
    return;
  }

  if (
    !globalForSqliteInit.__uasSqliteInitPromise ||
    globalForSqliteInit.__uasSqliteInitDbUrl !== currentDbUrl
  ) {
    globalForSqliteInit.__uasSqliteInitDbUrl = currentDbUrl;
    globalForSqliteInit.__uasSqliteInitReady = false;
    globalForSqliteInit.__uasSqliteInitPromise = runSelfHealingBootstrap()
      .then(() => {
        globalForSqliteInit.__uasSqliteInitReady = true;
      })
      .catch((err) => {
        // Reset promise so subsequent request can retry if transient lock occurred
        globalForSqliteInit.__uasSqliteInitPromise = undefined;
        globalForSqliteInit.__uasSqliteInitReady = false;
        console.error("[SQLite Bootstrap] Initialization error:", err);
        throw err;
      });
  }

  await globalForSqliteInit.__uasSqliteInitPromise;
}

/**
 * Standalone SQLite file bootstrapper using Node's built-in `node:sqlite` (`DatabaseSync`).
 * Applies sanitized Prisma migrations (including PostgreSQL baseline DDL stripped cleanly for SQLite)
 * without requiring `@prisma/client` to be generated for SQLite.
 */
export async function bootstrapSqliteFileFromMigrations(
  dbFilePath: string,
  extraSql?: string
): Promise<{
  tableNames: string[];
  appliedMigrations: number;
  appliedStatements: number;
}> {
  const absPath = path.resolve(/*turbopackIgnore: true*/ dbFilePath);
  fs.mkdirSync(/*turbopackIgnore: true*/ path.dirname(absPath), { recursive: true });

  type SqliteStatement = {
    all: (...params: unknown[]) => Array<Record<string, unknown>>;
    run: (...params: unknown[]) => unknown;
  };
  type SqliteDb = {
    exec: (sql: string) => void;
    prepare: (sql: string) => SqliteStatement;
    close: () => void;
  };
  const dynamicImport = Function("specifier", "return import(specifier)") as (
    s: string
  ) => Promise<{ DatabaseSync: new (path: string) => SqliteDb }>;
  const { DatabaseSync } = await dynamicImport("node:sqlite");

  const db = new DatabaseSync(absPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "checksum" TEXT NOT NULL,
        "finished_at" DATETIME,
        "migration_name" TEXT NOT NULL,
        "logs" TEXT,
        "rolled_back_at" DATETIME,
        "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "applied_steps_count" INTEGER NOT NULL DEFAULT 0
      );
    `);

    const migrations = loadMigrationFilesFromDisk();
    if (extraSql?.trim()) {
      migrations.push({ name: "99999999999999_extra_ddl", sql: extraSql });
    }

    let appliedMigrations = 0;
    let appliedStatements = 0;
    const insertMig = db.prepare(
      `INSERT OR IGNORE INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "started_at", "applied_steps_count") VALUES (?, ?, ?, ?, NULL, ?, ?)`
    );

    for (const mig of migrations) {
      const statements = prepareSqliteMigrationStatements(mig.sql);
      let stepCount = 0;
      for (const stmt of statements) {
        try {
          db.exec(stmt);
          stepCount++;
          appliedStatements++;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("already exists") || msg.includes("duplicate column name")) {
            stepCount++;
            appliedStatements++;
            continue;
          }
          throw err;
        }
      }
      const checksum = crypto.createHash("sha256").update(mig.sql, "utf8").digest("hex");
      const nowIso = new Date().toISOString();
      insertMig.run(crypto.randomUUID(), checksum, nowIso, mig.name, nowIso, stepCount);
      appliedMigrations++;
    }

    const rows = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name ASC`)
      .all();
    return {
      tableNames: rows.map((r) => String(r.name || "")),
      appliedMigrations,
      appliedStatements,
    };
  } finally {
    db.close();
  }
}

export function resetSqliteBootstrapCacheForTests(): void {
  globalForSqliteInit.__uasSqliteInitReady = false;
  globalForSqliteInit.__uasSqliteInitPromise = undefined;
  globalForSqliteInit.__uasSqliteInitDbUrl = undefined;
}
