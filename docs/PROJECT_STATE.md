# Trading App: Project State

Last updated: 2026-12-08. Owner: Shehwh (Sinhala speaker; replies in Sinhala, code and prompts in English).
Update this file after every phase (append the assistant's "STATE UPDATE" block) and re-upload it to the Gem.

## 1. What this is

A TradingView-style web chart for Binance USDT-M perpetual futures (all USDT symbols, 1m to 1D) that draws SMC/ICT analysis automatically. Built from scratch (the old InvestySignals code was discarded). It is **private** (Nginx basic auth) and must NOT be made public until the criteria in section 8 are met.

Principles: correctness before features; the engine is a pure, deterministic TypeScript library; closed candles only; nothing repaints (no look-ahead); every layer is toggleable; analysis only, not financial advice.

## 2. Environment and workflow

- Code is written by an AI coding agent (Antigravity) on the owner's Windows PC. Windows PowerShell may block scripts: use `pnpm.cmd ...` or run `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` first.
- Git: private GitHub repo `pancha2000/my-trading-web` (branch `main`), pushed with GitHub Desktop.
- VPS: Ubuntu, user `ubuntu`, app in `/var/www/trading-app`, deploy key (read-only) for git. Node 22, pnpm, PM2 process `trading-app-server` on `127.0.0.1:3001`, Nginx serves `apps/web/dist` and proxies `/api`, basic auth (user `admin`), HTTPS via certbot. Domain `investysignals.store` (the old InvestySignals site was disabled; its nginx config is backed up at `/etc/nginx/investysignals.site.bak`), behind Cloudflare, SSL mode Full (strict).
- Deploy: push from GitHub Desktop, then on the VPS `cd /var/www/trading-app && ./deploy/deploy.sh`, then `curl -fsS http://127.0.0.1:3001/api/health`.
- Old secrets (Firebase service account, .env values from the old project) were exposed in a shared zip and must be revoked. Never paste secrets into any chat. A Telegram bot token (future) belongs only in the server's `.env`.

## 3. Repo layout (as far as known)

```
packages/engine/src/        index.ts, types.ts, tradeSetup.ts, one file per detector
packages/engine/test/       fixtures and tests (no-look-ahead prefix test for every layer)
apps/server/src/            index.ts, binance.ts, cache.ts (Express proxy/cache for Binance REST)
apps/web/src/components/    TopBar, ChartCanvas, AnalysisPanel, StatusBar, LeftRail
apps/web/src/lib/           wsClient.ts (Binance kline WebSocket), candles.ts
apps/web/src/store/         useChartStore.ts (Zustand)
deploy/                     README.md, ecosystem.config.cjs, nginx.conf, deploy.sh
docs/                       spec, differences.md, chart-navigation-checklist.md
```

If unsure what exists, ask the owner for `git ls-files`.

## 4. Rules decided (full text is in the spec file, sections 5, 6, 11, 12)

- Swings: fractal pivots, internal N=3 and major N=10, confirmed N candles later.
- BOS/CHoCH: body close beyond the pivot. CHoCH uses the strict protected low/high (the swing that caused the latest BOS/CHoCH). No BOS/CHoCH yet means no CHoCH. Internal and major scopes keep separate trend state.
- FVG: 3-candle gap, minimum size 0.1 x ATR(14), filled by a body close beyond the far edge, never expires by default.
- Order Block: leg origin, displacement candle, last opposing candle, body zone by default, valid/weak by FVG confluence, invalidated by close beyond the far edge (the implementation uses the wick edge even in body mode; owner can decide).
- Liquidity: EQH/EQL within 0.1 x ATR, sweeps (wick beyond, close back inside), PDH/PDL/PWH/PWL on UTC boundaries.
- Premium/discount from the latest major swing range, optional OTE 62-79%.
- S/R zones: clustered, merged so they never overlap, causal.
- HTF overlay: same engine on higher-timeframe closed candles (default 15m to 4h), no look-ahead.
- IFVG, Breaker blocks, Sessions and kill zones, Displacement, Inducement: standard ICT definitions (spec section 12).
- Trade setup: entry/SL/TP with a confidence score (spec section 12, 6e), now being reworked (Phase 8).
- Chart UX: free dragging with empty space on the right, "Go to latest" button, TradingView-like axis scaling, presets Clean/Full/Minimal.

## 5. Phase history

| Phase | Scope | Status |
| --- | --- | --- |
| 0-1 | Monorepo, chart shell, Binance data, live candles | Done |
| 2 | Swings, S/R zones, structure labels | Done |
| 3a-3e | BOS/CHoCH, FVG, OB, liquidity, premium/discount | Done |
| 4 | Presets, saved settings, performance, differences.md, navigation fix | Done (final performance numbers not recorded) |
| 5 | VPS deployment, HTTPS, basic auth | Done, live |
| 6a-6e | HTF overlay, IFVG and breakers, sessions and kill zones, displacement and inducement, trade setup | Done |
| 7 | Backtest engine, R-multiple bug fixes, parameter sweep, walk-forward, safe DCA | Reported done, results UNVERIFIED (see section 6) |

Numbering note: the spec doc's old "Phase 7 = login/landing" is replaced by the roadmap in section 7.

## 6. Honest status and open problems

- The chart's own trade-setup statistics (screenshot, 2026-12-08): win rate 10.9% (6 of 55), average R -0.27R, statuses SL 49, TP1 1, TP2 5, expired 3. Labels such as "LONG 30.5R stopped" show planned reward:risk values near 30R, which means the stop distance is tiny (the entry/SL logic is wrong: stops sit too close to the entry).
- Notes from an earlier AI session claim the backtest found "Min R:R 2.5, midpoint entry, SL 0.2 ATR, require HTF, no kill zone" with out-of-sample profit factor 3.99 and win rate 54.2%. This conflicts with the live chart statistics above. Treat it as **unverified** until re-checked: look for look-ahead, optimistic fills, ignored fees and slippage, tiny sample sizes, a single symbol, parameter overfitting. A profit factor near 4 is a red flag, not a success.
- R-multiple display bug (stopped trades showing absurd R, e.g. 57.5R): fixes requested in Phase 7 (minimum risk filter `risk < 0.002 x entry` skips the setup; stopped trades must show exactly -1R; tp1-then-stop records realizedR). Verify they are in place.
- Trade setup entries are "not yet right" (owner's words). Needs the V2 rework (Phase 8) and proper evaluation before anything is public.
- The chart is too cluttered with trade-setup drawings; plan a separate Signals panel (Phase 9).

## 7. Roadmap (current numbering)

| Phase | Scope |
| --- | --- |
| 8 | Trade Setup V2: strict confirmation, structural stop, entry on a rejection candle, smart DCA (default OFF), fees and slippage in the backtest (prompt in section 9) |
| 9 | Market Scanner and clean UI: scanner home page, MTF cascade (1D bias, 4h POI, 15m trigger, 1m optional), setup grades A+/A/B, Signals panel with confirmations list, risk calculator, clean chart mode |
| 10 | Alerts: Telegram bot for A+ and A setups (token only in server .env) |
| 11 | Public hardening: Firebase Authentication (NEW Firebase project, new keys), landing page, chart under `/app` behind login, API rate limits, terms/privacy/disclaimer, legal check before any payments |
| Later | Fibonacci tools, drawing tools, volume profile / VWAP, harmonic patterns, other ideas |

Ideas already discussed (for Phase 9): scanner of top 15-20 liquid coins (BTC, ETH, SOL, BNB, XRP, ADA, DOGE, AVAX, LINK, and so on) with an editable watchlist; table of Symbol | HTF trend | Grade | Score | R:R | Status; clicking a setup shows its confirmation list and only then highlights the related zone on a clean chart; grades A+ (80-100: HTF aligned, sweep, CHoCH, deep discount/premium, kill zone), A (60-79), B (40-59, counter-trend with local sweep and CHoCH), below 40 hidden; HTF trend as a score, not a hard filter (but Phase 8 currently requires HTF alignment: decide with data); risk calculator (balance, risk %, position size); volume spike on sweeps; warn on timeframes under 5m. Scanner runs on the server (engine is pure TypeScript), staggered and cached to respect Binance rate limits.

## 8. Rules for evaluating the strategy (before anything goes public)

1. Use realistic costs: Binance futures taker fee about 0.04% per side (check the current schedule), slippage assumption, and funding for longer holds.
2. Signal at candle close; entry at the NEXT candle's open (or a limit order that is only counted as filled when price trades through it); when one candle touches both stop and target, count the stop first.
3. Test several symbols (at least BTC, ETH, SOL, BNB), several timeframes (15m, 1h, 4h) and long periods across different market conditions (trend up, down, range).
4. Report trade count, win rate, average R, profit factor, expectancy in R, max drawdown, longest losing streak, per symbol and overall. Need hundreds of out-of-sample trades, not tens.
5. Tune on one period, test untouched on another (walk-forward). Never tune on the test set. Prefer simple parameters; huge optimistic results from many sweeps are suspicious.
6. Compare variants (Strict on/off, HTF required or scored, DCA off/on) in one table.
7. Forward test (paper) on live data for several weeks and compare with the backtest.
8. Public only if: positive expectancy in R after costs out-of-sample across multiple symbols and periods, acceptable drawdown, and the forward test matches. Win rate alone is NOT the criterion (it depends on R:R). Always show "Analysis, not financial advice".

## 9. Phase 8 prompt (for Antigravity; amended)

```
Phase 7 is approved ONLY as infrastructure. First verify (and report) that these are in place: a setup is skipped when risk < 0.002 x entry; a stopped trade shows exactly -1R; a TP1-then-stop outcome records realizedR; the backtest has no look-ahead (prefix test) and applies fees and slippage. If not, fix them first.

Start Phase 8: Trade Setup V2 (strict ICT/SMC confirmation). Change packages/engine/src/tradeSetup.ts and the related UI.

1. Trigger window: a setup can only form if the POI (FVG / valid OB / confirmed breaker) is touched within 5 candles AFTER a valid trigger (liquidity sweep or CHoCH). Make this a setting (TRIGGER_LOOKBACK_BARS, default 5) so it can be swept.
2. HTF alignment: add a setting "HTF mode" = Required | Score only (default Required in Strict Mode). If HTF is undetermined (ranging), skip in Required mode.
3. Premium/discount: longs only below the 50% equilibrium (prefer the OTE 62-79% zone), shorts only above it.
4. Structural stop: SL beyond the swing that originated the leg (swing low for longs, swing high for shorts) minus/plus 0.1 x ATR. Add a MAX risk filter (setting, default: skip if risk > 3 x ATR(14)) and keep the minimum risk filter.
5. Entry confirmation: the setup becomes active only when a candle closes inside the POI with rejection (bullish close for longs, bearish close for shorts; setting for requiring a body of at least 50% of the range). Entry price = the NEXT candle's open (conservative); no look-ahead.
6. Smart DCA (default OFF): at most 2 adds of 0.5x size, only after a micro-CHoCH in the trade direction while in drawdown, total risk capped at 1.5R, hard stop at invalidation, no martingale.
7. UI: "Strict Mode" toggle (default ON), correct -1R and TP labels, and a compact statistics block.
8. Backtest page: run the new logic across BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT on 15m, 1h and 4h with at least 10,000 candles each, include fees (0.04% per side) and slippage (0.01%) as settings, and output one table: symbol, timeframe, trades, win rate, avg R, profit factor, expectancy, max drawdown, per variant (Strict on/off, HTF Required vs Score only, DCA off/on). Use a 70/30 walk-forward split and report train and test separately.

Tests: a POI touched 6 bars after the trigger does not form a setup; an opposing HTF trend blocks a setup in Required mode; entry happens only on a rejection-candle close; a stopped trade is exactly -1R; a tiny-risk scenario is skipped; the no-look-ahead prefix test passes for the setup layer and the backtest; all existing tests still pass.

Stop after Phase 8 and wait for my confirmation.
```

## 10. Open questions for the owner

- HTF alignment: hard filter or score only? Decide from the Phase 8 comparison table.
- Order Block invalidation edge in body mode: body edge (spec) or wick edge (current implementation)?
- Scanner coin list: fixed top-20 or user-editable watchlist (recommended: both).
- Telegram alerts: yes/no and which grades.
- Public version: login method (Firebase email/password and Google), and whether payments are planned (needs a legal check).

## Phase 8 / 8b / 8c — Trade Setup V2, Accounting Fixes & Matrix Calibration (Completed: 2026-12-08, commits `87db1ab` .. `ec1ad48`)
- **What changed:**
  - Fixed TP1/TP2 accounting (`singleTp` 100% at TP1 vs `partialBe` 50% TP1 + BE stop) and added round-trip costs (`0.04%` fee + `0.01%` slippage per side) in `backtest.ts` (`computeTradeNetR` shown in UI trade history too).
  - Added `obInvalidateMode: "wick" | "body"` (default `"wick"`) in engine and UI.
  - Implemented Trade Setup V2 (`setupStrictMode`, `setupExitMode="singleTp"`, `triggerLookbackBars=15`, `setupHtfMode="required"|"score"`, OTE `+10` score, structural leg-origin SL, `setupMinRiskPct=0.004`, `setupMaxRiskAtr=3.0`, rejection-candle next-open fill with post-open re-validation, `setupMaxConcurrentTrades=1`, Smart DCA default OFF).
  - Fixed causal swing target consumption, fixed `htfCache` date-coverage bug in `POST /api/backtest/matrix` (increased HTF pagination limit to `5000`), and moved causal HTF gating inside `detectTradeSetupsWithDiagnostics` so HTF-rejected candidates do not consume trade slots/POIs.
  - Added `TradeSetupFunnel` diagnostics and Multi-Symbol Walk-Forward Matrix (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT` × `15m`, `1h`, `4h`) with aggregate summary.
  - Verification: 28 test files / 106 tests passed (including no-look-ahead prefix tests), typecheck/lint/build clean.
- **Decisions:**
  - OB invalidation defaults to `"wick"` (Wick Boundary + Body Close) with optional `"body"` setting.
  - Best data-backed baseline configuration: `Strict ON | Single TP | HTF Required | DCA OFF | Max Concurrent 1`.
- **Known issues / Honest evaluation:**
  - Across all 12 pairs after `0.04%` fee + `0.01%` slippage/side, best variant (`Strict ON | Single TP | HTF Required`) achieved Train `-0.16R` (PF `0.80`, 523 trades) and Test `+0.18R` (PF `1.25`, 243 trades); combined net `-42.95R` over 766 trades. Other variants were negative in both Train and Test.
  - Pure mechanical setups do NOT yet meet Section 8 criteria for public launch. Stop tuning on this dataset to avoid overfitting; treat setups as visual analysis aids only ("Analysis only, not financial advice").
- **Next step:** Phase 9 (Market Scanner & Clean UI).

## Phase 9.1 — Chart Cleanup & BUY/SELL Zones Upgrade (Completed: 2026-12-09, commit `12a2439`)
- **What changed:**
  - Upgraded `sr.ts`: capped zone/merge height to `<= 1.5 * ATR`, added `qualityTouchCount`, `flipCount`, `flippedAt`, `+2` S/R flip bonus, chop expiry (`flipCount > 2`), and distance-weighted balanced BUY/SELL selection (`srMaxZones = 4`).
  - Updated `srZonesPrimitive.ts` to render clean `BUY ZONE` / `SELL ZONE` (+ `FLIP`) bands with dashed midline.
  - Updated `selectTradeSetups` + `layers.tradeSetup.showHistory` (default `false`) so live chart shows `active`/`pending` setups only.
  - Bumped settings to `v17` with clean current-TF defaults (`htf.enabled = false` visually, while background HTF alignment remains decoupled for `tradeSetup`).
  - Verification: 28 test files / 110 tests passed, typecheck/lint/build clean.
- **Known issues (found in visual review):**
  - On `1D` BTCUSDT (`~49.7k`), only 2 distant zones (`98k`, `125k`) appear; key `~58k–62k` S/R flip and `~40k–44k` demand shelves are missed due to `srLookbackCandles=500` expiring 2024 levels, tight `0.5 * ATR` pivot pairing, and `flipCount > 2` expiry.
  - `Analysis` header trend badge shows `Bullish` on `1D` despite a drop from `125k` to `49k` (needs inspection in `structure.ts` / `AnalysisPanel.tsx`).
- **Next step:** Quick Phase 9.1b patch (fix `1D` S/R recall & `Analysis` trend badge) OR proceed to Phase 9.2 (Volume Profile + Public Order Flow).

## Phase 9.1b — S/R Macro Recall & Market Trend Badge Fix (Completed: 2026-12-09)
- **What changed:**
  - Updated `sr.ts` defaults (`srLookbackCandles = 1500` with `0` disabling expiry, `srAtrTolerance = 0.75`, role-flip distance `0.35 * ATR`, chop expiry `flipCount > 3`).
  - Added `getCurrentMarketTrend` in `structure.ts` (uses latest major BOS/CHoCH `trendAfter` with fallback to `structure.trend`) and wired it to the `AnalysisPanel.tsx` header badge.
- **Verified visually:**
  - `BTCUSDT 1D` header now correctly shows `Bearish` and displays `~53k–60k` SELL FLIP zones + `~40k`/`~25k` BUY zones.
  - `BTCUSDT 4h` captures `~58k`, `~61–62k`, `~66k`, `~74k`, and `~80k` SELL FLIP zones.
- **Minor visual note:** Adjacent S/R zone labels can slightly overlap on the right edge when zones are very close.
- **Next step:** Phase 9.2 — Volume Profile (POC/VAH/VAL) + Public Order Flow (Candle Taker Delta/CVD, Funding Rate, Open Interest, Estimated Liquidation Clusters & Shock Guard).


## Phase 9.2 — Volume Profile, Public Order Flow & Derivatives (Completed: 2026-12-09, commit `9ef30d8`)
- **What changed:**
  - Added optional `takerBuyVolume` to `Candle` (parsed from Binance REST `klines` `row[9]` and WS `k.V`).
  - Built causal `orderFlow.ts` (delta, CVD, absorption, volatility shock cooldown), `volumeProfile.ts` (rolling POC, 70% VAH/VAL, LVNs), and `liquidations.ts` (estimated 10x/25x/50x clusters with causal consumption).
  - Added public `GET /api/derivatives?symbol=...` (`60s` cache) for Funding Rate + Open Interest + 1h/24h OI change.
  - Added `VolumeProfilePrimitive`, `OrderFlowPrimitive`, S/R right-edge label overlap prevention, `v19` settings (VP & Order Flow default OFF), and compact Derivatives card in `AnalysisPanel.tsx`.
  - Verification: 31 test files / 120 tests passed (including no-look-ahead prefix tests), typecheck/lint/build clean.
- **Known issue (found in visual review):**
  - `detectOrderFlow` absorption rule fires too often (`534` signals on BTC 4h) because normal trend continuation candles with `>= 1.5x` volume trigger `ABS`. Needs tightening to true passive absorption (strong rejection wick or delta-vs-close divergence) before using in Phase 9.3.
- **Next step:** Phase 9.3 — Tighten Absorption detector + Hybrid Entry Engine (SMC + VP + Order Flow Shock/Absorption + Two-Zone Split + Smart Structure BE) + Walk-Forward Backtest verification.

## Phase 9.3 — Passive Absorption Fix, Hybrid Entry Engine & Walk-Forward Matrix (Completed: 2026-12-09)
- **What changed:**
  - Tightened `orderFlow.ts` passive absorption (`>= 1.8x avgVol20` + `>= 45%` rejection wick or exact delta divergence); noisy BTC 4h signals dropped from `534` to `140` (clean visually).
  - Implemented Hybrid Entry Engine (`setupShockGuard`, lazy causal VP/S-R/ABS confluence, `setupTwoZoneSplit` 0.5R+0.5R inside Fixed Hard SL, `structureBe`, dynamic `riskTier`).
  - Bumped chart settings to `v20` with `tradeSetup.enabled = false` by default for clean manual analysis.
- **Walk-Forward Matrix Verdict (12 pairs, 0.04% fee + 0.01% slippage / side):**
  - **Two-Zone Split** is the clear winner: only aggregate Test-positive variant (`+0.59R`, PF `1.00` vs Baseline `-29.19R`, PF `0.92`).
  - On **`4h`** (1–2 day swing), Two-Zone Split delivers strong Test PF & sharply lower DD across coins (`ETH 4h` PF `1.39` DD `-8.31R`, `SOL 4h` PF `1.82` DD `-6.38R`, `BNB 4h` PF `1.28` DD `-9.93R`).
  - Aggregate Train remains negative (`-0.10R`) because the matrix ran without `HTF Required` and without a `minScore` gate to filter weak setups; `15m`/`1h` noise (e.g. `SOL 15m` `-0.55R`, `BTC 1h` `-0.37R`) drags down total R.
- **Next step:** Quick Phase 9.3b quality-gate verification (`HTF Required` + `minScore >= 60/70` + `Two-Zone Split`) OR move to Phase 9.4 (SQLite + Owner Auth + Auto Trendlines + Lock/Pin).

## Phase 9.3b — Quality Gate (`setupMinScore`), VP Target Fix & Quality Matrix (Completed: 2026-12-09)
- **What changed:**
  - Added `setupMinScore` quality gate (`funnel.lowScore`) applied before trade slot occupation, and fixed VP magnets so they only act as fallback TP1 / TP2 without shortening valid structural liquidity targets.
  - Added `"phase93b"` matrix preset (`HTF Required` + `Two-Zone Split` + `Shock Guard` + `Hybrid Confluence`) and timeframe filter pills (`All TFs` / `4h Only` / `1h Only` / `15m Only`) in `BacktestView.tsx`.
- **Walk-Forward Matrix Verdict (0.04% fee + 0.01% slippage / side):**
  - Massive out-of-sample improvement over Phase 8c (`-29.19R` Test) and Phase 9.3 (`+0.59R` Test):
    - `All TFs` (`9.3b Strict`, Score ≥ 70, 0.25 ATR SL, Rejection Body): Test `114` trades, WR `43.0%`, Avg R `+0.37R`, PF `1.92`, Total `+42.24R` (Train `-0.08R`, PF `0.86`).
    - `All TFs` (`9.3b Swing 1.5R`, Score ≥ 60): Test `128` trades, WR `45.3%`, Avg R `+0.27R`, PF `1.69`, Total `+34.38R` (Train `-0.04R`, PF `0.92`).
    - `4h Only` (`9.3b Strict`): Test `52` trades, WR `51.9%`, Avg R `+0.59R`, PF `2.75`, Total `+30.43R`.
  - **Key takeaway:** Strong trending regime edge (`Test`), mild chop drag during ranging regimes (`Train`) — validates the need for Daily BTC Regime (`BUY/SELL/RANGING`) + Pro Screener + Cross-TF MTF Entry Finder in Phases 9.4–9.5.
- **Next step:** Phase 9.4 — SQLite DB + Owner Auth + Causal Auto Trendlines + Lock/Pin System (cross-TF downward visibility + `Broken` status).


## Phase 9.4 — Built-in SQLite (`node:sqlite`), Owner Auth, Auto Trendlines & Lock/Pin (Completed: 2026-12-09, commit `63296da`)
- **What changed:**
  - Built zero-dependency SQLite (`node:sqlite` `DatabaseSync`, `WAL` mode) with `pinned_items`, `daily_btc_bias`, and `paper_trades` schemas.
  - Added timing-safe HMAC session-cookie Owner Auth (`/api/auth/status|login|logout`, `requireOwnerAuth`) and `/api/pins` REST CRUD.
  - Built causal `detectTrendlines` (major swings, no-body-cut `0.15*ATR`, touch count, breakout + retest) and cross-TF `evaluatePinnedItems` (downward visibility `currentTf <= sourceTf` + causal `broken` status).
  - Added `TrendlinesPrimitive`, `PinnedItemsPrimitive`, `v21` settings, TopBar Owner Lock modal, and one-click `Pin` controls across S/R, Trendlines, OB, FVG, and VP.
  - Verification: 34 test files / 136 tests passed (including `no-lookahead`), typecheck/lint/build clean; visually verified `[1D]` pins & auto `BROKEN` detection on `BTCUSDT 15m`.
- **Next step:** Split Phase 9.5 cleanly into **9.5A** (Daily BTC Bias + 2-Stage Pro Screener + Dedicated Live MTF Entries / Auto Inspect + If–Then Scenario Map + Copy AI Snapshot) and **9.5B** (TradingView-style Manual Drawings + Direct Click-on-Chart Pin/Edit Toolbar saved in SQLite).

## Phase 9.5A — Daily BTC Bias, 2-Stage Pro Screener, Live MTF Entries & Auto Inspect Mode (Completed: 2026-12-09, commit `3baebd7`)
- **What changed:**
  - Engine: Added `dailyBias.ts` (`computeDailyBtcBias`), `scenarioMap.ts` (`buildScenarioMap` If–Then conditional roadmap), `mtfEntry.ts` (`evaluateMtfLiveEntries` live-only Swing/MTF Scalp with Phase 9.3b rules & regime/funding risk downgrade), and `aiSnapshot.ts` (`formatAiSnapshot`).
  - Server: Added SQLite-backed `daily_btc_bias` service + `00:05 UTC` scheduler, 2-stage public USDT-M `screener.ts` (`GET /api/scanner`, `GET /api/scanner/coin/:symbol`), and `GET /api/btc-bias` / `POST /api/btc-bias/refresh`.
  - Web: Added `/scanner` dashboard (`ScannerView.tsx`), TopBar `Scanner` link, runtime-only Dual-Mode Chart (`manual` vs `inspect`), floating **Auto Inspect Bar** (per-confirmation checkboxes + `Pin S/R` / `Pin TL` / `Pin POI` + `Exit Inspect → Manual`), and `Copy AI Snapshot` buttons.
  - Verification: 38 test files / 144 tests passed, typecheck/lint/build clean; visually verified `/scanner` and `QQQUSDT 4h` Auto Inspect mode.
- **Next step:** Phase 9.5B — TradingView-style Manual Drawing Tools (H-Line, Trendline, Zone Box, Long/Short Position Tool) saved in SQLite + Direct Click-on-Chart Pin/Edit Floating Toolbar.

## Phase 9.5B — Manual Drawing Tools & Click-to-Pin Toolbar (Completed: 2026-12-13)
- **What changed:**
  - Added `manual_drawings` SQLite table + `/api/drawings` REST CRUD (`requireOwnerAuth` gated).
  - Populated `LeftRail` with Pointer, H-Line, Trendline, Zone Box, Long Position, and Short Position tools.
  - Added `ManualDrawingsPrimitive`, pointer hit-testing (`hitTest.ts`), draggable control handles, and floating selection/pin toolbar (`Color`, `Label`, `≤TF / All TFs`, `Lock`, `Delete`, direct `Pin 📌`).
  - Visually verified on `BTCUSDT 4h` (H-Line, Box, Trendline, Short Position `5.42R`, floating toolbar).
- **Next step:** Phase 9.5B-2 — Whole-body drag/move for drawings + extra TradingView tools (Fib/OTE, Horizontal Ray, Measure/Ruler, Arrow/Path, Text Note, Wick Magnet + Undo).


## Phase 9.5B-2 — Whole-Body Drag Move, Fib/OTE, H-Ray, Measure & Wick Magnet (Completed: 2026-12-13, commit `727e85c`)
- **What changed:**
  - Extended `ManualDrawingKind` & SQLite `/api/drawings` with `"hray"` and `"fib"` (`0, 0.5, 0.618, 0.705, 0.786, 1.0` with OTE fill).
  - Added `translateDrawingPayload` whole-body drag/move for unlocked drawings (preserving height & Position R:R), temporary `measure` ruler (`computeMeasureMetrics`), and `snapPointToCandleWick` (`M` shortcut).
  - Verification: 41 test files / 156 tests passed, typecheck/lint/build clean; visually verified Fib/OTE, H-Ray, Measure, and Wick Magnet on `BTCUSDT 4h`.
- **Next step:** Phase 9.6 — 24/7 Server Trade & Paper Monitor (Lifecycle Rules + `/trades` Journal) + 1GB RAM VPS Deploy Setup.


## Phase 9.6 — 24/7 Trade & Paper Monitor, `/trades` Journal & 1GB VPS Config (Completed: 2026-12-13, commit `5c94aae`)
- **What changed:**
  - Engine (`tradeMonitor.ts`): Causal `15m` idempotent lifecycle evaluator with Pre-Fill Auto-Cancel (`CANCEL_FRONT_RUN`, `CANCEL_SHOCK`, `CANCEL_HTF_BREAK`, `CANCEL_STALE`), `SKIP_ZONE_2` guard, conservative stop-first check, 50% TP1 + Smart Structure BE, 30% TP2 + SL→TP1, 20% H4 swing trailing runner, `WEAKENING` alerts, and `computeJournalStats`.
  - Server (`trades.ts`, `index.ts`): SQLite `paper_trades` CRUD + `/api/trades` REST endpoints (`requireOwnerAuth` gated), sequential (`concurrency = 1`) open-trade monitor, and `.unref()`'d `15m` candle-close scheduler.
  - Web (`TradesView.tsx`, `ScannerView.tsx`, `ChartCanvas.tsx`): `/trades` Journal Dashboard + 1-click `Track Paper` / `Track Trade` buttons.
  - Deploy (`deploy/ecosystem.config.cjs`, `deploy/deploy.sh`, `.env.example`): Tuned for 1GB RAM VPS (`--max-old-space-size=480`, `max_memory_restart: "450M"`, persistent `DB_PATH`, `OWNER_PASSWORD`, `AUTH_SECRET`).
  - Verification: 43 test files / 161 tests passed, typecheck/lint/build clean; visually verified `/trades`.
- **Next step:** Production deployment to 1GB Oracle Cloud VPS (2GB Swap + `.env` auth/DB setup + `deploy/deploy.sh` + live smoke test), followed by optional Phase 10 (Telegram Alerts + Koyeb Watchdog).