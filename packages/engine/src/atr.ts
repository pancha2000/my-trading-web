import type { Candle } from "./types.js";

/**
 * Computes single-bar True Range causally against the preceding closed candle.
 */
export function candleTrueRange(candle: Candle, prev?: Candle): number {
  if (!prev) return candle.high - candle.low;
  return Math.max(
    candle.high - candle.low,
    Math.abs(candle.high - prev.close),
    Math.abs(candle.low - prev.close)
  );
}

/**
 * Computes causal Wilder's ATR series (default period 14).
 * At index i, atr[i] depends exclusively on candles[0..i].
 */
export function computeAtr(
  candles: readonly Candle[],
  period = 14
): number[] {
  const n = candles.length;
  if (n === 0) return [];
  const safePeriod = Math.max(1, Math.floor(period));
  const atr = new Array<number>(n);

  let trSum = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (!c) continue;
    const prev = i > 0 ? candles[i - 1] : undefined;
    const tr = candleTrueRange(c, prev);

    if (i < safePeriod) {
      trSum += tr;
      atr[i] = trSum / (i + 1);
    } else {
      const prevAtr = atr[i - 1] ?? tr;
      atr[i] = (prevAtr * (safePeriod - 1) + tr) / safePeriod;
    }
  }

  return atr;
}
