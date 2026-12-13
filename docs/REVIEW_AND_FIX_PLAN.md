# Trading App: Code Review and Fix Plan

Reviewed: `my-trading-web-main.zip` (2026-12-13). Static review only.
NOT done: tests, typecheck and lint were not run (the zip has no node_modules and the review environment had no package installs). The live VPS, the real nginx config and `.env` were not seen. Web UI components were only skimmed (sizes, structure), not read line by line.
Evidence labels: **[Verified]** = read in the code. **[Check]** = suspected, needs confirming by running or reading more code.

## 0. What the repo actually contains (PROJECT_STATE.md is outdated)

The repo is far beyond "Phase 7". Besides the chart and the SMC layers it already has:
- `packages/engine`: tradeSetup (Strict mode, rejection candle, next-open fill, DCA, two-zone split, risk tiers), backtest + walk-forward + matrix variants, mtfEntry (1d/4h/1h/15m cascade, "Swing" and "MTF Scalp" entries, watch plans), scenarioMap, dailyBias (BTC bias), orderFlow, volumeProfile, trendlines, liquidations estimate, tradeMonitor, signalFormatter, aiSnapshot.
- `apps/server`: Express API, SQLite (`node:sqlite`) for pins, manual drawings, paper trades journal, bot API keys, bot events; owner login (HMAC cookie); scanner/screener with a 15m pre-warm scheduler; bot endpoints (`/api/bot/*`) with webhook push; `/api/backtest` and `/api/backtest/matrix`.
- `apps/web`: chart with many primitives, Scanner, Backtest, Replay and Trades (journal) views.
- Tests: about 30 engine test files plus server and web tests. No CI, no E2E, no component tests.
No secrets were found by a pattern scan (private keys, Firebase keys, Telegram tokens, API keys). `.gitignore` covers `.env`, sqlite, keys.

## 1. Findings (highest priority first)

### P0: must fix before anything public (or before trusting any number)

**F1. No verified performance evidence; two different strategy configs exist. [Verified]**
- `PHASE93B_QUALITY_CONFIG` (mtfEntry.ts) is commented "Proven Phase 9.3b quality defaults", but the repo contains no stored backtest report, script or result that proves it.
- It differs from `DEFAULT_ENGINE_CONFIG` (types.ts): SL buffer 0.25 vs 0.1, require rejection body true vs false, min score 60 vs 0, two-zone split true vs false, HTF required in both. So the chart statistics panel (default config), the Backtest page and the Scanner (93b config) are measuring different strategies. The old "10.9% win rate" screenshot came from some config and some build; it must be re-measured.
- Fix: one source of truth for strategy config (named profiles: `default`, `quality93b`), shown in the UI next to every statistic; a reproducible backtest script (`pnpm backtest --profile quality93b --symbols BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT --tfs 15m,1h,4h --candles 20000`) that writes a dated report into `docs/reports/`. Remove the word "Proven" unless a report supports it.

**F2. Heavy CPU work on the request thread, and some heavy endpoints are unauthenticated. [Verified]**
- `POST /api/backtest` (up to 25,000 candles, a parameter grid, plus a walk-forward that recomputes the whole engine) and `/api/backtest/matrix` run `runBacktestSuite` synchronously inside the Express handler. Only the global limiter (120 requests per minute per IP) applies. No `requireOwnerAuth`.
- `GET /api/scanner?forceRefresh=true` lets any caller bypass the cache and trigger a full scan. `analyze()` runs on the main thread in the scanner.
- PM2 runs one process with `max_memory_restart: 450M` and `--max-old-space-size=480`. A few backtest calls can block every request or restart the process.
- Fix: protect `/api/backtest*`, `forceRefresh` and `/api/scanner*` mutations with owner auth; run backtests and scans in a `worker_threads` pool (or child process) with a queue of 1, a timeout and a max candle limit; stricter per-route rate limits (for example 5 backtests per hour); raise or tune memory limits for the actual VPS RAM.

**F3. Authentication fails open. [Verified]**
- `createOwnerAuth`: when `OWNER_PASSWORD` is empty, `authRequired=false` and `requireOwnerAuth` lets everything through (pins, drawings, trades, bot keys, btc-bias refresh).
- `createBotAuth`: with no env key, no stored keys and no owner password, `/api/bot/*` (including `track` and trade actions) is open.
- A missing or mistyped `.env` therefore silently disables protection.
- Fix: in production (`NODE_ENV=production`) refuse to start unless `OWNER_PASSWORD` (min length 12) and `AUTH_SECRET` (min 32 random chars) are set; make AUTH_SECRET separate from the password hash. Tests for both cases.

**F4. Rate limiting by the wrong IP behind Cloudflare + nginx. [Verified in code, Check on VPS]**
- Express uses `trust proxy = 1`; nginx passes `X-Forwarded-For $proxy_add_x_forwarded_for` and `X-Real-IP $remote_addr`. With Cloudflare in front and no nginx real-IP module, `$remote_addr` is a Cloudflare edge IP. Everyone behind the same edge shares one rate-limit bucket (the login limiter of 10 per 15 minutes can lock the owner out).
- Fix: in nginx add `set_real_ip_from` for the Cloudflare ranges and `real_ip_header CF-Connecting-IP; real_ip_recursive on;` (keep the list updated), and keep `trust proxy 1`. Verify with a debug log of `req.ip`.

**F5. Runtime/dependency mismatches. [Verified]**
- `db.ts` uses `node:sqlite` (`DatabaseSync`), which needs Node 22.5+ and is experimental (prints a warning, API may change). Root `package.json` says `"engines": {"node": ">=20.0.0"}`. Node 20 would crash at startup.
- Server uses `express ^4` with `@types/express ^5` (type mismatch: Express 5 types describe async error handling that Express 4 does not do).
- Fix: set `engines.node` to `>=22.13`, add `.nvmrc`; either move to Express 5 or `@types/express@4`; decide whether to keep `node:sqlite` or move to `better-sqlite3`; add a startup check with a clear message.

### P1: strategy and backtest validity

**F6. Walk-forward and parameter selection are weak. [Verified]**
- Single 70/30 split, one symbol per run, grid is small.
- `pickBestTrainRow` ranks by profit factor first (needs only 15 trades; PF is 999.99 when there are no losses), which favours lucky small samples.
- `remainsProfitable = testTrades > 0 && PF > 1 && avgR > 0` (a test with 1 trade can pass).
- Fix: minimum trades (for example 100 train, 50 test) before a result counts; rank by net expectancy in R with a drawdown penalty or by a lower confidence bound; rolling walk-forward (several windows); aggregate across symbols and timeframes (the matrix code exists: make it the headline output); report trade counts and confidence intervals; never show PF as 999.99 (show "n/a, no losses").

**F7. Execution model is optimistic in places. [Verified]**
- TP and SL fill exactly at their price if the candle's high/low touches them. An active trade that gaps through the stop is still recorded at exactly the stop (-1R) rather than at the worse open.
- Funding rates are not modelled (relevant for trades held many hours on 1h/4h).
- Fees: `costR = 2 x (fee + slippage) x effectiveEntry x positionFactor / risk` is a reasonable approximation; slippage is a flat 0.01% per side (too low for altcoins and for stop orders).
- Fix: fill stops at `min(stop, open)` for longs when the candle opens beyond it; take-profit counted only if price trades through by at least one tick (or a small ATR fraction) as an option; slippage per symbol class (BTC/ETH low, alts higher, stops higher); optional funding cost from historical funding data; show results with and without costs.

**F8. Statistics definitions can mislead. [Verified]**
- `computeTradeSetupStats` counts status `tp1` (runner may still be open, partial R) as a win and unresolved trades are left out. `winRate` is shown prominently although expectancy is what matters.
- Fix: show net expectancy (R), profit factor, max drawdown, trade count and average R per trade first; win rate secondary; mark open trades separately; always show the config profile used.

**F9. Two different HTF alignment paths. [Verified paths exist, Check usage]**
- `detectTradeSetupsWithDiagnostics` can apply HTF inside detection (`htfContext`), while `evaluateMtfLiveEntries` and others call `applyHtfAlignmentToTradeSetups` as a post-filter on setups that were already generated.
- A post-filter removes setups after the fact, but those setups already consumed the "max concurrent trades" slot and the `triggeredPoiIds` (a POI can be used once), so a rejected setup can hide a later valid one. Results can differ between chart, backtest and scanner.
- Fix: confirm which path each caller uses; make detection take the HTF context everywhere (one path), keep the post-filter only for re-scoring, add a test that chart/backtest/scanner give identical setups for the same candles and config.

**F10. Config duplication and contradictions. [Verified]**
- `EngineConfig` has both `setupRequireHtf` (default false) and `setupHtfMode` (default "required"); backtest params carry both `requireHtf` and `htfMode`; defaults disagree on the surface.
- OB invalidation default is `obInvalidateMode: "wick"`, while the spec and earlier decisions say body close (open question never closed).
- Fix: remove the redundant field (keep `htfMode` only), decide the OB rule explicitly, update spec and tests, and add a "settings schema version" so saved browser settings migrate.

**F11. Entry semantics shown to the user. [Verified]**
- In Strict mode `setup.entry` is the formation candle's close while the real fill is the next candle's open (and the setup is dropped if the open gaps, or risk/RR no longer fits). The scanner/UI can show an entry price that is already in the past and a status of "active" for a trade that opened many candles ago.
- Fix: label the order type ("market at next open", planned vs actual entry), show distance from the current price, and the existing chase status prominently; hide entries older than N candles in the Scanner; "expiredOnOpen" should be visible in diagnostics.

### P2: deployment and operations

**F12. `deploy/deploy.sh` is fragile. [Verified]**
- `source .env` executes the file as shell: a password containing `$`, backticks, spaces or `#` breaks or runs unexpectedly. Parse it safely or let PM2/ecosystem read it (the ecosystem file already parses `.env`).
- Health check `curl` runs immediately after `pm2 reload`; add retries (up to 20 seconds), else a good deploy looks failed.
- `pnpm install` and `vite build` on a small VPS can run out of memory: add swap or build locally/CI and upload `dist`.
- No rollback (keep previous commit hash and a `deploy/rollback.sh`).
- No backup of the SQLite file (`DB_PATH`, includes journal, pins, bot keys). Add a daily `sqlite3 .backup` cron to a separate folder with 14-day retention.

**F13. nginx config in the repo is a template and drifts from the live one. [Verified]**
- Placeholder `YOUR_DOMAIN`; certbot rewrites the live file. HSTS is commented out. No `limit_req` for `/api/`, none stricter for `/api/backtest` and `/api/auth/login`. No `real_ip` (see F4).
- CSP is good (`script-src 'self'`); keep it in sync with any new external resource.
- Fix: keep a second file `deploy/nginx.production.example.conf` that matches the live HTTPS setup (Cloudflare real IP, HSTS after testing, limit_req zones), and document how to diff it with the live config.

**F14. CORS and origin handling. [Verified]**
- Any request carrying an `Origin` header that is not in `CORS_ORIGIN` gets 403. Browsers send `Origin` on same-origin POST/PUT/DELETE, so a wrong or missing value (for example only the apex domain while the site is opened through `www`) breaks every write. `.env.example` still has `chart.example.com`.
- `Access-Control-Allow-Methods` lacks `PUT` (drawings update uses PUT), harmless same-origin but wrong for dev proxies.
- Fix: accept a list (`https://investysignals.store,https://www.investysignals.store`), add PUT, add a startup warning when CORS_ORIGIN still has the example domain, test it.

**F15. Sessions cannot be revoked. [Verified]**
- The owner token is `expiry.HMAC(expiry)` valid for 30 days; logout only clears the cookie; AUTH_SECRET defaults to a hash of the password. Fix: separate secret (see F3), shorter TTL (7 days) with a server-side session id or a token version stored in SQLite so "logout everywhere" works. Needed before any multi-user public release.

### P3: code quality and maintainability

**F16. Oversized files and functions. [Verified]**
- `AnalysisPanel.tsx` about 3,600 lines, `ChartCanvas.tsx` about 3,100, `useChartStore.ts` about 1,760, `ScannerView.tsx` about 1,470, `ReplayView.tsx` about 1,540, `BacktestView.tsx` about 1,420, `apps/server/src/index.ts` about 1,750 lines (all routes in one function), `tradeSetup.ts` has one function of about 1,100 lines (`detectTradeSetupsWithDiagnostics`).
- This is the main reason fixes will keep causing regressions. Fix (no behaviour change, tests green at every step): split server routes into `routes/*.ts`; split tradeSetup into pipeline stages (pois, triggers, filters, targets, scoring, lifecycle); split the panel and canvas by layer.

**F17. Tests and CI gaps. [Verified]**
- No `.github/workflows`; no E2E (Playwright) and no component tests; only one 1,000-candle BTC 15m fixture for golden tests; tests for the scanner use mocks only.
- Fix: GitHub Actions running `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`; add fixtures for ETH/SOL on 1h/4h and a bear-market and a range period; one Playwright smoke test (chart loads, layers toggle, scanner renders).

**F18. Repo hygiene. [Verified]**
- Empty `mynewweb/` folder; spec file name has an em dash and spaces (`Trading App — Build Spec.md`; shows as `#U2014` in zips); no root `README.md`; `docs/differences.md` states claims about LuxAlgo that were never verified; no `PROJECT_STATE.md` in the repo; the spec copy in `docs/` stops at section 10 (sections 11-12, the later phase rules, are missing).
- Fix: delete `mynewweb/`, rename docs to ASCII (`docs/build-spec.md`), add README (setup, scripts, env), add `docs/PROJECT_STATE.md`, mark `differences.md` claims "unverified".

### SMC/ICT correctness audit (detectors read against the standard definitions)

Overall: the detectors follow the standard definitions closely, with a few simplifications and the defects below. "Exactly correct" cannot be certified yet: all tests were written by the same coding agent and nothing has been compared against an independent reference (see F23 and FINAL_CHECKLIST_AND_TEST_PLAN.md).

Matches the standard / the owner's rules [Verified]: fractal swings confirmed N bars later (formedAt = confirm candle); HH/HL/LH/LL labelling with consecutive same-type pivots collapsed; BOS and CHoCH by body close; CHoCH only against the protected low/high of the latest BOS or CHoCH (no BOS means no CHoCH); FVG is the 3-candle gap with a minimum size of 0.1 ATR, shrinks on partial fill, filled by a body close beyond the far edge, never expires by default; OB = last opposing candle of the leg that produced the break, valid only with a same-direction FVG in the leg; premium/discount with OTE 62-79% on the right side of the leg; EQH/EQL tolerance 0.1 ATR; PDH/PDL/PWH/PWL on UTC day/Monday-week boundaries; displacement = body >= 1.5 ATR and >= 70% of range (with FVG); London kill zone 02:00-05:00 New York time.

**F19. Liquidity sweeps are re-emitted on every candle. [Verified: liquidity.ts, step 2 of the candle loop]**
- A level that was swept stays in `activeLevels` with status "swept" until a body close beyond it. Every later candle whose wick goes beyond the level (without closing beyond) pushes another `LiquidityLevelSweep`. Trade setups use each sweep record as a trigger (`pushTrigger`), so while price hovers beyond the level the "trigger window" is refreshed again and again. A sweep is therefore not "fresh", and `hasSweep` (score +20) can be true long after the real sweep.
- Fix: emit one sweep record per level (the first wick through), or one per candle only when the previous candle did not already sweep it; test that a level swept 5 candles in a row yields one record. Re-run the backtest afterwards (results will change).

**F20. OB invalidation edge differs from the spec. [Verified: ob.ts + defaults]**
- Default `obInvalidateMode: "wick"` with `obUseWick: false`: the zone drawn and traded is the candle BODY, but the OB is only invalidated by a close beyond the candle's WICK extreme. Spec section 6.3 says a body close beyond the zone's far edge. Result: OBs stay "alive" after price closed through the zone body.
- Fix: decide (recommended: invalidate when a candle body closes beyond the far edge of the zone that is drawn/traded), change default, update spec and tests, and mention it in the backtest report since it changes results.

**F21. FVG used as a POI with its original range after partial mitigation. [Verified: tradeSetup.ts uses `initialLow/initialHigh`]**
- A bullish FVG that price already filled 80% from above is still traded as the full original gap, entry at the midpoint of the original gap (which may already be traded through).
- Fix: use the remaining (unfilled) range, or skip FVGs that are more than a configured share mitigated; test both.

**F22. Documented simplifications (not bugs, but must be written down and decided). [Verified]**
- BOS breaks the latest raw confirmed swing high/low, even when it is lower than the previous high (so some "BOS" events are minor).
- Within a trend, wick sweeps are only recorded for the protected level and the latest opposing swing; sweeps of other recent swing points are not recorded by the structure module (EQH/EQL and period levels come from liquidity.ts).
- Breaker: any invalidated OB flips; "confirmed" = a same-scope break in the new direction between OB formation and invalidation (the usual ICT requirement of a preceding liquidity sweep is not required).
- Inducement: the first internal swing of the opposite side after a major break; taken by a wick.
- OB "displacement" in ob.ts is only "first close beyond the previous candle's high/low" (different from `displacement.ts`, which uses 1.5 ATR). Same word, two meanings: rename in code and docs.
- Fix: write each of these in `docs/definitions.md` as the official rule; keep or change them deliberately.

**F23. Correctness is only checked by self-written tests. [Verified]**
- One 1,000-candle BTC 15m fixture; expected values were produced by the same agent that wrote the code. No hand-labelled reference charts and no comparison with an independent implementation.
- Fix: hand-label a reference set (procedure in FINAL_CHECKLIST_AND_TEST_PLAN.md section 1), turn it into golden tests, and visually compare against TradingView's built-in tools (not by copying LuxAlgo's results).

## 2. Things that look good (keep)
- Causal design: `formedAt` everywhere, closed candles only, a large `no-lookahead.test.ts` (prefix test) plus HTF/boundary tests.
- Strict-mode logic: rejection candle, next-open fill, gap check, minimum/maximum risk filters, stop-first on the fill candle, risk and RR re-validated at fill.
- Backtest includes fees and slippage and a train/test split; sweep and matrix exist.
- Server basics: helmet, compression, JSON body limit, global and login rate limits, prepared SQL statements (no string-built SQL found), timing-safe comparisons, key hashing for bot keys, webhook HMAC signature, HttpOnly + SameSite=Lax + Secure cookie.
- Scanner is sequential with staggering and caching, sized for a small VPS.

## 3. Fix order for Gemini (one item per commit, tests green each time)

1. F5 (runtime/engines), F3 (fail-closed auth), F14 (CORS list), F2 (protect and isolate heavy endpoints), F4 (real IP). Add tests.
2. F12/F13 (deploy script, backup, nginx example).
3. F10 + F9 + F1 (single config source, one HTF path, named profiles, backtest script and report). Do not change any strategy parameter in this step.
4. F6 + F7 + F8 (honest evaluation: bigger walk-forward, realistic fills, new statistics). Produce the first real report on BTC/ETH/SOL/BNB, 15m/1h/4h.
   Before the report: fix F19, F20, F21 (they change results), then regenerate the baseline report.
5. Decide from the report: keep, change, or drop the strategy. Only then touch entry logic (F11) and the UI. Test these entry/SL/TP ideas as hypotheses, one at a time, on a walk-forward split with a baseline in the same table (accept only if the out-of-sample net expectancy improves across symbols, not just on one):
   - H1 stronger rejection: close above the zone midpoint (longs) / below it (shorts), or an engulfing/strong-body candle, or a lower-timeframe CHoCH after the touch.
   - H2 FVG POI age limit (for example 200 candles) and a minimum size of 0.3 ATR for POI use.
   - H3 trigger only from major/external liquidity (PDH/PDL/PWH/PWL, EQH/EQL, major swings) instead of internal swings and session sweeps.
   - H4 SL buffer 0.1 vs 0.25 vs 0.4 ATR.
   - H5 TP candidates without internal swings (major swings, liquidity levels and HTF zones only); TP1 partial plus runner (`partialBe`) vs single TP.
   - H6 minimum risk 0.4% vs 0.6% vs 1% (fees are about 0.25R at 0.4%).
   - H7 HTF required vs score-only.
   - H8 two-zone split on/off.
   Record every hypothesis and result in `docs/reports/` even when it fails (this is the guard against overfitting).
6. F16/F17/F18 (refactor, CI, hygiene) in small steps, in parallel with step 5 only if tests are green.

## 4. Master prompt to paste into Gemini (together with this file and PROJECT_STATE.md)

```
You are the lead engineer for "Trading App" (pnpm monorepo: packages/engine, apps/server, apps/web). Read REVIEW_AND_FIX_PLAN.md and PROJECT_STATE.md first.

Rules:
- Work through section 3 in order, one finding per commit, small diffs.
- For every finding: write or update tests first, make them pass, run `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, and show me the command output summary.
- Do NOT change strategy parameters or trading logic (entry, SL, TP, scoring) unless the finding says so. Never tune parameters to make results look better.
- Keep every detector causal (closed candles only, formedAt, no look-ahead). The prefix tests must keep passing.
- If you need a file I did not attach, ask for it by exact path. Do not guess file contents.
- Never ask for or print secrets (.env values, passwords, tokens). Use placeholders.
- After each finding give me: what changed (files), how to verify, and what I must do on the VPS (exact commands) if anything.
- Stop after each numbered step in section 3 and wait for my confirmation.

Start with step 1 (F5, F3, F14, F2, F4). Before editing, list the files you will touch.
```
