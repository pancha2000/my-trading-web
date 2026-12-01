import type { Candle, FvgStatus, FvgZone } from "./types.js";

export interface FvgConfig {
  readonly fvgMinAtrMultiple: number;
  readonly fvgMaxAgeCandles?: number;
}

interface MutableFvg {
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly initialLow: number;
  readonly initialHigh: number;
  low: number;
  high: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly startTime: number;
  status: FvgStatus;
  mitigatedAt?: number;
  filledAt?: number;
  expiredAt?: number;
}

function toImmutableFvg(f: MutableFvg): FvgZone {
  return {
    id: f.id,
    direction: f.direction,
    initialLow: f.initialLow,
    initialHigh: f.initialHigh,
    low: f.low,
    high: f.high,
    formedAt: f.formedAt,
    formIndex: f.formIndex,
    startTime: f.startTime,
    status: f.status,
    ...(f.mitigatedAt !== undefined ? { mitigatedAt: f.mitigatedAt } : {}),
    ...(f.filledAt !== undefined ? { filledAt: f.filledAt } : {}),
    ...(f.expiredAt !== undefined ? { expiredAt: f.expiredAt } : {}),
  };
}

/**
 * Detects causal Fair Value Gaps (FVG) per spec section 6.2.
 * Confirmed when candle i closes; shrinks to unfilled part on partial
 * mitigation and marks filled on close beyond far edge. Never expires unless
 * fvgMaxAgeCandles > 0 is explicitly configured.
 */
export function detectFvgs(
  candles: readonly Candle[],
  atr: readonly number[],
  config: FvgConfig = { fvgMinAtrMultiple: 0.1 }
): FvgZone[] {
  const minAtrMult = Math.max(0, config.fvgMinAtrMultiple);
  const maxAge = Math.max(0, Math.floor(config.fvgMaxAgeCandles ?? 0));
  const fvgs: MutableFvg[] = [];
  const activeFvgs: MutableFvg[] = [];

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (!candle) continue;

    // 1. Update open / partially mitigated FVGs formed on earlier candles
    for (let idx = activeFvgs.length - 1; idx >= 0; idx--) {
      const f = activeFvgs[idx];
      if (!f || f.status === "filled" || f.status === "expired") {
        activeFvgs.splice(idx, 1);
        continue;
      }

      if (maxAge > 0 && i - f.formIndex >= maxAge) {
        f.status = "expired";
        f.expiredAt = candle.time;
        activeFvgs.splice(idx, 1);
        continue;
      }

      if (f.direction === "bullish") {
        if (candle.close < f.initialLow) {
          f.status = "filled";
          f.filledAt = candle.time;
          activeFvgs.splice(idx, 1);
        } else if (candle.low < f.high) {
          f.high = Math.max(f.initialLow, Math.min(f.high, candle.low));
          f.status = "partially_mitigated";
          f.mitigatedAt ??= candle.time;
        }
      } else {
        if (candle.close > f.initialHigh) {
          f.status = "filled";
          f.filledAt = candle.time;
          activeFvgs.splice(idx, 1);
        } else if (candle.high > f.low) {
          f.low = Math.min(f.initialHigh, Math.max(f.low, candle.high));
          f.status = "partially_mitigated";
          f.mitigatedAt ??= candle.time;
        }
      }
    }

    // 2. Check 3-candle pattern ending at candle i
    if (i < 2) continue;
    const prev2 = candles[i - 2];
    if (!prev2) continue;

    const minSize = minAtrMult * (atr[i] ?? 0);

    const bullGap = candle.low - prev2.high;
    if (bullGap > 0 && bullGap >= minSize) {
      const created: MutableFvg = {
        id: `fvg:bullish:${String(candle.time)}`,
        direction: "bullish",
        initialLow: prev2.high,
        initialHigh: candle.low,
        low: prev2.high,
        high: candle.low,
        formedAt: candle.time,
        formIndex: i,
        startTime: candle.time,
        status: "open",
      };
      fvgs.push(created);
      activeFvgs.push(created);
    }

    const bearGap = prev2.low - candle.high;
    if (bearGap > 0 && bearGap >= minSize) {
      const created: MutableFvg = {
        id: `fvg:bearish:${String(candle.time)}`,
        direction: "bearish",
        initialLow: candle.high,
        initialHigh: prev2.low,
        low: candle.high,
        high: prev2.low,
        formedAt: candle.time,
        formIndex: i,
        startTime: candle.time,
        status: "open",
      };
      fvgs.push(created);
      activeFvgs.push(created);
    }
  }

  return fvgs.map(toImmutableFvg);
}

/**
 * Selects up to maxItems FVGs (excluding expired, and filled if hideFilled=true),
 * ordered nearest to currentPrice first.
 */
export function selectFvgs(
  fvgs: readonly FvgZone[],
  currentPrice: number,
  hideFilled: boolean,
  maxItems = 10
): FvgZone[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) return [];

  return fvgs
    .filter((f) => {
      if (f.status === "expired") return false;
      if (hideFilled && (f.status === "filled" || f.high <= f.low)) return false;
      return true;
    })
    .sort((a, b) => {
      const midA = (a.low + a.high) / 2;
      const midB = (b.low + b.high) / 2;
      const distA = Math.abs(midA - currentPrice);
      const distB = Math.abs(midB - currentPrice);
      if (distA !== distB) return distA - distB;
      return b.formedAt - a.formedAt;
    })
    .slice(0, limit);
}
