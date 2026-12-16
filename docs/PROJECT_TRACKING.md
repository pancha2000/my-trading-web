# Trading App - Project Tracking & Changelog

## 1. Current Status (As of Dec 7, 2026)
- **Environment:** Live on VPS (`investysignals.store`), Cloudflare SSL Full (strict).
- **Server:** Node/Express running on PM2, auto-restarts on reboot.
- **Phase 4:** Completed (Performance report pending final numbers).
- **Phase 5:** Completed (VPS Deployment, Nginx Basic Auth, HTTPS).
- **Phase 6:** Completed (Multi-timeframe overlay, IFVG, Breakers, Sessions, Kill Zones, Displacement, Inducement, Trade Setup).
- **Phase 7:** Not started. (Pending R-multiple bug fixes).

## 2. Known Issues (Must Fix before Public)
1. **R-Multiple Display Bug:** Stopped trades display absurd R values (e.g., `57.5R - stopped`) instead of `-1R`.
   - *Fix 1:* In UI label component, use `setup.realizedR` when status is resolved.
   - *Fix 2:* In `tradeSetup.ts`, add a minimum risk filter: `if (risk < 0.002 * entry) continue;` to prevent division by near-zero.
   - *Fix 3:* In `tradeSetup.ts`, add `setup.realizedR = setup.tp1Rr;` when SL is hit after TP1.
2. **Win Rate & Avg R:** Currently very low (12.1% win rate, -0.25R avg). Default parameters need optimization.
3. **PowerShell Script Error:** Need to run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` before `pnpm` commands on Windows.

## 3. Next Steps: Phase 7 (Backtesting & Optimization)
- [ ] Fix R-multiple bugs mentioned above.
- [ ] Build Headless Backtest Engine (candle-by-candle).
- [ ] Create `/dev/backtest` UI page.
- [ ] Implement Parameter Sweep (Min R:R, Entry Mode, SL buffer).
- [ ] Implement Walk-forward validation (Train 70% / Test 30%).
- [ ] Add DCA (default OFF) with strict safety limits.
- [ ] **Do NOT publicize** until backtest shows positive expectancy and win rate is > 40%.

## 4. Deployment Workflow
1. Local: `git commit` & `git push`.
2. VPS: `cd /var/www/trading-app && ./deploy/deploy.sh`
3. Verify: `curl -fsS http://127.0.0.1:3001/api/health`

## 5. Architecture Notes
- Engine: `packages/engine` (Pure TS, deterministic).
- Web: `apps/web` (React/Vite, lightweight-charts).
- Server: `apps/server` (Express, proxies Binance).
- No Firebase/DB in v1 (all settings in localStorage).

## 1. Current Status (As of Dec 7, 2026 - Phase 7 Complete)
- **Environment:** Live on VPS (`investysignals.store`), Cloudflare SSL Full (strict).
- **Server:** Node/Express running on PM2, auto-restarts on reboot.
- **Phase 4-6:** Completed (Chart, SMC Layers, HTF Overlay, Trade Setup).
- **Phase 7:** Completed (Backtesting infrastructure, R-bug fixed, Parameter Sweep, Walk-Forward).
  - **Out-of-sample status:** Earlier unverified Phase 7 headline numbers were superseded after adding realistic execution costs, next-open fills, and rolling walk-forward evaluation; see [docs/reports/](reports/) for reproducible baseline and hypothesis reports.
  - **DCA:** Safe DCA (max 2 x 0.5x) evaluated in backtest sweeps.

## 2. Next Steps: Phase 8 (Public Hardening & Authentication)
- [ ] Replace Nginx Basic Auth with Firebase Authentication (New Project, new keys).
- [ ] Create a Landing Page (Hero section, Features, Login/Register buttons).
- [ ] Move the chart app to `/app` route (protected by login).
- [ ] Add API Rate Limiting to prevent abuse.
- [ ] (Optional) Add Stripe payment gateway if selling subscriptions.