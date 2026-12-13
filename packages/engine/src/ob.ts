import type {
  Candle,
  FvgZone,
  ObInvalidateMode,
  ObQuality,
  ObStatus,
  OrderBlock,
  StructureBreak,
} from "./types.js";

export interface ObConfig {
  readonly obUseWick?: boolean;
  readonly obRequireFvg?: boolean;
  readonly obInvalidateMode?: ObInvalidateMode;
}

interface MutableOb {
  readonly id: string;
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
  readonly quality: ObQuality;
  status: ObStatus;
  testCount: number;
  readonly formedAt: number;
  readonly formIndex: number;
  testedAt?: number;
  invalidatedAt?: number;
}

function findLegOriginIndex(
  candles: readonly Candle[],
  fromIdx: number,
  toIdx: number,
  direction: "bullish" | "bearish"
): number {
  const start = Math.max(0, fromIdx);
  const end = Math.min(candles.length - 1, toIdx);
  let bestIdx = start;
  let bestVal =
    direction === "bullish"
      ? (candles[start]?.low ?? Number.POSITIVE_INFINITY)
      : (candles[start]?.high ?? Number.NEGATIVE_INFINITY);

  for (let i = start + 1; i <= end; i++) {
    const c = candles[i];
    if (!c) continue;
    if (direction === "bullish") {
      if (c.low < bestVal) {
        bestVal = c.low;
        bestIdx = i;
      }
    } else if (c.high > bestVal) {
      bestVal = c.high;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Finds the first expansion candle in `[originIdx, breakIdx]` closing beyond the
 * previous bar's high (bullish) or low (bearish). Note: this OB anchor rule is
 * distinct from the ATR-based `detectDisplacements` detector in `displacement.ts`.
 */
function findImpulseExpansionIndex(
  candles: readonly Candle[],
  originIdx: number,
  breakIdx: number,
  direction: "bullish" | "bearish"
): number {
  const start = Math.max(1, originIdx);
  for (let d = start; d <= breakIdx; d++) {
    const curr = candles[d];
    const prev = candles[d - 1];
    if (!curr || !prev) continue;
    if (direction === "bullish") {
      if (curr.close > prev.high) return d;
    } else if (curr.close < prev.low) {
      return d;
    }
  }
  return -1;
}

function isOpposingCandle(
  c: Candle,
  direction: "bullish" | "bearish"
): boolean {
  return direction === "bullish" ? c.close < c.open : c.close > c.open;
}

function findObCandleIndex(
  candles: readonly Candle[],
  originIdx: number,
  expansionIdx: number,
  direction: "bullish" | "bearish"
): number {
  for (let j = expansionIdx - 1; j >= originIdx; j--) {
    const c = candles[j];
    if (c && isOpposingCandle(c, direction)) return j;
  }

  const lookbackStart = Math.max(0, originIdx - 3);
  for (let j = originIdx - 1; j >= lookbackStart; j--) {
    const c = candles[j];
    if (c && isOpposingCandle(c, direction)) return j;
  }

  return -1;
}

function toImmutableOb(ob: MutableOb): OrderBlock {
  return {
    id: ob.id,
    direction: ob.direction,
    scope: ob.scope,
    originTime: ob.originTime,
    obTime: ob.obTime,
    startTime: ob.startTime,
    bodyLow: ob.bodyLow,
    bodyHigh: ob.bodyHigh,
    wickLow: ob.wickLow,
    wickHigh: ob.wickHigh,
    low: ob.low,
    high: ob.high,
    quality: ob.quality,
    status: ob.status,
    testCount: ob.testCount,
    formedAt: ob.formedAt,
    formIndex: ob.formIndex,
    ...(ob.testedAt !== undefined ? { testedAt: ob.testedAt } : {}),
    ...(ob.invalidatedAt !== undefined
      ? { invalidatedAt: ob.invalidatedAt }
      : {}),
  };
}

/**
 * Detects causal Order Blocks triggered by BOS/CHoCH breaks per spec 6.3.
 * Uses body zone by default (or full high-low range when obUseWick=true),
 * marks valid if an FVG in the same direction exists in the impulse leg,
 * tracks test count, and invalidates on a body close beyond the far edge.
 */
export function detectOrderBlocks(
  candles: readonly Candle[],
  breaks: readonly StructureBreak[],
  fvgs: readonly FvgZone[],
  config: ObConfig = {}
): OrderBlock[] {
  const useWick = config.obUseWick ?? false;
  const requireFvg = config.obRequireFvg ?? true;
  const invalidateMode: ObInvalidateMode =
    config.obInvalidateMode ?? (useWick ? "wick" : "body");

  const indexByTime = new Map<number, number>();
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c) indexByTime.set(c.time, i);
  }

  const breaksByIndex = new Map<number, StructureBreak[]>();
  for (const brk of breaks) {
    const bIdx = indexByTime.get(brk.breakTime);
    if (bIdx === undefined) continue;
    const bucket = breaksByIndex.get(bIdx);
    if (bucket) {
      bucket.push(brk);
    } else {
      breaksByIndex.set(bIdx, [brk]);
    }
  }

  const obs: MutableOb[] = [];
  const activeObs: MutableOb[] = [];

  const fvgsByIndex = new Map<number, FvgZone[]>();
  if (requireFvg) {
    for (const f of fvgs) {
      const bucket = fvgsByIndex.get(f.formIndex);
      if (bucket) bucket.push(f);
      else fvgsByIndex.set(f.formIndex, [f]);
    }
  }

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;

    // 1. Update active / tested OBs formed prior to this candle
    for (let idx = activeObs.length - 1; idx >= 0; idx--) {
      const ob = activeObs[idx];
      if (!ob || ob.status === "invalidated") {
        activeObs.splice(idx, 1);
        continue;
      }

      if (ob.direction === "bullish") {
        const threshold =
          invalidateMode === "body" ? ob.bodyLow : ob.wickLow;
        if (candle.close < threshold) {
          ob.status = "invalidated";
          ob.invalidatedAt = candle.time;
          activeObs.splice(idx, 1);
          continue;
        }
      } else {
        const threshold =
          invalidateMode === "body" ? ob.bodyHigh : ob.wickHigh;
        if (candle.close > threshold) {
          ob.status = "invalidated";
          ob.invalidatedAt = candle.time;
          activeObs.splice(idx, 1);
          continue;
        }
      }

      if (candle.low <= ob.high && candle.high >= ob.low) {
        ob.testCount += 1;
        ob.status = "tested";
        ob.testedAt ??= candle.time;
      }
    }

    // 2. Process any BOS / CHoCH breaks occurring on this candle
    const dayBreaks = breaksByIndex.get(cIdx);
    if (!dayBreaks) continue;

    for (const brk of dayBreaks) {
      const pivotIdx = indexByTime.get(brk.pivotTime);
      if (pivotIdx === undefined) continue;

      const originIdx = findLegOriginIndex(
        candles,
        pivotIdx,
        cIdx,
        brk.direction
      );
      const expansionIdx = findImpulseExpansionIndex(
        candles,
        originIdx,
        cIdx,
        brk.direction
      );
      if (expansionIdx === -1) continue;

      const obIdx = findObCandleIndex(
        candles,
        originIdx,
        expansionIdx,
        brk.direction
      );
      if (obIdx === -1) continue;

      const originCandle = candles[originIdx];
      const obCandle = candles[obIdx];
      if (!originCandle || !obCandle) continue;

      const bodyLow = Math.min(obCandle.open, obCandle.close);
      const bodyHigh = Math.max(obCandle.open, obCandle.close);
      const wickLow = obCandle.low;
      const wickHigh = obCandle.high;
      const low = useWick ? wickLow : bodyLow;
      const high = useWick ? wickHigh : bodyHigh;

      let hasSameDirFvg = !requireFvg;
      if (requireFvg) {
        for (let fi = originIdx; fi <= cIdx; fi++) {
          const list = fvgsByIndex.get(fi);
          if (list?.some((f) => f.direction === brk.direction)) {
            hasSameDirFvg = true;
            break;
          }
        }
      }
      const quality: ObQuality = hasSameDirFvg ? "valid" : "weak";

      const created: MutableOb = {
        id: `ob:${brk.scope}:${brk.direction}:${String(obCandle.time)}:${String(brk.breakTime)}`,
        direction: brk.direction,
        scope: brk.scope,
        originTime: originCandle.time,
        obTime: obCandle.time,
        startTime: obCandle.time,
        bodyLow,
        bodyHigh,
        wickLow,
        wickHigh,
        low,
        high,
        quality,
        status: "active",
        testCount: 0,
        formedAt: candle.time,
        formIndex: cIdx,
      };
      obs.push(created);
      activeObs.push(created);
    }
  }

  return obs.map(toImmutableOb);
}

/**
 * Selects up to maxItems non-invalidated Order Blocks nearest to currentPrice
 * (optionally hiding weak OBs).
 */
export function selectOrderBlocks(
  obs: readonly OrderBlock[],
  currentPrice: number,
  hideWeak: boolean,
  maxItems = 10
): OrderBlock[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) return [];

  return obs
    .filter((ob) => {
      if (ob.status === "invalidated") return false;
      if (hideWeak && ob.quality === "weak") return false;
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
