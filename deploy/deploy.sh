#!/usr/bin/env bash
set -euo pipefail

# Idempotent deployment script for the Ubuntu/Debian VPS.
# Safe to re-run on updates. Never executes .env via `source`.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

if [[ ! -f ".env" ]]; then
  echo "Error: $REPO_DIR/.env not found. Copy .env.example to .env and configure it first." >&2
  exit 1
fi

read_env_key() {
  local key="$1"
  local line
  line="$(grep -E "^[[:space:]]*${key}=" ".env" | tail -n 1 || true)"
  if [[ -z "$line" ]]; then
    return 0
  fi
  line="${line#*=}"
  line="${line%%#*}"
  # Trim leading/trailing whitespace safely
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  # Strip matching surrounding quotes
  if [[ "$line" == \"*\" && "$line" == *\" ]]; then
    line="${line:1:${#line}-2}"
  elif [[ "$line" == \'*\' && "$line" == *\' ]]; then
    line="${line:1:${#line}-2}"
  fi
  printf '%s' "$line"
}

check_memory_headroom() {
  if [[ -r /proc/meminfo ]]; then
    local mem_kb swap_kb total_kb
    mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
    swap_kb="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo)"
    total_kb=$(( ${mem_kb:-0} + ${swap_kb:-0} ))
    if (( total_kb > 0 && total_kb < 1500000 )); then
      echo "[WARN] Low RAM + swap detected (~$(( total_kb / 1024 )) MB total). If pnpm build fails with OOM, add a 1-2 GB swapfile or build artifacts off-server." >&2
    fi
  fi
}

wait_for_health() {
  local host="$1"
  local port="$2"
  local url="http://${host}:${port}/api/health"
  local attempt
  for attempt in $(seq 1 30); do
    if curl -fsS "$url"; then
      echo ""
      return 0
    fi
    sleep 1
  done
  echo "Error: Health check did not pass at $url within 30 seconds." >&2
  pm2 logs trading-app-server --lines 30 --nostream || true
  return 1
}

LOG_DIR_VAL="$(read_env_key "LOG_DIR")"
DB_PATH_VAL="$(read_env_key "DB_PATH")"
HOST_VAL="$(read_env_key "HOST")"
PORT_VAL="$(read_env_key "PORT")"

LOG_DIR_VAL="${LOG_DIR_VAL:-$REPO_DIR/logs}"
DB_PATH_VAL="${DB_PATH_VAL:-$REPO_DIR/data/trading-app.sqlite}"
HOST_VAL="${HOST_VAL:-127.0.0.1}"
PORT_VAL="${PORT_VAL:-3001}"

PREV_COMMIT="$(git rev-parse HEAD)"
printf '%s\n' "$PREV_COMMIT" > .deploy-prev
echo "Saved previous commit $PREV_COMMIT to .deploy-prev"

git fetch --all --prune
git pull --ff-only

mkdir -p "$LOG_DIR_VAL"
mkdir -p "$(dirname "$DB_PATH_VAL")"

check_memory_headroom
pnpm install --frozen-lockfile
if ! pnpm run build; then
  echo "Error: pnpm run build failed. On a 1 GB VPS, check 'free -m' / 'dmesg' for OOM, ensure >= 1 GB swap is active, or roll back via ./deploy/rollback.sh." >&2
  exit 1
fi

if pm2 describe trading-app-server >/dev/null 2>&1; then
  pm2 reload deploy/ecosystem.config.cjs --update-env
else
  pm2 start deploy/ecosystem.config.cjs
fi
pm2 save

sudo nginx -t
sudo systemctl reload nginx

wait_for_health "$HOST_VAL" "$PORT_VAL"
echo "Deploy complete: ${PREV_COMMIT:0:7} -> $(git rev-parse --short HEAD)"
