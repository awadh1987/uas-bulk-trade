#!/usr/bin/env bash
set -euo pipefail

# Applies staged custom domain Nginx configs from /var/www/trading-ye/nginx-domains/
# into /etc/nginx/sites-available + sites-enabled, validates via `nginx -t`,
# and reloads Nginx safely. Must be run as root.

STAGED_DIR="/var/www/trading-ye/nginx-domains"
AVAIL_DIR="/etc/nginx/sites-available"
ENABLED_DIR="/etc/nginx/sites-enabled"

if [[ ! -d "$STAGED_DIR" ]]; then
  echo "No staged directory found at $STAGED_DIR" >&2
  exit 0
fi

shopt -s nullglob
CONFS=("$STAGED_DIR"/trading-ye-domain-*.conf)
if [[ ${#CONFS[@]} -eq 0 ]]; then
  echo "No staged trading-ye-domain-*.conf files to apply."
  exit 0
fi

for conf in "${CONFS[@]}"; do
  base="$(basename "$conf")"
  cp "$conf" "$AVAIL_DIR/$base"
  ln -sfn "$AVAIL_DIR/$base" "$ENABLED_DIR/$base"
done

nginx -t
systemctl reload nginx
echo "Applied ${#CONFS[@]} custom domain Nginx site config(s)."
