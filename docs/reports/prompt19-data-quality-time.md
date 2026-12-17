# Prompt 19: Kline Data Quality Audit, Shock/News Blackouts & NY Time Expectancy (`H20`) — Report

- **Generated:** 2026-12-17T15:05:48.897Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config Hash: `22eaee835f6c6674`)
- **Git Commit:** `00648e2 (dirty)`
- **Dataset:** Cached 20000 candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT × 15m, 1h, 4h = 12 series + 8 HTF caches)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train / 72 OOS slices)
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)
- **H20 Verdict (Train Winner `H20_WEEKDAY`):** **ADOPT** (passed all Rule 5 criteria)

## 1. Kline Data Quality Audit (`validateCandleSeriesQuality`)

| Dataset | Candles | Gaps | Max Gap (Bars) | Duplicates | Non-Monotonic | Zero-Vol Bars | Max Flat Run | Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| BTCUSDT 15m | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BTCUSDT 1h | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BTCUSDT 4h | 15917 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BTCUSDT 4h (HTF) | 5099 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BTCUSDT 1d (HTF) | 2653 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| ETHUSDT 15m | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| ETHUSDT 1h | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| ETHUSDT 4h | 15440 | 0 | 0 | 0 | 0 | 0 | 1 | PASS |
| ETHUSDT 4h (HTF) | 5099 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| ETHUSDT 1d (HTF) | 2573 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| SOLUSDT 15m | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| SOLUSDT 1h | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| SOLUSDT 4h | 13688 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| SOLUSDT 4h (HTF) | 5099 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| SOLUSDT 1d (HTF) | 2281 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BNBUSDT 15m | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BNBUSDT 1h | 20000 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BNBUSDT 4h | 14989 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BNBUSDT 4h (HTF) | 5099 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |
| BNBUSDT 1d (HTF) | 2498 | 0 | 0 | 0 | 0 | 0 | 0 | PASS |

## 2. NY Hour (`00–23 America/New_York`, DST-Aware) Expectancy (`quality93b`)

| NY Hour (ET) | Train Trades | Train WR | Train Net Exp | Train PF | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Total R |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 00:00 ET | 42 | 33.3% | +0.00R | 1.01 | 17 | 23.5% | -0.21R | 0.67 | -3.52R |
| 01:00 ET | 6 | 50.0% | +0.30R | 1.98 | 2 | 0.0% | -0.62R | 0.00 | -1.24R |
| 02:00 ET | 23 | 17.4% | -0.50R | 0.41 | 4 | 50.0% | +0.34R | 1.65 | +1.36R |
| 03:00 ET | 44 | 29.5% | +0.11R | 1.23 | 8 | 62.5% | +0.95R | 4.99 | +7.60R |
| 04:00 ET | 68 | 25.0% | -0.01R | 0.98 | 15 | 40.0% | +0.48R | 2.07 | +7.18R |
| 05:00 ET | 25 | 52.0% | +0.47R | 2.28 | 5 | 60.0% | +0.60R | 2.53 | +2.99R |
| 06:00 ET | 28 | 21.4% | -0.34R | 0.49 | 4 | 25.0% | -0.44R | 0.39 | -1.74R |
| 07:00 ET | 30 | 43.3% | +0.25R | 1.56 | 9 | 66.7% | +0.78R | 3.99 | +6.98R |
| 08:00 ET | 52 | 11.5% | -0.50R | 0.26 | 11 | 9.1% | -0.59R | 0.14 | -6.44R |
| 09:00 ET | 28 | 14.3% | -0.46R | 0.25 | 5 | 60.0% | +0.63R | 3.22 | +3.16R |
| 10:00 ET | 15 | 0.0% | -0.85R | 0.00 | 4 | 0.0% | -0.96R | 0.00 | -3.85R |
| 11:00 ET | 53 | 41.5% | +0.30R | 1.72 | 15 | 46.7% | +0.39R | 2.03 | +5.88R |
| 12:00 ET | 66 | 34.8% | +0.01R | 1.03 | 14 | 57.1% | +0.51R | 2.71 | +7.15R |
| 13:00 ET | 35 | 37.1% | -0.00R | 0.99 | 8 | 50.0% | +0.27R | 1.81 | +2.17R |
| 14:00 ET | 28 | 42.9% | +0.61R | 2.34 | 6 | 66.7% | +1.27R | 5.52 | +7.63R |
| 15:00 ET | 29 | 31.0% | +0.10R | 1.19 | 5 | 20.0% | -0.17R | 0.75 | -0.83R |
| 16:00 ET | 71 | 7.0% | -0.52R | 0.26 | 20 | 15.0% | -0.30R | 0.54 | -5.93R |
| 17:00 ET | 27 | 14.8% | -0.55R | 0.21 | 4 | 25.0% | -0.32R | 0.43 | -1.27R |
| 18:00 ET | 28 | 17.9% | -0.46R | 0.33 | 7 | 28.6% | -0.24R | 0.59 | -1.68R |
| 19:00 ET | 55 | 16.4% | -0.54R | 0.25 | 11 | 27.3% | -0.27R | 0.52 | -2.94R |
| 20:00 ET | 58 | 37.9% | +0.32R | 1.68 | 15 | 33.3% | +0.31R | 1.72 | +4.72R |
| 21:00 ET | 28 | 17.9% | -0.37R | 0.44 | 8 | 25.0% | -0.19R | 0.70 | -1.53R |
| 22:00 ET | 35 | 22.9% | -0.30R | 0.52 | 8 | 12.5% | -0.40R | 0.43 | -3.19R |
| 23:00 ET | 41 | 19.5% | -0.22R | 0.68 | 7 | 14.3% | -0.30R | 0.57 | -2.11R |

## 3. Trading Session & Kill-Zone Verification (`quality93b`)

| Session / Kill-Zone Bucket | Train Trades | Train WR | Train Net Exp | Train PF | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Total R |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Asia / Rollover (18-01 ET) | 293 | 25.3% | -0.18R | 0.71 | 75 | 24.0% | -0.15R | 0.74 | -11.50R |
| London Pre-NY (02-06 ET) | 188 | 28.2% | -0.03R | 0.95 | 36 | 47.2% | +0.48R | 2.12 | +17.39R |
| NY AM & Lon Close (07-11 ET) | 178 | 25.3% | -0.16R | 0.72 | 44 | 38.6% | +0.13R | 1.27 | +5.72R |
| NY PM (12-17 ET) | 256 | 25.8% | -0.12R | 0.79 | 57 | 36.8% | +0.16R | 1.33 | +8.92R |
| In Kill Zone | 313 | 25.2% | -0.12R | 0.80 | 71 | 42.3% | +0.31R | 1.69 | +21.87R |
| Outside Kill Zone | 602 | 26.4% | -0.13R | 0.77 | 141 | 30.5% | -0.01R | 0.98 | -1.34R |

## 4. Day-of-Week (`Mon–Sun`, NY Time) Expectancy (`quality93b`)

| Day (ET) | Train Trades | Train WR | Train Net Exp | Train PF | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Total R |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mon | 160 | 21.3% | -0.18R | 0.69 | 36 | 33.3% | +0.10R | 1.21 | +3.71R |
| Tue | 165 | 37.0% | +0.16R | 1.33 | 36 | 38.9% | +0.27R | 1.58 | +9.59R |
| Wed | 143 | 27.3% | -0.06R | 0.90 | 29 | 41.4% | +0.36R | 1.75 | +10.58R |
| Thu | 124 | 33.1% | -0.11R | 0.79 | 30 | 50.0% | +0.24R | 1.60 | +7.21R |
| Fri | 143 | 17.5% | -0.34R | 0.49 | 33 | 24.2% | -0.13R | 0.79 | -4.16R |
| Sat | 75 | 14.7% | -0.33R | 0.50 | 21 | 28.6% | -0.08R | 0.87 | -1.65R |
| Sun | 105 | 25.7% | -0.17R | 0.68 | 27 | 22.2% | -0.18R | 0.68 | -4.76R |

## 5. Hypothesis H20: Shock Blackout & Time-Filter Evaluation

### 5A. Train-Only Selection Table (72 Rolling Train Slices · + Funding)

| Rank | ID | Variant | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Slices | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `H20_WEEKDAY` | Weekday-only (Mon-Fri NY) | 735 | 27.2% | -0.10R | 0.83 | 102.32R | 23/72 | **TRAIN WINNER** |
| 2 | `H20_SB_30_4` | shockBlackout=3.0x ATR x 4 bars | 900 | 26.2% | -0.12R | 0.79 | 135.41R | 24/72 | Evaluated |
| 3 | `BASE` | Baseline (`quality93b`, off) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | BASELINE |
| 4 | `H20_SB_35_2` | shockBlackout=3.5x ATR x 2 bars | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | Evaluated |
| 5 | `H20_SB_35_4` | shockBlackout=3.5x ATR x 4 bars | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | Evaluated |
| 6 | `H20_SB_30_2` | shockBlackout=3.0x ATR x 2 bars | 907 | 26.0% | -0.13R | 0.78 | 139.93R | 23/72 | Evaluated |
| 7 | `H20_KILLZONE` | requireKillZone=true (NY/London KZ) | 426 | 24.9% | -0.14R | 0.76 | 74.43R | 27/72 | Evaluated |
| 8 | `H20_SB_25_4` | shockBlackout=2.5x ATR x 4 bars | 875 | 25.7% | -0.14R | 0.76 | 147.55R | 20/72 | Evaluated |
| 9 | `H20_SB_25_2` | shockBlackout=2.5x ATR x 2 bars | 888 | 25.6% | -0.15R | 0.75 | 153.11R | 19/72 | Evaluated |

### 5B. Held-Out OOS Comparison (72 Test Slices · + Funding)

| ID | Variant | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | 1.5x Stress Exp / PF | Sym Improved | Rule 5 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| `BASE` | Baseline (`quality93b`, off) | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | — | BASE |
| `H20_WEEKDAY` | Weekday-only (Mon-Fri NY) | 164 | 37.2% | +0.16R | 1.34 | 11.17R | +26.94R | +0.12R / PF 1.23 | 3/4 | **ADOPT** |
| `H20_SB_25_2` | shockBlackout=2.5x ATR x 2 bars | 205 | 33.7% | +0.06R | 1.12 | 20.57R | +12.56R | +0.01R / PF 1.03 | 1/4 | REJECT |
| `H20_SB_25_4` | shockBlackout=2.5x ATR x 4 bars | 202 | 34.2% | +0.08R | 1.15 | 20.01R | +15.28R | +0.03R / PF 1.05 | 1/4 | REJECT |
| `H20_SB_30_2` | shockBlackout=3.0x ATR x 2 bars | 208 | 34.1% | +0.09R | 1.17 | 18.25R | +18.27R | +0.04R / PF 1.08 | 1/4 | REJECT |
| `H20_SB_30_4` | shockBlackout=3.0x ATR x 4 bars | 206 | 34.5% | +0.10R | 1.19 | 17.69R | +20.05R | +0.05R / PF 1.09 | 1/4 | REJECT |
| `H20_SB_35_2` | shockBlackout=3.5x ATR x 2 bars | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 0/4 | REJECT |
| `H20_SB_35_4` | shockBlackout=3.5x ATR x 4 bars | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 0/4 | REJECT |
| `H20_KILLZONE` | requireKillZone=true (NY/London KZ) | 98 | 39.8% | +0.24R | 1.51 | 9.32R | +23.10R | +0.19R / PF 1.40 | 3/4 | REJECT |

### 5C. Per-Symbol OOS Comparison (`BASE` vs `H20_WEEKDAY`)

| Symbol | Baseline (Trades / Exp / PF / R) | Winner (Trades / Exp / PF / R) | Delta Exp | Improved? |
| --- | --- | --- | ---: | --- |
| BTCUSDT | 45 / -0.02R / PF 0.96 / -1.01R | 37 / +0.10R / PF 1.20 / +3.87R | +0.13R | YES |
| ETHUSDT | 50 / +0.01R / PF 1.01 / +0.31R | 37 / +0.06R / PF 1.12 / +2.37R | +0.06R | YES |
| SOLUSDT | 55 / +0.23R / PF 1.50 / +12.42R | 44 / +0.22R / PF 1.49 / +9.53R | -0.01R | NO |
| BNBUSDT | 62 / +0.14R / PF 1.29 / +8.82R | 46 / +0.24R / PF 1.53 / +11.16R | +0.10R | YES |

### Rule 5 Verdict (`H20_WEEKDAY`): **ADOPT** (passed all Rule 5 criteria)
