#!/usr/bin/env bash
set -euo pipefail

# Expands the trading-ye.online Let's Encrypt certificate via HTTP-01 to cover
# the apex domain, www, and every active registered tenant subdomain.
# Must be run as root after registering a new tenant whose DNS points to this server.

REGISTRY_PATH="/var/www/trading-ye/data/tenants_registry.json"
if [[ ! -f "$REGISTRY_PATH" ]]; then
  REGISTRY_PATH="/var/www/trading-ye/tenants_registry.json"
fi
if [[ ! -f "$REGISTRY_PATH" ]]; then
  echo "Missing registry: $REGISTRY_PATH" >&2
  exit 1
fi

mapfile -t DOMAINS < <(node -e '
const fs = require("fs");
const reg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const tenants = Array.isArray(reg) ? reg : Array.isArray(reg.tenants) ? reg.tenants : [];
const domains = new Set(["trading-ye.online", "www.trading-ye.online"]);
const INACTIVE = new Set(["SUSPENDED", "REVOKED", "DELETED", "ARCHIVED", "INACTIVE", "EXPIRED"]);
for (const t of tenants) {
  const status = String(t.status || "ACTIVE").trim().toUpperCase();
  if (INACTIVE.has(status)) continue;
  const slug = String(t.slug || "").trim().toLowerCase();
  if (slug && slug !== "default" && /^[a-z0-9-]+$/.test(slug)) {
    domains.add(`${slug}.trading-ye.online`);
  }
}
for (const d of domains) console.log(d);
' "$REGISTRY_PATH")

ARGS=()
for d in "${DOMAINS[@]}"; do
  ARGS+=(-d "$d")
done

certbot certonly --nginx --cert-name trading-ye.online "${ARGS[@]}" --non-interactive --expand
nginx -t && systemctl reload nginx
