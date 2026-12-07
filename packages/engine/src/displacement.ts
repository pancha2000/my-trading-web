import type { Candle, DisplacementCandle, FvgZone } from "./types.js";

export interface DisplacementConfig {
  readonly displacementOnlyWithFvg: boolean;
}

const MIN_ATR_MULTIPLE = 1.5;
const MIN_BODY_RANGE_RATIO = 0.7;

/**
 * Detects causal displacement candles:
 *   body >= 1.5 * ATR(14) AND body >= 70% of candle range.
 *
 * When `displacementOnlyWithFvg` is true (default), a candle qualifies only if it
 * is the impulsive middle candle (index `formIndex - 1`) of a matching-direction FVG,
 * and `formedAt` equals that FVG's closing confirmation time (`candles[idx + 1].time`)
 * so zero look-ahead is introduced.
 */
export function detectDisplacements(
  candles: readonly Candle[],
  atr: readonly number[],
  fvgs: readonly FvgZone[],
  config: DisplacementConfig = { displacementOnlyWithFvg: true }
): DisplacementCandle[] {
  const fvgByMiddleIndex = new Map<number, FvgZone>();
  if (config.displacementOnlyWithFvg) {
    for (const fvg of fvgs) {
      const middleIdx = fvg.formIndex - 1;
      if (middleIdx >= 0 && !fvgByMiddleIndex.has(middleIdx)) {
        fvgByMiddleIndex.set(middleIdx, fvg);
      }
    }
  }

  const out: DisplacementCandle[] = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const atrVal = atr[i] ?? 0;
    if (!c || atrVal <= 0) continue;

    const range = c.high - c.low;
    if (range <= 0) continue;

    const body = Math.abs(c.close - c.open);
    if (body < MIN_ATR_MULTIPLE * atrVal) continue;
    if (body < MIN_BODY_RANGE_RATIO * range) continue;

    const direction: "bullish" | "bearish" =
      c.close >= c.open ? "bullish" : "bearish";

    if (config.displacementOnlyWithFvg) {
      const fvg = fvgByMiddleIndex.get(i);
      if (!fvg || fvg.direction !== direction) continue;

      out.push({
        id: `disp:${direction}:${String(c.time)}`,
        direction,
        candleTime: c.time,
        candleIndex: i,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        body,
        range,
        atr: atrVal,
        atrMultiple: body / atrVal,
        bodyRatio: body / range,
        formedAt: fvg.formedAt,
        fvgId: fvg.id,
      });
    } else {
      out.push({
        id: `disp:${direction}:${String(c.time)}`,
        direction,
        candleTime: c.time,
        candleIndex: i,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        body,
        range,
        atr: atrVal,
        atrMultiple: body / atrVal,
        bodyRatio: body / range,
        formedAt: c.time,
      });
    }
  }

  return out;
}

/**
 * Selects up to `maxItems` most recent displacement candles (`<= 0` means all).
 */
export function selectDisplacements(
  displacements: readonly DisplacementCandle[],
  maxItems: number = 25
): DisplacementCandle[] {
  if (maxItems <= 0 || displacements.length <= maxItems) {
    return [...displacements];
  }
  return displacements.slice(-maxItems);
}
