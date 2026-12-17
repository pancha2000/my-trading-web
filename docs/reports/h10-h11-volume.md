# Hypotheses H10 & H11: Relative Volume Gate & Causal Volume Profile Inputs — Rolling Walk-Forward Report

- **Generated:** 2026-12-17T14:32:57.842Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config Hash: `a0e20c4fc9ac3798`)
- **Git Commit:** `00648e2 (dirty)`
- **Dataset:** Cached 20000 candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)
- **Grid Sizes:** **5** for H10 (1 base + 4 `setupMinRelVolume` values `{1.0, 1.2, 1.5, 1.8}`); **8** for H11 (1 base + 7 combinations of `setupVpConfluence`/`Score` ∈ `{0, 10, 15, 20}` × `setupAvoidLowVolumeNodeTp` ∈ `{false, true}`)
- **H10 Verdict:** **REJECT — KEEP OFF** (Train Winner `H10_RV15`: OOS Exp +0.10R -> +0.21R, Trades 37, Symbols 2/4)
- **H11 Verdict:** **REJECT — KEEP OFF** (Train Winner `H11_VP_C10`: OOS Exp +0.10R -> +0.08R, Trades 216, Symbols 0/4)

## 1A. H10 Train-Only Grid Results (`setupMinRelVolume` · 72 Rolling Train Slices)

| Rank | ID | Parameters | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `H10_RV15` | minRelVolume=1.5 | 164 | 33.5% | +0.04R | 1.07 | 24.08R | 26/72 | +6.20R | **TRAIN WINNER** |
| 2 | `H10_RV12` | minRelVolume=1.2 | 299 | 29.1% | -0.06R | 0.89 | 43.65R | 27/72 | -17.14R | Qualifies (>Base) |
| 3 | `H10_RV10` | minRelVolume=1.0 | 419 | 27.9% | -0.10R | 0.82 | 70.41R | 28/72 | -41.95R | Qualifies (>Base) |
| 4 | `BASE` | Baseline (`quality93b`, off) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | BASELINE |
| 5 | `H10_RV18` | minRelVolume=1.8 | 71 | 28.2% | -0.17R | 0.69 | 21.55R | 10/72 | -12.24R | Rejected (<100 trades) |

## 1B. H11 Train-Only Grid Results (`setupVpConfluence` & `setupAvoidLowVolumeNodeTp` · 72 Rolling Train Slices)

| Rank | ID | Parameters | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `BASE` | Baseline (`quality93b`, off) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | BASELINE |
| 2 | `H11_VP_C10` | vpConf=true (+10), avoidHvnWall=false | 927 | 25.9% | -0.13R | 0.78 | 141.37R | 23/72 | -119.74R | **TRAIN WINNER** |
| 3 | `H11_VP_C15` | vpConf=true (+15), avoidHvnWall=false | 927 | 25.9% | -0.13R | 0.78 | 141.37R | 23/72 | -119.74R | Below Base |
| 4 | `H11_VP_C20` | vpConf=true (+20), avoidHvnWall=false | 927 | 25.9% | -0.13R | 0.78 | 141.37R | 23/72 | -119.74R | Below Base |
| 5 | `H11_BOTH_C10` | vpConf=true (+10), avoidHvnWall=true | 641 | 25.0% | -0.14R | 0.76 | 102.54R | 20/72 | -88.25R | Below Base |
| 6 | `H11_BOTH_C15` | vpConf=true (+15), avoidHvnWall=true | 641 | 25.0% | -0.14R | 0.76 | 102.54R | 20/72 | -88.25R | Below Base |
| 7 | `H11_BOTH_C20` | vpConf=true (+20), avoidHvnWall=true | 641 | 25.0% | -0.14R | 0.76 | 102.54R | 20/72 | -88.25R | Below Base |
| 8 | `H11_AVOID_HVN` | vpConf=false (+0), avoidHvnWall=true | 633 | 25.0% | -0.14R | 0.76 | 103.54R | 20/72 | -88.05R | Below Base |

## 2. Out-of-Sample Summary (72 Held-Out Test Slices · + Funding)

| ID | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Windows |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `BASE` | Baseline (`off`) | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 37/72 |
| `H10_RV15` | H10 Train Winner | 37 | 43.2% | +0.21R | 1.46 | 5.48R | +7.73R | +0.17R / PF 1.34 | 14/72 |
| `H11_VP_C10` | H11 Train Winner | 216 | 33.8% | +0.08R | 1.15 | 18.37R | +17.07R | +0.03R / PF 1.06 | 36/72 |
| `H11_AVOID_HVN` | H11 Reference | 147 | 33.3% | +0.08R | 1.16 | 15.75R | +11.91R | +0.03R / PF 1.06 | 30/72 |

## 3A. H10 Per-Symbol OOS Breakdown (`BASE` vs `H10_RV15`)

| Symbol | Baseline (Trades / Exp / PF / R) | Winner (Trades / Exp / PF / R) | Delta Exp | Improved? |
| --- | --- | --- | ---: | --- |
| BTCUSDT | 45 / -0.02R / PF 0.96 / -1.01R | 10 / +0.10R / PF 1.23 / +1.00R | +0.12R | YES |
| ETHUSDT | 50 / +0.01R / PF 1.01 / +0.31R | 9 / +0.48R / PF 1.98 / +4.31R | +0.47R | YES |
| SOLUSDT | 55 / +0.23R / PF 1.50 / +12.42R | 8 / +0.19R / PF 1.48 / +1.52R | -0.04R | NO |
| BNBUSDT | 62 / +0.14R / PF 1.29 / +8.82R | 10 / +0.09R / PF 1.18 / +0.90R | -0.05R | NO |

#### Rule 5 Adoption Gate — `H10_RV15` (**REJECT — KEEP OFF**)

| Check | Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled OOS net expectancy improves | > +0.10R | +0.21R | **PASS** |
| Pooled OOS trade count | >= 100 | 37 | **FAIL** |
| Improves in majority of symbols | >= 3 / 4 symbols | 2 / 4 | **FAIL** |

## 3B. H11 Per-Symbol OOS Breakdown (`BASE` vs `H11_VP_C10`)

| Symbol | Baseline (Trades / Exp / PF / R) | Winner (Trades / Exp / PF / R) | Delta Exp | Improved? |
| --- | --- | --- | ---: | --- |
| BTCUSDT | 45 / -0.02R / PF 0.96 / -1.01R | 45 / -0.02R / PF 0.96 / -1.01R | 0.00R | NO |
| ETHUSDT | 50 / +0.01R / PF 1.01 / +0.31R | 53 / -0.05R / PF 0.92 / -2.55R | -0.05R | NO |
| SOLUSDT | 55 / +0.23R / PF 1.50 / +12.42R | 56 / +0.21R / PF 1.47 / +11.82R | -0.01R | NO |
| BNBUSDT | 62 / +0.14R / PF 1.29 / +8.82R | 62 / +0.14R / PF 1.29 / +8.82R | 0.00R | NO |

#### Rule 5 Adoption Gate — `H11_VP_C10` (**REJECT — KEEP OFF**)

| Check | Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled OOS net expectancy improves | > +0.10R | +0.08R | **FAIL** |
| Pooled OOS trade count | >= 100 | 216 | **PASS** |
| Improves in majority of symbols | >= 3 / 4 symbols | 0 / 4 | **FAIL** |

### Section 4.5 Proposal Criteria — H10 Train Winner (`H10_RV15`)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 37 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 8 (SOLUSDT) | **FAIL** |
| Pooled OOS net expectancy | >= +0.15R | +0.21R | **PASS** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.46 | **PASS** |
| Pooled OOS max drawdown | <= 15.0R | 5.48R | **PASS** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 55.8% (ETHUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 19.4% (14/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.17R / PF 1.34 | **PASS** |

### Section 4.5 Proposal Criteria — H11 Train Winner (`H11_VP_C10`)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 216 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 45 (BTCUSDT) | **PASS** |
| Pooled OOS net expectancy | >= +0.15R | +0.08R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.15 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 18.37R | **FAIL** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 69.2% (SOLUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 50.0% (36/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.03R / PF 1.06 | **PASS** |
