# Hand-Labelled TradingView Reference Fixtures (Checklist Section 1)

Place pairs of closed-candle windows and hand-labelled TradingView annotations here:

- Candles file: `ref-<window>.json`
- Labels file: `ref-<window>.labels.json`

Suggested 6 windows from `docs/FINAL_CHECKLIST_AND_TEST_PLAN.md` (300–500 closed candles each):
1. `ref-btc-15m.json` / `ref-btc-15m.labels.json` (BTC 15m uptrend)
2. `ref-btc-1h.json` / `ref-btc-1h.labels.json` (BTC 1h downtrend)
3. `ref-eth-15m.json` / `ref-eth-15m.labels.json` (ETH 15m range)
4. `ref-sol-4h.json` / `ref-sol-4h.labels.json` (SOL 4h)
5. `ref-bnb-1h.json` / `ref-bnb-1h.labels.json` (BNB 1h)
6. `ref-alt-15m.json` / `ref-alt-15m.labels.json` (volatile altcoin 15m)

## 1. Candles JSON Format (`ref-<window>.json`)

Either a JSON array of closed OHLCV candles (same format as `btcusdt-15m-1000.json`) OR `{ "symbol": "BTCUSDT", "timeframe": "15m", "candles": [...] }`:
- `time`: UTC Unix seconds (`1780281900`), UTC milliseconds, or ISO-8601 UTC string (`"2026-06-01T02:45:00Z"`).
- `open`, `high`, `low`, `close`, `volume` (numbers); optional `takerBuyVolume`.

## 2. Labels JSON Format (`ref-<window>.labels.json`)

Copy [`ref-template.labels.json`](./ref-template.labels.json) and edit `window`, `symbol`, `timeframe`, and `labels`.

Top-level fields:
- `window` (string): Human name shown in `docs/reports/reference-mismatches.md`.
- `symbol` (string): e.g. `"BTCUSDT"`.
- `timeframe` (string): `"1m" | "5m" | "15m" | "1h" | "4h" | "1d"`.
- `profile` (optional string): `"default"` (default) or `"quality93b"`.
- `priceTolerancePct` (optional number): relative price tolerance, default `0.0015` (0.15%).
- `timeToleranceBars` (optional number): bar offset tolerance, default `0` (exact bar match).

Each item in `labels` requires `{ time, type, price, direction }`:

| `type` | `direction` values | Which `time` to record | Which `price` to record | Optional fields |
| --- | --- | --- | --- | --- |
| `"swing"` | `"high"` \| `"low"` | Exact pivot candle time | Pivot `high` or `low` | `scope`: `"major"` (`N=10`, default) or `"internal"` (`N=3`) |
| `"bos"` | `"bullish"` \| `"bearish"` | Break candle time (candle whose body closed beyond level) | Broken swing level price | `scope`: `"major"` (default) or `"internal"` |
| `"choch"` | `"bullish"` \| `"bearish"` | Break candle time | Broken protected swing level | `scope`: `"major"` (default) or `"internal"`, `protectedPrice` |
| `"fvg"` | `"bullish"` \| `"bearish"` | 3rd (confirming) candle time of the 3-bar gap | Gap midpoint (or near/far edge) | `priceLow`, `priceHigh` |
| `"ob"` | `"bullish"` \| `"bearish"` | The OB candle itself (`obTime`) | OB midpoint or near edge | `scope`: `"major"` (default) or `"internal"`, `priceLow`, `priceHigh` |
| `"eqh"` / `"eql"` | `"high"` (EQH) \| `"low"` (EQL) | 2nd equal pivot time (or 1st pivot / confirm bar) | Clustered level price | — |
| `"sweep"` | `"high"` (BSL) \| `"low"` (SSL) | Wick-through candle time | Swept level price (or wick tip) | `scope` |

## 3. Running the Verification Harness

Run:
```bash
pnpm --filter @trading-app/engine exec vitest run test/reference-labels.test.ts
```

It prints matches/misses/extras per layer and writes the full mismatch breakdown with proposed explanations (`Definition Choice` vs `Possible Code Bug`) to `docs/reports/reference-mismatches.md`.
