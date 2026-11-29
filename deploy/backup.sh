#!/usr/bin/env bash
set -euo pipefail

# Encrypted-backup-ready backup script for SOLVERA app data & JSON database.
# Supports OpenSSL AES-256-CBC (PBKDF2) encryption, GPG encryption, or safe compressed archives.
#
# Environment variables (optional):
#   APP_DIR                 App root directory (default: repo root of this script)
#   DATA_DIR                Directory containing solvera.db.json (default: $APP_DIR/data)
#   BACKUP_DIR              Destination folder for archives (default: $APP_DIR/backups)
#   KEEP_DAYS               Retention period in days (default: 30)
#   BACKUP_PASSPHRASE_FILE  Path to file containing OpenSSL encryption passphrase (recommended; chmod 600)
#   BACKUP_PASSPHRASE       Inline passphrase for OpenSSL AES-256 encryption (prefer BACKUP_PASSPHRASE_FILE in cron)
#   BACKUP_GPG_RECIPIENT    GPG key email/fingerprint for asymmetric encryption (alternative to OpenSSL)
#   REQUIRE_ENCRYPTED_BACKUP Set to 1 to fail if no encryption method is configured
#
# Decrypt OpenSSL archive:
#   openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -in solvera_data_YYYYMMDD_HHMMSS.tar.gz.enc -out solvera_data.tar.gz
#
# Example nightly cron (02:00 UTC):
#   0 2 * * * BACKUP_PASSPHRASE_FILE=/root/.solvera-backup-key REQUIRE_ENCRYPTED_BACKUP=1 /bin/bash /opt/solvera/deploy/backup.sh >> /var/log/solvera-backup.log 2>&1

umask 077

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd -P)"
APP_DIR="${APP_DIR:-$(cd "$SCRIPT_DIR/.." && pwd -P)}"
DATA_DIR="${DATA_DIR:-$APP_DIR/data}"
BACKUP_DIR="${BACKUP_DIR:-$APP_DIR/backups}"
KEEP_DAYS="${KEEP_DAYS:-30}"
REQUIRE_ENCRYPTED_BACKUP="${REQUIRE_ENCRYPTED_BACKUP:-0}"
DATE="$(date -u +%Y%m%d_%H%M%S)"

if [ ! -d "$DATA_DIR" ]; then
  echo "Error: DATA_DIR does not exist: $DATA_DIR" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

# Stage atomic snapshot to avoid archiving mid-write state
STAGE_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

cp -R "$DATA_DIR" "$STAGE_DIR/data"

RAW_ARCHIVE="$STAGE_DIR/solvera_data_${DATE}.tar.gz"
tar -czf "$RAW_ARCHIVE" -C "$STAGE_DIR" data

PASSPHRASE="${BACKUP_PASSPHRASE:-}"
if [ -z "$PASSPHRASE" ] && [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  if [ ! -r "$BACKUP_PASSPHRASE_FILE" ]; then
    echo "Error: BACKUP_PASSPHRASE_FILE is not readable: $BACKUP_PASSPHRASE_FILE" >&2
    exit 1
  fi
  PASSPHRASE="$(tr -d '\r\n' < "$BACKUP_PASSPHRASE_FILE")"
fi

if [ -n "$PASSPHRASE" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "Error: openssl is required for passphrase-encrypted backups." >&2
    exit 1
  fi
  OUT_FILE="$BACKUP_DIR/solvera_data_${DATE}.tar.gz.enc"
  export SOLVERA_BACKUP_PASS="$PASSPHRASE"
  openssl enc -aes-256-cbc -salt -pbkdf2 -iter 100000 \
    -in "$RAW_ARCHIVE" -out "$OUT_FILE" -pass env:SOLVERA_BACKUP_PASS
  unset SOLVERA_BACKUP_PASS PASSPHRASE
  chmod 600 "$OUT_FILE"
  echo "[$DATE] Encrypted OpenSSL backup created: $OUT_FILE ($(du -sh "$OUT_FILE" | cut -f1))"
elif [ -n "${BACKUP_GPG_RECIPIENT:-}" ]; then
  if ! command -v gpg >/dev/null 2>&1; then
    echo "Error: gpg is required when BACKUP_GPG_RECIPIENT is set." >&2
    exit 1
  fi
  OUT_FILE="$BACKUP_DIR/solvera_data_${DATE}.tar.gz.gpg"
  gpg --batch --yes --trust-model always --recipient "$BACKUP_GPG_RECIPIENT" \
    --output "$OUT_FILE" --encrypt "$RAW_ARCHIVE"
  chmod 600 "$OUT_FILE"
  echo "[$DATE] Encrypted GPG backup created: $OUT_FILE ($(du -sh "$OUT_FILE" | cut -f1))"
else
  if [ "$REQUIRE_ENCRYPTED_BACKUP" = "1" ]; then
    echo "Error: REQUIRE_ENCRYPTED_BACKUP=1 is set, but neither BACKUP_PASSPHRASE_FILE, BACKUP_PASSPHRASE, nor BACKUP_GPG_RECIPIENT was provided." >&2
    exit 1
  fi
  OUT_FILE="$BACKUP_DIR/solvera_data_${DATE}.tar.gz"
  cp "$RAW_ARCHIVE" "$OUT_FILE"
  chmod 600 "$OUT_FILE"
  echo "[$DATE] Backup archive created (unencrypted; set BACKUP_PASSPHRASE_FILE to enable AES-256 encryption): $OUT_FILE ($(du -sh "$OUT_FILE" | cut -f1))"
fi

find "$BACKUP_DIR" \
  \( -name "solvera_data_*.tar.gz" -o -name "solvera_data_*.tar.gz.enc" -o -name "solvera_data_*.tar.gz.gpg" \) \
  -mtime "+$KEEP_DAYS" -delete
echo "[$DATE] Retention pruning complete (kept last ${KEEP_DAYS} days)."
