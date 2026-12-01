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
1. Create dedicated user `trading-ye` and isolated directory `/var/www/trading-ye` (separate from `/var/www/uas-qat` and `uas-qat.service`).
2. Clone `uas-bulk-trade` into `/var/www/trading-ye` and configure `.env.production` with an isolated PostgreSQL database/schema and secrets.

## 3. Database Migration, Build & `systemd` Service (`trading-ye.service`)
1. Run `npm run db:postgres`, `npm ci`, `npx prisma generate`, `npx prisma db push`, `npx tsx prisma/seed.ts`, and `npm run build` inside `/var/www/trading-ye`.
2. Run `/etc/systemd/system/trading-ye.service` on an isolated port (such as `127.0.0.1:3010`) and manage it with `systemctl daemon-reload`, `systemctl enable --now trading-ye.service`, and `systemctl status trading-ye.service --no-pager`.

## 4. Nginx Reverse Proxy & TLS for `trading-ye.online`
1. Proxy `trading-ye.online` and `www.trading-ye.online` in Nginx to `http://127.0.0.1:3010`.
2. Validate with `sudo nginx -t`, reload Nginx, and issue TLS certificates with `sudo certbot --nginx -d trading-ye.online -d www.trading-ye.online`.

## 5. Backups, Release Verification & Rollback
1. Maintain tenant-scoped GFS backups in a separate directory from `uas-qat`.
2. Verify `https://trading-ye.online`, confirm `uas-qat.service` is untouched, check ledger balance (`∑ Debits ≡ ∑ Credits`), and keep a rollback tag/backup ready.
