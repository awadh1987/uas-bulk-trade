# Fork, Server & Release Runbook — `trading-ye.online`

**Target Production Domain:** `https://trading-ye.online`  
**Isolated Project Name:** `uas-bulk-trade`  
**Isolated Server Directory & Service:** `/var/www/trading-ye` (`trading-ye.service`)  
**Non-Interference Guarantee:** `uas-accounting-system` (`/var/www/uas-qat`, `uas-qat.service`) must remain completely untouched.

## 1. Repository Fork & Local Setup

1. Create `uas-bulk-trade` on GitHub separate from `uas-accounting-system`.
2. Clone into `E:\2026\uas-bulk-trade`, point `upstream` to `uas-accounting-system`, and set `origin` to `uas-bulk-trade`.
3. Install dependencies and run local checks (`npm install`, `npx prisma generate`, `npm run typecheck`, `npm test`).

## 2. Server Isolation on `trading-ye.online`

1. Create dedicated user `trading-ye` and isolated directory `/var/www/trading-ye` (separate from `/var/www/uas-qat` and `uas-qat.service`, plus `/opt/eventledger/app`).
2. Clone `uas-bulk-trade` into `/var/www/trading-ye` and configure `.env.production` with isolated PostgreSQL database `trading_ye_prod` (`trading_ye_user`, least-privilege non-`CREATEDB` with automatic `tenant_<slug>` schema fallback), `APP_DOMAIN=trading-ye.online`, `BACKUP_DIR=/var/backups/trading-ye`, and dedicated secrets.

## 3. Database Migration, Build & `systemd` Service (`trading-ye.service`)

1. Run `npm run db:postgres`, `npm ci`, `npx prisma generate`, `npx prisma db push`, `npx tsx prisma/seed.ts`, and strict 3-target build order (`npm run build:mobile` -> `node scripts/build-commercial-release.mjs --skip-win-compile` -> `npm run build:cloud` so `.next/standalone` retains static + public + `prisma/` sync) inside `/var/www/trading-ye`.
2. Run `/etc/systemd/system/trading-ye.service` on an isolated port (such as `127.0.0.1:3010`) and manage it with `systemctl daemon-reload`, `systemctl enable --now trading-ye.service`, and `systemctl status trading-ye.service --no-pager`.

## 4. Nginx Reverse Proxy & TLS for `trading-ye.online`

1. Proxy `trading-ye.online` and `www.trading-ye.online` in Nginx to `http://127.0.0.1:3010`.
2. Validate with `sudo nginx -t`, reload Nginx, and issue TLS certificates with `sudo certbot --nginx -d trading-ye.online -d www.trading-ye.online`.

## 5. Backups, Release Verification & Rollback

1. Maintain tenant-scoped GFS backups in `/var/backups/trading-ye` (`BACKUP_DIR`) separate from `/var/www/uas-qat`.
2. Load `.env.production` (`set -a && source /var/www/trading-ye/.env.production && set +a`), verify `npm run typecheck`, Phase 1 security/ledger tests, Phase 2 intensive catalogue/Excel-import/bucket tests, Phase 3 client portal trade/isolation/threads/returns tests (`tests/phase3ClientPortalTradeAndCommunication.test.ts` + migration `20261202010000_phase3_client_portal_trade_threads_returns`), Phase 4 Core 2 triage/inbound/outbound/dispatch/returns & accounting tests (`tests/phase4Core2SupplyOutboundDispatchAndReturns.test.ts` + migration `20261202020000_phase4_core2_inbound_outbound_dispatch_returns`), Phase 5 sub-ledger/fixed-asset/statutory/governance tests (`tests/phase5SubledgerStatutoryAndGovernance.test.ts` + migration `20261202030000_phase5_subledger_assets_statutory_controls`), Phase 6 multi-device sync/GFS backup/packaging tests (`tests/phase6SyncBackupsAndRolloutGates.test.ts`, `npm run backup:scheduled` into `/var/backups/trading-ye/<tenantSlug>`), `tests/sqliteBootstrap.test.ts`, Mobile (`./out`), Desktop (`./release`), and client portal leak gates (`LEAK_CHECK=0`, `ADMIN_CHECK=0`), `https://trading-ye.online`, confirm `uas-qat.service` and `eventledger-*` are untouched, check ledger balance (`∑ Debits ≡ ∑ Credits`), and keep a rollback tag/backup ready.
