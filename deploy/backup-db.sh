#!/usr/bin/env bash
set -euo pipefail

# Online SQLite backup using `sqlite3 .backup` (safe under WAL mode) with 14-day retention.
# Usage: ./deploy/backup-db.sh [backup-dir] [db-path]

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "Error: sqlite3 CLI not found. Install with: sudo apt-get install -y sqlite3" >&2
  exit 1
fi

read_env_key() {
  local key="$1"
  local line
  [[ -f ".env" ]] || return 0
  line="$(grep -E "^[[:space:]]*${key}=" ".env" | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 0
  fi
  line="${line#*=}"
  line="${line%%#*}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  if [[ "$line" == \"*\" && "$line" == *\" ]]; then
    line="${line:1:${#line}-2}"
  elif [[ "$line" == \'*\' && "$line" == *\' ]]; then
    line="${line:1:${#line}-2}"
  fi
  printf '%s' "$line"
}

BACKUP_DIR="${1:-${BACKUP_DIR:-/var/backups/trading-app}}"
ENV_DB_PATH="$(read_env_key "DB_PATH")"
DB_PATH_VAL="${2:-${ENV_DB_PATH:-$REPO_DIR/data/trading-app.sqlite}}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

if [[ ! -f "$DB_PATH_VAL" ]]; then
  echo "Error: SQLite database not found at $DB_PATH_VAL" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%d-%H%M%SZ)"
BACKUP_FILE="${BACKUP_DIR}/trading-app-${STAMP}.sqlite"

sqlite3 "$DB_PATH_VAL" ".backup '${BACKUP_FILE}'"
chmod 600 "$BACKUP_FILE"

INTEGRITY="$(sqlite3 "$BACKUP_FILE" "PRAGMA integrity_check;")"
if [[ "$INTEGRITY" != "ok" ]]; then
  echo "Error: Integrity check failed for $BACKUP_FILE: $INTEGRITY" >&2
  exit 1
fi

# Keep last 14 days locally
find "$BACKUP_DIR" -maxdepth 1 -type f -name "trading-app-*.sqlite" -mtime +"$RETENTION_DAYS" -delete

echo "Backup succeeded: $BACKUP_FILE (integrity: $INTEGRITY)"
echo "Pruned backups older than $RETENTION_DAYS days in $BACKUP_DIR"
