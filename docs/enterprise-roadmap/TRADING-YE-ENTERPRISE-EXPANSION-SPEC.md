# Trading-YE Enterprise Expansion Specification (Phases A–E)

**Target Codebase:** `/var/www/trading-ye` (`trading-ye.online`, `<slug>.trading-ye.online`, `adminportal.trading-ye.online`)  
**Sibling Isolation:** `/var/www/uas-qat` (`uas-qat.service`) and `/opt/eventledger` (`eventledger-*.service`) MUST remain completely untouched.  
**Build Policy:** Defer `npm run build:cloud`, `node scripts/sync-standalone.mjs`, and `systemctl restart trading-ye.service` until the final phase (`Phase E`).

---

## 1. Strategic Objectives

1. **Total White-Label & Custom Branding (`Phase A`):** Allow every tenant to replace all default UAS branding (name, logos, favicon, theme colors, login copy, printable vouchers, PDFs, Excel exports, and client portal headers) with their own corporate brand identity.
2. **Custom Domain Hosting (`Phase B`):** Allow tenants to host their ERP workspace and client portal on their own domain/subdomain (e.g., `erp.merchant-co.com`) alongside `<slug>.trading-ye.online`, with DNS verification, deterministic host resolution, and automated reverse-proxy/TLS setup.
3. **Custom Server Database & Local DB Host / BYO-DB (`Phase C`):** Allow enterprise and office-LAN tenants to host their database on their own remote server/cluster (`DEDICATED_HOST_PG`) or local/LAN server host (`localDbHost`), with AES-256-GCM encrypted connection strings, preflight connectivity/migration/integrity checks, health diagnostics, and portable backup/restore support.
4. **Tenant Team Chat, Rich Media Attachments & Notification Engine (`Phase D`):** Provide internal team channels, direct threads, and document-linked threads (`REQ-...`, `INV-...`, `BILL-...`, `TRIP-...`) supporting PDF, CSV/XLSX, images, and direct mobile/webcam camera capture—tightly integrated with the in-app Notification Center and strict tenant-scoped access controls.
5. **External WhatsApp Messaging & Commercial Client Portal Polish (`Phase E`):** Connect outbound/inbound WhatsApp Business messaging (templates, delivery status tracking, retry/idempotency, and audit logging) to team chat, approvals, and client order/dispatch/invoice milestones, plus commercial wholesale/partial pricing tiers, credit alerts, and client portal upgrades.

---

## 2. Phase A — Total Custom Branding & White-Label Engine

### 2.1 Data Model (`prisma/schema.prisma` & `EnterpriseProfile`)

Extend `EnterpriseProfile` (and tenant configuration DTOs) with:

- `whiteLabelEnabled` (`Boolean`, default `false`): When `true`, suppresses all platform/UAS branding across tenant UI, login page, client portal, print layouts, PDF exports, and Excel headers.
- `brandDisplayNameAr` (`String?`) & `brandDisplayNameEn` (`String?`): Primary brand title shown in navbar, login card, browser `<title>`, and report headers.
- `brandShortMark` (`String?`): 2–4 char fallback monogram when no image logo is uploaded.
- `primaryColor` (`String?`, hex validated `^#[0-9A-Fa-f]{6}$`), `accentColor` (`String?`), `surfaceThemeDefault` (`String?`: `"light" | "dark" | "system"`).
- `logoLightUrl` (`String?`), `logoDarkUrl` (`String?`), `faviconUrl` (`String?`), `loginBannerUrl` (`String?`).
- `loginHeadlineAr` (`String?`), `loginHeadlineEn` (`String?`), `loginSubtitleAr` (`String?`), `loginSubtitleEn` (`String?`), `footerCopyrightAr` (`String?`), `footerCopyrightEn` (`String?`).
- `documentHeaderHtmlAr` / `documentFooterNoteAr` / `documentFooterNoteEn` (`String?`) for statutory vouchers, invoices, statements, and PODs.

### 2.2 API & Validation (`src/app/api/tenant/config/route.ts`, `/api/system/settings/route.ts`, `/api/public/tenant-branding/route.ts`)

- Public unauthenticated read endpoint `GET /api/public/tenant-branding` resolves tenant strictly by verified `Host` / `X-Forwarded-Host` (subdomain or verified custom domain) and returns **only safe public branding fields** (never internal DB config, secrets, or financial metrics).
- Authenticated `PATCH /api/tenant/config` requires `SUPER_ADMIN` or tenant admin with `canManageSettings`, validates hex colors and uploaded asset paths (preventing path traversal or external XSS URLs), and logs changes to `AuditLog` + `ImmutableAuditLog`.

### 2.3 UI, Print, PDF & Excel Integration

- Update `DualLogoBadge.tsx`, `LandingPage.tsx`, `UasAppShell.tsx`, `ClientPortalApp.tsx`, `UasPrintLayout.tsx`, `uasDocumentPrinter.ts`, and `excelExport.ts`:
  - When `whiteLabelEnabled === true`, render **only** the tenant's logo/monogram and `brandDisplayNameAr/En` (never `"UAS"` or `"Unified Accounting System"`).
  - Dynamically apply CSS custom properties (`--brand-primary`, `--brand-accent`) and tenant `<title>` / favicon.
  - Add a live preview **White-Label Branding Studio** inside `TenantAdminConfigPanel.tsx` with one-click reset to defaults.

---

## 3. Phase B — Custom Domain Hosting (`erp.client-domain.com`)

### 3.1 Data Model (`TenantCustomDomain` in `prisma/schema.prisma`)

Add `TenantCustomDomain`:

- `id` (`String @id @default(cuid())`)
- `tenantSlug` (`String`)
- `domain` (`String @unique` — lowercase FQDN, e.g., `erp.acme-trade.com`)
- `verificationToken` (`String` — random 32-byte hex for TXT record `_uas-verify.<domain>`)
- `status` (`String` — `"PENDING_DNS" | "VERIFIED" | "ACTIVE" | "SUSPENDED" | "FAILED"`)
- `sslStatus` (`String` — `"PENDING" | "ISSUED" | "RENEWAL_DUE" | "ERROR"`)
- `lastCheckedAt` (`DateTime?`), `verifiedAt` (`DateTime?`), `lastError` (`String?`)
- `isPrimary` (`Boolean @default(false)`)
- `createdAt`, `updatedAt`

### 3.2 Deterministic Tenant Resolution (`src/proxy.ts` & `src/lib/tenant/tenantContext.ts`)

- Resolution priority for web requests:
  1. Verified `Host` / `X-Forwarded-Host` matching an `ACTIVE` `TenantCustomDomain` -> resolves `tenantSlug`.
  2. Verified `Host` / `X-Forwarded-Host` matching `<slug>.trading-ye.online` -> resolves `tenantSlug`.
  3. Authenticated session `tid` or signed desktop/mobile `x-uas-tenant-id` header (rejecting header spoofing when mismatched with session `tid`).
- Reserved domains (`trading-ye.online`, `www.trading-ye.online`, `adminportal.trading-ye.online`, `qat.world`, `*.qat.world`, localhost/IPs) cannot be claimed as tenant custom domains.

### 3.3 DNS Verification & Reverse-Proxy Provisioning (`src/lib/tenant/customDomainService.ts` & `/api/tenant/domains`)

- `POST /api/tenant/domains`: Registers domain, generates `verificationToken`, returns exact DNS instructions (`CNAME` -> `tenants.trading-ye.online` or `A` -> server IP + `TXT` `_uas-verify.<domain>`).
- `POST /api/tenant/domains/[id]/verify`: Performs `dns.promises.resolveTxt` / `resolveCname` / `resolve4` check; transitions `PENDING_DNS` -> `VERIFIED`.
- `POST /api/tenant/domains/[id]/activate`: Generates an isolated Nginx server block under `/etc/nginx/sites-available/tenant-domain-<slug>.conf` (including `location ^~ /api/internal/ { deny all; }`), runs `nginx -t`, reloads Nginx safely, and optionally runs `certbot --nginx -d <domain> --non-interactive --agree-tos` when enabled by env flag (`ENABLE_AUTO_CERTBOT=true`), updating `status = "ACTIVE"` and `sslStatus = "ISSUED"`.

---

## 4. Phase C — Custom Server Database & Local DB Host (BYO-DB / Remote & Local/LAN PostgreSQL)

### 4.1 Encrypted Connection Profile & Local DB Host (`TenantDatabaseConfig` & `tenantDbManager.ts`)

- First check whether a local DB host setting/field already exists in `TenantDatabaseConfig`, `tenantDbManager.ts`, `tenantRegistry.ts`, or `TenantAdminConfigPanel.tsx`; if not already present, add `localDbHost` (`String?`) for tenants hosting their database on a local office/LAN server or local machine.
- Support `dbMode` values:
  - `DEDICATED_DB` (managed PostgreSQL DB on platform cluster)
  - `DEDICATED_HOST_PG` (customer-hosted remote PostgreSQL server)
  - `SCHEMA` (isolated PostgreSQL schema)
  - `LOCAL_SQLITE` (desktop/LAN offline-first sync node, using `localDbHost` when configured for local/LAN server hosting)
  - *(Keep `POOLED_RLS` strictly disabled until full 86-table RLS is certified.)*
- Encrypt remote/custom connection credentials (`host`, `port`, `database`, `username`, `password`, `sslMode`) at rest using **AES-256-GCM** keyed from `TENANT_DB_ENCRYPTION_KEY` (required in production; never returned in plaintext via API—masked as `********`).
- Enforce SSRF / network safety guards on custom/remote DB hosts (blocking link-local `169.254.0.0/16` and blocking loopback/internal platform targets from pointing at platform internal PostgreSQL ports/databases such as `trading_ye_prod`, `trading_ye_alnsyry`, `uas_qat_prod`, or `eventledger*`, while allowing legitimate tenant-configured local/LAN hosts via `localDbHost` where explicitly permitted and non-conflicting).

### 4.2 Preflight, Migration & Health Diagnostics (`/api/tenant/database/*`)

- `POST /api/tenant/database/test`: Connects with `5s` timeout, verifies PostgreSQL version (`>= 14`), SSL status, `CREATE/INSERT/SELECT` privileges, and checks whether schema tables exist.
- `POST /api/tenant/database/provision`: Applies Prisma schema SQL + Wave 1 DB integrity constraints/triggers/indexes (`CHECK` constraints, deferred double-entry trigger, `ImmutableAuditLog` append-only trigger) and seeds initial COA, currencies, `FY-2026`, and 12 monthly periods.
- `GET /api/tenant/database/health`: Checks live latency, connection pool status, ledger balance invariant (`unbalanced_posted === 0`), and `localDbHost` / mode status; surfaces status in `TenantAdminConfigPanel.tsx`.

---

## 5. Phase D — Tenant Team Chat, Media/Doc Attachments & Notification Engine

### 5.1 Data Model (`prisma/schema.prisma`)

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

### 5.3 Notification Engine Wiring (`src/lib/notifications/notificationService.ts`)

- Emit tenant-scoped `NotificationEvent` rows on:
  - New message in subscribed channel / direct message (`CHAT_MESSAGE`)
  - `@mention` (`CHAT_MENTION`)
  - Attachment shared on an order/invoice/dispatch (`CHAT_ATTACHMENT`)
  - Approval requested/decided, order status change, dispatch POD, overdue invoice, low stock
- Provide `GET /api/notifications`, `POST /api/notifications/mark-read`, unread counter badge in `UasAppShell.tsx`, and one-click deep linking directly to the target chat channel/message or accounting document.

---

## 6. Phase E — External WhatsApp Messaging & Commercial Client Portal Upgrades

### 6.1 Tenant WhatsApp Gateway & Outbox Engine (`src/lib/whatsapp/whatsappGatewayService.ts`)

- Extend `TenantIntegrationSetting` / `WhatsAppOutboxMessage` to support per-tenant WhatsApp configuration:
  - `providerMode`: `"DISABLED" | "META_CLOUD_API" | "TWILIO_WHATSAPP" | "CUSTOM_WEBHOOK"`
  - Encrypted API token / phoneNumberId / webhook verify token (`AES-256-GCM`)
  - Dispatch policy: `"MANUAL_REVIEW_QUEUE"` (staff approves before send) or `"AUTO_EVENT_RULES"` (automated for selected events)
- Event triggers (with idempotency keys so retries never duplicate messages):
  - Client order confirmed / priced / partially split (`ORDER_CONFIRMED`)
  - Dispatch trip departed / driver ETA (`DISPATCH_OUT_FOR_DELIVERY`)
  - Sales invoice / receipt / account statement PDF link (`INVOICE_OR_RECEIPT_ISSUED`)
  - Team chat escalation / urgent approval alert (`URGENT_APPROVAL_ALERT`)
- Inbound webhook `POST /api/webhooks/whatsapp/[tenantSlug]` (HMAC signature verified, constant-time):
  - Logs inbound client replies into `WhatsAppOutboxMessage` (`direction = "INBOUND"`) and posts them into the linked `ClientPortalThreadMessage` / `TeamChatChannel` with attachment support.

### 6.2 Commercial Bulk/Partial & Client Portal Enhancements

- **Customer Price Tiers (`BULK_WHOLESALE`, `PARTIAL_RETAIL`, `VIP_DISTRIBUTOR`):** Apply tier pricing automatically on portal orders and sales invoices while enforcing credit limits and overdue-balance warnings.
- **Unified Client Portal Thread & Timeline (`ClientPortalApp.tsx` / `ClientTradeCenter.tsx`):**
  - Order/SKU/Return quick-reference pills inside client threads.
  - Camera/photo/PDF attachment uploads for payment proofs and damaged-goods return claims (authenticated, tenant-isolated).
  - Visual Arabic/English order milestone tracker (`Submitted -> Priced -> Reserved -> Dispatched -> Delivered / Settled`) + "Send via WhatsApp" quick-share for staff.

---

## 7. Security, Testing & Build Acceptance Criteria

- Every new route uses `withTenantRoute` + `authorizeApiAction` + `withIdempotency` (for mutations).
- Zero tests touch `trading_ye_prod` or `trading_ye_alnsyry` (`testDbGuard.ts` enforced).
- `npm run typecheck`, ESLint (`0` errors), and all isolated Phase A–E test suites pass before running the single final `NODE_OPTIONS="--max-old-space-size=2048" npm run build:cloud` + `node scripts/sync-standalone.mjs` + `systemctl restart trading-ye.service`.
