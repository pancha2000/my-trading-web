#!/usr/bin/env bash
set -euo pipefail

# Non-destructive backup restore verification script.
# Tests restoring a backup file (or latest file in /var/backups/trading-app) into a temporary directory
# and validates SQLite integrity and core tables without touching the live database.
#
# Usage:
#   ./deploy/test-backup-restore.sh [/path/to/trading-app-YYYYMMDD-HHMMSSZ.sqlite]

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "Error: sqlite3 CLI not found. Install with: sudo apt-get install -y sqlite3" >&2
  exit 1
fi

BACKUP_DIR="${BACKUP_DIR:-/var/backups/trading-app}"
TARGET_BACKUP="${1:-}"

if [[ -z "$TARGET_BACKUP" ]]; then
  TARGET_BACKUP="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name "trading-app-*.sqlite" | sort | tail -n 1 || true)"
fi

if [[ -z "$TARGET_BACKUP" || ! -f "$TARGET_BACKUP" ]]; then
  echo "Error: No backup file found (checked '$TARGET_BACKUP' and '$BACKUP_DIR'). Run ./deploy/backup-db.sh first or pass a backup path." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

RESTORE_FILE="${TMP_DIR}/restored.sqlite"
cp "$TARGET_BACKUP" "$RESTORE_FILE"

INTEGRITY="$(sqlite3 "$RESTORE_FILE" "PRAGMA integrity_check;")"
if [[ "$INTEGRITY" != "ok" ]]; then
  echo "Error: Restored database failed PRAGMA integrity_check: $INTEGRITY" >&2
  exit 1
fi

TABLES="$(sqlite3 "$RESTORE_FILE" "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;")"
for req in app_meta bot_api_keys bot_events daily_btc_bias manual_drawings paper_trades pinned_items; do
  if ! grep -qx "$req" <<<"$TABLES"; then
    echo "Error: Missing expected table '$req' in restored backup $TARGET_BACKUP" >&2
    exit 1
  fi
done

echo "Restore test PASSED for: $TARGET_BACKUP"
sqlite3 "$RESTORE_FILE" "
  SELECT 'pinned_items', COUNT(*) FROM pinned_items
  UNION ALL SELECT 'manual_drawings', COUNT(*) FROM manual_drawings
  UNION ALL SELECT 'paper_trades', COUNT(*) FROM paper_trades
  UNION ALL SELECT 'bot_api_keys', COUNT(*) FROM bot_api_keys
  UNION ALL SELECT 'bot_events', COUNT(*) FROM bot_events
  UNION ALL SELECT 'daily_btc_bias', COUNT(*) FROM daily_btc_bias
  UNION ALL SELECT 'app_meta', COUNT(*) FROM app_meta;
"
