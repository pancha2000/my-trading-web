# VPS Deployment Guide (Ubuntu / Debian)

This guide covers deploying the Trading App (`@trading-app/server` + built `@trading-app/web` static bundle) on your own Ubuntu or Debian VPS with **HTTPS (Let's Encrypt Certbot)** and **private HTTP Basic Auth** via Nginx.

> **Architecture note**: Nginx serves the built frontend (`apps/web/dist`) directly, enforces HTTPS + HTTP Basic Auth, and reverse-proxies `/api/*` requests to Express bound strictly to `127.0.0.1:3001`. Browser WebSocket kline streams connect **directly** to `wss://fstream.binance.com`, so no Nginx WebSocket proxy is needed. No Binance API keys or trading secrets are used in v1.

---

## 1. Check Binance Futures Reachability First

Before setting up the stack, verify that your VPS IP/region is not geo-blocked by Binance USDT-M Futures:

```bash
curl -i https://fapi.binance.com/fapi/v1/ping
```

You should see `HTTP/2 200` and `{}`. If you receive `451` (Unavailable For Legal Reasons) or a connection timeout, use a VPS region supported by Binance Futures before continuing.

---

## 2. Initial VPS Hardening & Packages

Run these steps as `root` on a fresh Ubuntu 22.04/24.04 or Debian 12 VPS:

### 2.1 Create a non-root deploy user

```bash
adduser deploy
usermod -aG sudo deploy
```

Copy your SSH public key to `/home/deploy/.ssh/authorized_keys` (for example via `rsync --archive --chown=deploy:deploy ~/.ssh /home/deploy`), test logging in as `deploy` in a second terminal, and keep SSH key authentication enabled.

### 2.2 Configure firewall (`ufw`) — allow 22, 80, 443 only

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

### 2.3 Install system dependencies (Nginx, Certbot, `htpasswd`, Git, curl)

```bash
sudo apt-get update
sudo apt-get install -y curl git nginx apache2-utils certbot python3-certbot-nginx
```

### 2.4 Install Node.js 20+ and `pnpm`, plus `pm2`

Using NodeSource (example for Node 22 LTS; Node 20+ also works):

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # Confirm v20.0.0 or newer

sudo corepack enable
sudo npm install -g pnpm pm2
pnpm -v
pm2 -v
```

*(Alternatively, install Node 20+ per-user with `nvm`; if using `nvm`, install `pm2` inside that active `nvm` Node version so `pm2 startup` captures the `nvm` bin path.)*

---

## 3. DNS Record

In your domain DNS provider, create an **A record** pointing your hostname (for example `chart.example.com`) to your VPS public IPv4 address (and an `AAAA` record if your VPS uses IPv6). Wait for propagation:

```bash
dig +short chart.example.com A
```

---

## 4. Clone, Configure `.env`, and Build

Create `/var/www/trading-app` owned by `deploy`:

```bash
sudo mkdir -p /var/www/trading-app
sudo chown -R deploy:deploy /var/www/trading-app
git clone <YOUR_GIT_REPO_URL> /var/www/trading-app
cd /var/www/trading-app
```

Create `.env` from `.env.example` (never commit `.env` to git):

```bash
cp .env.example .env
nano .env
```

Set `CORS_ORIGIN` to match your exact HTTPS URL:

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3001
CORS_ORIGIN=https://chart.example.com
```

Install dependencies and build all packages + static web assets:

```bash
mkdir -p logs
pnpm install --frozen-lockfile
pnpm run build
```

Make the deploy script executable:

```bash
chmod +x deploy/deploy.sh
```

---

## 5. Run the Node Server with PM2 (`127.0.0.1:3001`)

Start the backend using [ecosystem.config.cjs](./ecosystem.config.cjs):

```bash
cd /var/www/trading-app
pm2 start deploy/ecosystem.config.cjs
pm2 status
```

Verify the server responds locally on `127.0.0.1`:

```bash
curl -fsS http://127.0.0.1:3001/api/health
```

Expected response: `{"ok":true,"serverTime":...}`.

### Persist across VPS reboots

Run `pm2 startup` and execute the `sudo env PATH=...` command that PM2 prints, then save the process list:

```bash
pm2 startup systemd
# Copy & run the sudo command printed by pm2 startup systemd
pm2 save
```

Logs are written to `logs/server-out.log` and `logs/server-err.log` (or `LOG_DIR` if set in `.env`), and can be tailed with:

```bash
pm2 logs trading-app-server
```

---

## 6. Nginx Static Hosting, Basic Auth, and Reverse Proxy

### 6.1 Create the Basic Auth `.htpasswd` file outside the repository

```bash
sudo htpasswd -c /etc/nginx/.htpasswd-trading-app your_username
sudo chown root:www-data /etc/nginx/.htpasswd-trading-app
sudo chmod 640 /etc/nginx/.htpasswd-trading-app
```

Never place `.htpasswd` inside `/var/www/trading-app` or commit credentials to Git. (To add a second user later, omit `-c`: `sudo htpasswd /etc/nginx/.htpasswd-trading-app second_user`.)

### 6.2 Install the Nginx site config

Copy [nginx.conf](./nginx.conf) and replace `YOUR_DOMAIN` with your domain:

```bash
sudo cp /var/www/trading-app/deploy/nginx.conf /etc/nginx/sites-available/trading-app
sudo sed -i 's/YOUR_DOMAIN/chart.example.com/g' /etc/nginx/sites-available/trading-app
```

Ensure Nginx (`www-data`) can read `/var/www/trading-app/apps/web/dist`:

```bash
chmod o+x /var/www /var/www/trading-app /var/www/trading-app/apps /var/www/trading-app/apps/web
```

Enable the site, optionally disable the default placeholder site, test config, and reload:

```bash
sudo ln -sf /etc/nginx/sites-available/trading-app /etc/nginx/sites-enabled/trading-app
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

---

## 7. Enable HTTPS with Certbot & Verify Auto-Renewal

Run Certbot with the Nginx plugin (`--redirect` sets up automatic HTTP -> HTTPS redirection):

```bash
sudo certbot --nginx -d chart.example.com --redirect
```

Certbot edits `/etc/nginx/sites-available/trading-app` to listen on `443 ssl http2` with your Let's Encrypt certificate and redirects port `80` to HTTPS. Note that `/.well-known/acme-challenge/` in `deploy/nginx.conf` disables `auth_basic` so renewals succeed cleanly.

(Optional hardening) After Certbot creates the `443` server block, uncomment the `Strict-Transport-Security` header inside the HTTPS block and run `sudo nginx -t && sudo systemctl reload nginx`.

Verify automatic certificate renewal:

```bash
sudo certbot renew --dry-run
sudo systemctl status certbot.timer
```

---

## 8. Subsequent Deployments (`deploy/deploy.sh`)

To deploy new commits safely (idempotent — safe to re-run):

```bash
cd /var/www/trading-app
./deploy/deploy.sh
```

What `deploy.sh` does:
1. Validates `.env` exists and prints the current commit SHA (for rollback reference).
2. `git fetch --all --prune` and `git pull --ff-only`.
3. `pnpm install --frozen-lockfile && pnpm run build`.
4. Reloads `trading-app-server` in PM2 (`--update-env`) and runs `pm2 save`.
5. Validates `sudo nginx -t` and reloads Nginx.
6. Verifies `http://127.0.0.1:${PORT:-3001}/api/health`.

---

## 9. Post-Deploy Verification Checklist

- [ ] **Firewall check**: `sudo ufw status` shows only `22`, `80`, and `443` open.
- [ ] **Local API health**: `curl -fsS http://127.0.0.1:3001/api/health` returns `{"ok":true,"serverTime":...}`.
- [ ] **HTTP -> HTTPS redirect & Basic Auth guard**:
  - `curl -I http://chart.example.com` returns `301` redirecting to `https://chart.example.com`.
  - `curl -I https://chart.example.com/api/health` (without credentials) returns `401 Unauthorized`.
  - `curl -fsS -u your_username https://chart.example.com/api/health` prompts for password and returns `{"ok":true,...}`.
- [ ] **UI, symbol & live stream check**:
  - Open `https://chart.example.com` in your browser and sign in with the Basic Auth prompt.
  - Confirm `BTCUSDT` loads candles, symbol search works, and StatusBar shows **Live** (green indicator).
  - Toggle SMC/ICT layers (BOS/CHoCH, FVG, OB, Liquidity, P/D, S/R), test presets (`Clean`, `Full`, `Minimal`), refresh the page, and confirm settings restore from `localStorage`.
  - Confirm `/dev/replay` opens cleanly (SPA routing works).
- [ ] **Reboot resilience check**:
  ```bash
  sudo reboot
  ```
  After ~30 seconds, verify the site loads cleanly over HTTPS and `pm2 status` shows `trading-app-server` as `online` alongside `systemctl status nginx` `active (running)`.

---

## 10. Rollback Procedure

The backend is stateless (all chart settings live in browser `localStorage`), so rolling back to any prior commit `<PREV_COMMIT>` printed by `deploy.sh` takes less than a minute:

```bash
cd /var/www/trading-app
git checkout <PREV_COMMIT>
pnpm install --frozen-lockfile
pnpm run build
pm2 reload deploy/ecosystem.config.cjs --update-env
sudo nginx -t && sudo systemctl reload nginx
curl -fsS http://127.0.0.1:3001/api/health
```

*(When ready to return to `master`, run `git checkout master && ./deploy/deploy.sh`.)*
