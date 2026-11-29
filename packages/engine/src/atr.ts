import type { Candle } from "./types.js";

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
    const tr = prev
      ? Math.max(
          c.high - c.low,
          Math.abs(c.high - prev.close),
          Math.abs(c.low - prev.close)
        )
      : c.high - c.low;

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
