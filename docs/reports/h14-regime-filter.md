# Hypothesis H14: Market Regime Filter — Rolling Walk-Forward Report

- **Generated:** 2026-12-17T13:48:50.070Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config Hash: `8df3170a8225dea5`)
- **Git Commit:** `00648e2 (dirty)`
- **Dataset:** Cached 20000 candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series; only 4 symbols cached locally)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)
- **Grid Size:** **16** variants (1 baseline `off` + 15 H14 variants across `trend_only`, `range_only`, `adaptive`, ADX min `[18, 20, 25]`, ATR percentile min `[0, 0.25, 0.50]`)
- **Verdict:** **REJECT — KEEP OFF** (OOS Exp: +0.10R -> +0.13R, OOS Trades: 59, Symbols Improved: 1/4)

## 1. Train-Only Grid Results (72 Rolling Train Slices · Pooled)

| Rank | ID | Mode / Thresholds | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `H14_TREND_ADX18_ATR50` | trend_only (ADX>=18, ATR%tile>=0.5) | 302 | 24.5% | -0.08R | 0.85 | 48.51R | 27/72 | -25.37R | **TRAIN WINNER** |
| 2 | `H14_RANGE_ADX20_ATR0` | range_only (ADX<20 or ranging HTF) | 525 | 27.0% | -0.08R | 0.85 | 65.80R | 25/72 | -44.50R | Qualifies (>Base) |
| 3 | `H14_TREND_ADX18_ATR0` | trend_only (ADX>=18, ATR%tile>=0) | 506 | 25.7% | -0.11R | 0.82 | 75.56R | 26/72 | -53.15R | Qualifies (>Base) |
| 4 | `H14_ADAPT_ADX25_ATR0` | adaptive (ADX>=25, ATR%tile>=0) | 707 | 24.8% | -0.13R | 0.79 | 117.22R | 20/72 | -88.87R | Qualifies (>Base) |
| 5 | `BASE` | Baseline (`quality93b`, regimeFilter=off) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | BASELINE |
| 6 | `H14_TREND_ADX25_ATR0` | trend_only (ADX>=25, ATR%tile>=0) | 273 | 27.8% | -0.13R | 0.76 | 51.39R | 28/72 | -36.20R | Below Base |
| 7 | `H14_RANGE_ADX25_ATR0` | range_only (ADX<25 or ranging HTF) | 706 | 25.1% | -0.14R | 0.77 | 110.02R | 23/72 | -95.66R | Below Base |
| 8 | `H14_ADAPT_ADX20_ATR0` | adaptive (ADX>=20, ATR%tile>=0) | 771 | 24.6% | -0.14R | 0.77 | 133.78R | 21/72 | -104.87R | Below Base |
| 9 | `H14_TREND_ADX18_ATR25` | trend_only (ADX>=18, ATR%tile>=0.25) | 399 | 24.3% | -0.14R | 0.76 | 73.22R | 29/72 | -56.38R | Below Base |
| 10 | `H14_ADAPT_ADX25_ATR25` | adaptive (ADX>=25, ATR%tile>=0.25) | 690 | 23.9% | -0.15R | 0.75 | 129.38R | 20/72 | -101.04R | Below Base |
| 11 | `H14_ADAPT_ADX20_ATR25` | adaptive (ADX>=20, ATR%tile>=0.25) | 737 | 23.9% | -0.15R | 0.75 | 138.26R | 22/72 | -110.30R | Below Base |
| 12 | `H14_TREND_ADX20_ATR50` | trend_only (ADX>=20, ATR%tile>=0.5) | 267 | 21.0% | -0.21R | 0.65 | 57.15R | 21/72 | -55.18R | Below Base |
| 13 | `H14_TREND_ADX20_ATR0` | trend_only (ADX>=20, ATR%tile>=0) | 449 | 22.7% | -0.21R | 0.65 | 103.90R | 19/72 | -94.77R | Below Base |
| 14 | `H14_TREND_ADX25_ATR25` | trend_only (ADX>=25, ATR%tile>=0.25) | 219 | 25.6% | -0.22R | 0.61 | 55.83R | 21/72 | -47.39R | Below Base |
| 15 | `H14_TREND_ADX25_ATR50` | trend_only (ADX>=25, ATR%tile>=0.5) | 167 | 23.4% | -0.22R | 0.59 | 44.90R | 20/72 | -36.89R | Below Base |
| 16 | `H14_TREND_ADX20_ATR25` | trend_only (ADX>=20, ATR%tile>=0.25) | 354 | 21.8% | -0.24R | 0.60 | 91.39R | 21/72 | -86.28R | Below Base |

## 2. Out-of-Sample Summary (72 Held-Out Test Slices · + Funding)

| Variant | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Windows |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `BASE` | Baseline (`off`) | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 37/72 |
| `H14_TREND_ADX18_ATR50` | Train-Selected Winner | 59 | 35.6% | +0.13R | 1.28 | 5.06R | +7.70R | +0.09R / PF 1.18 | 14/72 |
| `H14_ADAPT_ADX25_ATR0` | Best adaptive (Train) | 160 | 29.4% | -0.00R | 1.00 | 19.18R | -0.11R | -0.05R / PF 0.92 | 29/72 |
| `H14_RANGE_ADX20_ATR0` | Best range_only (Train) | 133 | 34.6% | +0.13R | 1.27 | 12.38R | +17.80R | +0.09R / PF 1.16 | 28/72 |

## 3. Regime-Split OOS Breakdown (Causal Regime at `formedAt`)

Causal market regime evaluated at each setup's `formedAt` using ADX(14), ATR(100) percentile, and causal HTF structure state.

| Variant | Regime | OOS Trades | Win Rate | Net Exp | Profit Factor | Total R |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| `BASE` | trending | 87 | 33.3% | +0.02R | 1.04 | +1.80R |
| `BASE` | ranging | 125 | 35.2% | +0.15R | 1.30 | +18.73R |
| `H14_TREND_ADX18_ATR50` | trending | 59 | 35.6% | +0.13R | 1.28 | +7.70R |
| `H14_TREND_ADX18_ATR50` | ranging | 0 | 0.0% | 0.00R | 0.00 | 0.00R |
| `H14_ADAPT_ADX25_ATR0` | trending | 51 | 39.2% | +0.17R | 1.39 | +8.76R |
| `H14_ADAPT_ADX25_ATR0` | ranging | 109 | 24.8% | -0.08R | 0.86 | -8.87R |
| `H14_RANGE_ADX20_ATR0` | trending | 0 | 0.0% | 0.00R | 0.00 | 0.00R |
| `H14_RANGE_ADX20_ATR0` | ranging | 133 | 34.6% | +0.13R | 1.27 | +17.80R |

## 4. Per-Symbol OOS Comparison (Baseline vs Train Winner)

| Symbol | Baseline Trades | Baseline Net Exp | Winner Trades | Winner Net Exp | Delta Exp | Improved? |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| BTCUSDT | 45 | -0.02R | 8 | -0.09R | -0.07R | NO |
| ETHUSDT | 50 | +0.01R | 10 | -0.20R | -0.21R | NO |
| SOLUSDT | 55 | +0.23R | 20 | +0.40R | +0.17R | YES |
| BNBUSDT | 62 | +0.14R | 21 | +0.12R | -0.03R | NO |

## 5. Month-by-Month OOS Breakdown (`BASE` vs Train Winner)

| Month (UTC) | `BASE` Trades | `BASE` WR | `BASE` Net Exp | `BASE` Total R | `H14_TREND_ADX18_ATR50` Trades | `H14_TREND_ADX18_ATR50` WR | `H14_TREND_ADX18_ATR50` Net Exp | `H14_TREND_ADX18_ATR50` Total R |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2022-12 | 3 | 0.0% | -0.60R | -1.80R | 1 | 0.0% | -0.52R | -0.52R |
| 2023-01 | 3 | 0.0% | -0.67R | -2.00R | 0 | 0.0% | 0.00R | 0.00R |
| 2023-02 | 1 | 0.0% | -0.50R | -0.50R | 1 | 0.0% | -0.50R | -0.50R |
| 2023-05 | 2 | 0.0% | -0.64R | -1.28R | 0 | 0.0% | 0.00R | 0.00R |
| 2023-08 | 3 | 33.3% | +0.44R | +1.33R | 0 | 0.0% | 0.00R | 0.00R |
| 2023-09 | 1 | 0.0% | -0.83R | -0.83R | 1 | 0.0% | -0.83R | -0.83R |
| 2023-11 | 2 | 100.0% | +1.74R | +3.48R | 1 | 100.0% | +1.13R | +1.13R |
| 2023-12 | 1 | 100.0% | +0.98R | +0.98R | 0 | 0.0% | 0.00R | 0.00R |
| 2024-01 | 2 | 100.0% | +1.00R | +2.00R | 1 | 100.0% | +0.97R | +0.97R |
| 2024-02 | 1 | 100.0% | +1.06R | +1.06R | 1 | 100.0% | +1.06R | +1.06R |
| 2024-06 | 2 | 0.0% | -0.63R | -1.27R | 2 | 0.0% | -0.63R | -1.27R |
| 2024-07 | 5 | 40.0% | -0.01R | -0.04R | 2 | 50.0% | +0.31R | +0.61R |
| 2024-08 | 4 | 0.0% | -0.68R | -2.71R | 3 | 0.0% | -0.66R | -1.98R |
| 2024-09 | 2 | 0.0% | -0.75R | -1.50R | 0 | 0.0% | 0.00R | 0.00R |
| 2024-10 | 5 | 0.0% | -0.75R | -3.74R | 0 | 0.0% | 0.00R | 0.00R |
| 2024-11 | 4 | 50.0% | +0.37R | +1.47R | 3 | 33.3% | +0.15R | +0.45R |
| 2024-12 | 1 | 0.0% | -0.81R | -0.81R | 0 | 0.0% | 0.00R | 0.00R |
| 2025-02 | 1 | 0.0% | -0.90R | -0.90R | 0 | 0.0% | 0.00R | 0.00R |
| 2025-03 | 4 | 25.0% | -0.20R | -0.79R | 1 | 0.0% | -0.51R | -0.51R |
| 2025-04 | 3 | 0.0% | -0.59R | -1.76R | 1 | 0.0% | -0.52R | -0.52R |
| 2025-05 | 3 | 66.7% | +1.47R | +4.40R | 1 | 100.0% | +2.18R | +2.18R |
| 2025-06 | 3 | 0.0% | -0.76R | -2.27R | 3 | 0.0% | -0.76R | -2.27R |
| 2025-07 | 4 | 0.0% | -0.70R | -2.81R | 1 | 0.0% | -0.76R | -0.76R |
| 2025-08 | 4 | 75.0% | +1.19R | +4.74R | 1 | 100.0% | +1.27R | +1.27R |
| 2025-09 | 11 | 36.4% | +0.20R | +2.21R | 5 | 40.0% | +0.63R | +3.14R |
| 2025-10 | 3 | 33.3% | -0.17R | -0.51R | 0 | 0.0% | 0.00R | 0.00R |
| 2025-11 | 7 | 57.1% | +0.83R | +5.80R | 2 | 50.0% | +1.32R | +2.64R |
| 2025-12 | 6 | 50.0% | +0.36R | +2.15R | 0 | 0.0% | 0.00R | 0.00R |
| 2026-01 | 3 | 0.0% | -0.91R | -2.72R | 0 | 0.0% | 0.00R | 0.00R |
| 2026-02 | 7 | 57.1% | +0.81R | +5.66R | 1 | 0.0% | -0.74R | -0.74R |
| 2026-03 | 1 | 0.0% | -0.53R | -0.53R | 0 | 0.0% | 0.00R | 0.00R |
| 2026-04 | 4 | 0.0% | -0.76R | -3.05R | 1 | 0.0% | -0.51R | -0.51R |
| 2026-05 | 9 | 33.3% | +0.30R | +2.66R | 1 | 0.0% | -0.81R | -0.81R |
| 2026-06 | 6 | 33.3% | +0.17R | +1.03R | 0 | 0.0% | 0.00R | 0.00R |
| 2026-07 | 2 | 50.0% | +0.14R | +0.28R | 1 | 0.0% | -0.78R | -0.78R |
| 2026-08 | 14 | 21.4% | -0.31R | -4.32R | 3 | 0.0% | -0.74R | -2.21R |
| 2026-09 | 20 | 10.0% | -0.54R | -10.84R | 6 | 33.3% | +0.11R | +0.66R |
| 2026-10 | 19 | 52.6% | +0.61R | +11.59R | 6 | 50.0% | +0.71R | +4.28R |
| 2026-11 | 22 | 63.6% | +0.73R | +16.01R | 7 | 71.4% | +0.46R | +3.20R |
| 2026-12 | 14 | 35.7% | +0.05R | +0.64R | 2 | 50.0% | +0.16R | +0.32R |

## 6. Adoption Gate (Rule 5 Verification)

| Check | Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled OOS net expectancy improves | > +0.10R | +0.13R | **PASS** |
| Pooled OOS trade count | >= 100 | 59 | **FAIL** |
| Improves in majority of symbols | >= 3 / 4 symbols | 1 / 4 | **FAIL** |

### Section 4.5 Proposal Criteria — Train Winner (`H14_TREND_ADX18_ATR50`)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 59 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 8 (BTCUSDT) | **FAIL** |
| Pooled OOS net expectancy | >= +0.15R | +0.13R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.28 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 5.06R | **PASS** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 104.0% (SOLUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 19.4% (14/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.09R / PF 1.18 | **PASS** |
