import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";
import type { Candle, EvaluatedPinnedItem, PinnedItem } from "./types.js";

const BREAK_ATR_TOL = 0.35;

/**
 * Enforces downward-only timeframe visibility: higher-timeframe pins remain
 * visible on the same or lower timeframes, while lower-TF noise stays hidden on HTF.
 */
export function isPinVisibleOnTimeframe(
  sourceTf: Timeframe,
  currentTf: Timeframe
): boolean {
  return TIMEFRAME_SECONDS[currentTf] <= TIMEFRAME_SECONDS[sourceTf];
}

/**
 * Filters pinned items by downward visibility and causally evaluates whether
 * subsequent closed candles have broken or tested each pinned level/trendline.
 */
export function evaluatePinnedItems(
  pins: readonly PinnedItem[],
  currentTf: Timeframe,
  candles: readonly Candle[],
  atr: readonly number[]
): EvaluatedPinnedItem[] {
  const visiblePins = pins.filter((p) =>
    isPinVisibleOnTimeframe(p.sourceTf, currentTf)
  );
  if (visiblePins.length === 0) return [];

  return visiblePins.map((pin) => {
    const formedAtSec =
      pin.payload.formedAt > 0
        ? pin.payload.formedAt
        : Math.floor(pin.createdAt / 1000);

    let broken = false;
    let brokenAt: number | undefined;
    let tested = false;

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      if (!c || c.time <= formedAtSec) continue;
      const curAtr = atr[i] ?? 0;

      if (pin.payload.shape === "band") {
        const { low, high } = pin.payload;
        if (c.low <= high && c.high >= low) {
          tested = true;
        }
        if (pin.direction === "bullish") {
          if (c.close < low - BREAK_ATR_TOL * curAtr) {
            broken = true;
            brokenAt = c.time;
            break;
          }
        } else if (pin.direction === "bearish") {
          if (c.close > high + BREAK_ATR_TOL * curAtr) {
            broken = true;
            brokenAt = c.time;
            break;
          }
        }
      } else if (pin.payload.shape === "trendline") {
        const { side, startTime, startPrice, slopePerSec } = pin.payload;
        const linePrice = startPrice + slopePerSec * (c.time - startTime);
        if (
          c.low <= linePrice + BREAK_ATR_TOL * curAtr &&
          c.high >= linePrice - BREAK_ATR_TOL * curAtr
        ) {
          tested = true;
        }
        if (
          (side === "support" && c.close < linePrice - BREAK_ATR_TOL * curAtr) ||
          (side === "resistance" && c.close > linePrice + BREAK_ATR_TOL * curAtr)
        ) {
          broken = true;
          brokenAt = c.time;
          break;
        }
      } else {
        const { price } = pin.payload;
        if (c.low <= price && c.high >= price) {
          tested = true;
        }
      }
    }

    return {
      ...pin,
      broken,
      ...(brokenAt !== undefined ? { brokenAt } : {}),
      tested,
    };
  });
}
