# Phase 2 `1h` Deep-Dive Diagnostic (20 Symbols)

- **Date:** 2026-12-18
- **Commit:** `f3ebf5f (dirty)`
- **Base Profile:** `quality93b` (`77e57c1d63c3d033`)
- **Timeframe:** Strictly `1h` (example BTCUSDT span: 2024-09-01..2026-12-13)
- **Universe (20 symbols):** BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, ADAUSDT, DOGEUSDT, AVAXUSDT, LINKUSDT, DOTUSDT, LTCUSDT, ATOMUSDT, NEARUSDT, APTUSDT, ARBUSDT, OPUSDT, SUIUSDT, FILUSDT, INJUSDT, ETCUSDT
- **Windows:** 6 sliding windows per symbol (120 Train / 120 OOS slices total)
- **Realism:** `0.04%` fee/side, `0.01%` major / `0.03%` alt slippage, `2x` stop slippage, gap-through stops, historical 8h funding rates, and `1.5x` cost stress
- **Updated Rule 5 Adoption Guard:** Requires `OOS Trades >= 100`, `OOS Exp > BASE`, `OOS Exp > 0`, `1.5x Stress Exp > 0`, and `>= 11/20` symbols improved.

## 1. Train vs Held-Out OOS Summary (`1h` Only)

| Candidate | Description | Train Trades | Train WR | Train Exp | Train PF | OOS Trades | OOS WR | OOS Exp | OOS PF | OOS Total R | OOS Max DD | 1.5x Stress Exp | 1.5x Stress PF | Pos OOS Win | Symbols Imp | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `BASE_1H` | Baseline (`quality93b` on `1h`) | 1649 | 30.1% | -0.003R | 1.00 | 345 | 33.9% | +0.097R | 1.19 | +33.558R | 20.58R | +0.061R | 1.11 | 58/120 | — | **BASELINE** |
| `H20_WEEKDAY_1H` | Mon–Fri NY (`weekdayOnlyNy`) | 1257 | 29.0% | -0.022R | 0.96 | 262 | 33.6% | +0.100R | 1.20 | +26.217R | 23.02R | +0.065R | 1.12 | 51/120 | 10/20 | **REJECT** |
| `H12_FUNDING_1H` | Causal Funding P90/P10 (30d) | 1574 | 30.1% | +0.002R | 1.00 | 329 | 34.0% | +0.113R | 1.22 | +37.034R | 20.02R | +0.076R | 1.14 | 56/120 | 5/20 | **REJECT** |
| `H20_KILLZONE_1H` | NY/London Kill Zones | 691 | 32.4% | +0.034R | 1.06 | 140 | 42.1% | +0.279R | 1.63 | +39.026R | 6.53R | +0.243R | 1.52 | 45/120 | 14/20 | **ADOPT** |
| `COMBO_KZ_FUND_1H` | Kill Zones + Funding P90/P10 | 659 | 32.9% | +0.045R | 1.09 | 136 | 41.9% | +0.279R | 1.63 | +37.976R | 6.53R | +0.243R | 1.52 | 43/120 | 14/20 | **ADOPT** |
| `COMBO_KZ_WD_1H` | Kill Zones + Weekday NY | 503 | 29.4% | +0.000R | 1.00 | 105 | 41.0% | +0.269R | 1.60 | +28.239R | 9.12R | +0.234R | 1.50 | 37/120 | 13/20 | **ADOPT** |
| `H10_RV12_1H` | Rel Volume >= 1.2x SMA20 | 507 | 32.1% | +0.047R | 1.09 | 95 | 35.8% | +0.115R | 1.23 | +10.927R | 8.38R | +0.081R | 1.16 | 31/120 | 11/20 | **REJECT** |
| `H10_RV15_1H` | Rel Volume >= 1.5x SMA20 | 267 | 36.3% | +0.186R | 1.38 | 46 | 43.5% | +0.312R | 1.70 | +14.361R | 6.31R | +0.282R | 1.60 | 19/120 | 9/20 | **REJECT** |

## 2. Per-Symbol OOS Breakdown (20 Symbols: `BASE_1H` vs `COMBO_KZ_FUND_1H`)

- Top Rule-5-passing `1h` candidate: **`COMBO_KZ_FUND_1H`** (Kill Zones + Funding P90/P10).
- **Individually Positive Symbols (`OOS Exp > 0`):** `BASE_1H` = **11/20**, `COMBO_KZ_FUND_1H` = **14/20**.

| Symbol | Base Trades | Base WR | Base Exp | Base PF | Base Total R | COMBO_KZ_FUND_1H Trades | COMBO_KZ_FUND_1H WR | COMBO_KZ_FUND_1H Exp | COMBO_KZ_FUND_1H PF | COMBO_KZ_FUND_1H Total R | Delta Exp | Improved? |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| BTCUSDT | 14 | 21.4% | -0.072R | 0.87 | -1.007R | 5 | 40.0% | +0.237R | 1.47 | +1.187R | +0.309R | Yes |
| ETHUSDT | 17 | 47.1% | +0.669R | 2.70 | +11.371R | 8 | 75.0% | +1.644R | 9.49 | +13.154R | +0.975R | Yes |
| SOLUSDT | 11 | 45.5% | +0.355R | 1.94 | +3.901R | 2 | 100.0% | +1.182R | n/a, no losses | +2.363R | +0.827R | Yes |
| BNBUSDT | 15 | 40.0% | +0.073R | 1.13 | +1.099R | 4 | 25.0% | -0.308R | 0.51 | -1.233R | -0.381R | No |
| XRPUSDT | 13 | 38.5% | +0.364R | 1.74 | +4.735R | 5 | 40.0% | +0.542R | 2.17 | +2.711R | +0.178R | Yes |
| ADAUSDT | 13 | 38.5% | -0.108R | 0.79 | -1.402R | 4 | 50.0% | +0.057R | 1.12 | +0.227R | +0.165R | Yes |
| DOGEUSDT | 18 | 27.8% | -0.030R | 0.95 | -0.546R | 9 | 33.3% | -0.034R | 0.94 | -0.305R | -0.004R | No |
| AVAXUSDT | 20 | 35.0% | -0.029R | 0.94 | -0.588R | 10 | 50.0% | +0.278R | 1.78 | +2.781R | +0.307R | Yes |
| LINKUSDT | 18 | 27.8% | -0.012R | 0.98 | -0.220R | 7 | 28.6% | -0.109R | 0.79 | -0.765R | -0.097R | No |
| DOTUSDT | 6 | 33.3% | +0.243R | 1.44 | +1.455R | 4 | 25.0% | -0.097R | 0.83 | -0.388R | -0.339R | No |
| LTCUSDT | 23 | 30.4% | -0.022R | 0.96 | -0.505R | 11 | 18.2% | -0.332R | 0.49 | -3.650R | -0.310R | No |
| ATOMUSDT | 21 | 23.8% | -0.178R | 0.69 | -3.748R | 6 | 16.7% | +0.005R | 1.01 | +0.031R | +0.184R | Yes |
| NEARUSDT | 17 | 41.2% | +0.617R | 2.46 | +10.496R | 4 | 75.0% | +1.426R | 6.86 | +5.703R | +0.808R | Yes |
| APTUSDT | 19 | 47.4% | +0.175R | 1.40 | +3.331R | 7 | 57.1% | +0.301R | 1.93 | +2.105R | +0.125R | Yes |
| ARBUSDT | 24 | 33.3% | +0.038R | 1.08 | +0.917R | 9 | 55.6% | +0.412R | 2.24 | +3.711R | +0.374R | Yes |
| OPUSDT | 13 | 38.5% | +0.226R | 1.47 | +2.933R | 6 | 50.0% | +0.408R | 2.00 | +2.449R | +0.182R | Yes |
| SUIUSDT | 24 | 45.8% | +0.406R | 2.04 | +9.746R | 12 | 50.0% | +0.573R | 2.60 | +6.878R | +0.167R | Yes |
| FILUSDT | 19 | 21.1% | -0.149R | 0.74 | -2.833R | 9 | 33.3% | +0.242R | 1.55 | +2.177R | +0.391R | Yes |
| INJUSDT | 18 | 11.1% | -0.411R | 0.40 | -7.402R | 6 | 0.0% | -0.730R | 0.00 | -4.383R | -0.319R | No |
| ETCUSDT | 22 | 36.4% | +0.083R | 1.17 | +1.824R | 8 | 50.0% | +0.403R | 2.12 | +3.223R | +0.320R | Yes |

## 3. Temporal Stability — Quarter-by-Quarter & Month-by-Month OOS Breakdown

- **Positive Quarters:** `BASE_1H` = 4/6, `COMBO_KZ_FUND_1H` = 6/6
- **Positive Months:** `BASE_1H` = 11/17, `COMBO_KZ_FUND_1H` = 12/17

### 3.1 Quarter-by-Quarter OOS (`BASE_1H` vs `COMBO_KZ_FUND_1H`)

| Quarter | Base Trades | Base WR | Base Exp | Base Total R | Base PF | COMBO_KZ_FUND_1H Trades | COMBO_KZ_FUND_1H WR | COMBO_KZ_FUND_1H Exp | COMBO_KZ_FUND_1H Total R | COMBO_KZ_FUND_1H PF |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2025-Q3 | 49 | 34.7% | +0.117R | +5.747R | 1.23 | 18 | 66.7% | +0.833R | +14.990R | 4.17 |
| 2025-Q4 | 76 | 35.5% | +0.096R | +7.325R | 1.19 | 26 | 34.6% | +0.016R | +0.413R | 1.03 |
| 2026-Q1 | 42 | 26.2% | -0.035R | -1.459R | 0.94 | 18 | 33.3% | +0.163R | +2.941R | 1.35 |
| 2026-Q2 | 61 | 29.5% | -0.010R | -0.612R | 0.98 | 24 | 41.7% | +0.474R | +11.370R | 2.01 |
| 2026-Q3 | 78 | 38.5% | +0.201R | +15.700R | 1.43 | 27 | 37.0% | +0.054R | +1.450R | 1.10 |
| 2026-Q4 | 39 | 35.9% | +0.176R | +6.857R | 1.38 | 23 | 43.5% | +0.296R | +6.813R | 1.81 |

### 3.2 Month-by-Month OOS (`BASE_1H` vs `COMBO_KZ_FUND_1H`)

| Month | Base Trades | Base WR | Base Exp | Base Total R | Base PF | Base MaxDD | COMBO_KZ_FUND_1H Trades | COMBO_KZ_FUND_1H WR | COMBO_KZ_FUND_1H Exp | COMBO_KZ_FUND_1H Total R | COMBO_KZ_FUND_1H PF | COMBO_KZ_FUND_1H MaxDD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2025-08 | 20 | 45.0% | +0.454R | +9.081R | 2.08 | 2.60R | 8 | 87.5% | +1.244R | +9.948R | 14.27 | 0.75R |
| 2025-09 | 29 | 27.6% | -0.115R | -3.333R | 0.80 | 5.69R | 10 | 50.0% | +0.504R | +5.042R | 2.27 | 2.54R |
| 2025-10 | 21 | 28.6% | -0.207R | -4.350R | 0.63 | 7.79R | 9 | 22.2% | -0.371R | -3.338R | 0.42 | 4.88R |
| 2025-11 | 27 | 48.1% | +0.386R | +10.429R | 2.02 | 3.07R | 10 | 50.0% | +0.437R | +4.367R | 2.28 | 1.52R |
| 2025-12 | 28 | 28.6% | +0.044R | +1.245R | 1.08 | 7.85R | 7 | 28.6% | -0.088R | -0.616R | 0.86 | 2.98R |
| 2026-01 | 10 | 20.0% | -0.111R | -1.106R | 0.84 | 7.05R | 3 | 0.0% | -0.884R | -2.653R | 0.00 | 2.65R |
| 2026-02 | 19 | 31.6% | +0.043R | +0.814R | 1.08 | 5.47R | 7 | 42.9% | +0.429R | +3.006R | 2.09 | 1.45R |
| 2026-03 | 13 | 23.1% | -0.090R | -1.166R | 0.83 | 4.94R | 8 | 37.5% | +0.324R | +2.589R | 1.85 | 2.45R |
| 2026-04 | 9 | 11.1% | -0.637R | -5.730R | 0.16 | 5.93R | 5 | 20.0% | -0.413R | -2.065R | 0.34 | 3.13R |
| 2026-05 | 25 | 28.0% | +0.051R | +1.274R | 1.09 | 5.53R | 9 | 44.4% | +0.586R | +5.272R | 2.22 | 3.40R |
| 2026-06 | 27 | 37.0% | +0.142R | +3.844R | 1.31 | 5.63R | 10 | 50.0% | +0.816R | +8.163R | 3.15 | 1.73R |
| 2026-07 | 23 | 52.2% | +0.548R | +12.612R | 2.54 | 2.39R | 9 | 44.4% | +0.178R | +1.606R | 1.39 | 3.12R |
| 2026-08 | 31 | 25.8% | -0.124R | -3.829R | 0.79 | 6.16R | 11 | 27.3% | -0.067R | -0.734R | 0.90 | 3.51R |
| 2026-09 | 24 | 41.7% | +0.288R | +6.917R | 1.67 | 7.22R | 7 | 42.9% | +0.082R | +0.577R | 1.20 | 2.32R |
| 2026-10 | 10 | 30.0% | +0.157R | +1.573R | 1.32 | 2.08R | 7 | 42.9% | +0.381R | +2.668R | 2.04 | 1.42R |
| 2026-11 | 14 | 42.9% | +0.337R | +4.713R | 1.83 | 1.94R | 9 | 55.6% | +0.417R | +3.754R | 2.25 | 1.36R |
| 2026-12 | 15 | 33.3% | +0.038R | +0.571R | 1.08 | 3.84R | 7 | 28.6% | +0.056R | +0.390R | 1.14 | 2.34R |

## 4. Multi-Symbol Portfolio Risk Simulation (`1h` OOS Trades Only)

Chronological simulation across 20 symbols with 30d causal BTC log-return correlation (`corr > 0.8`), UTC daily realized loss limits, and max simultaneous open slots:

| Strategy | Portfolio Rule | Accepted | Rejected | Win Rate | Net Exp | Total R | Max DD | Return/MaxDD | Sharpe |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `BASE_1H` | Uncapped (no limits) | 345 | 0 | 33.9% | +0.097R | +33.558R | 20.58R | 1.63 | 0.99 |
| `BASE_1H` | maxSimultaneousOpenTrades=3 | 322 | 23 | 33.9% | +0.092R | +29.658R | 17.48R | 1.70 | 0.92 |
| `BASE_1H` | maxSimultaneousOpenTrades=5 | 341 | 4 | 34.0% | +0.102R | +34.854R | 19.28R | 1.81 | 1.04 |
| `BASE_1H` | maxCorrelatedSameDirTrades=2 (BTC corr > 0.8) | 337 | 8 | 33.5% | +0.093R | +31.278R | 20.63R | 1.52 | 0.95 |
| `BASE_1H` | dailyLossLimitR=-2R | 339 | 6 | 34.2% | +0.101R | +34.402R | 21.70R | 1.58 | 1.02 |
| `BASE_1H` | dailyLossLimitR=-3R | 345 | 0 | 33.9% | +0.097R | +33.558R | 20.58R | 1.63 | 0.99 |
| `BASE_1H` | Combined (maxOpen=3, maxCorr=2, dailyLoss=-2R) | 316 | 29 | 33.5% | +0.082R | +25.964R | 20.05R | 1.30 | 0.83 |
| `BASE_1H` | Combined (maxOpen=5, maxCorr=2, dailyLoss=-3R) | 337 | 8 | 33.5% | +0.093R | +31.278R | 20.63R | 1.52 | 0.95 |
| `COMBO_KZ_FUND_1H` | Uncapped (no limits) | 136 | 0 | 41.9% | +0.279R | +37.976R | 6.53R | 5.81 | 1.83 |
| `COMBO_KZ_FUND_1H` | maxSimultaneousOpenTrades=3 | 134 | 2 | 41.8% | +0.272R | +36.498R | 6.53R | 5.59 | 1.79 |
| `COMBO_KZ_FUND_1H` | maxSimultaneousOpenTrades=5 | 136 | 0 | 41.9% | +0.279R | +37.976R | 6.53R | 5.81 | 1.83 |
| `COMBO_KZ_FUND_1H` | maxCorrelatedSameDirTrades=2 (BTC corr > 0.8) | 135 | 1 | 41.5% | +0.273R | +36.913R | 6.53R | 5.65 | 1.80 |
| `COMBO_KZ_FUND_1H` | dailyLossLimitR=-2R | 136 | 0 | 41.9% | +0.279R | +37.976R | 6.53R | 5.81 | 1.83 |
| `COMBO_KZ_FUND_1H` | dailyLossLimitR=-3R | 136 | 0 | 41.9% | +0.279R | +37.976R | 6.53R | 5.81 | 1.83 |
| `COMBO_KZ_FUND_1H` | Combined (maxOpen=3, maxCorr=2, dailyLoss=-2R) | 133 | 3 | 41.4% | +0.266R | +35.434R | 6.53R | 5.43 | 1.76 |
| `COMBO_KZ_FUND_1H` | Combined (maxOpen=5, maxCorr=2, dailyLoss=-3R) | 135 | 1 | 41.5% | +0.273R | +36.913R | 6.53R | 5.65 | 1.80 |

## 5. Diagnostic Takeaways

- **Rule-5 Passing `1h` Candidates (3):** `COMBO_KZ_FUND_1H` (OOS +0.279R, 1.5x Stress +0.243R, 136 trades, 14/20 symbols); `H20_KILLZONE_1H` (OOS +0.279R, 1.5x Stress +0.243R, 140 trades, 14/20 symbols); `COMBO_KZ_WD_1H` (OOS +0.269R, 1.5x Stress +0.234R, 105 trades, 13/20 symbols).
- **Profile Integrity:** All default `EngineConfig` fields, live scanner rules, and existing strategy profiles remain unchanged.
