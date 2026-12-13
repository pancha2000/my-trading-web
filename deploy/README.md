# VPS Deployment Guide (Ubuntu / Debian)

This guide covers deploying the Trading App (`@trading-app/server` + built `@trading-app/web` static bundle) on an Ubuntu or Debian VPS behind **Cloudflare + Nginx HTTPS (Let's Encrypt Certbot)** with **SQLite persistence (`node:sqlite`)** and **PM2**.

> **Architecture note**: Nginx serves the built frontend (`apps/web/dist`), restores true visitor IPs from Cloudflare (`CF-Connecting-IP`), enforces per-route rate limits, and reverse-proxies `/api/*` requests to Express bound strictly to `127.0.0.1:3001`. Browser WebSocket kline streams connect directly to `wss://fstream.binance.com`. All Binance data comes from public USDT-M endpoints (no Binance API keys needed).

---

## 1. Check Binance Futures Reachability First

```bash
curl -i https://fapi.binance.com/fapi/v1/ping
```

You should see `HTTP/2 200` and `{}`. If you receive `451` (Unavailable For Legal Reasons), use a VPS region supported by Binance Futures.

---

## 2. Initial VPS Setup, Firewall & Dependencies

Run as `root` or a `sudo`-capable user on Ubuntu 22.04/24.04 or Debian 12:

### 2.1 Non-root deploy user & SSH key-only access
```bash
adduser deploy
usermod -aG sudo deploy
```

### 2.2 Firewall (`ufw`) — allow 22, 80, 443 only
```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```
Port `3001` must **not** be opened in `ufw`; Express binds only to `127.0.0.1`.

### 2.3 Install system dependencies (`sqlite3`, `nginx`, `certbot`, etc.)
```bash
sudo apt-get update
sudo apt-get install -y curl git sqlite3 nginx apache2-utils certbot python3-certbot-nginx
```

### 2.4 Install Node.js >= 22.13, `pnpm`, and `pm2`
`node:sqlite` requires **Node.js `>=22.13`** (see `.nvmrc`).
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # Must be v22.13.0 or newer

sudo corepack enable
sudo npm install -g pnpm pm2
pnpm -v
pm2 -v
```

### 2.5 Add swap on 1 GB RAM VPS (Recommended)
Running `pnpm run build` (`vite build` + `tsc`) alongside PM2 on a 1 GB RAM VPS can OOM without swap:
```bash
free -m
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

---

## 3. Clone, Configure `.env` (`chmod 600`), and Initial Build

```bash
sudo mkdir -p /var/www/trading-app /var/lib/trading-app /var/backups/trading-app
sudo chown -R "$USER:$USER" /var/www/trading-app /var/lib/trading-app /var/backups/trading-app
git clone <YOUR_GIT_REPO_URL> /var/www/trading-app
cd /var/www/trading-app

cp .env.example .env
chmod 600 .env
nano .env
```

In production (`NODE_ENV=production`), the server refuses to start unless **both** are set cleanly:
- `OWNER_PASSWORD` (`>= 12` characters)
- `AUTH_SECRET` (`>= 32` random characters, e.g. `openssl rand -hex 32`; must differ from `OWNER_PASSWORD`)
- `CORS_ORIGIN` including both apex and `www` (`https://your-domain.com,https://www.your-domain.com`)
- `DB_PATH=/var/lib/trading-app/trading-app.sqlite` (outside `apps/server/dist` so builds never wipe data)
- Memory limits matching your VPS (`PM2_MAX_OLD_SPACE_MB=480` + `PM2_MAX_MEMORY_RESTART=550M` for 1 GB RAM; `768` + `900M` for 2 GB RAM)

Build and mark deploy scripts executable:
```bash
mkdir -p logs
chmod +x deploy/deploy.sh deploy/rollback.sh deploy/backup-db.sh deploy/test-backup-restore.sh
pnpm install --frozen-lockfile
pnpm run build
```

---

## 4. Start & Persist PM2

```bash
cd /var/www/trading-app
pm2 start deploy/ecosystem.config.cjs
pm2 status
curl -fsS http://127.0.0.1:3001/api/health
```

Persist across reboots and rotate logs:
```bash
pm2 startup systemd
# Run the sudo command printed by pm2 startup systemd
pm2 save
pm2 install pm2-logrotate
```

---

## 5. Apply Order for Nginx + Cloudflare + HTTPS (Certbot)

1. **Install initial HTTP config & obtain Certbot SSL certificates**:
   ```bash
   sudo cp /var/www/trading-app/deploy/nginx.conf /etc/nginx/sites-available/trading-app
   sudo sed -i 's/YOUR_DOMAIN/your-domain.com/g' /etc/nginx/sites-available/trading-app
   # If using HTTP Basic Auth, create /etc/nginx/.htpasswd-trading-app first:
   # sudo htpasswd -c /etc/nginx/.htpasswd-trading-app your_username
   sudo ln -sf /etc/nginx/sites-available/trading-app /etc/nginx/sites-enabled/trading-app
   sudo rm -f /etc/nginx/sites-enabled/default
   sudo nginx -t && sudo systemctl reload nginx

   sudo certbot --nginx -d your-domain.com -d www.your-domain.com --redirect
   ```
2. **Switch to the hardened HTTPS template (`nginx.production.example.conf`)**:
   Contains Cloudflare `set_real_ip_from` + `real_ip_header CF-Connecting-IP;`, `limit_req` zones (`/api/`, `/api/auth/login`, `/api/backtest`), and longer proxy timeout for backtests:
   ```bash
   sudo cp /var/www/trading-app/deploy/nginx.production.example.conf /etc/nginx/sites-available/trading-app
   sudo sed -i 's/YOUR_DOMAIN/your-domain.com/g' /etc/nginx/sites-available/trading-app
   sudo nginx -t && sudo systemctl reload nginx
   ```
3. **Keep live Nginx synced with the repo**:
   ```bash
   diff -u <(sudo cat /etc/nginx/sites-enabled/trading-app) deploy/nginx.production.example.conf
   ```
4. **Enable HSTS only AFTER HTTPS works cleanly** on both apex and `www` (Cloudflare SSL = Full (strict)):
   Uncomment `add_header Strict-Transport-Security ...` inside the `443` server block, then run `sudo nginx -t && sudo systemctl reload nginx`.

---

## 6. Safe Updates & Rollback (`deploy.sh` & `rollback.sh`)

Deploy latest commits (never executes `.env` via `source`; saves previous commit SHA to `.deploy-prev`; retries `/api/health` for up to 30 seconds):
```bash
cd /var/www/trading-app
./deploy/deploy.sh
```

Roll back immediately to the previous commit stored in `.deploy-prev` (or pass a specific SHA):
```bash
cd /var/www/trading-app
./deploy/rollback.sh
```
*(When ready to return to `main`, run `git checkout main && ./deploy/deploy.sh`.)*

---

## 7. Automated Daily SQLite Backups & Restore Testing

`deploy/backup-db.sh` uses `sqlite3 .backup` (WAL-safe online snapshot), checks `PRAGMA integrity_check;`, and prunes local backups older than 14 days.

Run manually / test restore non-destructively:
```bash
cd /var/www/trading-app
./deploy/backup-db.sh
./deploy/test-backup-restore.sh
```

### Daily Cron Entry (`crontab -e`)
Run at `00:15 UTC` daily and log to `/var/log/trading-app-backup.log` (or `logs/backup.log`):
```cron
15 0 * * * /var/www/trading-app/deploy/backup-db.sh /var/backups/trading-app >> /var/www/trading-app/logs/backup.log 2>&1
```

### Off-Server Backup Copy (Example Placeholders)
Copy `/var/backups/trading-app` off the VPS after the daily backup:
```bash
# Option A: rsync over SSH to a secondary host
rsync -az --delete /var/backups/trading-app/ backup-user@backup-host.example:/backups/trading-app/

# Option B: rclone to S3 / Backblaze B2 / Cloudflare R2 remote
rclone sync /var/backups/trading-app remote-bucket:trading-app-backups/
```

### Restore Procedure (Live Database)
```bash
pm2 stop trading-app-server
cp /var/lib/trading-app/trading-app.sqlite /var/lib/trading-app/trading-app.sqlite.pre-restore
sqlite3 /var/backups/trading-app/trading-app-YYYYMMDD-HHMMSSZ.sqlite "PRAGMA integrity_check;"
cp /var/backups/trading-app/trading-app-YYYYMMDD-HHMMSSZ.sqlite /var/lib/trading-app/trading-app.sqlite
rm -f /var/lib/trading-app/trading-app.sqlite-wal /var/lib/trading-app/trading-app.sqlite-shm
pm2 start deploy/ecosystem.config.cjs
curl -fsS http://127.0.0.1:3001/api/health
```
