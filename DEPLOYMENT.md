# SOLVERA — Self-Hosted Ubuntu Deployment Guide

This guide explains how to deploy SOLVERA on your own Ubuntu 22.04 / 24.04 server with automatic HTTPS (Let's Encrypt via Caddy), your existing JSON file database (`data/solvera.db.json`), repeatable Git-based updates, and encrypted backups.

> **Placeholder convention:** Replace `YOUR_DOMAIN.com` with your real domain name and `YOUR_SERVER_IP` with your Ubuntu server's public IPv4 address.

---

## 1. Prerequisites

- A fresh **Ubuntu 22.04 LTS or 24.04 LTS** VPS with a public IPv4 address.
- SSH key access to the server (disable SSH password authentication in `/etc/ssh/sshd_config` if your provider has it enabled).
- A registered domain name (purchased from Cloudflare, Porkbun, Namecheap, Route 53, etc.).
- A Git repository remote containing this project (e.g., GitHub private/public repo) so you can push local changes and pull updates on the server.

---

## 2. Buy a Domain & Configure DNS

1. Purchase your domain (for example, `solvera.com`).
2. Open your registrar/DNS provider's DNS records page.
3. Add an **A record** pointing the root domain (`@`) to your server's IPv4 address:
   - **Type:** `A`
   - **Name / Host:** `@`
   - **Value / Points to:** `YOUR_SERVER_IP`
   - **TTL:** Automatic or `300`
4. *(Optional)* Add an **A record** for `www` pointing to `YOUR_SERVER_IP` if you plan to enable the `www` redirect block in Caddy.
5. Verify DNS has propagated before requesting TLS certificates:
   ```bash
   dig +short YOUR_DOMAIN.com A
   ```
   Confirm it returns `YOUR_SERVER_IP`.

---

## 3. Initial Ubuntu Server Setup (Without Docker — systemd + Caddy)

SSH into your Ubuntu server as a user with `sudo` privileges (or `root`), clone your repository, and run the one-time setup script:

```bash
git clone <YOUR_GIT_REPO_URL> /opt/solvera
cd /opt/solvera
sudo bash deploy/ubuntu-setup.sh YOUR_DOMAIN.com
```

What `deploy/ubuntu-setup.sh` sets up automatically:
- Installs **Node.js 20 LTS**, **Caddy**, `git`, `rsync`, `curl`, `openssl`, `gnupg`, `ufw`, and `fail2ban`.
- Configures **UFW firewall** to allow only SSH (`22`), HTTP (`80`), and HTTPS (`443`).
- Creates a non-root system user `solvera` that owns `/opt/solvera/data` (`750`) and cannot log into a shell.
- Installs `deploy/solvera.service` into `/etc/systemd/system/solvera.service`.
- Substitutes `YOUR_DOMAIN.com` in `deploy/Caddyfile` and writes `/etc/caddy/Caddyfile`.

> **If you ran `ubuntu-setup.sh` before buying your domain:**  
> Update `/etc/caddy/Caddyfile` later once DNS is pointing to your server:
> ```bash
> sudo sed -i 's/YOUR_DOMAIN\.com/actualdomain.com/g' /etc/caddy/Caddyfile
> sudo caddy validate --config /etc/caddy/Caddyfile
> sudo systemctl reload caddy
> ```
> Also replace `https://solvera.example/` in `sitemap.xml` with your real domain URL and commit that update.

---

## 4. Configure Production Environment Variables

`ubuntu-setup.sh` creates a starter `/opt/solvera/.env` (readable only by `root` and group `solvera`, mode `640`) if one does not already exist. Edit it with real credentials:

```bash
sudo nano /opt/solvera/.env
```

Generate the required admin password hash and session secret on the server:

```bash
# 1. Admin password hash for /admin.html
node -e "const c=require('crypto');console.log(c.scryptSync('YOUR_STRONG_ADMIN_PASSWORD','solvera_salt_v1',64).toString('hex'))"

# 2. Random 32-byte hex session signing secret
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Paste those into `/opt/solvera/.env` (`ADMIN_PASSWORD_HASH` and `SESSION_SECRET`).  
Optionally set:
- `SOLVERA_NOTIFY_EMAIL` — inquiry recipient email (default `solvera994995@gmail.com`)
- `RESEND_API_KEY` & `RESEND_FROM_EMAIL` — automated confirmation emails (verify your sending domain in Resend)
- `GEMINI_API_KEY` or `OPENAI_API_KEY` — optional AI-generated project briefs
- `GOOGLE_GBP_ACCESS_TOKEN`, `GOOGLE_GBP_ACCOUNT_ID`, `GOOGLE_GBP_LOCATION_ID` — optional Google Business Profile reviews sync

> **Important:** `UPSTASH_REDIS_REST_*` is **not** required for Ubuntu self-hosting. `server.js` stores reviews and inquiries directly in `/opt/solvera/data/solvera.db.json`.

---

## 5. Deploy & Start the Application

Run the deployment script to validate the build, ensure permissions, start/restart `solvera`, and verify `/healthz`:

```bash
cd /opt/solvera
sudo bash deploy/deploy.sh
```

Check service status and logs anytime:

```bash
sudo systemctl status solvera
sudo journalctl -u solvera -n 50 --no-pager
sudo systemctl status caddy
```

---

## 6. Verify Public HTTPS

Once your DNS `A` record points to `YOUR_SERVER_IP` and ports `80`/`443` are reachable, Caddy automatically obtains and renews a Let's Encrypt certificate. Verify from any external machine:

```bash
curl -I https://YOUR_DOMAIN.com
curl -s https://YOUR_DOMAIN.com/healthz
```

Expected response from `/healthz`:

```json
{"ok":true,"status":"healthy"}
```

Also open in a browser:
- `https://YOUR_DOMAIN.com/` — public SOLVERA website
- `https://YOUR_DOMAIN.com/admin.html` — admin console (sign in with the password used to generate `ADMIN_PASSWORD_HASH`)

---

## 7. Alternative Deployment Option: Docker Compose

If you prefer running SOLVERA + Caddy in Docker containers instead of `systemd`:

1. Ensure Docker Engine + Docker Compose plugin are installed on Ubuntu and ports `80`/`443` are allowed in UFW (`sudo ufw allow 80,443/tcp`). Stop host Caddy (`sudo systemctl disable --now caddy`) and `solvera` (`sudo systemctl disable --now solvera`) if previously enabled so ports do not collide.
2. Replace `YOUR_DOMAIN.com` in `deploy/Caddyfile`:
   ```bash
   sed -i 's/YOUR_DOMAIN\.com/actualdomain.com/g' deploy/Caddyfile
   ```
3. Create `deploy/.env` from the template and populate secrets (`HOST=0.0.0.0` and `DATA_DIR=/data` are already set in `docker-compose.yml`):
   ```bash
   cp deploy/.env.example deploy/.env
   chmod 600 deploy/.env
   nano deploy/.env
   ```
4. Build and start the stack:
   ```bash
   docker compose -f deploy/docker-compose.yml up -d --build
   ```
5. Check logs and health:
   ```bash
   docker compose -f deploy/docker-compose.yml ps
   docker compose -f deploy/docker-compose.yml logs -f
   ```

---

## 8. Future Updates & Rollback Workflow

### Developing locally on Mac
1. Edit source files locally.
2. Run verification & local server:
   ```bash
   npm run build
   npm start
   ```
3. Test at `http://localhost:3456/`, then commit and push:
   ```bash
   git add .
   git commit -m "Describe your update"
   git push origin main
   ```

### Deploying updates to Ubuntu (`systemd` mode)
```bash
ssh root@YOUR_SERVER_IP 'cd /opt/solvera && git pull origin main && sudo bash deploy/deploy.sh'
```
*(In Docker mode: `cd /opt/solvera && git pull origin main && docker compose -f deploy/docker-compose.yml up -d --build`.)*

`deploy/deploy.sh` preserves `/opt/solvera/data/solvera.db.json`, `/opt/solvera/.env`, and `/opt/solvera/backups/`.

### Rolling back an update
```bash
# Option A: Revert the latest commit locally and push (cleanest Git history)
git revert HEAD
git push origin main
ssh root@YOUR_SERVER_IP 'cd /opt/solvera && git pull origin main && sudo bash deploy/deploy.sh'

# Option B: Fast server rollback to an earlier commit
ssh root@YOUR_SERVER_IP 'cd /opt/solvera && git checkout <GOOD_COMMIT_HASH> && sudo bash deploy/deploy.sh'
```

---

## 9. Encrypted Backups & Restore

`deploy/backup.sh` creates an atomic snapshot archive of `/opt/solvera/data/` (including `solvera.db.json`) and supports **AES-256-CBC (PBKDF2)** encryption via OpenSSL or **GPG** encryption.

### Enable automated encrypted nightly backups on Ubuntu
```bash
# Generate a strong offline-recorded backup passphrase file (readable only by root)
sudo sh -c "openssl rand -base64 32 > /root/.solvera-backup-key && chmod 600 /root/.solvera-backup-key"
# Back up this passphrase offline in a password manager!

# Test immediately
sudo BACKUP_PASSPHRASE_FILE=/root/.solvera-backup-key REQUIRE_ENCRYPTED_BACKUP=1 bash /opt/solvera/deploy/backup.sh

# Add nightly cron job at 02:00 UTC (keeps 30 days by default)
(sudo crontab -l 2>/dev/null; echo "0 2 * * * BACKUP_PASSPHRASE_FILE=/root/.solvera-backup-key REQUIRE_ENCRYPTED_BACKUP=1 /bin/bash /opt/solvera/deploy/backup.sh >> /var/log/solvera-backup.log 2>&1") | sudo crontab -
```

### Restoring from an encrypted backup
```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
  -in /opt/solvera/backups/solvera_data_YYYYMMDD_HHMMSS.tar.gz.enc \
  -out /tmp/solvera_restore.tar.gz \
  -pass file:/root/.solvera-backup-key

sudo systemctl stop solvera
tar -xzf /tmp/solvera_restore.tar.gz -C /opt/solvera
sudo chown -R solvera:solvera /opt/solvera/data
rm -f /tmp/solvera_restore.tar.gz
sudo systemctl start solvera
```
