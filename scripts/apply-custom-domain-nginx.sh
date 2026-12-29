#!/usr/bin/env bash
set -euo pipefail

# Applies staged custom domain Nginx configs from /var/www/trading-ye/nginx-domains/
# into /etc/nginx/sites-available + sites-enabled, validates via `nginx -t` with
# automatic rollback on failure, and reloads Nginx safely. Must be run as root.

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

BACKUP_DIR="$(mktemp -d)"
declare -a NEW_AVAIL=()
declare -a NEW_ENABLED=()
declare -a OVERWRITTEN_AVAIL=()
declare -a OVERWRITTEN_ENABLED=()
ROLLED_BACK=0
COMMITTED=0

rollback() {
  if [[ "$COMMITTED" -eq 1 || "$ROLLED_BACK" -eq 1 ]]; then
    rm -rf "$BACKUP_DIR"
    return
  fi
  ROLLED_BACK=1
  echo "Rolling back Nginx custom domain config changes..." >&2
  for base in "${NEW_ENABLED[@]}"; do
    rm -f "$ENABLED_DIR/$base"
  done
  for base in "${NEW_AVAIL[@]}"; do
    rm -f "$AVAIL_DIR/$base"
  done
  for base in "${OVERWRITTEN_AVAIL[@]}"; do
    if [[ -f "$BACKUP_DIR/avail/$base" ]]; then
      cp -a "$BACKUP_DIR/avail/$base" "$AVAIL_DIR/$base"
    fi
  done
  for base in "${OVERWRITTEN_ENABLED[@]}"; do
    if [[ -L "$BACKUP_DIR/enabled/$base" ]]; then
      cp -a "$BACKUP_DIR/enabled/$base" "$ENABLED_DIR/$base"
    elif [[ -f "$BACKUP_DIR/enabled/$base" ]]; then
      cp -a "$BACKUP_DIR/enabled/$base" "$ENABLED_DIR/$base"
    fi
  done
  rm -rf "$BACKUP_DIR"
}

trap rollback EXIT ERR

mkdir -p "$BACKUP_DIR/avail" "$BACKUP_DIR/enabled"

for conf in "${CONFS[@]}"; do
  base="$(basename "$conf")"
  if [[ -e "$AVAIL_DIR/$base" || -L "$AVAIL_DIR/$base" ]]; then
    cp -a "$AVAIL_DIR/$base" "$BACKUP_DIR/avail/$base"
    OVERWRITTEN_AVAIL+=("$base")
  else
    NEW_AVAIL+=("$base")
  fi
  if [[ -e "$ENABLED_DIR/$base" || -L "$ENABLED_DIR/$base" ]]; then
    cp -a "$ENABLED_DIR/$base" "$BACKUP_DIR/enabled/$base"
    OVERWRITTEN_ENABLED+=("$base")
  else
    NEW_ENABLED+=("$base")
  fi
done

for conf in "${CONFS[@]}"; do
  base="$(basename "$conf")"
  cp "$conf" "$AVAIL_DIR/$base"
  ln -sfn "$AVAIL_DIR/$base" "$ENABLED_DIR/$base"
done

if ! nginx -t; then
  echo "ERROR: nginx -t failed; reverting all custom domain changes." >&2
  rollback
  exit 1
fi

COMMITTED=1
systemctl reload nginx
rm -rf "$BACKUP_DIR"
echo "Applied ${#CONFS[@]} custom domain Nginx site config(s)."
