# Prompt 17: Setup Grades (`H17`), Causal Exit Options (`H18`), and Portfolio Risk Controls (`H19`) — Rolling Walk-Forward Report

- **Generated:** 2026-12-17T14:52:17.018Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config Hash: `ff2bc460af7a4bb8`)
- **Git Commit:** `00648e2 (dirty)`
- **Dataset:** Cached 20000 candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT × 15m, 1h, 4h = 12 series)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train / 72 OOS slices)
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)

## 1. Hypothesis H17 — Setup Grades (`A+` / `A` / `B`) Separation Verification

Causal classifier `classifySetupGrade` uses only attributes fixed at `formedAt` (`score`, `htfAligned`, `regimeState`, `family`). Below is the grade breakdown across `quality93b` Train and held-out OOS trades:

### H17 Per-Grade Separation Table (OOS + Funding)

| Grade | Split | Count | Win Rate | Avg / Net Exp | Profit Factor | Total R |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| A+ | OOS Test | 178 | 34.3% | +0.10R | 1.19 | +17.17R |
| A | OOS Test | 34 | 35.3% | +0.10R | 1.20 | +3.37R |
| B (lower confidence) | OOS Test | 0 | 0.0% | 0.00R | 0.00 | 0.00R |
| A+ | Train | 770 | 26.1% | -0.12R | 0.79 | -94.36R |
| A | Train | 145 | 25.5% | -0.15R | 0.74 | -22.44R |
| B (lower confidence) | Train | 0 | 0.0% | 0.00R | 0.00 | 0.00R |

- **H17 Filter Verdict (Restricting to `A+` only vs All Grades `BASE`):** OOS Exp `+0.10R` (212 trades) -> `+0.10R` (178 trades), Symbols Improved: `2/4` -> **KEEP AS DISPLAY GRADE ONLY (Rule 5 REJECT for hard filter)** (OOS expectancy did not beat baseline; improved in only 2/4 symbols).

## 2. Hypothesis H18 — Causal Exit Options Comparison (All Default OFF)

### H18A. Train-Only Selection Table (72 Rolling Train Slices · + Funding)

| Rank | ID | Exit Option | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Slices | Total R | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `H18_TIME_STOP_12` | setupTimeStopBars=12 (exit if < +0.5R after 12 bars) | 942 | 26.2% | -0.10R | 0.81 | 112.46R | 24/72 | -94.84R | **TRAIN WINNER** |
| 2 | `H18_PARTIAL_1R_BE` | setupPartial1rBe=true (50% @ +1R -> BE) | 976 | 51.0% | -0.10R | 0.73 | 114.74R | 18/72 | -100.40R | Evaluated |
| 3 | `H18_TIME_STOP_24` | setupTimeStopBars=24 (exit if < +0.5R after 24 bars) | 924 | 26.0% | -0.13R | 0.78 | 142.62R | 24/72 | -117.32R | Evaluated |
| 4 | `BASE` | Baseline (`quality93b`, H18 exits off) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | BASELINE |
| 5 | `H18_TIME_STOP_36` | setupTimeStopBars=36 (exit if < +0.5R after 36 bars) | 916 | 26.3% | -0.13R | 0.77 | 142.67R | 23/72 | -119.83R | Evaluated |
| 6 | `H18_TRAIL_TP1` | setupTrailStructureAfterTp1=true (50% @ TP1 + swing trail) | 914 | 25.9% | -0.15R | 0.74 | 161.50R | 20/72 | -135.94R | Evaluated |

### H18B. Individual Held-Out OOS Comparison (72 Test Slices · + Funding)

| ID | Exit Option | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | 1.5x Stress Exp / PF | Pos Windows | Sym Improved | Rule 5 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |
| `BASE` | Baseline (`quality93b`, H18 exits off) | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 37/72 | — | BASE |
| `H18_PARTIAL_1R_BE` | setupPartial1rBe=true (50% @ +1R -> BE) | 229 | 56.3% | -0.01R | 0.97 | 11.05R | -2.48R | -0.05R / PF 0.85 | 35/72 | 1/4 | REJECT |
| `H18_TRAIL_TP1` | setupTrailStructureAfterTp1=true (50% @ TP1 + swing trail) | 211 | 34.1% | +0.09R | 1.17 | 15.53R | +18.76R | +0.04R / PF 1.08 | 37/72 | 1/4 | REJECT |
| `H18_TIME_STOP_12` | setupTimeStopBars=12 (exit if < +0.5R after 12 bars) | 219 | 33.3% | +0.08R | 1.19 | 13.03R | +18.50R | +0.04R / PF 1.08 | 38/72 | 1/4 | REJECT |
| `H18_TIME_STOP_24` | setupTimeStopBars=24 (exit if < +0.5R after 24 bars) | 214 | 34.6% | +0.09R | 1.19 | 15.34R | +19.75R | +0.05R / PF 1.09 | 37/72 | 2/4 | REJECT |
| `H18_TIME_STOP_36` | setupTimeStopBars=36 (exit if < +0.5R after 36 bars) | 212 | 34.9% | +0.09R | 1.18 | 15.68R | +19.07R | +0.04R / PF 1.08 | 38/72 | 0/4 | REJECT |

- **H18 Verdict (Train Winner `H18_TIME_STOP_12`):** **REJECT — KEEP OFF** (OOS expectancy did not beat baseline; improved in only 1/4 symbols).

## 3. Hypothesis H19 — Portfolio Risk Controls (`simulatePortfolioRisk`)

### H19A. Train-Only Portfolio Simulation Summary (Per-Window Causal Settlement)

| ID | Rule | Train Trades | Win Rate | Train Net Exp | Train Total R | Train Max DD | Return/MaxDD | Status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `H19_BASE` | No Portfolio Caps (off) | 915 | 26.0% | -0.13R | -116.79R | 139.63R | -0.84 | BASELINE |
| `H19_MAX_OPEN_2` | maxSimultaneousOpenTrades=2 | 897 | 26.2% | -0.12R | -110.11R | 132.95R | -0.83 | **TRAIN WINNER** |
| `H19_MAX_OPEN_3` | maxSimultaneousOpenTrades=3 | 915 | 26.0% | -0.13R | -116.79R | 139.63R | -0.84 | Evaluated |
| `H19_MAX_OPEN_4` | maxSimultaneousOpenTrades=4 | 915 | 26.0% | -0.13R | -116.79R | 139.63R | -0.84 | Evaluated |
| `H19_CORR_1` | maxCorrelatedSameDirTrades=1 (>0.8 30d BTC corr) | 889 | 25.2% | -0.14R | -125.51R | 148.34R | -0.85 | Evaluated |
| `H19_CORR_2` | maxCorrelatedSameDirTrades=2 (>0.8 30d BTC corr) | 915 | 26.0% | -0.13R | -116.79R | 139.63R | -0.84 | Evaluated |
| `H19_DAILY_LOSS_2` | dailyLossLimitR=-2R | 911 | 26.1% | -0.13R | -114.35R | 137.19R | -0.83 | Evaluated |
| `H19_DAILY_LOSS_3` | dailyLossLimitR=-3R | 915 | 26.0% | -0.13R | -116.79R | 139.63R | -0.84 | Evaluated |
| `H19_COMBO` | maxOpen=3 + maxCorrSameDir=2 + dailyLoss=-2R | 911 | 26.1% | -0.13R | -114.35R | 137.19R | -0.83 | Evaluated |

### H19B. Held-Out OOS Portfolio Risk Comparison (Chronological Multi-Symbol Timeline)

| ID | Rule | Accepted | Rejected (Open / Corr / Daily) | Win Rate | OOS Net Exp | OOS Total R | OOS Max DD | Return/MaxDD | Daily Sharpe |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `H19_BASE` | No Portfolio Caps (off) | 212 | 0 (0/0/0) | 34.4% | +0.10R | +20.53R | 15.73R | 1.31 | 0.50 |
| `H19_MAX_OPEN_2` | maxSimultaneousOpenTrades=2 | 199 | 13 (13/0/0) | 33.2% | +0.07R | +14.53R | 13.22R | 1.10 | 0.39 |
| `H19_MAX_OPEN_3` | maxSimultaneousOpenTrades=3 | 208 | 4 (4/0/0) | 33.7% | +0.08R | +17.30R | 14.81R | 1.17 | 0.44 |
| `H19_MAX_OPEN_4` | maxSimultaneousOpenTrades=4 | 211 | 1 (1/0/0) | 34.1% | +0.09R | +19.42R | 15.73R | 1.24 | 0.48 |
| `H19_CORR_1` | maxCorrelatedSameDirTrades=1 (>0.8 30d BTC corr) | 188 | 24 (0/24/0) | 31.9% | +0.05R | +10.06R | 15.48R | 0.65 | 0.27 |
| `H19_CORR_2` | maxCorrelatedSameDirTrades=2 (>0.8 30d BTC corr) | 208 | 4 (0/4/0) | 33.7% | +0.08R | +17.14R | 14.81R | 1.16 | 0.44 |
| `H19_DAILY_LOSS_2` | dailyLossLimitR=-2R | 209 | 3 (0/0/3) | 34.4% | +0.10R | +20.78R | 15.48R | 1.34 | 0.51 |
| `H19_DAILY_LOSS_3` | dailyLossLimitR=-3R | 212 | 0 (0/0/0) | 34.4% | +0.10R | +20.53R | 15.73R | 1.31 | 0.50 |
| `H19_COMBO` | maxOpen=3 + maxCorrSameDir=2 + dailyLoss=-2R | 204 | 8 (1/4/3) | 33.3% | +0.08R | +15.32R | 14.57R | 1.05 | 0.40 |

#### H19 Per-Symbol OOS Breakdown (`H19_BASE` vs `H19_MAX_OPEN_2`)

| Symbol | Before (Trades / Exp / R) | After (Trades / Exp / R) | Delta Exp | Improved? |
| --- | --- | --- | ---: | --- |
| BTCUSDT | 45 / -0.02R / -1.01R | 42 / -0.01R / -0.35R | +0.01R | YES |
| ETHUSDT | 50 / +0.01R / +0.31R | 45 / -0.04R / -1.75R | -0.05R | NO |
| SOLUSDT | 55 / +0.23R / +12.42R | 53 / +0.19R / +9.94R | -0.04R | NO |
| BNBUSDT | 62 / +0.14R / +8.82R | 59 / +0.11R / +6.69R | -0.03R | NO |

- **H19 Rule 5 Adoption Gate (`H19_MAX_OPEN_2`):** **REJECT — KEEP OFF** (OOS Exp: +0.10R -> +0.07R, OOS Trades: 199, Max DD: 15.73R -> 13.22R, Symbols Improved: 1/4; OOS expectancy did not beat baseline; improved in only 1/4 symbols).
