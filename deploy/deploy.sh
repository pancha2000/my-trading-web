#!/usr/bin/env bash
set -euo pipefail

# Idempotent deployment script for the Ubuntu/Debian VPS.
# Safe to re-run on updates.

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

if [[ ! -f ".env" ]]; then
  echo "Error: $REPO_DIR/.env not found. Copy .env.example to .env and configure it first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source ".env"
set +a

PREV_COMMIT="$(git rev-parse --short HEAD)"
echo "Deploying from commit $PREV_COMMIT in $REPO_DIR"

git fetch --all --prune
git pull --ff-only

mkdir -p "${LOG_DIR:-$REPO_DIR/logs}"
mkdir -p "$(dirname "${DB_PATH:-$REPO_DIR/data/trading-app.sqlite}")"

pnpm install --frozen-lockfile
pnpm run build

if pm2 describe trading-app-server >/dev/null 2>&1; then
  pm2 reload deploy/ecosystem.config.cjs --update-env
else
  pm2 start deploy/ecosystem.config.cjs
fi
pm2 save

sudo nginx -t
sudo systemctl reload nginx

PORT_VAL="${PORT:-3001}"
HOST_VAL="${HOST:-127.0.0.1}"
curl -fsS "http://${HOST_VAL}:${PORT_VAL}/api/health"
echo ""
echo "Deploy complete: $PREV_COMMIT -> $(git rev-parse --short HEAD)"
