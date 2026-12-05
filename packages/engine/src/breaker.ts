import type {
  BreakerBlock,
  BreakerQuality,
  BreakerStatus,
  Candle,
  OrderBlock,
  StructureBreak,
} from "./types.js";

interface MutableBreaker {
  readonly id: string;
  readonly sourceObId: string;
  readonly direction: "bullish" | "bearish";
  readonly scope: "internal" | "major";
  readonly originTime: number;
  readonly obTime: number;
  readonly startTime: number;
  readonly bodyLow: number;
  readonly bodyHigh: number;
  readonly wickLow: number;
  readonly wickHigh: number;
  readonly low: number;
  readonly high: number;
  readonly quality: BreakerQuality;
  status: BreakerStatus;
  testCount: number;
  readonly formedAt: number;
  readonly formIndex: number;
  testedAt?: number;
  invalidatedAt?: number;
}

function toImmutableBreaker(b: MutableBreaker): BreakerBlock {
  return {
    id: b.id,
    sourceObId: b.sourceObId,
    direction: b.direction,
    scope: b.scope,
    originTime: b.originTime,
    obTime: b.obTime,
    startTime: b.startTime,
    bodyLow: b.bodyLow,
    bodyHigh: b.bodyHigh,
    wickLow: b.wickLow,
    wickHigh: b.wickHigh,
    low: b.low,
    high: b.high,
    quality: b.quality,
    status: b.status,
    testCount: b.testCount,
    formedAt: b.formedAt,
    formIndex: b.formIndex,
    ...(b.testedAt !== undefined ? { testedAt: b.testedAt } : {}),
    ...(b.invalidatedAt !== undefined
      ? { invalidatedAt: b.invalidatedAt }
      : {}),
  };
}

function hasConfirmingBreak(
  breaks: readonly StructureBreak[],
  ob: OrderBlock,
  breakerDirection: "bullish" | "bearish",
  invalidatedAt: number
): boolean {
  for (const brk of breaks) {
    if (brk.formedAt > invalidatedAt) break;
    if (
      brk.scope === ob.scope &&
      brk.direction === breakerDirection &&
      brk.formedAt >= ob.formedAt
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Detects causal Breaker Blocks from invalidated Order Blocks:
 * When an OB is invalidated (close beyond far edge), it flips to the opposite
 * direction using the same OB zone (body/wick setting). Tagged "confirmed" if a
 * same-scope BOS/CHoCH in the new breaker direction formed between OB formation
 * and invalidation, otherwise "weak".
 */
export function detectBreakers(
  candles: readonly Candle[],
  obs: readonly OrderBlock[],
  breaks: readonly StructureBreak[]
): BreakerBlock[] {
  const indexByTime = new Map<number, number>();
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c) indexByTime.set(c.time, i);
  }

  const sortedBreaks = [...breaks].sort((a, b) => a.formedAt - b.formedAt);

  const invalidatedByIndex = new Map<number, OrderBlock[]>();
  for (const ob of obs) {
    if (ob.status !== "invalidated" || ob.invalidatedAt === undefined) continue;
    const invIdx = indexByTime.get(ob.invalidatedAt);
    if (invIdx === undefined) continue;
    const bucket = invalidatedByIndex.get(invIdx);
    if (bucket) bucket.push(ob);
    else invalidatedByIndex.set(invIdx, [ob]);
  }

  const breakers: MutableBreaker[] = [];
  const activeBreakers: MutableBreaker[] = [];

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;

    // 1. Update active / tested breakers formed prior to this candle
    for (let idx = activeBreakers.length - 1; idx >= 0; idx--) {
      const b = activeBreakers[idx];
      if (!b || b.status === "invalidated") {
        activeBreakers.splice(idx, 1);
        continue;
      }

      if (b.direction === "bullish") {
        if (candle.close < b.low) {
          b.status = "invalidated";
          b.invalidatedAt = candle.time;
          activeBreakers.splice(idx, 1);
          continue;
        }
      } else if (candle.close > b.high) {
        b.status = "invalidated";
        b.invalidatedAt = candle.time;
        activeBreakers.splice(idx, 1);
        continue;
      }

      if (candle.low <= b.high && candle.high >= b.low) {
        b.testCount += 1;
        b.status = "tested";
        b.testedAt ??= candle.time;
      }
    }

    // 2. Flip OBs invalidated on this candle into Breaker Blocks at close
    const newlyInvalidated = invalidatedByIndex.get(cIdx);
    if (!newlyInvalidated) continue;

    for (const ob of newlyInvalidated) {
      const direction = ob.direction === "bullish" ? "bearish" : "bullish";
      const quality: BreakerQuality = hasConfirmingBreak(
        sortedBreaks,
        ob,
        direction,
        candle.time
      )
        ? "confirmed"
        : "weak";

      const created: MutableBreaker = {
        id: `breaker:${ob.id}`,
        sourceObId: ob.id,
        direction,
        scope: ob.scope,
        originTime: ob.originTime,
        obTime: ob.obTime,
        startTime: candle.time,
        bodyLow: ob.bodyLow,
        bodyHigh: ob.bodyHigh,
        wickLow: ob.wickLow,
        wickHigh: ob.wickHigh,
        low: ob.low,
        high: ob.high,
        quality,
        status: "active",
        testCount: 0,
        formedAt: candle.time,
        formIndex: cIdx,
      };
      breakers.push(created);
      activeBreakers.push(created);
    }
  }

  return breakers.map(toImmutableBreaker);
}

/**
 * Selects up to maxItems Breaker Blocks ordered nearest to currentPrice first.
 */
export function selectBreakers(
  breakers: readonly BreakerBlock[],
  currentPrice: number,
  hideWeak: boolean,
  hideInvalidated = true,
  maxItems = 10
): BreakerBlock[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) return [];

  return breakers
    .filter((b) => {
      if (hideInvalidated && b.status === "invalidated") return false;
      if (hideWeak && b.quality === "weak") return false;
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
