#!/usr/bin/env bash
set -euo pipefail

# Hardened off-site backup replication hook for Trading-YE.
# Syncs ONLY encrypted *.uasbak archives (never .env*, keys, or unencrypted dumps).
# Supports:
#   - rclone via UAS_RCLONE_REMOTE (e.g. offsite-r2:trading-ye-backups)
#   - rsync over SSH (StrictHostKeyChecking=yes) via UAS_OFFSITE_RSYNC_TARGET
#     (optional UAS_OFFSITE_SSH_KEY and UAS_OFFSITE_KNOWN_HOSTS)

BACKUP_DIR="${UAS_BACKUPS_DIR:-${BACKUP_DIR:-/var/www/trading-ye/backups}}"
BACKUP_DIR="${BACKUP_DIR%/}"

if [ ! -d "$BACKUP_DIR" ]; then
  echo "OFFSITE_BACKUP_ERROR: Backup directory does not exist: ${BACKUP_DIR}" >&2
  exit 1
fi

# Reject symlinks / unsafe path traversal
case "$BACKUP_DIR" in
  *..*|/etc*|/root*)
    echo "OFFSITE_BACKUP_ERROR: Refusing unsafe backup directory path." >&2
    exit 1
    ;;
esac

# Collect ONLY encrypted *.uasbak archives (raw UASBAK_ENC_V1: OR JSON envelope pgDumpBase64 decoding to UASBAK_ENC_V1:)
# so no legacy plaintext PGDMP archive is ever uploaded off-site.
ENC_LIST="$(mktemp)"
trap 'rm -f "$ENC_LIST"' EXIT
read -r ENCRYPTED_COUNT UNENCRYPTED_COUNT < <(python3 - "$BACKUP_DIR" "$ENC_LIST" <<'PY'
import base64, json, os, sys

backup_dir, list_path = sys.argv[1], sys.argv[2]
enc, unenc = 0, 0
with open(list_path, "w", encoding="utf-8") as out:
    for root, _dirs, files in os.walk(backup_dir):
        rel_depth = os.path.relpath(root, backup_dir)
        if rel_depth != "." and rel_depth.count(os.sep) >= 2:
            continue
        for name in sorted(files):
            if not name.endswith(".uasbak"):
                continue
            full = os.path.join(root, name)
            is_enc = False
            try:
                with open(full, "rb") as fh:
                    head = fh.read(64)
                if head.startswith(b"UASBAK_ENC_V1:"):
                    is_enc = True
                elif head.lstrip().startswith(b"{"):
                    with open(full, "r", encoding="utf-8") as fh:
                        obj = json.load(fh)
                    b64 = obj.get("pgDumpBase64") or ""
                    if isinstance(b64, str) and b64:
                        if base64.b64decode(b64[:32]).startswith(b"UASBAK_ENC_V1:"):
                            is_enc = True
            except Exception:
                is_enc = False
            if is_enc:
                out.write(os.path.relpath(full, backup_dir) + "\n")
                enc += 1
            else:
                unenc += 1
print(f"{enc} {unenc}")
PY
)

if [ "$UNENCRYPTED_COUNT" -gt 0 ]; then
  echo "OFFSITE_BACKUP_WARNING: Skipping ${UNENCRYPTED_COUNT} legacy unencrypted .uasbak file(s)." >&2
fi
ARCHIVE_COUNT="$ENCRYPTED_COUNT"

if [ -n "${UAS_RCLONE_REMOTE:-}" ]; then
  if ! command -v rclone >/dev/null 2>&1; then
    echo "OFFSITE_BACKUP_ERROR: UAS_RCLONE_REMOTE is set but 'rclone' is not installed." >&2
    exit 1
  fi
  if [ "$ARCHIVE_COUNT" -eq 0 ]; then
    echo "OFFSITE_SYNC_SKIP: no encrypted .uasbak archives found"
    exit 0
  fi
  echo "OFFSITE_SYNC_START: tool=rclone encrypted_archives=${ARCHIVE_COUNT}"
  rclone copy "$BACKUP_DIR" "$UAS_RCLONE_REMOTE" \
    --files-from "$ENC_LIST" \
    --min-age 5s \
    --checksum \
    --transfers 2 \
    --bwlimit 10M
  echo "OFFSITE_SYNC_OK: tool=rclone encrypted_archives=${ARCHIVE_COUNT}"
  exit 0
fi

if [ -n "${UAS_OFFSITE_RSYNC_TARGET:-}" ]; then
  if ! command -v rsync >/dev/null 2>&1; then
    echo "OFFSITE_BACKUP_ERROR: UAS_OFFSITE_RSYNC_TARGET is set but 'rsync' is not installed." >&2
    exit 1
  fi
  if [ "$ARCHIVE_COUNT" -eq 0 ]; then
    echo "OFFSITE_SYNC_SKIP: no encrypted .uasbak archives found"
    exit 0
  fi
  SSH_ARGS="-o StrictHostKeyChecking=yes -o BatchMode=yes"
  if [ -n "${UAS_OFFSITE_SSH_KEY:-}" ]; then
    SSH_ARGS="${SSH_ARGS} -i ${UAS_OFFSITE_SSH_KEY}"
  fi
  if [ -n "${UAS_OFFSITE_KNOWN_HOSTS:-}" ]; then
    SSH_ARGS="${SSH_ARGS} -o UserKnownHostsFile=${UAS_OFFSITE_KNOWN_HOSTS}"
  fi
  echo "OFFSITE_SYNC_START: tool=rsync encrypted_archives=${ARCHIVE_COUNT}"
  rsync -az --checksum \
    --bwlimit=10240 \
    --files-from="$ENC_LIST" \
    -e "ssh ${SSH_ARGS}" \
    "${BACKUP_DIR}/" "${UAS_OFFSITE_RSYNC_TARGET}"
  echo "OFFSITE_SYNC_OK: tool=rsync encrypted_archives=${ARCHIVE_COUNT}"
  exit 0
fi

echo "OFFSITE_TARGET_PENDING: configure UAS_RCLONE_REMOTE or UAS_OFFSITE_RSYNC_TARGET to begin remote upload (local encrypted archives=${ARCHIVE_COUNT}, skipped unencrypted=${UNENCRYPTED_COUNT})"
exit 0
