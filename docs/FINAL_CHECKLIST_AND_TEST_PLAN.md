# Final Check List and Test Plan

Companion to REVIEW_AND_FIX_PLAN.md. Nothing here is "done" until the evidence listed is produced and saved in the repo (`docs/reports/`). Numbers marked (proposal) are suggested thresholds; the owner decides.

## 1. Are the SMC/ICT layers exactly right? (independent verification)

Why: all current tests were written by the same agent that wrote the detectors. A detector can pass its own tests and still disagree with how ICT/SMC is actually drawn.

Procedure (owner + Gemini, about 2-3 sessions):
1. Pick 6 reference windows of 300-500 candles: BTC 15m (uptrend), BTC 1h (downtrend), ETH 15m (range), SOL 4h, BNB 1h, and one volatile altcoin 15m. Save the exact candle JSON in `packages/engine/test/fixtures/ref-*.json` (closed candles only).
2. Hand-label each window on TradingView without looking at the engine: swing highs/lows (N=3 and N=10 as in the spec), BOS, CHoCH (with protected level), FVGs, order blocks (the OB candle), EQH/EQL, sweeps, premium/discount range. Store labels in `packages/engine/test/fixtures/ref-*.labels.json` (time, type, price, direction).
3. Write `reference-labels.test.ts`: run the engine on each window and compare with the labels. Report matches, misses (engine did not draw it) and extras (engine drew something not labelled).
4. Review every mismatch with the spec: it is either a code bug (fix + regression test) or a definition choice (write it in `docs/definitions.md`, keep or change deliberately).
5. Acceptance (proposal): swings, FVG and EQH/EQL 100% match (they are mechanical); BOS/CHoCH at least 90%; OB at least 85% (OB choice has judgement); no extras for BOS/CHoCH.
6. Also check visually on the live chart: same symbol and period as TradingView's built-in tools, layers toggled one at a time. Screenshots saved in `docs/reports/visual/`.

Definitions that must be explicitly signed off by the owner (each written in `docs/definitions.md`): OB invalidation edge (F20); BOS on latest raw swing (F22); breaker without a prior sweep (F22); inducement rule (F22); sweep = first wick-through only (F19); FVG POI range after partial fill (F21); "displacement" naming (F22).

## 2. Engine tests to add or strengthen (each finding gets a test first)

- F19: a level swept by 5 consecutive wick-only candles produces exactly 1 sweep record; a second sweep only after the level was reset by a close back on the other side (decide rule).
- F20: OB invalidation by body close beyond the zone's far edge; a wick beyond the edge with a close inside does not invalidate.
- F21: a bullish FVG 80% filled is traded (or skipped) according to the chosen rule; entry uses the remaining range.
- Trade setup: POI touched 16 bars after the trigger does not form a setup; opposing HTF trend blocks a setup in Required mode; entry fill only at the next candle's open; gap past SL or TP at open expires the setup; a stopped trade is exactly -1R before costs (-0.5R for an unfilled second zone); minimum and maximum risk filters; DCA never exceeds 1.5R worst case.
- Execution model (F7): stop gapped through at the open fills at the open (worse than the stop); optional trade-through requirement for TP; funding cost applied when enabled.
- Consistency: chart statistics, `/api/backtest` and the scanner give identical setups for the same candles and the same named profile (F1, F9).
- No look-ahead: the prefix test for every new or changed layer, for the setup layer, for the backtest and for the HTF alignment (already exists for most; extend to F19-F21 changes).
- Property/randomised tests (fast-check or seeded loops) on synthetic candles: no setup has risk <= 0, TP on the wrong side, SL on the wrong side, or entry outside [SL, TP]; realizedR is bounded below by -1.5R (with DCA) and costs never increase R.
- Determinism: running `analyze` twice on the same candles gives deep-equal output.

## 3. Server tests to add

- Production start refuses to run without `OWNER_PASSWORD` (>= 12 chars) and `AUTH_SECRET` (>= 32 chars) (F3).
- Bot API is closed when no key exists in production (F3).
- `/api/backtest`, `/api/backtest/matrix`, `/api/scanner?forceRefresh=true` require owner auth; unauthenticated returns 401 (F2).
- Heavy jobs run off the main thread: a running backtest does not delay `/api/health` beyond 200 ms; a job over the time limit is cancelled with a clear error; only 1 job at a time, others queued or rejected with 429 (F2).
- CORS: apex and www origins accepted, unknown origin 403, PUT allowed (F14).
- Client IP: with `CF-Connecting-IP`/forwarded headers set by the trusted proxy, `req.ip` is the real client (F4).
- Session: revoked token (version bump) is rejected (F15).
- Startup: Node version check message when Node < 22.13 (F5).

## 4. Strategy evaluation protocol (before any "public" decision)

1. One command produces the report: `pnpm backtest --profile <name> --symbols BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT --tfs 15m,1h,4h --candles 20000`, saved as `docs/reports/YYYY-MM-DD-<profile>.md` with config hash, code commit hash, data range and costs.
2. Costs: fee 0.04% per side (verify the current Binance tier), slippage per symbol class, funding on, stops filled at the worse of stop and open on gaps.
3. Rolling walk-forward (for example 6 windows: train 60% / test 20%, sliding), parameters chosen on train only. Report train and test side by side.
4. Metrics per symbol/timeframe and pooled: trades, net expectancy (R), profit factor, win rate, average win/loss, max drawdown (R), longest losing streak, share of profit from the top 5 trades, per-direction results, per-month results.
5. Pass criteria (proposal): at least 300 out-of-sample trades pooled and at least 40 per symbol; pooled net expectancy >= +0.15R; profit factor >= 1.3 (not 999.99); max drawdown <= 15R; no single symbol gives more than 50% of the total R; at least 70% of test windows positive; results survive +50% fees/slippage stress.
6. Paper forward test: the server records every setup that the chosen profile generates live (status, entry, SL, TP, result) for at least 6-8 weeks and at least 50 trades; live expectancy must be positive and within a tolerance (proposal: at least half of the out-of-sample backtest expectancy).
7. Hypothesis log: every variant tried (H1-H8 in the plan) is recorded, including failures. The number of variants tried is reported next to the winner (multiple-testing warning).
8. If the criteria are not met, the app stays private. A signal tool with negative or unproven expectancy must not be sold or promoted.

## 5. Deployment and security checklist (VPS)

- [ ] Old Firebase service account and old `.env` secrets (from the old InvestySignals zip) revoked; new passwords generated.
- [ ] `OWNER_PASSWORD` (>= 12 chars) and `AUTH_SECRET` (>= 32 random chars) set; `CORS_ORIGIN` has apex and www; `NODE_ENV=production`; `.env` permissions 600.
- [ ] Node >= 22.13 on the VPS (`node -v`); PM2 startup configured (`pm2 startup`, `pm2 save`); `pm2-logrotate` installed.
- [ ] Nginx: real IP from Cloudflare (set_real_ip_from + CF-Connecting-IP), HSTS enabled after HTTPS works, `limit_req` on `/api/` and stricter on `/api/auth/login` and `/api/backtest`, security headers kept; `sudo nginx -t` passes; repo copy matches the live config.
- [ ] Cloudflare: SSL Full (strict), "Always use HTTPS", WAF/bot fight mode on, only ports 80/443/SSH open on the VPS (ufw), SSH key-only, fail2ban, unattended upgrades.
- [ ] SQLite backup: daily `.backup` to another folder (and an off-server copy), 14-day retention, restore tested once.
- [ ] Deploy script: safe `.env` parsing, health retry, rollback script tested once.
- [ ] RAM: confirm `free -m`; add swap if under 2 GB; PM2 memory limit matches the VPS.
- [ ] Uptime monitor (for example a free external ping on `/api/health`) and an alert to Telegram/email.
- [ ] Binance data: verify the klines/WS endpoints work and rate-limit headers are respected (the cache and the scanner stagger already exist).

## 6. Before "public" (separate from private use)

- Replace the shared owner password and nginx basic auth with real user accounts (new Firebase project or own auth), session revocation, per-user rate limits.
- Isolate heavy endpoints per user (queue and quotas); no unauthenticated expensive routes.
- Terms, privacy policy, clear "analysis, not financial advice" on every signal, no performance claims that the reports do not support. Get a legal check before charging money or promoting signals (rules differ by country).
- Keep the strategy report public-ready and honest (including drawdowns and losing periods).

## 7. Definition of done for each fix
A finding is closed only when: the test that proved it fails before and passes after; `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build` are green; the change is described in `CHANGELOG.md` (what, why, risk); any change that affects trading results triggers a new backtest report.
