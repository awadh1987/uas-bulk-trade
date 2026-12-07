# Trading-YE Enterprise Expansion Specification (Phases A–E)

- **Target Codebase:** `/var/www/trading-ye` (`trading-ye.online`, `<slug>.trading-ye.online`, `adminportal.trading-ye.online`)
- **Sibling Isolation:** `/var/www/uas-qat` (`uas-qat.service`, `uas_*` DBs) and `/opt/eventledger` (`eventledger-*.service`, `eventledger_prod`) MUST remain completely untouched.
- **Build Policy:** Defer `npm run build:cloud`, `node scripts/sync-standalone.mjs`, and `systemctl restart trading-ye.service` until the final phase (`Phase E`).

---

## 1. Strategic Objectives & Non-Duplication Architecture

Every phase extends existing `trading-ye` Prisma models, tenant routing/DB helpers, and UI shells rather than introducing duplicate tables or parallel services:

1. **Total White-Label & Custom Branding (`Phase A`):** Extends existing `EnterpriseProfile` (`id = "default"`) and `SystemSettings`, `src/lib/branding.ts`, `src/lib/brandingAssets.ts`, `src/lib/themeEngine.ts`, `/api/tenant/config`, `/api/system/branding/upload`, and all UI/print/PDF/Excel surfaces so any tenant can completely replace all default UAS branding with its own corporate identity.
2. **Custom Domain Hosting (`Phase B`):** Adds `TenantCustomDomain` mapped onto existing `TenantRegistry` (`@@map("tenants")` in `prisma/schema.prisma` & `src/lib/tenant/tenantRegistry.ts`), `src/proxy.ts`, `src/lib/tenant/tenantContext.ts`, `src/lib/publicTenantResolver.ts`, and `src/lib/tenant/tenantSlug.ts`.
3. **Custom Server Database & Local DB Host / BYO-DB (`Phase C`):** Extends `TenantRegistry` and adds AES-256-GCM encrypted `TenantDatabaseConfig` (including `localDbHost` — verified absent from current `schema.prisma`, `tenantRegistry.ts`, `tenantDbManager.ts`, and `TenantAdminConfigPanel.tsx`), mapped directly onto `src/lib/tenant/tenantDbManager.ts`, `src/lib/serverConnection.ts`, `src/lib/transportResolver.ts`, and `TenantAdminConfigPanel.tsx`.
4. **Tenant Team Chat, Rich Media Attachments & Notification Engine (`Phase D`):** Adds internal staff collaboration tables (`TeamChatChannel`, `TeamChatMember`, `TeamChatMessage`, `TeamChatAttachment` — kept distinct from external client portal threads in `ClientPortalThreadMessage`), wired directly into existing `NotificationEvent` (`prisma/schema.prisma`), `src/lib/notifications/notificationService.ts`, `NotificationCenterDrawer.tsx`, and `UasAppShell.tsx`.
5. **External WhatsApp Messaging & Commercial Client Portal Polish (`Phase E`):** Extends existing `WhatsAppOutboxMessage`, `TenantIntegrationSetting`, and `src/lib/whatsapp/outboxService.ts` (`encryptTenantWhatsAppSecret`, `decryptTenantWhatsAppSecret`, `createWhatsAppDraftTx`, `approveAndSendWhatsAppDraft`), plus existing `ClientPortalThreadMessage`, `ClientGoodsRequest`, `ClientReturnRequest`, `ItemSpecialOffer` (`clientTier`), `ClientPortalAccount` (`clientType`), `ClientPortalApp.tsx`, and `ClientTradeCenter.tsx`.

---

## 2. Phase A — Total Custom Branding & White-Label Engine

### 2.1 Existing Model Mapping & Data Schema (`prisma/schema.prisma`)

Extend existing `EnterpriseProfile` (`id = "default"`) in place (reusing existing `faviconUrl`, `brandColor`, `logoUrl`, `taglineAr/En`, `welcomeNoticeAr/En`, `supportEmail`, `contactPhone/WhatsApp/Address`) with the 18 additive white-label fields (19 total with `faviconUrl`):

| Field | Type / Default | Purpose |
| --- | --- | --- |
|---|---|---|
| `whiteLabelEnabled` | `Boolean @default(false)` | Master switch: when `true`, suppresses all UAS names, logos, favicons, badges, `"Powered by UAS"`, and `"UAS-*"` filenames |
| `brandDisplayNameAr` | `String?` | Custom Arabic brand title across navbar, landing, login, portal, and reports |
| `brandDisplayNameEn` | `String?` | Custom English brand title across navbar, browser `<title>`, and reports |
| `brandShortMark` | `String?` | 1–6 char monogram badge fallback when no image logo is uploaded |
| `primaryColor` | `String?` | Hex `^#[0-9A-Fa-f]{6}$` mapped to `--brand-primary`, `--tenant-accent`, `--accent` |
| `accentColor` | `String?` | Hex `^#[0-9A-Fa-f]{6}$` mapped to `--brand-accent` |
| `surfaceThemeDefault` | `String?` | `"light" \| "dark" \| "system" \| "emerald" \| "royal"` default theme preset |
| `logoLightUrl` | `String?` | Logo asset for light surfaces |
| `logoDarkUrl` | `String?` | Logo asset for dark surfaces |
| `faviconUrl` | `String?` *(existing)* | Custom browser tab icon & apple-touch-icon |
| `loginBannerUrl` | `String?` | Custom banner image for staff login & client portal login |
| `loginHeadlineAr` / `loginHeadlineEn` | `String?` | Custom bilingual headline on login views |
| `loginSubtitleAr` / `loginSubtitleEn` | `String?` | Custom bilingual subtitle on login views |
| `footerCopyrightAr` / `footerCopyrightEn` | `String?` | Custom bilingual copyright footer across Landing, Login & Client Portal |
| `documentFooterNoteAr` / `documentFooterNoteEn` | `String?` | Custom bilingual footer note on printed vouchers, statements, PDFs & Excel exports |

### 2.2 API, RBAC, Validation & Asset Serving

- **`GET /api/public/tenant-branding` (`src/app/api/public/tenant-branding/route.ts`):**
  - Unauthenticated endpoint resolving tenant **strictly** from verified `X-Forwarded-Host` / `Host` headers (`<slug>.trading-ye.online`, `<slug>.qat.world`, or verified custom domain in Phase B; never `?slug=` query, cookies, or `x-uas-tenant-id` header spoofing).
  - Returns **only safe public branding fields** (never internal DB names/paths, credentials, secrets, license IDs, or financial metrics).
- **`GET / PUT / PATCH /api/tenant/config` (`src/app/api/tenant/config/route.ts`):**
  - Mutations (`PUT` / `PATCH`) enforce `canManageSettings` (`SUPER_ADMIN` or custom permission `canManageSettings` / `canManageLandingCms`) via `authorizeApiAction(..., { moduleId: "system", action: "settings" })`.
  - Wrapped in `withIdempotency` (`IdempotencyRecord` via `src/lib/idempotencyGuard.ts`).
  - Validates hex colors (`^#[0-9A-Fa-f]{6}$`), safe local/uploaded asset paths or sanitized `data:image/*` payloads (blocking path traversal `..`, external `http(s)://`, `javascript:`, SVG `<script>`), `surfaceThemeDefault`, and `brandShortMark`.
  - Records mutations to both `AuditLog` (`recordAuditDiffTx`) and `ImmutableAuditLog` (`appendAuditLogTx`) inside `prisma.$transaction`.
  - Supports `resetToDefaultBrand: true` to clear all white-label overrides and delete tenant brand asset files.
- **Asset Upload & Serving (`src/lib/brandingAssets.ts`, `/api/system/branding/upload`, `/api/public/tenant/{logo,favicon,asset}`):**
  - Supports `logo`, `logo-light`, `logo-dark`, `favicon`, and `login-banner` with SVG script sanitization and `X-Content-Type-Options: nosniff`.
  - When `whiteLabelEnabled === true` and no image asset is uploaded, `/api/public/tenant/logo` and `/api/public/tenant/favicon` serve a generated SVG monogram using `brandShortMark` + `primaryColor` rather than falling back to `/uas-logo.png` or `/favicon-32x32.png`.

### 2.3 UI, Client Portal, Print/PDF & Excel Integration

- **`src/lib/branding.ts` & `src/lib/themeEngine.ts`:** Centralize `resolveBrandDisplayName`, `resolveBrandMonogram`, `resolveEffectiveBrandInfo`, `buildEnglishTabTitle`, `--brand-primary`, and `--brand-accent`.
- **UI Components:** `DualLogoBadge.tsx`, `LandingPage.tsx`, `LoginView.tsx`, `SidebarNav.tsx`, `TopCommandBar.tsx`, `UasAppShell.tsx`, `ClientPortalApp.tsx`, and `UasPrintLayout.tsx`.
- **Documents & Exports:** `src/lib/print/uasDocumentPrinter.ts`, `src/lib/uiFormatters.ts`, and `src/lib/excelExport.ts` suppress all `"UAS"`, `"Powered by UAS"`, `"Unified Accounting System"`, and `"النظام المحاسبي الموحد"` strings and `"UAS-"` filename prefixes when `whiteLabelEnabled === true`.
- **White-Label Branding Studio (`TenantAdminConfigPanel.tsx`):** Interactive Light/Dark live preview (Browser Tab, Navbar, Login Card, Print Voucher Footer) + one-click Reset to UAS Defaults.

---

## 3. Phase B — Custom Domain Hosting (`erp.client-domain.com`)

### 3.1 Existing Model Mapping & Data Model (`TenantCustomDomain`)

Map `TenantCustomDomain` directly onto existing `TenantRegistry` (`@@map("tenants")` in `prisma/schema.prisma`, managed by `src/lib/tenant/tenantRegistry.ts`):

- `id` (`String @id @default(cuid())`)
- `tenantSlug` (`String`, referencing `TenantRegistry.slug`)
- `domain` (`String @unique` — lowercase FQDN, e.g., `erp.acme-trade.com`)
- `verificationToken` (`String` — random 32-byte hex for TXT record `_uas-verify.<domain>`)
- `status` (`String` — `"PENDING_DNS" | "VERIFIED" | "ACTIVE" | "SUSPENDED" | "FAILED"`)
- `sslStatus` (`String` — `"PENDING" | "ISSUED" | "RENEWAL_DUE" | "ERROR"`)
- `lastCheckedAt` (`DateTime?`), `verifiedAt` (`DateTime?`), `lastError` (`String?`)
- `isPrimary` (`Boolean @default(false)`)
- `createdAt`, `updatedAt`

### 3.2 Deterministic Tenant Resolution (`src/proxy.ts`, `src/lib/tenant/tenantContext.ts`, `src/lib/publicTenantResolver.ts`)

- Resolution priority for web & public branding requests:
  1. Verified `X-Forwarded-Host` / `Host` matching an `ACTIVE` `TenantCustomDomain` -> resolves `tenantSlug`.
  2. Verified `X-Forwarded-Host` / `Host` matching `<slug>.trading-ye.online` (or `<slug>.qat.world` via `extractSubdomainSlugFromHost` in `src/lib/tenant/tenantSlug.ts`) -> resolves `tenantSlug`.
  3. Authenticated session `tid` or signed desktop/mobile `x-uas-tenant-id` header (rejecting header spoofing when mismatched with session `tid`).
- Reserved domains (`trading-ye.online`, `www.trading-ye.online`, `adminportal.trading-ye.online`, `qat.world`, `*.qat.world`, localhost/IPs) cannot be claimed as tenant custom domains.

### 3.3 DNS Verification & Reverse-Proxy Provisioning (`src/lib/tenant/customDomainService.ts` & `/api/tenant/domains`)

- `POST /api/tenant/domains`: Registers domain, generates `verificationToken`, returns exact DNS instructions (`CNAME` -> `tenants.trading-ye.online` or `A` -> server IP + `TXT` `_uas-verify.<domain>`).
- `POST /api/tenant/domains/[id]/verify`: Performs `dns.promises.resolveTxt` / `resolveCname` / `resolve4` check; transitions `PENDING_DNS` -> `VERIFIED`.
- `POST /api/tenant/domains/[id]/activate`: Generates an isolated Nginx server block under `/etc/nginx/sites-available/tenant-domain-<slug>.conf` (including `location ^~ /api/internal/ { deny all; }`), runs `nginx -t`, reloads Nginx safely, and optionally runs `certbot --nginx -d <domain> --non-interactive --agree-tos` when `ENABLE_AUTO_CERTBOT=true`, updating `status = "ACTIVE"` and `sslStatus = "ISSUED"`.

---

## 4. Phase C — Custom Server Database & Local DB Host (BYO-DB / Remote & Local/LAN PostgreSQL)

### 4.1 Existing Model Mapping & Encrypted Profile (`TenantDatabaseConfig` + `localDbHost`)

Inspected `prisma/schema.prisma`, `src/lib/tenant/tenantRegistry.ts`, `src/lib/tenant/tenantDbManager.ts`, and `src/components/TenantAdminConfigPanel.tsx`: **`localDbHost` does not yet exist** anywhere in those files. Extend `TenantRegistry` (`isolationMode`, `postgresDb`, `sqliteDbPath`) and add `TenantDatabaseConfig` (keyed by `tenantSlug @unique`) inside `prisma/schema.prisma`, wiring into `resolveTenantDatabaseUrl` and `getTenantPrisma` in `src/lib/tenant/tenantDbManager.ts`, `src/lib/serverConnection.ts`, `src/lib/transportResolver.ts`, and `TenantAdminConfigPanel.tsx`:

- `localDbHost` (`String?`): Host/IP/DSN target for tenants hosting their database on a local office/LAN server or local machine.
- Supported `dbMode` values:
  - `DEDICATED_DB` (managed PostgreSQL DB on platform cluster)
  - `DEDICATED_HOST_PG` (customer-hosted remote PostgreSQL server)
  - `SCHEMA` (isolated PostgreSQL schema)
  - `LOCAL_SQLITE` (desktop/LAN offline-first sync node, using `localDbHost` when configured for local/LAN server hosting)
  - *(Keep `POOLED_RLS` strictly disabled per `tenantDbManager.ts` until full 86-table RLS is certified.)*
- Encrypt remote/custom connection credentials (`host`, `port`, `database`, `username`, `password`, `sslMode`) at rest using **AES-256-GCM** keyed from `TENANT_DB_ENCRYPTION_KEY` (required in production; never returned in plaintext via API—masked as `********`).
- Enforce SSRF / network safety guards on custom/remote DB hosts (blocking link-local `169.254.0.0/16` and blocking loopback/internal platform targets from pointing at platform internal databases such as `trading_ye_prod`, `trading_ye_alnsyry`, `uas_qat_prod`, or `eventledger*`, while allowing legitimate tenant-configured local/LAN hosts via `localDbHost` where explicitly permitted and non-conflicting).

### 4.2 Preflight, Migration & Health Diagnostics (`/api/tenant/database/*`)

- `POST /api/tenant/database/test`: Connects with `5s` timeout, verifies PostgreSQL version (`>= 14`), SSL status, `CREATE/INSERT/SELECT` privileges, and checks whether schema tables exist.
- `POST /api/tenant/database/provision`: Reuses `tenantDbManager.ts` + Wave 1–4 SQL migrations + Phase A white-label columns (`CHECK` constraints, deferred double-entry trigger, `ImmutableAuditLog` append-only trigger) and seeds initial COA, currencies, `FY-2026`, and 12 monthly periods.
- `GET /api/tenant/database/health`: Checks live latency, connection pool status (`getTenantPrismaCacheStats`), ledger balance invariant (`unbalanced_posted === 0`), and `localDbHost` / mode status; surfaces status in `TenantAdminConfigPanel.tsx`.

---

## 5. Phase D — Tenant Team Chat, Media/Doc Attachments & Notification Engine

### 5.1 Data Model & Separation from `ClientPortalThreadMessage` (`prisma/schema.prisma`)

Keep external client conversations in existing `ClientPortalThreadMessage` (`ORDER | SUBMISSION | RETURN | GENERAL`) and add internal staff team chat models:

- `TeamChatChannel`: `id`, `tenantSlug`, `code`, `nameAr`, `nameEn`, `channelType` (`"PUBLIC" | "PRIVATE" | "DIRECT" | "DOCUMENT"`), `linkedEntityType` (`"ORDER" | "INVOICE" | "BILL" | "DISPATCH" | "RETURN" | null`), `linkedEntityId` (`String?`), `linkedEntityRef` (`String?`), `createdById`, `isArchived`, `createdAt`.
- `TeamChatMember`: `id`, `channelId`, `userId`, `role` (`"OWNER" | "MEMBER"`), `lastReadAt` (`DateTime?`), `muted` (`Boolean @default(false)`), `@@unique([channelId, userId])`.
- `TeamChatMessage`: `id`, `tenantSlug`, `channelId`, `senderId`, `body` (`String`), `mentionsJson` (`String?` — array of `userId`s), `linkedEntityType` (`String?`), `linkedEntityId` (`String?`), `linkedEntityRef` (`String?`), `replyToMessageId` (`String?`), `editedAt` (`DateTime?`), `deletedAt` (`DateTime?`), `createdAt`.
- `TeamChatAttachment`: `id`, `tenantSlug`, `messageId`, `fileName`, `storedPath`, `mimeType`, `fileSizeBytes`, `attachmentKind` (`"PDF" | "CSV" | "SPREADSHEET" | "IMAGE" | "CAMERA"`), `sha256`, `uploadedById`, `createdAt`.

### 5.2 Attachment Security & Camera/Document Handling (`/api/chat/attachments`)

- Allowed MIME types: `application/pdf`, `text/csv`, `application/vnd.ms-excel`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `image/jpeg`, `image/png`, `image/webp`.
- Max file size: `15 MB` per file; sanitize filename; compute SHA-256; store outside `public/` under `data/tenants/<tenantSlug>/chat-attachments/<YYYY-MM>/`.
- Download/preview route `GET /api/chat/attachments/[id]` requires active authenticated session matching `tenantSlug` AND channel membership (`TeamChatMember`), returning `Content-Disposition` + `X-Content-Type-Options: nosniff`.
- Frontend `TeamChatPanel.tsx`:
  - Channel sidebar (General, Sales/AR, Procurement/AP, Warehouse/Dispatch, Finance/Approvals, Direct Messages, and Document Threads).
  - Document reference picker (`@REQ-...`, `@INV-...`, `@BILL-...`, `@TRIP-...`) rendering clickable preview pills.
  - Attachment toolbar with **Upload PDF / CSV**, **Photo Gallery**, and **Camera Capture** (`<input type="file" accept="image/*" capture="environment" />` + `navigator.mediaDevices.getUserMedia` fallback modal on desktop), inline image/PDF preview, and CSV row-count/header preview card.

### 5.3 Notification Engine Wiring (`src/lib/notifications/notificationService.ts` + `NotificationEvent`)

Extend existing `NotificationEventType` (`src/types/uas.ts`) and `src/lib/notifications/notificationService.ts` (`emitNotification`, `listNotifications`, `markNotificationRead`, `markAllNotificationsRead`) + `NotificationCenterDrawer.tsx` + `UasAppShell.tsx` rather than creating a second notification table:

- Emit tenant-scoped `NotificationEvent` rows on:
  - New message in subscribed channel / direct message (`CHAT_MESSAGE`)
  - `@mention` (`CHAT_MENTION`)
  - Attachment shared on an order/invoice/dispatch (`CHAT_ATTACHMENT`)
  - Approval requested/decided, order status change, dispatch POD, overdue invoice, low stock
- Provide `GET /api/notifications`, `POST /api/notifications/mark-read`, unread counter badge in `TopCommandBar.tsx` / `UasAppShell.tsx`, and one-click deep linking directly to the target chat channel/message or accounting document.

---

## 6. Phase E — External WhatsApp Messaging & Commercial Client Portal Upgrades

### 6.1 Tenant WhatsApp Gateway & Outbox Engine (`src/lib/whatsapp/outboxService.ts`)

Extend existing `TenantIntegrationSetting` (`id = "whatsapp"`), `WhatsAppOutboxMessage`, and `src/lib/whatsapp/outboxService.ts` (reusing `encryptTenantWhatsAppSecret`, `decryptTenantWhatsAppSecret`, `createWhatsAppDraftTx`, `approveAndSendWhatsAppDraft`) with:

- `providerMode`: `"DISABLED" | "META_CLOUD_API" | "TWILIO_WHATSAPP" | "CUSTOM_WEBHOOK"` (extending current `"WHATSAPP_WEB_LINK" | "CLOUD_API" | "CUSTOM_WEBHOOK"`).
- Encrypted API token / `phoneNumberId` / webhook verify token (`AES-256-GCM`).
- Dispatch policy: `"MANUAL_REVIEW_QUEUE"` (staff approves before send) or `"AUTO_EVENT_RULES"` (automated for selected events).
- Event triggers (with `IdempotencyRecord` keys so retries never duplicate messages):
  - Client order confirmed / priced / partially split (`ORDER_CONFIRMED` / `REQUEST_CONFIRMED`)
  - Dispatch trip departed / driver ETA (`DISPATCH_OUT_FOR_DELIVERY`)
  - Sales invoice / receipt / account statement PDF link (`INVOICE_OR_RECEIPT_ISSUED` / `HANDOVER_INVOICE` / `PAYMENT_RECEIPT`)
  - Team chat escalation / urgent approval alert (`URGENT_APPROVAL_ALERT`)
- Inbound webhook `POST /api/webhooks/whatsapp/[tenantSlug]` (HMAC signature verified, constant-time):
  - Logs inbound client replies into `WhatsAppOutboxMessage` (`direction = "INBOUND"`) and posts them into the linked `ClientPortalThreadMessage` / `TeamChatChannel` with attachment support.

### 6.2 Commercial Bulk/Partial & Client Portal Enhancements

- **Customer Price Tiers (`BULK_WHOLESALE`, `PARTIAL_RETAIL`, `VIP_DISTRIBUTOR`):** Extend existing `ItemSpecialOffer.clientTier` and `ClientPortalAccount.clientType` to apply tier pricing automatically on portal orders and sales invoices while enforcing `Customer.creditLimit` and overdue-balance warnings.
- **Unified Client Portal Thread & Timeline (`ClientPortalApp.tsx` / `ClientTradeCenter.tsx` / `ClientPortalThreadMessage`):**
  - Order/SKU/Return quick-reference pills inside client threads.
  - Camera/photo/PDF attachment uploads for payment proofs (`ClientPaymentReceipt`) and damaged-goods return claims (`ClientReturnRequest`), authenticated and tenant-isolated.
  - Visual Arabic/English order milestone tracker (`Submitted -> Priced -> Reserved -> Dispatched -> Delivered / Settled`) + "Send via WhatsApp" quick-share for staff.

---

## 7. Security, Testing & Build Acceptance Criteria

- Every new route uses `withTenantRoute` + `authorizeApiAction` + `withIdempotency` (for mutations).
- Zero tests touch `trading_ye_prod` or `trading_ye_alnsyry` (`src/lib/testDbGuard.ts` & `tests/_guardProdDb.ts` enforced).
- `npm run typecheck`, `npm run lint` (`0` errors/warnings), and all isolated Phase A–E test suites (`node scripts/run-isolated-tests.mjs`) pass before running the single final `NODE_OPTIONS="--max-old-space-size=2048" npm run build:cloud` + `node scripts/sync-standalone.mjs` + `systemctl restart trading-ye.service`.
