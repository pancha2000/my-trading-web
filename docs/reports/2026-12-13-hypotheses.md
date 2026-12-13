# Hypothesis H1–H8 Ablation & Out-of-Sample Walk-Forward Report

- **Generated:** 2026-12-13T15:59:29.804Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config SHA-256: `ed6ad81d557916bc`)
- **Git Commit:** `050386c (dirty)`
- **Dataset:** Cached 20000 candles per pair (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 Test slices)
- **Selection Rule (Zero OOS Peeking):** Candidates ranked strictly on **Pooled Rolling Train (+ Historical Funding)** requiring `>= 100` closed train trades, sorted by net expectancy (R). Held-out OOS slices were evaluated **once** only for Baseline + Top 2 train winners.
- **Total Hypotheses & Combinations Tested (Multiple-Testing Count):** **24** variants (17 Stage-1 specs + 7 Stage-2 combinations).
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x).

## Stage 1 & Stage 2: Train-Only Results (72 Rolling Train Slices · Pooled)

All variants evaluated on Train slices only before touching OOS. Sorted by Train Net Expectancy (qualifying `>= 100` trades first).

| Rank | ID | Description | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `COMBO_H1b_H5a` | H1b: Micro-BOS Confirm + H5a: Structure-BE + Swing Trail | 336 | 31.5% | -0.09R | 0.83 | 52.85R | 27/72 | -30.89R | **TOP 1 SELECTED** |
| 2 | `COMBO_H5a_H4a` | H5a: Structure-BE + Swing Trail + H4a: ATR Volatility Gate | 851 | 30.4% | -0.10R | 0.81 | 105.12R | 27/72 | -85.34R | **TOP 2 SELECTED** |
| 3 | `COMBO_DIAG_MINRISK06_H4a` | Diag: Min Risk >= 0.6% + H4a: ATR Volatility Gate | 780 | 26.5% | -0.10R | 0.81 | 101.17R | 27/72 | -80.36R | Qualifies (>Base) |
| 4 | `COMBO3_H1b_H5a_DIAG_MINRISK06` | H1b: Micro-BOS Confirm + H5a: Structure-BE + Swing Trail + Diag: Min Risk >= 0.6% | 295 | 30.5% | -0.10R | 0.80 | 49.04R | 25/72 | -30.77R | Qualifies (>Base) |
| 5 | `H1b` | `setupConfirmEntryMode = "micro_bos"` inside/leaving POI | 339 | 26.5% | -0.11R | 0.81 | 52.20R | 27/72 | -35.87R | Qualifies (>Base) |
| 6 | `H5a` | `setupExitMode = "structureBe"`, `setupTrailRunnerOnSwing = true`, `setupExcludeInternalSwingTargets = true` | 920 | 30.2% | -0.11R | 0.79 | 125.37R | 25/72 | -102.26R | Qualifies (>Base) |
| 7 | `DIAG_MINRISK06` | `setupMinRiskPct = 0.006` (cap fees <= 0.17R on 0.6% stop width) | 791 | 26.3% | -0.11R | 0.80 | 104.02R | 24/72 | -88.42R | Qualifies (>Base) |
| 8 | `COMBO_H1b_H4a` | H1b: Micro-BOS Confirm + H4a: ATR Volatility Gate | 312 | 26.0% | -0.11R | 0.80 | 48.32R | 28/72 | -35.14R | Qualifies (>Base) |
| 9 | `H4a` | `setupMinAtrPct = 0.0025`, `setupMaxBarRangeAtr = 2.5` (skip dead chop & spike bars) | 847 | 26.7% | -0.11R | 0.80 | 123.47R | 26/72 | -95.65R | Qualifies (>Base) |
| 10 | `COMBO_H1b_DIAG_MINRISK06` | H1b: Micro-BOS Confirm + Diag: Min Risk >= 0.6% | 298 | 24.8% | -0.12R | 0.80 | 51.01R | 26/72 | -34.36R | Qualifies (>Base) |
| 11 | `COMBO_H5a_DIAG_MINRISK06` | H5a: Structure-BE + Swing Trail + Diag: Min Risk >= 0.6% | 795 | 30.3% | -0.12R | 0.78 | 98.16R | 22/72 | -93.14R | Qualifies (>Base) |
| 12 | `BASE` | Unmodified `quality93b` (HTF req, score>=60, 0.25 ATR SL, rej body, two-zone split, singleTp) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | BASELINE |
| 13 | `H2a` | `setupMinNetRr = 1.5` post-cost RR to TP1 floor | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | Below Base |
| 14 | `H2b` | `setupMinNetRr = 1.8` post-cost RR to TP1 floor | 908 | 25.7% | -0.13R | 0.78 | 140.01R | 23/72 | -118.06R | Below Base |
| 15 | `DIAG_RELAXSCORE` | `setupMinScore = 0`, `setupRequireRejectionBody = false` (check sample count vs quality) | 1915 | 25.8% | -0.14R | 0.76 | 300.72R | 21/72 | -261.79R | Below Base |
| 16 | `H3a` | `setupRequireKillZone = true` (London/NY KZ entries only) | 426 | 24.9% | -0.14R | 0.76 | 74.43R | 27/72 | -58.80R | Below Base |
| 17 | `H7b` | `setupPoiMaxAgeBars = 200`, `setupFvgPoiMinAtr = 0.3` | 863 | 25.3% | -0.14R | 0.76 | 143.03R | 22/72 | -119.12R | Below Base |
| 18 | `H8` | `setupMaxConsecutiveLosses = 2`, `setupLossCooldownBars = 12`, `setupDailyLossLimitR = 2.0` | 892 | 25.8% | -0.14R | 0.76 | 149.53R | 19/72 | -123.43R | Below Base |
| 19 | `H5b` | `setupExitMode = "partialBe"`, `setupExcludeInternalSwingTargets = true` | 920 | 30.2% | -0.14R | 0.74 | 150.27R | 19/72 | -129.33R | Below Base |
| 20 | `H3b` | `setupTriggerScope = "external"` (major/liquidity/session sweeps & major CHoCH only) | 747 | 25.0% | -0.15R | 0.75 | 139.74R | 23/72 | -108.81R | Below Base |
| 21 | `H6` | `setupHtfEmaPeriod = 20` (require closed HTF close & rising/falling EMA20 alignment) | 491 | 25.3% | -0.15R | 0.74 | 84.61R | 22/72 | -74.79R | Below Base |
| 22 | `H7a` | `setupPoiMaxAgeBars = 120` (skip stale POIs > 120 bars old) | 838 | 24.6% | -0.17R | 0.72 | 163.00R | 19/72 | -138.86R | Below Base |
| 23 | `H4b` | `setupSlAtrBuffer = 0.40` (vs 0.25 baseline) to reduce wick stop-outs | 880 | 24.8% | -0.17R | 0.71 | 166.55R | 15/72 | -150.59R | Below Base |
| 24 | `H1a` | `setupConfirmEntryMode = "engulfing"` inside POI | 423 | 24.3% | -0.18R | 0.70 | 89.76R | 25/72 | -74.12R | Below Base |

## Stage 3: Out-of-Sample Evaluation (Baseline vs Top 2 Train-Selected Candidates)

Evaluated once on the 72 held-out rolling Test slices (plus full-history context).

| Candidate | Full Hist (1x+Fund) Exp / PF | OOS Base (1x) Trades / Exp / PF | OOS + Funding Trades / WR / Exp / PF / DD / Total R | OOS 1.5x Stress + Fund Exp / PF | Pos OOS Slices | Top-5 OOS Share |
| --- | --- | --- | --- | --- | ---: | ---: |
| `BASE` Baseline (`quality93b`) | -0.05R / PF 0.91 | 212 / +0.09R / PF 1.18 | 212 / 34.4% / +0.10R / PF 1.19 / 15.73R / +20.53R | +0.05R / PF 1.10 | 37/72 (51.4%) | 13.0% |
| `COMBO_H1b_H5a` Combo: H1b + H5a | +0.01R / PF 1.03 | 75 / +0.13R / PF 1.28 | 75 / 41.3% / +0.13R / PF 1.30 / 4.94R / +10.03R | +0.09R / PF 1.19 | 21/72 (29.2%) | 32.0% |
| `COMBO_H5a_H4a` Combo: H5a + H4a | -0.03R / PF 0.94 | 197 / +0.09R / PF 1.19 | 197 / 38.1% / +0.09R / PF 1.19 / 13.23R / +18.09R | +0.05R / PF 1.10 | 37/72 (51.4%) | 15.0% |

### Detailed OOS Breakdown — `BASE` (Baseline (`quality93b`))

| Symbol | TF | OOS Trades | Pos Windows | Win Rate | Net Exp | Profit Factor | Max DD | Total R |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BTCUSDT | 15m | 15 | 3/6 | 40.0% | +0.13R | 1.27 | 5.68R | +1.97R |
| BTCUSDT | 1h | 14 | 2/6 | 21.4% | -0.07R | 0.87 | 4.59R | -1.01R |
| BTCUSDT | 4h | 16 | 2/6 | 25.0% | -0.12R | 0.77 | 5.46R | -1.98R |
| ETHUSDT | 15m | 14 | 2/6 | 21.4% | -0.24R | 0.63 | 6.49R | -3.33R |
| ETHUSDT | 1h | 17 | 4/6 | 47.1% | +0.67R | 2.70 | 1.68R | +11.37R |
| ETHUSDT | 4h | 19 | 3/6 | 15.8% | -0.41R | 0.37 | 9.60R | -7.73R |
| SOLUSDT | 15m | 19 | 2/6 | 36.8% | +0.12R | 1.22 | 4.06R | +2.29R |
| SOLUSDT | 1h | 11 | 3/6 | 45.5% | +0.35R | 1.94 | 1.12R | +3.90R |
| SOLUSDT | 4h | 25 | 5/6 | 44.0% | +0.25R | 1.62 | 3.06R | +6.23R |
| BNBUSDT | 15m | 19 | 4/6 | 36.8% | +0.30R | 1.52 | 4.83R | +5.62R |
| BNBUSDT | 1h | 15 | 3/6 | 40.0% | +0.07R | 1.13 | 5.97R | +1.10R |
| BNBUSDT | 4h | 28 | 4/6 | 35.7% | +0.07R | 1.18 | 4.50R | +2.10R |

#### Section 4.5 Proposal Criteria Pass/Fail — `BASE` (Rolling OOS + Funding)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 212 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 45 (BTCUSDT) | **PASS** |
| Pooled OOS net expectancy | >= +0.15R | +0.10R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.19 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 15.73R | **FAIL** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 60.5% (SOLUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 51.4% (37/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.05R / PF 1.10 | **PASS** |

### Detailed OOS Breakdown — `COMBO_H1b_H5a` (Combo: H1b + H5a)

| Symbol | TF | OOS Trades | Pos Windows | Win Rate | Net Exp | Profit Factor | Max DD | Total R |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BTCUSDT | 15m | 7 | 2/6 | 42.9% | -0.09R | 0.80 | 1.72R | -0.65R |
| BTCUSDT | 1h | 5 | 2/6 | 40.0% | +0.32R | 1.78 | 2.08R | +1.61R |
| BTCUSDT | 4h | 3 | 1/6 | 33.3% | -0.50R | 0.06 | 1.50R | -1.50R |
| ETHUSDT | 15m | 3 | 1/6 | 33.3% | +0.40R | 1.80 | 1.49R | +1.19R |
| ETHUSDT | 1h | 6 | 2/6 | 50.0% | +0.94R | 3.98 | 0.81R | +5.62R |
| ETHUSDT | 4h | 5 | 2/6 | 40.0% | +0.15R | 1.32 | 2.39R | +0.76R |
| SOLUSDT | 15m | 5 | 1/6 | 40.0% | -0.14R | 0.75 | 1.95R | -0.71R |
| SOLUSDT | 1h | 6 | 0/6 | 33.3% | -0.09R | 0.81 | 1.62R | -0.51R |
| SOLUSDT | 4h | 10 | 4/6 | 60.0% | +0.55R | 2.67 | 1.76R | +5.48R |
| BNBUSDT | 15m | 8 | 3/6 | 50.0% | +0.26R | 1.61 | 1.85R | +2.06R |
| BNBUSDT | 1h | 6 | 1/6 | 16.7% | -0.40R | 0.47 | 4.52R | -2.40R |
| BNBUSDT | 4h | 11 | 2/6 | 36.4% | -0.08R | 0.80 | 2.64R | -0.91R |

#### Section 4.5 Proposal Criteria Pass/Fail — `COMBO_H1b_H5a` (Rolling OOS + Funding)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 75 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 14 (ETHUSDT) | **FAIL** |
| Pooled OOS net expectancy | >= +0.15R | +0.13R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.30 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 4.94R | **PASS** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 75.5% (ETHUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 29.2% (21/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.09R / PF 1.19 | **PASS** |

### Detailed OOS Breakdown — `COMBO_H5a_H4a` (Combo: H5a + H4a)

| Symbol | TF | OOS Trades | Pos Windows | Win Rate | Net Exp | Profit Factor | Max DD | Total R |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| BTCUSDT | 15m | 13 | 3/6 | 46.2% | +0.21R | 1.46 | 4.24R | +2.67R |
| BTCUSDT | 1h | 13 | 2/6 | 30.8% | +0.03R | 1.05 | 3.42R | +0.35R |
| BTCUSDT | 4h | 17 | 2/6 | 29.4% | -0.23R | 0.55 | 4.74R | -3.90R |
| ETHUSDT | 15m | 11 | 2/6 | 18.2% | -0.25R | 0.61 | 4.57R | -2.77R |
| ETHUSDT | 1h | 16 | 4/6 | 50.0% | +0.48R | 2.33 | 1.60R | +7.72R |
| ETHUSDT | 4h | 17 | 3/6 | 23.5% | -0.26R | 0.54 | 6.79R | -4.42R |
| SOLUSDT | 15m | 17 | 2/6 | 29.4% | -0.13R | 0.80 | 4.68R | -2.13R |
| SOLUSDT | 1h | 11 | 3/6 | 45.5% | +0.32R | 1.84 | 1.12R | +3.49R |
| SOLUSDT | 4h | 25 | 5/6 | 48.0% | +0.26R | 1.68 | 3.06R | +6.43R |
| BNBUSDT | 15m | 15 | 4/6 | 40.0% | +0.29R | 1.57 | 2.85R | +4.40R |
| BNBUSDT | 1h | 15 | 3/6 | 53.3% | +0.38R | 1.95 | 2.42R | +5.67R |
| BNBUSDT | 4h | 27 | 4/6 | 37.0% | +0.02R | 1.05 | 4.92R | +0.57R |

#### Section 4.5 Proposal Criteria Pass/Fail — `COMBO_H5a_H4a` (Rolling OOS + Funding)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 197 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 43 (BTCUSDT) | **PASS** |
| Pooled OOS net expectancy | >= +0.15R | +0.09R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.19 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 13.23R | **PASS** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 58.8% (BNBUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 51.4% (37/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.05R / PF 1.10 | **PASS** |

## Summary & Multiple-Testing Caveat

- **Variants Evaluated Before Selecting Top 2:** 24 total train configurations.
- **Important Note:** Existing `quality93b` and `default` profiles were NOT modified. Review the train vs out-of-sample deltas and Section 4.5 Pass/Fail tables above before promoting or discarding any hypothesis.
