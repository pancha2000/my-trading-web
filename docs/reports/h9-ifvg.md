# Hypothesis H9: IFVG as POI / Confluence (`setupUseIfvgPoi` & `setupIfvgConfluenceScore`) — Rolling Walk-Forward Report

- **Generated:** 2026-12-17T14:19:01.767Z
- **Anchor Profile (Unmodified):** `quality93b` (Quality 9.3b, Config Hash: `08960adb02f26fcd`)
- **Git Commit:** `00648e2 (dirty)`
- **Dataset:** Cached 20000 candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)
- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)
- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)
- **Grid Size:** **8** combinations (`setupUseIfvgPoi` ∈ `{false, true}` × `setupIfvgConfluenceScore` ∈ `{0, 10, 15, 20}`)
- **Verdict:** **REJECT — KEEP OFF** (OOS Exp: +0.10R -> +0.10R, OOS Trades: 233, Symbols Improved: 2/4)

## 1. Train-Only Grid Results (72 Rolling Train Slices · Pooled + Funding)

| Rank | ID | Parameters | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | `H9_POI_CONF10` | useIfvgPoi=true, confScore=+10 | 980 | 26.9% | -0.10R | 0.83 | 119.98R | 24/72 | -93.64R | **TRAIN WINNER** |
| 2 | `H9_POI_CONF15` | useIfvgPoi=true, confScore=+15 | 980 | 26.9% | -0.10R | 0.83 | 119.98R | 24/72 | -93.64R | Qualifies (>Base) |
| 3 | `H9_POI_CONF20` | useIfvgPoi=true, confScore=+20 | 980 | 26.9% | -0.10R | 0.83 | 119.98R | 24/72 | -93.64R | Qualifies (>Base) |
| 4 | `H9_POI_CONF0` | useIfvgPoi=true, confScore=+0 | 953 | 26.7% | -0.11R | 0.81 | 126.11R | 24/72 | -103.68R | Qualifies (>Base) |
| 5 | `BASE` | Baseline (`quality93b`, useIfvgPoi=false, confScore=0) | 915 | 26.0% | -0.13R | 0.78 | 139.63R | 23/72 | -116.79R | BASELINE |
| 6 | `H9_NOPOI_CONF10` | useIfvgPoi=false, confScore=+10 | 920 | 26.0% | -0.13R | 0.78 | 141.01R | 23/72 | -118.18R | Below Base |
| 7 | `H9_NOPOI_CONF15` | useIfvgPoi=false, confScore=+15 | 920 | 26.0% | -0.13R | 0.78 | 141.01R | 23/72 | -118.18R | Below Base |
| 8 | `H9_NOPOI_CONF20` | useIfvgPoi=false, confScore=+20 | 920 | 26.0% | -0.13R | 0.78 | 141.01R | 23/72 | -118.18R | Below Base |

## 2. Out-of-Sample Summary (72 Held-Out Test Slices · + Funding)

| ID | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Windows |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| `BASE` | Baseline (`off`) | 212 | 34.4% | +0.10R | 1.19 | 15.73R | +20.53R | +0.05R / PF 1.10 | 37/72 |
| `H9_POI_CONF10` | Train-Selected Winner | 233 | 33.5% | +0.10R | 1.20 | 18.07R | +23.33R | +0.05R / PF 1.10 | 39/72 |
| `H9_POI_CONF0` | IFVG POI Alone Ref | 223 | 33.6% | +0.09R | 1.18 | 14.99R | +20.28R | +0.05R / PF 1.08 | 38/72 |

## 3. POI Kind Breakdown on Train-Selected Winner (OOS + Funding)

| `poiKind` | OOS Trades | Win Rate | Net Exp | Profit Factor | Total R |
| --- | ---: | ---: | ---: | ---: | ---: |
| `ob` | 137 | 34.3% | +0.12R | 1.23 | +16.12R |
| `breaker` | 55 | 40.0% | +0.21R | 1.44 | +11.41R |
| `fvg` | 20 | 20.0% | -0.35R | 0.39 | -7.01R |
| `ifvg` | 21 | 23.8% | +0.13R | 1.24 | +2.81R |

## 4. Trades Per Day Per Symbol: BEFORE (`BASE`) vs AFTER (`H9_POI_CONF10`)

| Symbol | OOS Span (Slice-Days) | BEFORE Trades | BEFORE Trades/Day | AFTER Trades | AFTER Trades/Day | Delta Trades/Day |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BTCUSDT | 2214.7 | 45 | 0.020 | 50 | 0.023 | +0.002 |
| ETHUSDT | 2167.7 | 50 | 0.023 | 55 | 0.025 | +0.002 |
| SOLUSDT | 1991.7 | 55 | 0.028 | 63 | 0.032 | +0.004 |
| BNBUSDT | 2121.7 | 62 | 0.029 | 65 | 0.031 | +0.001 |

## 5. Per-Symbol OOS Comparison (`BASE` vs Train Winner)

| Symbol | Baseline (Trades / Exp / PF / R) | Winner (Trades / Exp / PF / R) | Delta Exp | Improved? |
| --- | --- | --- | ---: | --- |
| BTCUSDT | 45 / -0.02R / PF 0.96 / -1.01R | 50 / -0.09R / PF 0.84 / -4.29R | -0.06R | NO |
| ETHUSDT | 50 / +0.01R / PF 1.01 / +0.31R | 55 / +0.07R / PF 1.13 / +4.00R | +0.07R | YES |
| SOLUSDT | 55 / +0.23R / PF 1.50 / +12.42R | 63 / +0.22R / PF 1.47 / +13.64R | -0.01R | NO |
| BNBUSDT | 62 / +0.14R / PF 1.29 / +8.82R | 65 / +0.15R / PF 1.30 / +9.98R | +0.01R | YES |

## 6. Rule 5 Adoption Gate & Section 4.5 Proposal Criteria

| Check | Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled OOS net expectancy improves | > +0.10R | +0.10R | **PASS** |
| Pooled OOS trade count | >= 100 | 233 | **PASS** |
| Improves in majority of symbols | >= 3 / 4 symbols | 2 / 4 | **FAIL** |

### Section 4.5 Proposal Criteria — Train Winner (`H9_POI_CONF10`)

| Criterion | Proposal Threshold | Actual | Status |
| --- | --- | --- | --- |
| Pooled out-of-sample trades | >= 300 | 233 | **FAIL** |
| Minimum OOS trades per symbol | >= 40 | 50 (BTCUSDT) | **PASS** |
| Pooled OOS net expectancy | >= +0.15R | +0.10R | **FAIL** |
| Pooled OOS profit factor | >= 1.30 (with real losses) | 1.20 | **FAIL** |
| Pooled OOS max drawdown | <= 15.0R | 18.07R | **FAIL** |
| Max single-symbol share of total OOS R | <= 50% (and total R > 0) | 58.5% (SOLUSDT) | **FAIL** |
| Share of positive OOS test windows | >= 70% | 54.2% (39/72) | **FAIL** |
| Survives +50% fees & slippage stress (1.5x) | Net Exp > 0R & PF > 1.00 | +0.05R / PF 1.10 | **PASS** |
