#!/usr/bin/env bash
set -euo pipefail

# One-time Ubuntu (22.04 / 24.04) server provisioning script for SOLVERA.
# Installs Node.js 20 LTS, Caddy (auto-HTTPS), firewall rules (UFW), fail2ban,
# required CLI dependencies, non-root service user, systemd unit, and Caddyfile.
#
# Usage:
#   sudo bash deploy/ubuntu-setup.sh YOUR_DOMAIN.com

if [ "$(id -u)" -ne 0 ]; then
  echo "Error: run this script with sudo or as root." >&2
  exit 1
fi

DOMAIN="${1:-YOUR_DOMAIN.com}"
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd -P)"
APP_DIR="/opt/solvera"
APP_USER="solvera"

echo "=== [1/8] Installing system dependencies ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y \
  ca-certificates \
  curl \
  gnupg \
  git \
  rsync \
  tar \
  openssl \
  ufw \
  fail2ban \
  debian-keyring \
  debian-archive-keyring \
  apt-transport-https

echo "=== [2/8] Ensuring Node.js 20 LTS is installed ==="
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
  if [ "$NODE_MAJOR" -ge 18 ]; then
    NEED_NODE=0
    echo "Node.js $(node -v) already installed."
  fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

echo "=== [3/8] Installing Caddy web server (automatic Let's Encrypt TLS) ==="
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y
  apt-get install -y caddy
else
  echo "Caddy $(caddy version) already installed."
fi

echo "=== [4/8] Configuring UFW firewall & fail2ban ==="
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable
systemctl enable --now fail2ban

echo "=== [5/8] Creating non-root service user ($APP_USER) ==="
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER"
fi

echo "=== [6/8] Preparing $APP_DIR directories and syncing files ==="
mkdir -p "$APP_DIR/data" "$APP_DIR/backups"
if [ "$SRC_DIR" != "$APP_DIR" ]; then
  rsync -av \
    --exclude='.git' \
    --exclude='data' \
    --exclude='backups' \
    --exclude='.env' \
    --exclude='deploy/.env' \
    --exclude='node_modules' \
    "$SRC_DIR/" "$APP_DIR/"
fi

if [ ! -f "$APP_DIR/.env" ]; then
  cp "$APP_DIR/deploy/.env.example" "$APP_DIR/.env"
  chown root:"$APP_USER" "$APP_DIR/.env"
  chmod 640 "$APP_DIR/.env"
  echo "Created starter $APP_DIR/.env (populate secrets before starting admin access)."
fi

chown -R root:"$APP_USER" "$APP_DIR"
chmod 750 "$APP_DIR"
chown -R "$APP_USER":"$APP_USER" "$APP_DIR/data"
chmod 750 "$APP_DIR/data"
chown root:root "$APP_DIR/backups"
chmod 700 "$APP_DIR/backups"

if command -v git >/dev/null 2>&1; then
  git config --system --add safe.directory "$APP_DIR" || true
fi

echo "=== [7/8] Installing systemd unit ($APP_DIR -> solvera.service) ==="
cp "$APP_DIR/deploy/solvera.service" /etc/systemd/system/solvera.service
systemctl daemon-reload
systemctl enable solvera

echo "=== [8/8] Configuring Caddy for domain: $DOMAIN ==="
sed "s/YOUR_DOMAIN\\.com/${DOMAIN}/g" "$APP_DIR/deploy/Caddyfile" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl enable caddy
if [ "$DOMAIN" != "YOUR_DOMAIN.com" ]; then
  systemctl restart caddy
else
  echo "Notice: Domain placeholder YOUR_DOMAIN.com is still set."
  echo "Replace YOUR_DOMAIN.com in /etc/caddy/Caddyfile once DNS A record points here, then run:"
  echo "  systemctl reload caddy"
fi

echo ""
echo "Ubuntu setup complete."
echo "Next steps:"
echo "  1. Edit $APP_DIR/.env (generate ADMIN_PASSWORD_HASH & SESSION_SECRET)."
echo "  2. Run: sudo bash $APP_DIR/deploy/deploy.sh"
if [ "$DOMAIN" != "YOUR_DOMAIN.com" ]; then
  echo "  3. Verify HTTPS: curl -I https://${DOMAIN}"
fi
