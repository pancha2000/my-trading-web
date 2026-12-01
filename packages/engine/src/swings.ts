import type { Candle, SwingPoint, SwingScope } from "./types.js";

function isPivotHigh(
  candles: readonly Candle[],
  idx: number,
  n: number
): boolean {
  const center = candles[idx];
  if (!center) return false;
  for (let j = idx - n; j < idx; j++) {
    const left = candles[j];
    if (!left || center.high <= left.high) return false;
  }
  for (let j = idx + 1; j <= idx + n; j++) {
    const right = candles[j];
    if (!right || center.high < right.high) return false;
  }
  return true;
}

function isPivotLow(
  candles: readonly Candle[],
  idx: number,
  n: number
): boolean {
  const center = candles[idx];
  if (!center) return false;
  for (let j = idx - n; j < idx; j++) {
    const left = candles[j];
    if (!left || center.low >= left.low) return false;
  }
  for (let j = idx + 1; j <= idx + n; j++) {
    const right = candles[j];
    if (!right || center.low > right.low) return false;
  }
  return true;
}

/**
 * Checks candle at `candidateIdx` for newly confirmed swings once `candidateIdx + safeN` closes.
 */
export function detectSwingAt(
  candles: readonly Candle[],
  candidateIdx: number,
  n: number,
  scope: SwingScope,
  out: SwingPoint[]
): boolean {
  const safeN = Math.max(1, Math.floor(n));
  if (candidateIdx < safeN) return false;
  const confirmIndex = candidateIdx + safeN;
  const center = candles[candidateIdx];
  const confirmCandle = candles[confirmIndex];
  if (!center || !confirmCandle) return false;

  const formedAt = confirmCandle.time;
  let added = false;

  if (isPivotHigh(candles, candidateIdx, safeN)) {
    out.push({
      id: `swing:${scope}:high:${String(center.time)}`,
      scope,
      type: "high",
      price: center.high,
      pivotTime: center.time,
      pivotIndex: candidateIdx,
      formedAt,
      confirmIndex,
      status: "active",
    });
    added = true;
  }

  if (isPivotLow(candles, candidateIdx, safeN)) {
    out.push({
      id: `swing:${scope}:low:${String(center.time)}`,
      scope,
      type: "low",
      price: center.low,
      pivotTime: center.time,
      pivotIndex: candidateIdx,
      formedAt,
      confirmIndex,
      status: "active",
    });
    added = true;
  }

  return added;
}

/**
 * Detects causal fractal swing points for lookback/lookahead length N.
 * Candle i is confirmed only once candle i + N closes (formedAt = time(i + N)).
 */
export function detectSwings(
  candles: readonly Candle[],
  n: number,
  scope: SwingScope
): SwingPoint[] {
  const safeN = Math.max(1, Math.floor(n));
  if (candles.length < safeN * 2 + 1) return [];

  const swings: SwingPoint[] = [];
  const lastCandidate = candles.length - 1 - safeN;

  for (let i = safeN; i <= lastCandidate; i++) {
    detectSwingAt(candles, i, safeN, scope, swings);
  }

  return swings;
}
