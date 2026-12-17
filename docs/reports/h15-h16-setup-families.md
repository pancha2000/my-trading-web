# Hypotheses H15 & H16: Independent Setup Families (`trend_pullback` & `breakout_retest`) — Rolling Walk-Forward Report

- **Generated:** 2026-12-17T13:59:18.913Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config Hash: `04de8d5d6e0d33d3`)
- **Git Commit:** `00648e2 (dirty)`
- **Dataset:** Cached 20000 candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)
- **Variants Evaluated:** **6** (Baseline `poi_rejection`, H15 solo `trend_pullback`, H16 solo `breakout_retest`, H15 additive, H16 additive, all 3 combined)

## 1. Rolling Train Summary (72 Train Slices · Pooled + Funding)

| ID | Description | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Meets >=100 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `BASE_POI` | `poi_rejection` alone (`quality93b` default) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | YES |
| `SOLO_H15_PB` | `trend_pullback` alone (H15) | 2817 | 27.8% | -0.12R | 0.85 | 400.91R | 18/72 | -347.12R | YES |
| `SOLO_H16_BR` | `breakout_retest` alone (H16) | 2037 | 24.5% | -0.24R | 0.72 | 519.73R | 14/72 | -493.43R | YES |
| `ADD_H15_PB` | `poi_rejection` + `trend_pullback` | 3234 | 27.6% | -0.11R | 0.86 | 385.04R | 15/72 | -351.96R | YES |
| `ADD_H16_BR` | `poi_rejection` + `breakout_retest` | 2822 | 25.0% | -0.21R | 0.73 | 622.16R | 19/72 | -589.55R | YES |
| `COMBINED_ALL` | `poi_rejection` + `trend_pullback` + `breakout_retest` | 4707 | 26.3% | -0.16R | 0.80 | 778.30R | 10/72 | -747.26R | YES |

## 2. Out-of-Sample Summary: Solo Families & Combined (72 Held-Out Test Slices · + Funding)

| ID | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Slices |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `BASE_POI` | `poi_rejection` alone (`quality93b` default) | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 37/72 |
| `SOLO_H15_PB` | `trend_pullback` alone (H15) | 672 | 27.5% | -0.14R | 0.83 | 119.72R | -97.19R | -0.21R / PF 0.76 | 24/72 |
| `SOLO_H16_BR` | `breakout_retest` alone (H16) | 490 | 29.4% | -0.09R | 0.89 | 93.76R | -44.12R | -0.16R / PF 0.81 | 29/72 |
| `ADD_H15_PB` | `poi_rejection` + `trend_pullback` | 776 | 29.1% | -0.09R | 0.88 | 100.86R | -69.66R | -0.15R / PF 0.81 | 25/72 |
| `ADD_H16_BR` | `poi_rejection` + `breakout_retest` | 673 | 30.6% | -0.04R | 0.94 | 85.80R | -28.94R | -0.11R / PF 0.86 | 33/72 |
| `COMBINED_ALL` | `poi_rejection` + `trend_pullback` + `breakout_retest` | 1141 | 29.0% | -0.10R | 0.88 | 169.97R | -109.47R | -0.16R / PF 0.80 | 27/72 |

### Combined Run Per-Family Attribution (`BacktestMetrics.byFamily` on `COMBINED_ALL` OOS)

| Family (`byFamily`) | OOS Trades | Win Rate | Net Exp | Profit Factor | Total R |
| --- | ---: | ---: | ---: | ---: | ---: |
| `poi_rejection` | 168 | 34.5% | +0.09R | 1.18 | +15.34R |
| `trend_pullback` | 563 | 27.2% | -0.15R | 0.82 | -84.39R |
| `breakout_retest` | 410 | 29.3% | -0.10R | 0.88 | -40.42R |

## 3. Trades Per Day Per Symbol: BEFORE (`BASE_POI`) vs AFTER (`COMBINED_ALL`)

Computed over each symbol's summed OOS rolling test slice duration (across `15m`, `1h`, and `4h`; 15m/1h/4h bars sum disjoint/overlapping test windows uniformly across both runs).

| Symbol | OOS Span (Slice-Days) | BEFORE Trades | BEFORE Trades/Day | AFTER Trades | AFTER Trades/Day | Delta Trades/Day |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BTCUSDT | 2214.7 | 45 | 0.020 | 242 | 0.109 | +0.089 |
| ETHUSDT | 2167.7 | 50 | 0.023 | 288 | 0.133 | +0.110 |
| SOLUSDT | 1991.7 | 55 | 0.028 | 310 | 0.156 | +0.128 |
| BNBUSDT | 2121.7 | 62 | 0.029 | 301 | 0.142 | +0.113 |

## 4. Per-Symbol OOS Breakdown: Each Solo Family vs Combined

| Symbol | `poi_rejection` Solo (Trades / Exp / PF / R) | `trend_pullback` Solo (Trades / Exp / PF / R) | `breakout_retest` Solo (Trades / Exp / PF / R) | `COMBINED_ALL` (Trades / Exp / PF / R) |
| --- | --- | --- | --- | --- |
| BTCUSDT | 45 / -0.02R / PF 0.96 / -1.01R | 146 / -0.08R / PF 0.90 / -12.14R | 102 / -0.39R / PF 0.56 / -39.55R | 242 / -0.12R / PF 0.84 / -29.48R |
| ETHUSDT | 50 / +0.01R / PF 1.01 / +0.31R | 159 / -0.12R / PF 0.84 / -19.74R | 138 / -0.18R / PF 0.78 / -24.28R | 288 / -0.11R / PF 0.86 / -30.25R |
| SOLUSDT | 55 / +0.23R / PF 1.50 / +12.42R | 192 / -0.22R / PF 0.74 / -42.74R | 119 / +0.09R / PF 1.11 / +10.16R | 310 / -0.10R / PF 0.88 / -29.63R |
| BNBUSDT | 62 / +0.14R / PF 1.29 / +8.82R | 175 / -0.13R / PF 0.85 / -22.57R | 131 / +0.07R / PF 1.09 / +9.54R | 301 / -0.07R / PF 0.91 / -20.11R |

## 5. Rule 5 Adoption Verdicts & Section 4.5 Proposal Criteria

| Hypothesis / Variant | OOS Exp Delta vs Base | OOS Trades (>=100) | Symbols Improved (>2/4) | Verdict |
| --- | --- | ---: | ---: | --- |
| H15 Additive (`ADD_H15_PB`) | -0.19R (+0.10R -> -0.09R) | 776 | 0/4 | **REJECT — KEEP OFF** |
| H16 Additive (`ADD_H16_BR`) | -0.14R (+0.10R -> -0.04R) | 673 | 0/4 | **REJECT — KEEP OFF** |
| H15 + H16 Combined (`COMBINED_ALL`) | -0.19R (+0.10R -> -0.10R) | 1141 | 0/4 | **REJECT — KEEP OFF** |

### Section 4.5 Proposal Criteria — `COMBINED_ALL` (Rolling OOS + Funding)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 1141 | **PASS** |
| Minimum OOS trades per symbol | >= 40 | 242 (BTCUSDT) | **PASS** |
| Pooled OOS net expectancy | >= +0.15R | -0.10R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 0.88 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 169.97R | **FAIL** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | n/a (total R -109.47R <= 0) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 37.5% (27/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | -0.16R / PF 0.80 | **FAIL** |
