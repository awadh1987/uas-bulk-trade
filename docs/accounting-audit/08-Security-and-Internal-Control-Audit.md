# 08 — Security, Internal Controls & Multi-Tenancy Audit

**Audit Date:** 2026-12-06 | **Baseline:** Git `3210bc5` (`/var/www/trading-ye`)

---

## 1. Live Environment Secret Mismatch & Authentication Weaknesses

### 1.1 Proven Live Production Secret Fallback
- **PROVEN FACT (`.env.production` + `src/lib/`):**
  - `/var/www/trading-ye/.env.production` sets `SESSION_SECRET=SET` and `JWT_SECRET=SET`, while leaving **`UAS_SESSION_SECRET=UNSET`**, **`UAS_VENDOR_ADMIN_TOKEN=UNSET`**, **`UAS_CLIENT_PORTAL_SECRET=UNSET`**, and **`UAS_WEBHOOK_SECRET=UNSET`**.
  - `src/lib/authSession.ts:21-30`, `src/lib/clientPortal/clientAuth.ts:126-138`, and `src/lib/whatsapp/outboxService.ts:75` read ONLY `UAS_SESSION_SECRET` / `UAS_VENDOR_ADMIN_TOKEN` / `UAS_CLIENT_PORTAL_SECRET` — **never `SESSION_SECRET` or `JWT_SECRET`** — and silently fall back to `"uas-enterprise-hmac-session-secret-2026"`.
  - `src/lib/treasury/bankWalletGateway.ts:552-555` reads ONLY `UAS_WEBHOOK_SECRET` and falls back to `"uas-default-webhook-hmac-secret-2026"`.
- **RISK [CRITICAL]:** All live production staff session cookies (`uas_session`), client portal tokens, and bank gateway webhook signatures are currently signed/verified using publicly readable hardcoded strings from the codebase.

### 1.2 Live Unauthenticated Public Voice-Gate Exposure
- **PROVEN FACT (`.env.production` + `ss -tlnp` + Nginx + `src/app/api/`):**
  - `.env.production` leaves `TRADING_YE_GATE_TOKEN=UNSET` and `TRADING_YE_GATE_URL=UNSET` (defaults to `http://127.0.0.1:8765`, where a `python3` listener is active).
  - Nginx config (`trading-ye.online` & `adminportal.trading-ye.online`) proxies `location /` directly to `127.0.0.1:3010` without blocking `/api/internal/*` or `/api/voice-gate`.
  - `GET/POST /api/voice-gate/route.ts:20-78` performs **ZERO authentication** and proxies arbitrary payloads to `127.0.0.1:8765`.
  - `POST /api/internal/voice-gate/execute/route.ts:19-25, 67, 90-93` **fails open** whenever `TRADING_YE_GATE_TOKEN` is unset, bypasses `withTenantRoute`, and executes `registerTenantWithoutPayment`, `issueSuperadminTenantLicense`, and `submitApprovalRequest` under hardcoded `SUPERADMIN` authority.
- **RISK [CRITICAL]:** Unauthenticated internet callers can mint valid Ed25519 licenses, provision unpaid tenants, and inject approval requests.

### 1.3 Login, Password & Admin Recovery Weaknesses
- `POST /api/auth/login/route.ts`: No brute-force rate limiting or account lockout; returns distinct status codes (`404` missing user at `L62`, `403` suspended at `L71`, `401` wrong password at `L106`) enabling user enumeration.
- Default seeded admin password (`tenantDbManager.ts:1460`) and default new-user password (`users/route.ts:41`) is `"123456"` with `mustChangePassword: false`.
- `POST /api/auth/recover-admin/route.ts`: Rate limiter is in-memory and trusts spoofable `x-forwarded-for` (`L72-75`); if `loadInstalledLicense().license` is `null`, installed-license verification is skipped (`L178-190`), permitting password reset on unlicensed instances with any vendor-signed license file.
- Session revocation (`governanceStore.ts:90-171`) uses local `governance.json` rather than PostgreSQL, risking stale revocations under multi-worker scaling.

---

## 2. Unauthenticated, Fail-Open & RBAC Bypass Endpoints

| Endpoint (`src/app/api/...`) | Exact Defect (`file:line`) | Severity | Impact |
|---|---|---|---|
| `GET/POST /api/voice-gate` | `voice-gate/route.ts:20-78` — **Zero auth**; forwards caller JSON with bearer token | `CRITICAL` | Unauthenticated remote command/approval proxy |
| `POST /api/internal/voice-gate/execute` | `execute/route.ts:19-25,67,90-93` — **Fail-open** when `TRADING_YE_GATE_TOKEN` unset; non-constant `!==` | `CRITICAL` | Unauthenticated `SUPERADMIN` tenant creation & Ed25519 license minting |
| `GET/POST /api/support/chat` | `support/chat/route.ts:17-116` — **Zero auth**; targets tenant via `x-uas-tenant-id` | `HIGH` | Cross-tenant diagnostics, AI memory (`retrieveServerCopilotMemories`) & Gemini synthesis leak |
| `GET /api/public/verify` | `public/verify/route.ts:16-179` — **Zero auth**; ignores `showPublicMetrics` & `showPublicVerify` | `HIGH` | Exposes live `totalAssets`, `totalRevenue`, `postedJournals`, and enumerates all invoices/bills/vouchers/JEs by number |
| `GET /api/portal/thread-file/[tenantKey]/[filename]` | `thread-file/.../route.ts:6-33` — **Zero auth**, no `withTenantRoute` | `HIGH` | Unauthenticated download of private trade thread invoices, receipts & spreadsheets |
| `GET /api/public/vision-attachment/[tenantKey]/[filename]` | `vision-attachment/.../route.ts:6-24` — **Zero auth** | `HIGH` | Unauthenticated download of AI Vision archived financial receipts/invoices |
| `GET /api/system/settings` | `system/settings/route.ts:16-28` — **Zero auth** | `HIGH` | Exposes tenant accounting config, control accounts & period lock date |
| `POST /api/audit/log` | `audit/log/route.ts:30` — Calls `authorizeApiAction(..., {})` with no `action` | `HIGH` | Read-only `EXTERNAL_AUDITOR` passes `isReadOnly` check (`apiHelpers.ts:566`) and can forge `ImmutableAuditLog` entries |
| `POST /api/auth/logout` | `auth/logout/route.ts:18-38` — Falls back to unauthenticated `body.actorId` | `MEDIUM` | Unauthenticated callers can inject `USER_LOGOUT` rows into audit logs |
| `GET /api/bootstrap` & `GET /api/users` | `bootstrap/route.ts:26-41`; `users/route.ts:9-15` — No module/project filtering | `HIGH` | `SALES_COLLECTOR` / `FIELD_ACCOUNTANT` receives full tenant users, treasury accounts, projects, expenses, wages & audit logs |
| `POST /api/sync/push` & `GET /api/sync/pull` | `sync/push/route.ts:15` (no `moduleId`); `sync/pull/route.ts:14` (no restrictions) | `HIGH` | Restricted roles can push `InventoryItem` price changes / unposted `OperatingExpense` / `WorkerWageEntry` and pull all tenant changes |
| `POST /api/ai/agent` | `agentServerExecutor.ts:315,343`; `ai/agent/route.ts:65-71` | `HIGH` | `TREASURY_TRANSFER` checks `canCreate("treasury")` not `canManageTreasury` (privilege escalation for `SALES_COLLECTOR`/`FIELD_ACCOUNTANT`); unsigned `confirmAction`; no idempotency |
| `/api/approvals/rules` | `approvals/rules/route.ts:36,65,100` | `MEDIUM` | Passes `auth.actor.userRole` string instead of `user` object to `hasGranularPermission`, bypassing per-user overrides |
| `POST /api/system/restore` | `system/restore/route.ts:154-235` | `HIGH` | Reads `localSnapshotName` from disk & parses multipart upload BEFORE calling `authorizeApiAction` |

*(Positive note: Across all 188 API route files, no authenticated route uses `extractActor()` without `resolveVerifiedActor()` / `authorizeApiAction()`, and `resolveVerifiedActor` at `apiHelpers.ts:176-203` rejects unsigned `x-uas-user-id`/`x-uas-role` headers.)*

---

## 3. Segregation of Duties (SoD) & Approval Governance

1. **Rule Tampering & Self-Approval (`permissions.ts:295,302,303` + `approvalEngine.ts:502-507`):** `CHIEF_ACCOUNTANT` holds `canPostLedger: true`, `canDecideApprovals: true`, AND `canConfigureApprovals: true` — enabling them to set `allowSelfApproval: true` or delete an `ApprovalRule` via `/api/approvals/rules`, post a transaction, and approve it themselves.
2. **Null-Rule Approval Escalation (`approvalEngine.ts:510` + `permissions.ts:274,282`):** When `requireApprovalWorkflow = true` creates an `ApprovalRequest` with `rule === null`, `decideApprovalRequest` skips `requiredRole`, allowing `PROJECT_MANAGER` (`canApprove: true`, `canPostLedger: false`) to approve GL postings.
3. **Combined Maker/Checker Roles (`permissions.ts:249-308`):** `SUPER_ADMIN` and `CHIEF_ACCOUNTANT` combine entry creation, posting, approval, and deletion/voiding (`canCreate`, `canPostLedger`, `canApprove`, `canDeleteVoid`). No sequential multi-level approval workflow (Preparer -> Reviewer -> Controller) exists.
4. **6 Direct Approval Bypasses:**
   - `POST /api/accounting/journal` with `entryType: "OPENING"` or `"ADJUSTMENT"` (`ledgerService.ts:896`)
   - `POST /api/installments` (`CUSTOMER_RECEIPT` / `WORKER_PAYOUT` in `documentDelegatedSources`, `L873-891`)
   - `POST /api/inventory/movements` (`INVENTORY_MOVEMENT` in `documentDelegatedSources`)
   - `POST /api/ai/extract-document/post` (client-supplied `sourceType`, `L79`)
   - `core2OpsService.ts` (`skipApprovalCheck: true` on Core 2 inbound bills/payments & outbound dispatch)
   - `ops/inventory/control/route.ts:585` & `ops/returns/route.ts:85` (client `skipApprovalCheck` for `SUPER_ADMIN`)

---

## 4. Audit Trail & Period Lock Controls

- **Non-Verifiable `ImmutableAuditLog` Hash (`serverBootstrap.ts:127-137`):** `generateAuditHash` outputs `"UAS-" + sha256(payload + ":" + Date.now()).slice(0, 6)` — only 24 bits of entropy, **no prior-row hash chaining**, and includes unstored `Date.now()` milliseconds so hashes cannot be recomputed or verified. `bankWalletGateway.ts:516` writes `"HASH-${Date.now()}-${dispatch.id}"`.
- **Audit Log Destruction via Restore (`backupService.ts:136-137, 1578-1580, 1737-1789`):** `FULL_SCHEMA_TABLE_ORDER` includes `"auditLog"` and `"immutableAuditLog"`. JSON restore calls `deleteMany()` on both audit tables (and `restore/route.ts:100-108` does not enforce SHA-256 checksums on `UAS-FULL-SCHEMA-JSON-V1`); `pg_restore --clean` drops and replaces them.
- **Scoped Reset Wipes Closed Fiscal Years (`scopedResetEngine.ts:84, 248, 546-604`):** `precheckScopedReset` emits only a warning and returns `safeToProceed: true` when `CLOSED` fiscal years exist; `executeScopedReset` physically deletes `JournalEntry`, `JournalEntryLine`, `SalesInvoice`, `VendorBill`, and `ApprovalRequest` across closed years.
- **Period Unlocking Risk (`permissions.ts:276` + `audit/lock/route.ts:43-53`):** `PROJECT_MANAGER` has `canLockPeriod: true`, allowing them to clear `periodLockDate` or alter period lock status. `POST /api/accounting/periods` allows `forceClose: true` without `SUPER_ADMIN` and allows reopening periods inside a `CLOSED` fiscal year.

---

## 5. Multi-Tenancy Isolation Audit

| Isolation Mode | Implementation (`tenantDbManager.ts`) | Verified Security Posture |
|---|---|---|
| **`DEDICATED_DB`** (used by `alnsyry`) | Separate PostgreSQL database (`trading_ye_alnsyry`) via `AsyncLocalStorage` proxy (`src/lib/prisma.ts:30-40`) | **STRONG for authenticated routes** (`apiHelpers.ts:207-220` validates session `tid` vs tenant context). **COMPROMISED** by unauthenticated routes trusting `x-uas-tenant-id` (`/api/support/chat`, `/api/public/verify`), unauthenticated URL-path file routes (`/api/portal/thread-file/*`, `/api/public/vision-attachment/*`), and unscoped `inFlightMap` in `idempotencyGuard.ts:56`. |
| **`SCHEMA`** (used by test schemas) | PostgreSQL `?schema=tenant_<slug>` | Same as `DEDICATED_DB` at application routing layer; shares PostgreSQL cluster role `trading_ye_user`. |
| **`POOLED_RLS`** | Shared `public` schema | **100% BROKEN / FAIL-OPEN [CRITICAL]:** `setTenantRlsContextTx` (`L316-326`) is dead code; RLS policy (`L340-348`) allows all rows when `app.current_tenant` is NULL/empty; only 7 of 86 tables have RLS enabled (`L363-374`). |
| **Header Precedence & Proxy** | `src/proxy.ts:145-167`, `tenantContext.ts:76-134` | `extractTenantResolutionFromRequest` trusts `x-uas-tenant-id` / `x-uas-resolved-tenant` BEFORE verified session `tid`, and `src/proxy.ts:160` skips apex-default stripping on `/api/*` routes. |
