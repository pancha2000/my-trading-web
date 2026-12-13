#!/usr/bin/env bash
set -euo pipefail

# Rollback script for Trading App.
# Restores the previous commit saved in .deploy-prev (or an explicit commit/tag arg).

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

if [[ ! -f ".env" ]]; then
  echo "Error: $REPO_DIR/.env not found." >&2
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
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  if [[ "$line" == \"*\" && "$line" == *\" ]]; then
    line="${line:1:${#line}-2}"
  elif [[ "$line" == \'*\' && "$line" == *\' ]]; then
    line="${line:1:${#line}-2}"
  fi
  printf '%s' "$line"
}

TARGET_COMMIT="${1:-}"
if [[ -z "$TARGET_COMMIT" ]]; then
  if [[ ! -f ".deploy-prev" ]]; then
    echo "Error: .deploy-prev not found and no target commit passed. Usage: ./deploy/rollback.sh <commit-sha>" >&2
    exit 1
  fi
  TARGET_COMMIT="$(tr -d '[:space:]' < .deploy-prev)"
fi

if [[ -z "$TARGET_COMMIT" ]]; then
  echo "Error: Target commit is empty." >&2
  exit 1
fi

CURRENT_COMMIT="$(git rev-parse --short HEAD)"
echo "Rolling back from $CURRENT_COMMIT to $TARGET_COMMIT..."

git checkout "$TARGET_COMMIT"

pnpm install --frozen-lockfile
if ! pnpm run build; then
  echo "Error: Rollback build failed. Check 'free -m' for available RAM/swap." >&2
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

HOST_VAL="$(read_env_key "HOST")"
PORT_VAL="$(read_env_key "PORT")"
HOST_VAL="${HOST_VAL:-127.0.0.1}"
PORT_VAL="${PORT_VAL:-3001}"

URL="http://${HOST_VAL}:${PORT_VAL}/api/health"
for _ in $(seq 1 30); do
  if curl -fsS "$URL"; then
    echo ""
    echo "Rollback complete: now at $(git rev-parse --short HEAD)"
    exit 0
  fi
  sleep 1
done

echo "Error: Health check failed at $URL after rollback." >&2
pm2 logs trading-app-server --lines 30 --nostream || true
exit 1
