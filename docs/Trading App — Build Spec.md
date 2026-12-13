# Trading App — Build Spec

Nov 29, 2026 · @Shehwh

## 1. Goals and scope

v1 is a private, single-user, TradingView-style web chart for Binance USDT-M futures that draws SMC/ICT analysis automatically, built from scratch with no code reused from the old InvestySignals project.

**In scope (v1)**

- All Binance USDT-M perpetual symbols, timeframes 1m to 1D, live updating candles
- TradingView-like interface (dark theme, toolbar, symbol search, timeframe bar, layers panel)
- Auto analysis, each part as its own toggleable layer: swings, support/resistance, market structure, BOS, CHoCH, FVG, Order Blocks, liquidity, premium/discount
- Runs on the owner's own VPS

**Out of scope (v1, add later)**

- Manual drawing tools (trendline, fib, rectangle)
- Login/register, landing page, user accounts, database
- Trade signals, AI explanations, paper trading, backtesting, payments
- Non-crypto markets, other exchanges, mobile layout

**Principles**

- Correctness before features: every detector has tests and an exact written rule (section 6).
- The analysis engine is a pure TypeScript library with no network, DOM or framework code.
- Analysis uses closed candles only, never future data, so nothing repaints.
- Every layer is switchable on its own so each one can be checked on the chart.

## 2. Tech stack and repo structure

A pnpm monorepo with three packages: the engine (pure logic), the web app, and a thin server.

```
trading-app/
  packages/engine/   # pure TS, zero runtime deps, no DOM, no network
  apps/web/          # React + Vite + TypeScript (strict)
  apps/server/       # Node + Express + TypeScript, thin proxy/cache
  docs/              # spec, differences vs reference indicators
```

| Part | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript, `strict: true`, no `any` | Everywhere |
| Web | React 18 + Vite + Zustand | Zustand holds symbol, timeframe, layer settings |
| Chart | lightweight-charts (latest v5.x) | Zones and labels drawn with the Series Primitives API. Verify the API against the installed version's docs. |
| Engine runtime | Web Worker in the browser | Keeps the UI smooth when analysing thousands of candles |
| Server | Node 20+, Express, helmet, compression, express-rate-limit | REST proxy and cache for Binance klines and exchange info |
| Tests | Vitest | Engine has the most tests |
| Process manager | PM2 behind Nginx | Matches the owner's current VPS setup |

No database and no Firebase in v1. Layer settings are saved in the browser's localStorage.

## 3. Data layer

All data comes from Binance USDT-M Futures public endpoints; no API keys are needed or allowed in v1.

| Item | Rule |
| --- | --- |
| REST base | `https://fapi.binance.com` |
| WebSocket base | `wss://fstream.binance.com` |
| Symbol list | `GET /fapi/v1/exchangeInfo`, keep `contractType = PERPETUAL`, `quoteAsset = USDT`, `status = TRADING`. Refresh hourly. Use `tickSize` for price precision. |
| Timeframes | 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d |
| History | `GET /fapi/v1/klines`, up to 1500 candles per request. Load 1500 first, then page older candles with `endTime` when the user scrolls left. Cap memory at about 10,000 candles per chart. |
| Live updates | Browser opens ONE stream for the active symbol and timeframe: `<symbol>@kline_<interval>`. Close the old stream when the symbol or timeframe changes. |
| Caching | Server proxies REST and caches by symbol, interval and range. Short TTL for recent data, long TTL for old ranges. |

**Gotchas the agent must handle**

- Binance rate limit is weight-based per IP (kline weight grows with `limit`). Never fetch many symbols at once; use the server cache and check current limits in Binance docs.
- Binance blocks some countries. Test from the VPS first: `curl https://fapi.binance.com/fapi/v1/ping`.
- WebSocket connections are dropped about every 24 hours and can disconnect any time. Reconnect with backoff and, after reconnecting, refetch the latest candles to fill gaps.
- Draw the forming candle, but analyse only closed candles (`k.x === true`).
- Store times as UTC seconds. Candles are `{time, open, high, low, close, volume}`.

## 4. Chart UI

The interface copies TradingView's layout and feel, all in English.

- **Top bar:** symbol search (all USDT perpetuals, type-ahead), timeframe buttons (1m to 1D), log/auto scale toggle.
- **Left rail:** empty and reserved for drawing tools in a later version.
- **Centre:** candlestick chart with volume pane, crosshair with OHLC readout, scroll and zoom, last-price line.
- **Right panel "Analysis":** one row per layer with a checkbox, colour swatch and a settings expander (see section 6 for settings).
- **Bottom status:** connection state (live / reconnecting) and server time.
- **Theme:** dark, TradingView-like (background `#131722`, grid `#2a2e39`, up `#26a69a`, down `#ef5350`).

**Drawing rules for layers**

- Zones (FVG, OB, S/R, premium/discount) are rectangles that start at their formation candle and extend right until mitigated or expired.
- BOS and CHoCH are horizontal lines from the broken swing to the breaking candle, with a small label at the midpoint.
- Zone layers (FVG, OB, S/R) show at most K items (default 10, nearest to current price first). Structure lines (BOS, CHoCH) are time-based and show the last N events (default 50, 0 = all).
- Layer on/off state and settings are saved in localStorage and restored on reload.
- The engine runs in a Web Worker. A symbol or timeframe change does a full recompute; each new closed candle updates incrementally.

## 5. Engine foundations

Swings come first because support/resistance, structure, BOS, CHoCH, order blocks and liquidity are all built on them; a wrong swing makes every later layer wrong.

**Engine contract**

- `analyze(candles, config) -> AnalysisResult` is pure and deterministic. Input: closed candles only, oldest first.
- Every output item has a stable `id`, a `formedAt` time (the candle close at which it became knowable) and a `status`.
- An item must never depend on a candle later than its `formedAt`.

**5.1 Swing points (fractal pivots)**

- Candle `i` is a pivot high if its high is strictly greater than the highs of the `N` candles before it and greater than or equal to the highs of the `N` candles after it. With equal highs, only the first is a pivot. Pivot lows are the mirror.
- A pivot is confirmed only when candle `i+N` has closed, so `formedAt = time(i+N)`.
- Two levels run independently: **internal** `N = 3` and **major** `N = 10`. Both are configurable.
- For structure, consecutive pivots of the same type collapse to the more extreme one, so pivots alternate high, low, high, low.

**5.2 Support and resistance zones**

1. Take confirmed major pivots from the last 500 candles.
2. Cluster pivots whose prices are within `0.5 x ATR(14)` of each other.
3. A cluster of 2 or more pivots becomes a zone: low = lowest price in the cluster, high = highest, padded by `0.1 x ATR`.
4. Strength = number of pivots in the cluster, plus 1 for each time price touched the zone and closed back out of it.
5. A zone below the current price is support, above it is resistance. When a candle closes beyond the zone by more than `0.25 x ATR`, the zone is broken and flips role (support becomes resistance and the reverse).
6. Show the 6 strongest zones nearest to price by default.

**5.3 Market structure labels**

- Label each major pivot HH, HL, LH or LL against the previous pivot of the same type.
- Trend is bullish after a HH and a HL, bearish after a LH and a LL, otherwise ranging.

## 6. SMC layers: exact rules

SMC/ICT has many variants; these are the owner's rules for v1. A detector may not deviate from them without asking. Structure layers run twice, on internal and on major swings, and each result is tagged `internal` or `major`.

**6.1 BOS and CHoCH**

- Track the most recent confirmed swing high and swing low that have not been broken yet. A pivot can be broken once only.
- A break needs a candle **body close** beyond the pivot price. A wick beyond it with a close back inside is not a break; record it as a liquidity sweep (6.4).
- If the trend is bullish and a candle closes above the last swing high: **BOS** (bullish). Mirror for bearish.
- If the trend is bullish and a candle closes below the protected low: **CHoCH** (bearish), and the trend flips to bearish. Mirror for bearish to bullish. Protected low (strict rule, owner's decision): the swing low that caused the latest BOS, meaning the lowest point of the leg that produced it. The protected high is the mirror. After a CHoCH, the protected level of the new trend is the swing point that caused that CHoCH. Other swing lows formed in between do not count: a close below them is not a CHoCH. If the trend has no BOS or CHoCH yet to define a protected level, no CHoCH can occur.
- When there is no trend yet, the first break sets the trend and is labelled BOS.
- Output: `{type, direction, level, pivotTime, breakTime, scope}`. The line runs from the pivot to the breaking candle.

**6.2 Fair Value Gap (FVG)**

- Bullish FVG at candle `i` (the middle candle is `i-1`): `low[i] > high[i-2]`. Zone = `[high[i-2], low[i]]`. Bearish: `high[i] < low[i-2]`, zone = `[high[i], low[i-2]]`.
- Confirmed when candle `i` closes. Ignore gaps smaller than `0.1 x ATR(14)` (setting).
- Status: **open** until price trades into it, **partially mitigated** after that (the zone shrinks to the unfilled part), **filled** when a candle closes beyond the far edge. Filled zones are hidden by default. Unfilled zones never expire by default; an optional max-age setting (in candles, 0 = never) can hide old ones.

**6.3 Order Block (OB)**

- Trigger: a confirmed BOS or CHoCH. The impulse leg starts at the candle with the lowest low (bullish) or highest high (bearish) between the opposing pivot and the breaking candle. Call its index `o`.
- Bullish OB: find the first impulse expansion candle `d >= o` that closes above the previous candle's high. The OB is the last bearish candle (close below open) with index in `[o, d-1]`. If none, look up to 3 candles before `o`. If still none, no OB for this event. Bearish OB is the mirror.
- Zone: the candle **body** by default; a setting switches to the full high-low range.
- Mark the OB **valid** when the impulse leg also contains an FVG in the same direction; otherwise **weak**. A setting can hide weak ones.
- Mitigation: the OB is **tested** each time price enters the zone, and **invalidated** when a candle body closes beyond the far edge of the active zone (below `bodyLow` in body mode, below `wickLow` in wick mode, with the mirror for bearish, plus an explicit override setting). Invalidated OBs are removed from the chart.

**6.4 Liquidity**

- **EQH / EQL:** two or more swing highs (or lows) within `0.1 x ATR(14)` of each other form an equal-highs (equal-lows) level, drawn as a dashed line.
- **Sweep:** a wick trades beyond the level but the candle closes back inside. Mark the sweep candle. If a candle closes beyond the level, the level is consumed and removed.
- Optional: previous day and week high/low (PDH, PDL, PWH, PWL), using UTC day and week boundaries.

**6.5 Premium and discount**

- Range = the latest confirmed major swing high and major swing low. Equilibrium = 50%. Above it is premium, below it is discount.
- Optional OTE band at 62% to 79% retracement of the latest leg.
- Drawn as shaded bands that update when a new major swing is confirmed.

**Settings per layer (all saved)**

| Layer | Settings |
| --- | --- |
| Swings | internal N, major N |
| S/R | lookback candles, ATR tolerance, max zones |
| BOS / CHoCH | scope (internal, major, both), show labels |
| FVG | min size (ATR multiple), hide filled, max items |
| Order Block | body or wick, require FVG, hide weak, max items |
| Liquidity | tolerance (ATR multiple), show sweeps, PDH/PDL on or off |
| Premium / Discount | OTE band on or off |

## 7. Testing and acceptance

Every detector is built test-first, and the most important test proves that nothing repaints.

1. **Hand-built fixtures.** Small candle arrays in `packages/engine/test/fixtures` with the expected output written by hand.
2. **No look-ahead (property test).** For a real dataset, run `analyze` on candles `0..k` for many values of `k`. The result must equal the items from the full run whose `formedAt` is at or before candle `k`. Any difference means the detector used future data.
3. **Golden snapshot.** Save 1,000 BTCUSDT 15m candles as a fixture and snapshot the engine output.
4. **Reference comparison.** Compare the chart with the "Smart Money Concepts" indicator by LuxAlgo on TradingView using matching settings. Record every difference and the reason in `docs/differences.md`.
5. **Replay page** (`/dev/replay`). Steps through candles one at a time so the owner can watch layers appear.

**Minimum cases that must pass**

| Detector | Case | Expected |
| --- | --- | --- |
| Swing | Equal highs inside the window | Only the first is a pivot |
| Swing | Pivot at `i` | Not reported before candle `i+N` closes |
| BOS | Wick above swing high, close below | No BOS, one sweep |
| BOS | Body close above swing high in an uptrend | BOS on that candle, pivot marked broken |
| CHoCH | Uptrend, then body close below last swing low | CHoCH, trend flips |
| FVG | Three-candle gap larger than min size | Zone created when candle 3 closes |
| FVG | Gap smaller than min size | Ignored |
| FVG | Close beyond far edge | Status filled, hidden |
| OB | Bullish BOS with a prior down candle at the leg origin | OB on that candle, body zone |
| OB | Body close beyond active OB far edge (body low/high in body mode, wick low/high in wick mode) | Invalidated, removed |

A phase is accepted only when all tests pass and the owner has checked the layer on a live chart.

## 8. Phases and gates

Work runs in the order below, one phase at a time; the next phase starts only after the owner approves the previous one on the live chart.

| Phase | Scope | Done when |
| --- | --- | --- |
| 0 | Monorepo, TypeScript strict, lint, Vitest, empty web and server apps | `pnpm dev` starts both apps; `pnpm test` runs |
| 1 | Chart shell: layout, symbol search over all USDT perpetuals, 12 timeframes, history paging, live candles, reconnect | Any symbol and timeframe loads and updates live without manual refresh |
| 2 | Engine core: swings (internal and major), S/R zones, structure labels, with Layers panel | Swing and S/R tests pass; layers toggle on the chart |
| 3a | BOS and CHoCH | Section 6.1 tests and no-look-ahead test pass |
| 3b | FVG | Section 6.2 tests pass |
| 3c | Order Blocks | Section 6.3 tests pass |
| 3d | Liquidity (EQH, EQL, sweeps, optional PDH/PDL) | Section 6.4 tests pass |
| 3e | Premium and discount | Bands update on new major swing |
| 4 | Settings, saved state, performance on 10,000 candles, comparison notes in `docs/differences.md` | Chart stays responsive with all layers on |
| 5 | VPS deployment (section 9) | Reachable on the owner's VPS, restarts after reboot |
| Later | Login/register, landing page, public hardening, drawing tools, signals | Separate spec |

## 9. VPS deployment and security

In v1 the app runs privately on the owner's own VPS, with Nginx serving the built web app and PM2 running the server.

1. Check that the VPS can reach Binance: `curl https://fapi.binance.com/fapi/v1/ping`.
2. Build the web app (`vite build`) and serve it as static files from Nginx.
3. Run the Node server on `127.0.0.1` with PM2 using an `ecosystem.config.cjs`, and proxy `/api` to it from Nginx.
4. Restrict access while private: Nginx basic auth or an IP allowlist. Real login comes with the public version.
5. Enable HTTPS (certbot) if a domain is attached.
6. Configure PM2 to start on boot (`pm2 startup`, `pm2 save`).

**Security rules**

- v1 uses only public market data, so there are no API keys. Do not add any.
- Never commit `.env`, service-account files or any secret. Add them to `.gitignore` before the first commit.
- Add helmet, rate limiting and a closed CORS policy on the server.
- The old InvestySignals secrets (Firebase service account, `.env` values) were exposed in a shared zip and must be revoked and replaced before they are used anywhere again.

## 10. Instructions for the coding agent

These rules apply to Antigravity or any other agent that builds from this spec.

1. Read the whole spec before writing code, then work one phase at a time and stop at each gate.
2. Write the tests for a detector first, then the detector.
3. Keep the engine pure: no network, no DOM, no framework imports, no `Date.now()`.
4. Never use a candle after a result's `formedAt`, and analyse closed candles only.
5. Do not add features that are not in this spec. If a rule is ambiguous or looks wrong, stop and ask instead of choosing silently.
6. Do not copy anything from the old InvestySignals code.
7. Keep commits small, one per detector or feature, with a short message.
8. At the end of each phase, report what was built, what tests pass, and any known differences from the reference indicator.

**Starter prompt to paste**

```
Build the project described in this spec, starting with Phase 0 and Phase 1 only.
Use the stack in section 2 and the data rules in section 3.
Do not start Phase 2 until I confirm Phase 1 works on a live chart.
Follow the agent rules in section 10.
```

## 11. Next phases (after deployment)

The v1 chart is live on the owner's VPS, so these phases come next, one at a time with the same gates as section 8.

| Phase | Scope | Done when |
| --- | --- | --- |
| 4 (finish) | Performance report, `docs/differences.md`, all tests green | Chart stays responsive with all layers on at 10,000 candles |
| 6a | Multi-timeframe overlay (rules below) | HTF zones appear on a lower timeframe without look-ahead |
| 6b | Breaker blocks and inverse FVG (IFVG) | Rules written and approved first |
| 6c | Sessions and kill zones (Asia, London, New York) with session highs/lows | Rules written and approved first |
| 6d | Inducement and displacement | Rules written and approved first |
| 6e | Trade setup: entry, stop loss, take profit, confidence | Rules written and approved first |
| 7 | Login/register, landing page, public hardening | Separate spec |

**6a. Multi-timeframe overlay: rules**

- The user picks up to two higher timeframes (HTF) and which layers to overlay: Order Blocks, FVG, liquidity levels (EQH/EQL, PDH/PDL). Default mapping when set to Auto: 1m to 15m, 3m and 5m to 1h, 15m and 30m to 4h, 1h to 4h and 1d, 2h and 4h to 1d. Timeframes of 6h and above have no HTF.
- Run the same engine on the HTF candles (separate kline fetch, cached, 1,500 candles) with the same rules as sections 5 and 6. Do not re-implement or approximate.
- **No look-ahead:** an HTF item appears on the lower-timeframe chart only from the first lower-timeframe candle whose time is at or after the HTF candle's close time. An HTF candle that is still forming is never analysed.
- Mitigation and invalidation of HTF items use HTF candle closes, not lower-timeframe closes.
- HTF items are drawn with a dashed outline, a lighter fill and a small tag such as `4h OB` or `1d FVG`, so they are never confused with local items. Show at most 5 per HTF per layer, nearest to price first.
- HTF boundaries use UTC candle opens, the same as Binance.
- Tests: the overlay result at any lower-timeframe candle must equal the result of running the HTF chart on the HTF candles closed by then (prefix test across timeframes); plus a boundary test for candle alignment.

## 12. Standard rules for phases 6b to 6e

The owner has no personal definitions for these concepts, so they use the common, widely taught ICT/SMC definitions below. All rules stay causal (closed candles only, no look-ahead) and each item has a `formedAt`.

**6b. IFVG and Breaker blocks**

- **IFVG:** when an FVG becomes filled (a candle body closes beyond its far edge), it flips into an inverse FVG of the opposite direction. A bullish FVG closed below becomes a bearish IFVG (resistance); a bearish FVG closed above becomes a bullish IFVG (support). Zone = the original full gap. `formedAt` = the filling candle's close. It is tested when price enters it and invalidated by a body close beyond its far edge in the opposite direction.
- **Breaker block:** when an Order Block is invalidated (a candle closes beyond its far edge), it becomes a breaker of the opposite direction (a failed bullish OB becomes a bearish breaker, and the reverse). Zone = the OB zone (same body or wick setting). `formedAt` = the invalidating candle's close. Tagged **confirmed** if a BOS or CHoCH of the opposite direction (same scope) formed between the OB's formation and the invalidation, otherwise **weak**. Tested and invalidated like an OB, in the new direction.
- Separate layers `IFVG` and `Breakers`, each with colour, max items (default 10, nearest to price), hide weak (breakers), hide invalidated (default on).

**6c. Sessions and kill zones**

- Sessions in UTC, fixed: Asia 00:00 to 08:00, London 07:00 to 16:00, New York 12:00 to 21:00. Shown as shaded vertical bands on intraday timeframes (1m to 4h).
- Kill zones in New York time (`America/New_York`, daylight saving aware): London 02:00 to 05:00, New York AM 07:00 to 10:00, London close 10:00 to 12:00.
- For each session, record its high and low. They are final when the session ends; draw them as lines from the session start that extend right until swept or consumed, using the same sweep rules as liquidity (6.4). Sweeps are labelled, for example `Asia high swept`.
- Settings: each session and kill zone on/off, colours, show session high/low, show sweeps.

**6d. Displacement and inducement**

- **Displacement candle:** body at least 1.5 x ATR(14) and body at least 70% of the candle's range. Marked with a small marker; optionally only when it leaves an FVG (setting, default on).
- **Inducement (IDM):** after a confirmed major BOS or CHoCH, the inducement is the nearest internal swing low (for a bullish break) or internal swing high (bearish break) formed in the pullback after the break. It is **taken** when a candle wick trades beyond it. Drawn as a short dashed line labelled `IDM`, changed to `IDM taken` at that candle.
- Layers `Displacement` and `Inducement`, each with colour and max items.

**6e. Trade setup (signals)**

- Direction follows the trend of the major structure and, when HTF overlay is on, is only counted as aligned when the HTF trend agrees.
- A **setup** forms when, at a candle close, price is trading into a point of interest (a valid OB, an FVG, or a confirmed breaker) in the trade direction, after a liquidity sweep or a CHoCH in that direction. Longs are only valid in the discount half of the premium/discount range, shorts in the premium half.
- **Entry** = the zone's 50% level (setting: near edge). **Stop loss** = beyond the zone's far edge plus 0.1 x ATR. **TP1** = the nearest opposing liquidity or swing level at least 1R away; **TP2** = the next one. Minimum reward to risk 2 (setting).
- **Confidence score** (0 to 100) adds points for: HTF alignment, a sweep before entry, OB marked valid (or breaker confirmed), correct premium/discount side, inside a kill zone, and a displacement candle at the origin. Show the score and a one-line reason list.
- Each setup has a status: `pending`, `active` (entry filled), `tp1`, `tp2`, `stopped`, `expired` (not filled within 100 candles). When one candle touches both stop and target, count the stop first (conservative).
- A small statistics panel shows win rate and average R over the loaded history. Label the layer as analysis, not financial advice.
