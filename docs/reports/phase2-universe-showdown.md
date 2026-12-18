# Phase 2 Final Universe Showdown (20 Symbols)

- **Date:** 2026-12-18
- **Commit:** `f3ebf5f (dirty)`
- **Base Profile:** `quality93b` (`77e57c1d63c3d033`)
- **Universe (20 symbols):** BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT, ADAUSDT, DOGEUSDT, AVAXUSDT, LINKUSDT, DOTUSDT, LTCUSDT, ATOMUSDT, NEARUSDT, APTUSDT, ARBUSDT, OPUSDT, SUIUSDT, FILUSDT, INJUSDT, ETCUSDT
- **Series & Windows:** 60 symbol × timeframe series (`15m`, `1h`, `4h`), 6 sliding windows (40% train / 10% OOS step = 360 OOS slices)
- **Realism:** `0.04%` fee/side, `0.01%` major / `0.03%` alt slippage, `2x` stop slippage, gap-through stops, historical 8h funding rates, and `1.5x` cost stress

## 1. Cached Dataset Coverage

| Symbol | Candles/TF | 15m Start..End | 4h Start..End | Funding Prints |
|---|---:|---|---|---:|
| BTCUSDT | 20000 | 2026-05-19..2026-12-13 | 2019-09-08..2026-12-13 | 7954 |
| ETHUSDT | 20000 | 2026-05-19..2026-12-13 | 2019-11-27..2026-12-13 | 7720 |
| SOLUSDT | 20000 | 2026-05-19..2026-12-13 | 2020-09-14..2026-12-13 | 6919 |
| BNBUSDT | 20000 | 2026-05-19..2026-12-13 | 2020-02-10..2026-12-13 | 7495 |
| XRPUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-01-06..2026-12-18 | 7615 |
| ADAUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-01-31..2026-12-18 | 7575 |
| DOGEUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-07-10..2026-12-18 | 7057 |
| AVAXUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-09-23..2026-12-18 | 6834 |
| LINKUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-01-17..2026-12-18 | 7582 |
| DOTUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-08-22..2026-12-18 | 6934 |
| LTCUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-01-09..2026-12-18 | 7606 |
| ATOMUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-02-07..2026-12-18 | 7521 |
| NEARUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-10-15..2026-12-18 | 6768 |
| APTUSDT | 20000 | 2026-05-24..2026-12-18 | 2022-10-19..2026-12-18 | 4566 |
| ARBUSDT | 20000 | 2026-05-24..2026-12-18 | 2023-03-23..2026-12-18 | 4099 |
| OPUSDT | 20000 | 2026-05-24..2026-12-18 | 2022-06-01..2026-12-18 | 4984 |
| SUIUSDT | 20000 | 2026-05-24..2026-12-18 | 2023-05-03..2026-12-18 | 3975 |
| FILUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-10-16..2026-12-18 | 6763 |
| INJUSDT | 20000 | 2026-05-24..2026-12-18 | 2022-08-17..2026-12-18 | 4755 |
| ETCUSDT | 20000 | 2026-05-24..2026-12-18 | 2020-01-16..2026-12-18 | 7585 |

## 2. Pre-Registered Candidate Showdown (Train vs Held-Out OOS)

> Strict majority threshold for Rule 5 across **20** symbols: **>= 11/20** symbols improved, OOS trades `>= 100`, and pooled OOS net expectancy strictly above `BASE`.

| Candidate | Description | Train Trades | Train WR | Train Exp | Train PF | OOS Trades | OOS WR | OOS Exp | OOS PF | OOS Max DD | 1.5x Stress | Pos OOS Win | Symbols Imp | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `BASE` | Baseline (`quality93b`) | 4579 | 27.0% | -0.109R | 0.81 | 1018 | 28.3% | -0.062R | 0.89 | 79.50R | -0.100R | 136/360 | — | **BASELINE** |
| `H20_WEEKDAY` | Mon–Fri NY (`weekdayOnlyNy`) | 3445 | 27.2% | -0.102R | 0.82 | 767 | 29.5% | -0.032R | 0.94 | 55.41R | -0.070R | 126/360 | 12/20 | **ADOPT** |
| `H12_FUNDING` | Causal Funding P90/P10 (30d) | 4336 | 26.9% | -0.105R | 0.81 | 969 | 28.3% | -0.064R | 0.88 | 74.62R | -0.102R | 132/360 | 12/20 | **REJECT** |
| `H20_KILLZONE` | NY/London Kill Zones | 2088 | 27.5% | -0.104R | 0.81 | 435 | 31.0% | +0.016R | 1.03 | 38.82R | -0.021R | 103/360 | 14/20 | **ADOPT** |
| `H10_RV15` | Rel Volume >= 1.5x SMA20 | 703 | 29.6% | -0.036R | 0.93 | 150 | 30.7% | -0.040R | 0.92 | 24.18R | -0.072R | 44/360 | 10/20 | **REJECT** |
| `COMBO_WD_FUND` | Weekday NY + Funding P90/P10 | 3282 | 27.2% | -0.096R | 0.83 | 733 | 29.3% | -0.038R | 0.93 | 51.93R | -0.075R | 120/360 | 13/20 | **ADOPT** |
| `COMBO_WD_FUND_RV12` | Weekday NY + Funding + RV >= 1.2x | 993 | 27.6% | -0.090R | 0.84 | 215 | 30.7% | -0.047R | 0.91 | 32.17R | -0.082R | 57/360 | 9/20 | **REJECT** |
| `COMBO_KZ_FUND` | Kill Zones + Funding P90/P10 | 1974 | 27.3% | -0.106R | 0.81 | 413 | 31.0% | +0.012R | 1.02 | 37.45R | -0.025R | 96/360 | 12/20 | **ADOPT** |

## 3. Per-Timeframe OOS Breakdown (`15m` / `1h` / `4h`)

| Candidate | 15m Trades | 15m Exp | 15m PF | 1h Trades | 1h Exp | 1h PF | 4h Trades | 4h Exp | 4h PF |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `BASE` | 308 | -0.253R | 0.61 | 345 | +0.097R | 1.19 | 365 | -0.050R | 0.90 |
| `H20_WEEKDAY` | 240 | -0.220R | 0.65 | 262 | +0.100R | 1.20 | 265 | +0.008R | 1.02 |
| `H12_FUNDING` | 282 | -0.273R | 0.58 | 329 | +0.113R | 1.22 | 358 | -0.063R | 0.88 |
| `H20_KILLZONE` | 133 | -0.277R | 0.58 | 140 | +0.279R | 1.63 | 162 | +0.029R | 1.06 |
| `H10_RV15` | 40 | -0.464R | 0.35 | 46 | +0.312R | 1.70 | 64 | -0.028R | 0.94 |
| `COMBO_WD_FUND` | 219 | -0.249R | 0.61 | 254 | +0.106R | 1.21 | 260 | -0.001R | 1.00 |
| `COMBO_WD_FUND_RV12` | 57 | -0.363R | 0.47 | 66 | +0.101R | 1.20 | 92 | +0.042R | 1.09 |
| `COMBO_KZ_FUND` | 121 | -0.287R | 0.57 | 136 | +0.279R | 1.63 | 156 | +0.012R | 1.02 |

## 4. Per-Symbol OOS Comparison (`H20_KILLZONE` vs `BASE`)

Comparing top Rule-5-passing candidate **`H20_KILLZONE`** (NY/London Kill Zones) against `BASE`:

| Symbol | Base Trades | Base WR | Base Exp | Base PF | H20_KILLZONE Trades | H20_KILLZONE WR | H20_KILLZONE Exp | H20_KILLZONE PF | Delta Exp | Improved? |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| BTCUSDT | 44 | 27.3% | -0.046R | 0.92 | 21 | 42.9% | +0.280R | 1.63 | +0.326R | Yes |
| ETHUSDT | 47 | 27.7% | -0.006R | 0.99 | 22 | 40.9% | +0.421R | 1.92 | +0.427R | Yes |
| SOLUSDT | 51 | 43.1% | +0.216R | 1.49 | 21 | 52.4% | +0.394R | 2.10 | +0.178R | Yes |
| BNBUSDT | 60 | 36.7% | +0.111R | 1.23 | 30 | 26.7% | -0.136R | 0.75 | -0.247R | No |
| XRPUSDT | 52 | 17.3% | -0.314R | 0.51 | 25 | 16.0% | -0.311R | 0.49 | +0.003R | Yes |
| ADAUSDT | 47 | 31.9% | -0.011R | 0.98 | 18 | 33.3% | +0.145R | 1.28 | +0.156R | Yes |
| DOGEUSDT | 55 | 21.8% | -0.272R | 0.57 | 23 | 21.7% | -0.302R | 0.55 | -0.030R | No |
| AVAXUSDT | 54 | 31.5% | -0.013R | 0.98 | 29 | 41.4% | +0.245R | 1.54 | +0.258R | Yes |
| LINKUSDT | 47 | 23.4% | -0.172R | 0.69 | 16 | 25.0% | -0.058R | 0.89 | +0.113R | Yes |
| DOTUSDT | 43 | 27.9% | -0.069R | 0.87 | 19 | 26.3% | -0.088R | 0.84 | -0.018R | No |
| LTCUSDT | 60 | 21.7% | -0.245R | 0.60 | 25 | 16.0% | -0.259R | 0.58 | -0.014R | No |
| ATOMUSDT | 65 | 23.1% | -0.248R | 0.61 | 26 | 26.9% | -0.099R | 0.83 | +0.149R | Yes |
| NEARUSDT | 48 | 31.3% | +0.171R | 1.34 | 19 | 36.8% | +0.201R | 1.45 | +0.029R | Yes |
| APTUSDT | 55 | 32.7% | -0.089R | 0.83 | 21 | 23.8% | -0.332R | 0.45 | -0.243R | No |
| ARBUSDT | 48 | 29.2% | +0.041R | 1.08 | 22 | 31.8% | -0.110R | 0.78 | -0.151R | No |
| OPUSDT | 39 | 23.1% | -0.213R | 0.65 | 17 | 29.4% | -0.038R | 0.93 | +0.175R | Yes |
| SUIUSDT | 38 | 34.2% | +0.094R | 1.19 | 19 | 36.8% | +0.209R | 1.47 | +0.114R | Yes |
| FILUSDT | 56 | 21.4% | -0.224R | 0.62 | 23 | 26.1% | -0.062R | 0.88 | +0.162R | Yes |
| INJUSDT | 42 | 21.4% | -0.145R | 0.76 | 14 | 21.4% | -0.096R | 0.84 | +0.049R | Yes |
| ETCUSDT | 67 | 37.3% | +0.211R | 1.44 | 25 | 44.0% | +0.367R | 1.85 | +0.156R | Yes |

## 5. Multi-Symbol Portfolio Risk Simulation (H19 on OOS Setups)

Evaluated chronologically across all 20 symbols with 30d causal BTC log-return correlation (`corr > 0.8`), UTC daily realized loss limit, and max open trade slots:

| Strategy | Portfolio Rule | Accepted | Rejected | Win Rate | Net Exp | Total R | Max DD | Return/MaxDD | Sharpe |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `BASE` | Uncapped (no portfolio limits) | 1018 | 0 | 28.3% | -0.062R | -62.877R | 79.50R | -0.79 | -0.62 |
| `BASE` | maxSimultaneousOpenTrades=3 | 720 | 298 | 27.4% | -0.086R | -62.111R | 63.85R | -0.97 | -0.84 |
| `BASE` | maxSimultaneousOpenTrades=5 | 916 | 102 | 28.2% | -0.075R | -68.453R | 76.07R | -0.90 | -0.76 |
| `BASE` | maxCorrelatedSameDirTrades=2 (BTC corr > 0.8) | 970 | 48 | 27.7% | -0.073R | -70.645R | 77.65R | -0.91 | -0.73 |
| `BASE` | dailyLossLimitR=-2R | 931 | 87 | 28.4% | -0.055R | -51.515R | 64.04R | -0.80 | -0.56 |
| `BASE` | dailyLossLimitR=-3R | 970 | 48 | 28.0% | -0.067R | -65.034R | 76.12R | -0.85 | -0.69 |
| `BASE` | Combined (maxOpen=3, maxCorr=2, dailyLoss=-2R) | 682 | 336 | 27.6% | -0.075R | -51.447R | 54.61R | -0.94 | -0.74 |
| `BASE` | Combined (maxOpen=5, maxCorr=2, dailyLoss=-3R) | 861 | 157 | 27.5% | -0.084R | -72.503R | 83.15R | -0.87 | -0.86 |
| `H20_KILLZONE` | Uncapped (no portfolio limits) | 435 | 0 | 31.0% | +0.016R | +6.825R | 38.82R | 0.18 | 0.11 |
| `H20_KILLZONE` | maxSimultaneousOpenTrades=3 | 379 | 56 | 30.1% | +0.003R | +1.252R | 36.16R | 0.03 | 0.02 |
| `H20_KILLZONE` | maxSimultaneousOpenTrades=5 | 427 | 8 | 31.1% | +0.022R | +9.397R | 37.07R | 0.25 | 0.16 |
| `H20_KILLZONE` | maxCorrelatedSameDirTrades=2 (BTC corr > 0.8) | 426 | 9 | 30.5% | +0.008R | +3.434R | 37.74R | 0.09 | 0.06 |
| `H20_KILLZONE` | dailyLossLimitR=-2R | 423 | 12 | 29.8% | -0.013R | -5.414R | 43.82R | -0.12 | -0.09 |
| `H20_KILLZONE` | dailyLossLimitR=-3R | 427 | 8 | 30.0% | -0.008R | -3.291R | 41.70R | -0.08 | -0.06 |
| `H20_KILLZONE` | Combined (maxOpen=3, maxCorr=2, dailyLoss=-2R) | 374 | 61 | 29.9% | -0.000R | -0.096R | 37.50R | -0.00 | -0.00 |
| `H20_KILLZONE` | Combined (maxOpen=5, maxCorr=2, dailyLoss=-3R) | 419 | 16 | 31.0% | +0.021R | +8.812R | 35.36R | 0.25 | 0.15 |

## 6. Final Verdict Summary

- **Rule-5 Passing Candidates (4):** `H20_KILLZONE` (OOS +0.016R, 435 trades, 14/20 symbols); `COMBO_KZ_FUND` (OOS +0.012R, 413 trades, 12/20 symbols); `H20_WEEKDAY` (OOS -0.032R, 767 trades, 12/20 symbols); `COMBO_WD_FUND` (OOS -0.038R, 733 trades, 13/20 symbols).
- **Top Ranked Candidate:** `H20_KILLZONE` — NY/London Kill Zones (**ADOPT**).
- **Profile Integrity:** All default `EngineConfig` fields and existing strategy profiles remain unchanged pending explicit adoption decision.
