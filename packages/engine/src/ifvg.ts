import type { Candle, FvgZone, IfvgStatus, IfvgZone } from "./types.js";

interface MutableIfvg {
  readonly id: string;
  readonly sourceFvgId: string;
  readonly direction: "bullish" | "bearish";
  readonly low: number;
  readonly high: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly startTime: number;
  status: IfvgStatus;
  testCount: number;
  testedAt?: number;
  invalidatedAt?: number;
}

function toImmutableIfvg(z: MutableIfvg): IfvgZone {
  return {
    id: z.id,
    sourceFvgId: z.sourceFvgId,
    direction: z.direction,
    low: z.low,
    high: z.high,
    formedAt: z.formedAt,
    formIndex: z.formIndex,
    startTime: z.startTime,
    status: z.status,
    testCount: z.testCount,
    ...(z.testedAt !== undefined ? { testedAt: z.testedAt } : {}),
    ...(z.invalidatedAt !== undefined
      ? { invalidatedAt: z.invalidatedAt }
      : {}),
  };
}

/**
 * Detects causal Inverse Fair Value Gaps (IFVGs):
 * When an FVG becomes filled (body close beyond its far edge), it flips to an IFVG
 * of the opposite direction preserving the original full gap bounds.
 * Status progresses strictly on subsequent closed candles: open -> tested -> invalidated.
 */
export function detectIfvgs(
  candles: readonly Candle[],
  fvgs: readonly FvgZone[]
): IfvgZone[] {
  const indexByTime = new Map<number, number>();
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c) indexByTime.set(c.time, i);
  }

  const filledByIndex = new Map<number, FvgZone[]>();
  for (const f of fvgs) {
    if (f.status !== "filled" || f.filledAt === undefined) continue;
    const fillIdx = indexByTime.get(f.filledAt);
    if (fillIdx === undefined) continue;
    const bucket = filledByIndex.get(fillIdx);
    if (bucket) bucket.push(f);
    else filledByIndex.set(fillIdx, [f]);
  }

  const ifvgs: MutableIfvg[] = [];
  const activeIfvgs: MutableIfvg[] = [];

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;

    // 1. Update open / tested IFVGs formed prior to this candle
    for (let idx = activeIfvgs.length - 1; idx >= 0; idx--) {
      const z = activeIfvgs[idx];
      if (!z || z.status === "invalidated") {
        activeIfvgs.splice(idx, 1);
        continue;
      }

      if (z.direction === "bullish") {
        if (candle.close < z.low) {
          z.status = "invalidated";
          z.invalidatedAt = candle.time;
          activeIfvgs.splice(idx, 1);
          continue;
        }
      } else if (candle.close > z.high) {
        z.status = "invalidated";
        z.invalidatedAt = candle.time;
        activeIfvgs.splice(idx, 1);
        continue;
      }

      if (candle.low <= z.high && candle.high >= z.low) {
        z.testCount += 1;
        z.status = "tested";
        z.testedAt ??= candle.time;
      }
    }

    // 2. Flip FVGs filled on this candle into IFVGs at close
    const newlyFilled = filledByIndex.get(cIdx);
    if (!newlyFilled) continue;

    for (const f of newlyFilled) {
      const created: MutableIfvg = {
        id: `ifvg:${f.id}`,
        sourceFvgId: f.id,
        direction: f.direction === "bullish" ? "bearish" : "bullish",
        low: f.initialLow,
        high: f.initialHigh,
        formedAt: candle.time,
        formIndex: cIdx,
        startTime: candle.time,
        status: "open",
        testCount: 0,
      };
      ifvgs.push(created);
      activeIfvgs.push(created);
    }
  }

  return ifvgs.map(toImmutableIfvg);
}

/**
 * Selects up to maxItems IFVGs (excluding invalidated when hideInvalidated=true),
 * ordered nearest to currentPrice first.
 */
export function selectIfvgs(
  ifvgs: readonly IfvgZone[],
  currentPrice: number,
  hideInvalidated = true,
  maxItems = 10
): IfvgZone[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) return [];

  return ifvgs
    .filter((z) => {
      if (hideInvalidated && z.status === "invalidated") return false;
      return z.high > z.low;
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
