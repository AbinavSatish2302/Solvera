#!/usr/bin/env bash
set -euo pipefail

# Safe repeatable deployment script for SOLVERA updates on Ubuntu (systemd mode).
# Preserves live ./data JSON database, ./backups, and .env configuration.
#
# Usage (from cloned repo directory or /opt/solvera):
#   sudo bash deploy/deploy.sh

if [ "$(id -u)" -ne 0 ]; then
  echo "Error: run this script with sudo or as root." >&2
  exit 1
fi

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
APP_DIR="${APP_DIR:-/opt/solvera}"
APP_USER="${APP_USER:-solvera}"
PORT="${PORT:-3456}"

echo "=== [1/4] Verifying build checks ==="
node "$SRC_DIR/scripts/check-build.js"

echo "=== [2/4] Syncing application files cleanly ==="
mkdir -p "$APP_DIR/data" "$APP_DIR/backups"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  rsync -av --delete \
    --exclude='.git' \
    --exclude='data' \
    --exclude='backups' \
    --exclude='.env' \
    --exclude='deploy/.env' \
    --exclude='node_modules' \
    --exclude='*.log' \
    "$SRC_DIR/" "$APP_DIR/"
fi

# Ensure permissions allow solvera user to read app files and write only to data/
chown -R "$APP_USER":"$APP_USER" "$APP_DIR/data"
chmod 750 "$APP_DIR/data"
if [ -f "$APP_DIR/.env" ]; then
  chown root:"$APP_USER" "$APP_DIR/.env"
  chmod 640 "$APP_DIR/.env"
fi

if ! cmp -s "$APP_DIR/deploy/solvera.service" /etc/systemd/system/solvera.service 2>/dev/null; then
  cp "$APP_DIR/deploy/solvera.service" /etc/systemd/system/solvera.service
  systemctl daemon-reload
fi

echo "=== [3/4] Restarting solvera service ==="
systemctl restart solvera

echo "=== [4/4] Checking local health endpoint ==="
HEALTHY=0
for _ in 1 2 3 4 5; do
  BODY="$(curl -sf "http://127.0.0.1:${PORT}/healthz" 2>/dev/null || true)"
  if [ -n "$BODY" ] && node -e "const d=JSON.parse(process.argv[1]);process.exit(d.ok&&d.status==='healthy'?0:1)" "$BODY" 2>/dev/null; then
    HEALTHY=1
    break
  fi
  sleep 1
done

if [ "$HEALTHY" -eq 1 ]; then
  echo "Deployment successful: http://127.0.0.1:${PORT}/healthz returned healthy."
else
  echo "Health check failed. Recent logs:" >&2
  journalctl -u solvera --no-pager -n 30 >&2 || true
  exit 1
fi
