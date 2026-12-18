# Hypothesis Evaluation Log

Scientific log of optional `EngineConfig` strategy hypotheses evaluated under identical rolling walk-forward and cost/funding realism rules. Rules remain **OFF (`default`)** unless pooled out-of-sample net expectancy improves, pooled OOS closed trades remain `>= 100`, and expectancy improves across a majority of tested symbols.

## H14 — Market Regime Filter (`setupRegimeFilter`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Classifying market regime strictly from closed data at `formedAt` (Wilder ADX(14), ATR(100) normalized volatility percentile, and causal HTF structure labels/breaks) can avoid low-conviction chop or tighten ranging requirements, improving out-of-sample net expectancy.
- **Parameter Grid:**
  - `setupRegimeFilter`: `"off"` (baseline), `"trend_only"`, `"range_only"`, `"adaptive"`
  - `setupRegimeAdxPeriod`: `14`
  - `setupRegimeAdxMin`: `[18, 20, 25]`
  - `setupRegimeAtrWindow`: `100`
  - `setupRegimeAtrMinPct`: `[0, 0.25, 0.50]` (for `trend_only`); `[0, 0.25]` (for `adaptive`); `0` (for `range_only`)
- **Number of Variants Tried:** **16** (1 baseline + 15 H14 variants)
- **Dataset & Protocol:** Pooled BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT across `15m`, `1h`, `4h` (20,000 candles/series; 12 series; 6 rolling windows = 72 Train / 72 OOS slices) with 0.04% fees/side, 0.01% major / 0.03% alt slippage, 2x stop slippage, gap-through stops, and historical Binance USDT-M funding.
- **Baseline (`quality93b`, `off`):** Train Expectancy `-0.13R` (915 trades) | OOS Expectancy `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **Best Train-Selected Variant (`H14_TREND_ADX18_ATR50` — trend_only (ADX>=18, ATR%tile>=0.5)):** Train Expectancy `-0.08R` (302 trades) | OOS Expectancy `+0.13R` (59 trades, PF 1.28, Total +7.70R, 1.5x Stress +0.09R)
- **Symbol Breadth:** Improved in **1/4** symbols (BTCUSDT: -0.02R -> -0.09R; ETHUSDT: +0.01R -> -0.20R; SOLUSDT: +0.23R -> +0.40R; BNBUSDT: +0.14R -> +0.12R)
- **Verdict:** **REJECT — KEEP OFF** (OOS trades < 100; did not improve majority of symbols). Default `setupRegimeFilter` remains `"off"` across all profiles.
- **Detailed Breakdown:** See [h14-regime-filter.md](./h14-regime-filter.md).

## H15 — Independent Family: Trend Pullback (`setupFamilies: ["trend_pullback"]`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Adding a dedicated post-BOS HTF-aligned pullback setup family entering at unmitigated OBs, FVGs, or `0.618–0.786` OTE zones (without requiring a liquidity sweep) increases trade frequency while maintaining or improving out-of-sample expectancy.
- **Parameter Grid:** `setupFamilies`: `["poi_rejection"]` (baseline), `["trend_pullback"]` (solo H15), `["poi_rejection", "trend_pullback"]` (additive H15), plus cross-family combination `["poi_rejection", "trend_pullback", "breakout_retest"]`.
- **Number of Variants Tried:** **6** total family configurations evaluated (2 H15-specific + baseline + 2 H16 + combined).
- **Baseline (`quality93b`, `poi_rejection`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **H15 Solo (`trend_pullback`):** Train Exp `-0.12R` (2817 trades) | OOS Exp `-0.14R` (672 trades, PF 0.83, Total -97.19R)
- **H15 Additive (`poi_rejection` + `trend_pullback`):** Train Exp `-0.11R` (3234 trades) | OOS Exp `-0.09R` (776 trades, PF 0.88, Total -69.66R, Symbols Improved: 0/4)
- **Verdict:** **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 0/4 symbols). Default `setupFamilies` stays `["poi_rejection"]`.
- **Detailed Breakdown:** See [h15-h16-setup-families.md](./h15-h16-setup-families.md).

## H16 — Independent Family: S/R Breakout & Retest (`setupFamilies: ["breakout_retest"]`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Detecting decisive closes beyond major S/R zones (`0.35 * ATR`) followed by clean retest confirmation candles into the flipped zone captures momentum continuations missed by POI-rejection mean reversion, lifting trades/day and OOS expectancy.
- **Parameter Grid:** `setupFamilies`: `["poi_rejection"]` (baseline), `["breakout_retest"]` (solo H16), `["poi_rejection", "breakout_retest"]` (additive H16), plus cross-family combination `["poi_rejection", "trend_pullback", "breakout_retest"]`.
- **Number of Variants Tried:** **6** total family configurations evaluated.
- **Baseline (`quality93b`, `poi_rejection`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **H16 Solo (`breakout_retest`):** Train Exp `-0.24R` (2037 trades) | OOS Exp `-0.09R` (490 trades, PF 0.89, Total -44.12R)
- **H16 Additive (`poi_rejection` + `breakout_retest`):** Train Exp `-0.21R` (2822 trades) | OOS Exp `-0.04R` (673 trades, PF 0.94, Total -28.94R, Symbols Improved: 0/4)
- **Combined All 3 Families:** Train Exp `-0.16R` (4707 trades) | OOS Exp `-0.10R` (1141 trades, PF 0.88, Total -109.47R, Symbols Improved: 0/4)
- **Verdict:** **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 0/4 symbols). Default `setupFamilies` stays `["poi_rejection"]`.
- **Detailed Breakdown:** See [h15-h16-setup-families.md](./h15-h16-setup-families.md).

## H9 — IFVG as POI / Confluence (`setupUseIfvgPoi` & `setupIfvgConfluenceScore`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Allowing causally inverted FVGs (IFVGs) to act as unmitigated POIs (`setupUseIfvgPoi`) and/or awarding bonus confluence score when an active IFVG overlaps an existing setup's POI/rejection zone (`setupIfvgConfluenceScore`) captures high-probability flip zones and improves OOS expectancy.
- **Parameter Grid:** `setupUseIfvgPoi` ∈ `{false, true}` × `setupIfvgConfluenceScore` ∈ `{0, 10, 15, 20}` (all honoring causal `setupFvgMaxMitigationPct` and `setupPoiMaxAgeBars`).
- **Number of Variants Tried:** **8** (1 baseline + 7 IFVG combinations).
- **Baseline (`quality93b`, `off`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **Best Train-Selected Variant (`H9_POI_CONF10` — useIfvgPoi=true, confScore=+10):** Train Exp `-0.10R` (980 trades) | OOS Exp `+0.10R` (233 trades, PF 1.20, Total +23.33R, 1.5x Stress +0.05R, Symbols Improved: 2/4)
- **Verdict:** **REJECT — KEEP OFF** (improved in only 2/4 symbols). Defaults stay `setupUseIfvgPoi: false`, `setupIfvgConfluenceScore: 0`.
- **Detailed Breakdown:** See [h9-ifvg.md](./h9-ifvg.md).

## H10 — Relative Volume Gate (`setupMinRelVolume`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Requiring rejection/trigger candle volume at `formedAt` to satisfy `>= setupMinRelVolume * SMA(20)` (computed strictly from the 20 closed bars ending at `formedAt`) filters low-conviction drift touches and improves out-of-sample net expectancy.
- **Parameter Grid:** `setupMinRelVolume` ∈ `{0 (base), 1.0, 1.2, 1.5, 1.8}`.
- **Number of Variants Tried:** **5** (1 baseline + 4 relative-volume thresholds).
- **Baseline (`quality93b`, `0`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **Best Train-Selected Variant (`H10_RV15` — minRelVolume=1.5):** Train Exp `+0.04R` (164 trades) | OOS Exp `+0.21R` (37 trades, PF 1.46, Total +7.73R, Max DD 5.48R, 1.5x Stress +0.17R, Symbols Improved: 2/4)
- **Verdict:** **REJECT — KEEP OFF** (OOS trades < 100 (37); improved in only 2/4 symbols). Default stays `setupMinRelVolume: 0`.
- **Detailed Breakdown:** See [h10-h11-volume.md](./h10-h11-volume.md).

## H11 — Causal Volume Profile Confluence & Intervening HVN Wall Avoidance (`setupVpConfluence` & `setupAvoidLowVolumeNodeTp`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Computing causal Volume Profile strictly up to `formedAt` to award POC/HVN POI overlap confluence (`setupVpConfluence` / `setupVpConfluenceScore`) and capping/rejecting TP1 targets placed past strong intervening HVN walls (`setupAvoidLowVolumeNodeTp`) avoids trapped TP targets and improves OOS net expectancy.
- **Parameter Grid:** `setupVpConfluence` ∈ `{false, true}` (`setupVpConfluenceScore` ∈ `{0, 10, 15, 20}`) × `setupAvoidLowVolumeNodeTp` ∈ `{false, true}`.
- **Number of Variants Tried:** **8** (1 baseline + 7 VP/HVN combinations).
- **Baseline (`quality93b`, `off`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **Best Train-Selected Variant (`H11_VP_C10` — vpConf=true (+10), avoidHvnWall=false):** Train Exp `-0.13R` (927 trades) | OOS Exp `+0.08R` (216 trades, PF 1.15, Total +17.07R, Max DD 18.37R, 1.5x Stress +0.03R, Symbols Improved: 0/4)
- **Verdict:** **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 0/4 symbols). Defaults stay `setupVpConfluence: false`, `setupVpConfluenceScore: 0`, `setupAvoidLowVolumeNodeTp: false`.
- **Detailed Breakdown:** See [h10-h11-volume.md](./h10-h11-volume.md).

## H17 — Causal Setup Grades (`A+` / `A` / `B` via `classifySetupGrade`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Classifying setups causally at `formedAt` into `A+` (score >= 80, HTF aligned, non-ranging `poi_rejection`), `A` (solid HTF-aligned or high-score setup), and `B` (`lower confidence`) cleanly separates OOS winners from losers and could improve OOS expectancy if used to restrict entries to `A+` only.
- **Parameter Grid:** Display/Diagnostic grades `A+`, `A`, `B` evaluated across all `quality93b` trades + hard filter check `A+ only` vs `BASE (all grades)`.
- **Number of Variants Tried:** **2** (`BASE` all grades vs `A+` filter, plus 3-tier grade separation breakdown).
- **Per-Grade OOS Separation:** `A+`: 178 trades (34.3% WR, +0.10R Exp, PF 1.19) | `A`: 34 trades (35.3% WR, +0.10R Exp, PF 1.20) | `B`: 0 trades (0.0% WR, 0.00R Exp, PF 0.00)
- **Verdict:** Grade classification UI/metrics **ENABLED** (pure diagnostic badge/stats without altering setup behavior); hard `A+`-only filter **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 2/4 symbols).
- **Detailed Breakdown:** See [prompt17-grades-exits-risk.md](./prompt17-grades-exits-risk.md).

## H18 — Causal Exit Options (`setupPartial1rBe`, `setupTrailStructureAfterTp1`, `setupTimeStopBars`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Adding conservative break-even partials at `+1R` (`setupPartial1rBe`), post-TP1 causal swing trailing (`setupTrailStructureAfterTp1`), or bar-count time stops for stagnant trades (`setupTimeStopBars`) improves OOS expectancy or drawdown over `quality93b`.
- **Parameter Grid:** `BASE (off)`, `setupPartial1rBe=true`, `setupTrailStructureAfterTp1=true`, and `setupTimeStopBars` ∈ `{12, 24, 36}`.
- **Number of Variants Tried:** **6** (1 baseline + 5 causal exit options).
- **Baseline (`quality93b`, `off`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **Best Train-Selected Variant (`H18_TIME_STOP_12` — setupTimeStopBars=12 (exit if < +0.5R after 12 bars)):** Train Exp `-0.10R` (942 trades) | OOS Exp `+0.08R` (219 trades, PF 1.19, Max DD 13.03R, Symbols Improved: 1/4)
- **Verdict:** **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 1/4 symbols). All H18 exit options remain OFF by default.
- **Detailed Breakdown:** See [prompt17-grades-exits-risk.md](./prompt17-grades-exits-risk.md).

## H19 — Portfolio Risk Controls (`simulatePortfolioRisk`)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Enforcing chronological portfolio caps across pooled symbols (`maxSimultaneousOpenTrades`, causal 30d BTC-correlated same-dir cap `maxCorrelatedSameDirTrades`, and UTC-day realized loss cutoff `dailyLossLimitR`) reduces pooled Max Drawdown and improves risk-adjusted OOS expectancy.
- **Parameter Grid:** `maxSimultaneousOpenTrades` ∈ `{0, 2, 3, 4}`, `maxCorrelatedSameDirTrades` ∈ `{0, 1, 2}` (`30d corr > 0.8`), `dailyLossLimitR` ∈ `{0, -2R, -3R}`, plus combined rule `maxOpen=3 + maxCorrSameDir=2 + dailyLoss=-2R`.
- **Number of Variants Tried:** **9** (1 uncapped baseline + 8 portfolio risk rules).
- **Uncapped Baseline (`H19_BASE`):** OOS Exp `+0.10R` (212 trades, Total +20.53R, Max DD 15.73R, Return/DD 1.31, Sharpe 0.50)
- **Best Train-Selected Variant (`H19_MAX_OPEN_2` — maxSimultaneousOpenTrades=2):** OOS Exp `+0.07R` (199 trades, Total +14.53R, Max DD 13.22R, Return/DD 1.10, Sharpe 0.39, Symbols Improved: 1/4)
- **Verdict:** **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 1/4 symbols). All portfolio risk limits remain OFF by default.
- **Detailed Breakdown:** See [prompt17-grades-exits-risk.md](./prompt17-grades-exits-risk.md).

## H20 — Shock Blackout & NY Session/Day Timing (`setupShockBlackoutAtrMult`, `setupShockBlackoutBars`, Kill-Zone / Weekday)

- **Date:** 2026-12-17 (Commit `00648e2 (dirty)`)
- **Hypothesis:** Suppressing new entries during ATR-scaled shock candle blackouts (`setupShockBlackoutAtrMult` × `setupShockBlackoutBars`) or restricting entries to NY/London kill zones or weekdays (`Mon–Fri ET`) avoids high-whipsaw volatility spikes and improves OOS net expectancy.
- **Parameter Grid:** `setupShockBlackoutAtrMult` ∈ `{2.5, 3.0, 3.5}` × `setupShockBlackoutBars` ∈ `{2, 4}`, plus `requireKillZone=true` and `weekdayOnlyNy=true`, vs `BASE (off)`.
- **Number of Variants Tried:** **9** (1 baseline + 6 shock blackout + 2 session/day filters).
- **Baseline (`quality93b`, `off`):** Train Exp `-0.13R` (915 trades) | OOS Exp `+0.10R` (212 trades, PF 1.19, Total +20.53R)
- **Best Train-Selected Variant (`H20_WEEKDAY` — Weekday-only (Mon-Fri NY)):** Train Exp `-0.10R` (735 trades) | OOS Exp `+0.16R` (164 trades, PF 1.34, Max DD 11.17R, 1.5x Stress +0.12R, Symbols Improved: 3/4)
- **Verdict:** **ADOPT** (passed all Rule 5 criteria). Defaults remain OFF/0 (`setupShockBlackoutAtrMult: 0`, `setupShockBlackoutBars: 0`, `newsBlackoutWindowsUtc: []`, `newsBlackoutMinutes: 0`).
- **Detailed Breakdown:** See [prompt19-data-quality-time.md](./prompt19-data-quality-time.md).

## H12 — Causal Funding Rate Percentile Crowding Filter (`setupCrowdingFilter: "funding_only"`)

- **Date:** 2026-12-17 (Commit `f3ebf5f (dirty)`)
- **Hypothesis:** Blocking crowded longs when causal trailing rolling funding percentile exceeds `P_hi` and blocking crowded shorts below `P_lo` avoids mean-reversion squeezes and improves OOS net expectancy.
- **Parameter Grid:** `setupCrowdingFilter: "funding_only"` × `windowDays` ∈ `{14, 30}` × `(P_hi, P_lo)` ∈ `{(0.80,0.20), (0.85,0.15), (0.90,0.10), (0.95,0.05)}` vs `BASE (off)`.
- **Number of Variants Tried:** **9** (1 baseline + 8 funding percentile variants).
- **Baseline (`quality93b`, `off`):** Train Exp `-0.128R` (915 trades) | OOS Exp `+0.097R` (212 trades, PF 1.19, Max DD 15.73R)
- **Best Train-Selected Variant (`H12_W30_P90` — funding_only (30d, P90/P10)):** Train Exp `-0.099R` (857 trades) | OOS Exp `+0.104R` (204 trades, PF 1.21, 1.5x Stress `+0.059R`, Symbols Improved: 3/4)
- **Verdict:** **ADOPT** (all crowding defaults remain `"off"` / `0`).
- **Detailed Breakdown:** See [h12-h13-crowding.md](./h12-h13-crowding.md).

## H13 — Open Interest Change Crowding Filter (`setupCrowdingFilter: "funding_and_oi"`, `setupCrowdingOiMode`)

- **Date:** 2026-12-17 (Commit `f3ebf5f (dirty)`)
- **Hypothesis:** Requiring rising open interest (`confirm_rising`) or blocking falling open interest (`block_falling`) confirms fresh directional positioning and filters dead-cat / liquidation bounces.
- **Parameter Grid:** Causal `setupCrowdingOiMode` ∈ `{"off", "confirm_rising", "block_falling"}` with `setupCrowdingOiLookbackBars`.
- **Data History Limitation:** Binance public `/futures/data/openInterestHist` retains only ~30 days of historical prints on unauthenticated endpoints, preventing multi-year rolling walk-forward evaluation on the 20k dataset. Cached SQLite storage (`/api/derivatives/open-interest`, `/api/derivatives/global-long-short`, `/api/derivatives/top-long-short`) is added to collect history forward.
- **Verdict:** **DEFERRED / INSUFFICIENT HISTORY — KEEP OFF**.
- **Detailed Breakdown:** See [h12-h13-crowding.md](./h12-h13-crowding.md).

## Phase 2 Final Universe Showdown (20 Symbols)

- **Date:** 2026-12-18 (Commit `f3ebf5f (dirty)`)
- **Universe Evaluated:** BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, ADAUSDT, DOGEUSDT, AVAXUSDT, LINKUSDT, DOTUSDT, LTCUSDT, ATOMUSDT, NEARUSDT, APTUSDT, ARBUSDT, OPUSDT, SUIUSDT, FILUSDT, INJUSDT, ETCUSDT across `15m`, `1h`, `4h` (360 OOS slices per candidate)
- **Baseline (`quality93b`):** OOS Exp `-0.062R` (1018 trades, PF 0.89, Max DD 79.50R)
- **Top Candidate (`H20_KILLZONE` — NY/London Kill Zones):** OOS Exp `+0.016R` (435 trades, PF 1.03, 1.5x Stress `-0.021R`, Symbols Improved: 14/20, Verdict: **ADOPT**)
- **Detailed Breakdown:** See [phase2-universe-showdown.md](./phase2-universe-showdown.md).
