#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/trading-ye"
HASH_DIR="${APP_DIR}/.ci-hashes"
cd "${APP_DIR}"
mkdir -p "${HASH_DIR}"

echo "[deploy-from-ci] Checking dependency & Prisma schema changes..."

# Install production+build deps only if package-lock.json changed
if [ -f package-lock.json ]; then
  NEW_LOCK_HASH="$(sha256sum package-lock.json | awk '{print $1}')"
  OLD_LOCK_HASH="$(cat "${HASH_DIR}/package-lock.sha256" 2>/dev/null || true)"
  if [ "${NEW_LOCK_HASH}" != "${OLD_LOCK_HASH}" ]; then
    echo "[deploy-from-ci] package-lock.json changed — running npm ci..."
    npm ci
    echo "${NEW_LOCK_HASH}" > "${HASH_DIR}/package-lock.sha256"
  fi
fi

# Regenerate Prisma client only if schema changed or client missing
if [ -f prisma/schema.prisma ]; then
  NEW_SCHEMA_HASH="$(sha256sum prisma/schema.prisma | awk '{print $1}')"
  OLD_SCHEMA_HASH="$(cat "${HASH_DIR}/prisma-schema.sha256" 2>/dev/null || true)"
  if [ "${NEW_SCHEMA_HASH}" != "${OLD_SCHEMA_HASH}" ] || [ ! -d node_modules/.prisma/client ]; then
    echo "[deploy-from-ci] prisma/schema.prisma changed — running npx prisma generate..."
    npx prisma generate
    echo "${NEW_SCHEMA_HASH}" > "${HASH_DIR}/prisma-schema.sha256"
  fi
fi

SWAPPED_FROM_STAGING=0
if [ -d "${APP_DIR}/.next_staging" ]; then
  echo "[deploy-from-ci] Swapping staged .next_staging bundle into live .next atomically..."
  rm -rf "${APP_DIR}/.next_prev"
  if [ -d "${APP_DIR}/.next" ]; then
    # Preserve Next.js incremental cache if present
    if [ -d "${APP_DIR}/.next/cache" ] && [ ! -d "${APP_DIR}/.next_staging/cache" ]; then
      cp -a "${APP_DIR}/.next/cache" "${APP_DIR}/.next_staging/cache"
    fi
    mv "${APP_DIR}/.next" "${APP_DIR}/.next_prev"
  fi
  mv "${APP_DIR}/.next_staging" "${APP_DIR}/.next"
  SWAPPED_FROM_STAGING=1
fi

echo "[deploy-from-ci] Restoring strict ownership & secret file permissions..."
chown -R trading-ye:trading-ye "${APP_DIR}"
chmod 600 "${APP_DIR}/.env.production" 2>/dev/null || true
chmod 600 "${APP_DIR}/backups/"* 2>/dev/null || true

echo "[deploy-from-ci] Restarting trading-ye.service..."
systemctl restart trading-ye.service
sleep 3

SERVICE_STATE="$(systemctl is-active trading-ye.service || true)"
echo "[deploy-from-ci] trading-ye.service state: ${SERVICE_STATE}"
if [ "${SERVICE_STATE}" != "active" ]; then
  echo "[deploy-from-ci] ERROR: trading-ye.service is not active!"
  if [ "${SWAPPED_FROM_STAGING}" = "1" ] && [ -d "${APP_DIR}/.next_prev" ]; then
    echo "[deploy-from-ci] Rolling back to .next_prev..."
    rm -rf "${APP_DIR}/.next_failed"
    mv "${APP_DIR}/.next" "${APP_DIR}/.next_failed"
    mv "${APP_DIR}/.next_prev" "${APP_DIR}/.next"
    chown -R trading-ye:trading-ye "${APP_DIR}/.next"
    systemctl restart trading-ye.service || true
  fi
  exit 1
fi

check_url() {
  local url="$1"
  local code
  code="$(curl -sS --max-time 20 -o /dev/null -w "%{http_code}" "${url}" || echo "000")"
  echo "[deploy-from-ci] ${url} -> HTTP ${code}"
  if [ "${code}" != "200" ]; then
    echo "[deploy-from-ci] ERROR: Expected HTTP 200 from ${url}, got ${code}"
    exit 1
  fi
}

check_url "https://trading-ye.online/"
check_url "https://market.trading-ye.online/"
check_url "https://market-alnsyry.trading-ye.online/"

echo "[deploy-from-ci] Deployment & strict TLS verification (native Turbopack next start) succeeded!"
