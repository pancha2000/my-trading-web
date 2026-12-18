# Prompt 14 Evaluation Report — Derivatives History, Causal Funding Percentile (H12) & OI Crowding (H13)

- **Date:** 2026-12-17
- **Commit:** `f3ebf5f (dirty)`
- **Base Profile:** `quality93b` (`77e57c1d63c3d033`)
- **Dataset:** 12 cached datasets (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT × 15m, 1h, 4h, 20,000 bars each) + cached 8h funding history
- **Evaluation Design:** 72 rolling Train slices (40% train) & 72 disjoint OOS Test slices (10% step), full fees + tiered slippage + 2x stop slippage + historical funding costs

## 1. Public Binance Futures Data History Audit

### 1.1 Cached Historical Candle & Funding Coverage

| Symbol | 4h Window Start | 4h Window End | Funding Prints | Funding Min UTC | Funding Max UTC | Matches Candle Span? |
|---|---|---|---:|---|---|---|
| BTCUSDT | 2019-09-08 | 2026-12-13 | 7954 | 2019-09-10 | 2026-12-13 | Partial |
| ETHUSDT | 2019-11-27 | 2026-12-13 | 7720 | 2019-11-27 | 2026-12-13 | Yes |
| SOLUSDT | 2020-09-14 | 2026-12-13 | 6919 | 2020-09-14 | 2026-12-13 | Yes |
| BNBUSDT | 2020-02-10 | 2026-12-13 | 7495 | 2020-02-10 | 2026-12-13 | Yes |

### 1.2 Open Interest & Long/Short Ratio Endpoint Retention

Binance USDT-M `/futures/data/*` endpoints (`openInterestHist`, `globalLongShortAccountRatio`, `topLongShortPositionRatio`) only serve a short rolling retention window (~30 days via public unauthenticated API, regardless of `period`), unlike `/fapi/v1/fundingRate` which retains multi-year history from perpetual launch. Note: this sandbox environment blocks external network access, so live probes returned `unavailable` and `.cache/backtest/` holds only historical `*_funding.json` series (6,919–7,954 prints per symbol).

| Endpoint | Probe Status | Points | Observed Range | Span (Days) |
|---|---|---:|---|---:|
| Open Interest Hist (1h, limit=500) | unavailable (fetch failed) | 0 | n/a .. n/a | 0.0 |
| Open Interest Hist (1d, limit=500) | unavailable (fetch failed) | 0 | n/a .. n/a | 0.0 |
| Global L/S Ratio (1h, limit=500) | unavailable (fetch failed) | 0 | n/a .. n/a | 0.0 |
| Top Trader L/S Ratio (1h, limit=500) | unavailable (fetch failed) | 0 | n/a .. n/a | 0.0 |

## 2. H12 — Causal Funding Rate Percentile Crowding Filter (Train Selection Across 72 Slices)

- **Rule Tested:** When `setupCrowdingFilter = "funding_only"`, compute trailing mid-rank percentile of closed `fundingTime <= formedAt` prints over `setupCrowdingFundingWindowDays` (14d or 30d). Block **longs** when percentile `> P_hi` and block **shorts** when percentile `< P_lo`.
- **Grid Size:** 9 variants (1 Baseline + 2 window lengths × 4 `P_hi/P_lo` bands).

| Variant | Filter Rule | Train Trades | Δ Blocked (Crowding) | Win Rate | Net Expectancy | Profit Factor | Max DD | Pos Train Win |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| BASE | Baseline (`quality93b`, crowding=off) | 915 | +0 | 26.0% | -0.128R | 0.78 | 139.63R | 23/72 |
| H12_W14_P80 | funding_only (14d, P80/P20) | 797 | +923 | 26.7% | -0.126R | 0.78 | 118.17R | 20/72 |
| H12_W14_P85 | funding_only (14d, P85/P15) | 841 | +634 | 26.8% | -0.113R | 0.80 | 117.31R | 23/72 |
| H12_W14_P90 | funding_only (14d, P90/P10) | 853 | +498 | 26.6% | -0.108R | 0.81 | 113.95R | 24/72 |
| H12_W14_P95 | funding_only (14d, P95/P5) | 879 | +263 | 26.8% | -0.107R | 0.81 | 114.74R | 24/72 |
| H12_W30_P80 | funding_only (30d, P80/P20) | 774 | +954 | 26.5% | -0.127R | 0.78 | 116.75R | 22/72 |
| H12_W30_P85 | funding_only (30d, P85/P15) | 819 | +709 | 27.0% | -0.106R | 0.82 | 105.25R | 25/72 |
| H12_W30_P90 | funding_only (30d, P90/P10) | 857 | +388 | 27.1% | -0.099R | 0.83 | 105.33R | 26/72 |
| H12_W30_P95 | funding_only (30d, P95/P5) | 888 | +195 | 26.5% | -0.117R | 0.80 | 121.67R | 22/72 |

## 3. H12 Out-of-Sample Evaluation & Rule 5 Verdict

- **Train-Selected Candidate:** `H12_W30_P90` (funding_only (30d, P90/P10))

| Configuration | OOS Trades | Δ Blocked (Crowding) | Win Rate | Net Expectancy | Profit Factor | Max DD | 1.5x Stress Exp | Pos OOS Win | Top-5 Share |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| BASE (`quality93b`, off) | 212 | +0 | 34.4% | +0.097R | 1.19 | 15.73R | +0.051R | 37/72 | 13.0% |
| H12_W30_P90 | 204 | +69 | 34.8% | +0.104R | 1.21 | 14.32R | +0.059R | 38/72 | 13.4% |

### Per-Symbol OOS Comparison (H12_W30_P90 vs Baseline)

| Symbol | Base Trades | Base Exp | Candidate Trades | Candidate Exp | Improved? |
|---|---:|---:|---:|---:|---|
| BTCUSDT | 45 | -0.022R | 42 | -0.017R | Yes |
| ETHUSDT | 50 | +0.006R | 49 | +0.018R | Yes |
| SOLUSDT | 55 | +0.226R | 54 | +0.245R | Yes |
| BNBUSDT | 62 | +0.142R | 59 | +0.134R | No |

### Rule 5 Verdict for H12

- Pooled OOS Net Expectancy improved? **YES** (+0.104R vs +0.097R)
- Pooled OOS Trades >= 100? **YES** (204 trades)
- Improved in majority of symbols? **YES** (3/4 symbols)
- **H12 Verdict:** **ADOPT**

## 4. H13 — Open Interest Change Filter Status (Honest Data-Limit Assessment)

- **Why Multi-Year Walk-Forward Is Not Possible:** Public Binance `/futures/data/openInterestHist` only retains ~30 days of historical prints on unauthenticated endpoints, whereas our 20k `15m`/`1h`/`4h` datasets span ~208 days (`15m`) to ~3,000+ days (`4h`), covering multi-year train/OOS slices where 0% real OI history exists.
- **Implementation Status:** Causal OI gating (`setupCrowdingFilter = "funding_and_oi"`, `setupCrowdingOiMode = "confirm_rising" | "block_falling"`, `setupCrowdingOiLookbackBars`) and SQLite persistence (`GET /api/derivatives/open-interest`, `/api/derivatives/global-long-short`, `/api/derivatives/top-long-short`) are implemented and fail open whenever `ts <= formedAt` history is unavailable.
- **Diagnostic Sanity Check Only (BTCUSDT 1h last 2,500 bars, synthetic causal OI curve — NOT OOS proof):** `off` = 1 trades | `block_falling (lb=4)` = 0 trades (+11 OI-blocked) | `confirm_rising (lb=4)` = 0 trades (+11 OI-blocked).
- **H13 Verdict:** **DEFERRED / INSUFFICIENT HISTORY — KEEP OFF** (accumulate SQLite history forward via the cached endpoints before re-evaluating once >= 6–12 months of real OI series exists).
