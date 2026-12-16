import {
  TIMEFRAME_SECONDS,
  type Candle,
  type Timeframe,
} from "@trading-app/engine";

export type ExtendedTimeframe = Timeframe | "1w" | "1M";

/**
 * Returns true when a candle is strictly closed as of `nowMs`.
 *
 * Uses Binance's authoritative `closeTime` (ms) whenever present (`closeTime < nowMs`),
 * and falls back to exact UTC calendar boundaries for `"1M"` instead of a fixed 30-day step.
 */
export function isCandleClosed(
  candle: Candle,
  interval: ExtendedTimeframe,
  nowMs: number
): boolean {
  if (candle.closeTime !== undefined && Number.isFinite(candle.closeTime)) {
    return candle.closeTime < nowMs;
  }
  if (interval === "1M") {
    const openDate = new Date(candle.time * 1000);
    const nextMonthMs = Date.UTC(
      openDate.getUTCFullYear(),
      openDate.getUTCMonth() + 1,
      1
    );
    return nextMonthMs <= nowMs;
  }
  const stepSec = interval === "1w" ? 604_800 : TIMEFRAME_SECONDS[interval];
  return (candle.time + stepSec) * 1000 <= nowMs;
}

/**
 * Filters a candle series down to strictly closed bars as of `nowMs`,
 * including single-element arrays.
 */
export function filterClosedCandles(
  candles: readonly Candle[],
  interval: ExtendedTimeframe,
  nowMs: number
): Candle[] {
  if (candles.length === 0) return [];
  return candles.filter((c) => isCandleClosed(c, interval, nowMs));
}
