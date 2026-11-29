import type {
  Candle,
  LiquiditySweepRecord,
  StructureBreak,
  StructureBreakScopeSetting,
  SwingPoint,
  SwingScope,
} from "./types.js";

export interface BosChochResult {
  readonly breaks: readonly StructureBreak[];
  readonly sweeps: readonly LiquiditySweepRecord[];
}

interface ProtectedLevel {
  readonly price: number;
  readonly pivotTime: number;
  readonly pivotIndex: number;
  readonly swingId?: string;
}

function findLowestLow(
  candles: readonly Candle[],
  fromIndex: number,
  toIndex: number
): ProtectedLevel | null {
  const start = Math.max(0, fromIndex);
  const end = Math.min(candles.length - 1, toIndex);
  let best: ProtectedLevel | null = null;
  for (let i = start; i <= end; i++) {
    const c = candles[i];
    if (!c) continue;
    if (!best || c.low < best.price) {
      best = {
        price: c.low,
        pivotTime: c.time,
        pivotIndex: i,
      };
    }
  }
  return best;
}

function findHighestHigh(
  candles: readonly Candle[],
  fromIndex: number,
  toIndex: number
): ProtectedLevel | null {
  const start = Math.max(0, fromIndex);
  const end = Math.min(candles.length - 1, toIndex);
  let best: ProtectedLevel | null = null;
  for (let i = start; i <= end; i++) {
    const c = candles[i];
    if (!c) continue;
    if (!best || c.high > best.price) {
      best = {
        price: c.high,
        pivotTime: c.time,
        pivotIndex: i,
      };
    }
  }
  return best;
}

/**
 * Detects BOS and CHoCH breaks (body close beyond pivot) and records wick-only
 * sweeps per spec section 6.1 for a single swing scope ("internal" or "major").
 */
export function detectStructureBreaks(
  candles: readonly Candle[],
  swings: readonly SwingPoint[],
  scope: SwingScope
): BosChochResult {
  const swingsByConfirm = new Map<number, SwingPoint[]>();
  for (const s of swings) {
    const bucket = swingsByConfirm.get(s.confirmIndex);
    if (bucket) {
      bucket.push(s);
    } else {
      swingsByConfirm.set(s.confirmIndex, [s]);
    }
  }

  const breaks: StructureBreak[] = [];
  const sweeps: LiquiditySweepRecord[] = [];
  const brokenSwingIds = new Set<string>();
  const sweptPivotKeys = new Set<string>();

  let activeSwingHigh: SwingPoint | null = null;
  let activeSwingLow: SwingPoint | null = null;
  let trend: "bullish" | "bearish" | null = null;
  let protectedLow: ProtectedLevel | null = null;
  let protectedHigh: ProtectedLevel | null = null;

  const recordSweep = (
    side: "high" | "low",
    level: number,
    pivotTime: number,
    sweepTime: number
  ) => {
    const key = `${side}:${String(pivotTime)}:${String(sweepTime)}`;
    if (sweptPivotKeys.has(key)) return;
    sweptPivotKeys.add(key);
    sweeps.push({
      id: `sweep:${scope}:${side}:${String(pivotTime)}:${String(sweepTime)}`,
      side,
      level,
      pivotTime,
      sweepTime,
      scope,
      formedAt: sweepTime,
    });
  };

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;

    const confirmed = swingsByConfirm.get(cIdx);
    if (confirmed) {
      for (const s of confirmed) {
        if (brokenSwingIds.has(s.id)) continue;
        if (s.type === "high") {
          activeSwingHigh = s;
        } else {
          activeSwingLow = s;
        }
      }
    }

    if (trend === null) {
      if (activeSwingHigh && !brokenSwingIds.has(activeSwingHigh.id)) {
        if (candle.close > activeSwingHigh.price) {
          const broken = activeSwingHigh;
          brokenSwingIds.add(broken.id);
          activeSwingHigh = null;
          trend = "bullish";
          protectedLow = findLowestLow(candles, broken.pivotIndex, cIdx);
          breaks.push({
            id: `break:${scope}:BOS:${String(broken.pivotTime)}:${String(candle.time)}`,
            type: "BOS",
            direction: "bullish",
            level: broken.price,
            pivotTime: broken.pivotTime,
            breakTime: candle.time,
            scope,
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: candle.time,
            status: "active",
          });
          continue;
        }
        if (candle.high > activeSwingHigh.price) {
          recordSweep(
            "high",
            activeSwingHigh.price,
            activeSwingHigh.pivotTime,
            candle.time
          );
        }
      }

      if (activeSwingLow && !brokenSwingIds.has(activeSwingLow.id)) {
        if (candle.close < activeSwingLow.price) {
          const broken = activeSwingLow;
          brokenSwingIds.add(broken.id);
          activeSwingLow = null;
          trend = "bearish";
          protectedHigh = findHighestHigh(candles, broken.pivotIndex, cIdx);
          breaks.push({
            id: `break:${scope}:BOS:${String(broken.pivotTime)}:${String(candle.time)}`,
            type: "BOS",
            direction: "bearish",
            level: broken.price,
            pivotTime: broken.pivotTime,
            breakTime: candle.time,
            scope,
            trendBefore: "none",
            trendAfter: "bearish",
            formedAt: candle.time,
            status: "active",
          });
          continue;
        }
        if (candle.low < activeSwingLow.price) {
          recordSweep(
            "low",
            activeSwingLow.price,
            activeSwingLow.pivotTime,
            candle.time
          );
        }
      }
      continue;
    }

    if (trend === "bullish") {
      if (protectedLow && candle.close < protectedLow.price) {
        const brokenProt = protectedLow;
        if (brokenProt.swingId) {
          brokenSwingIds.add(brokenProt.swingId);
        }
        if (
          activeSwingLow &&
          (activeSwingLow.pivotTime <= brokenProt.pivotTime ||
            candle.close < activeSwingLow.price)
        ) {
          brokenSwingIds.add(activeSwingLow.id);
          activeSwingLow = null;
        }
        trend = "bearish";
        protectedHigh = findHighestHigh(candles, brokenProt.pivotIndex, cIdx);
        protectedLow = null;
        breaks.push({
          id: `break:${scope}:CHoCH:${String(brokenProt.pivotTime)}:${String(candle.time)}`,
          type: "CHoCH",
          direction: "bearish",
          level: brokenProt.price,
          pivotTime: brokenProt.pivotTime,
          breakTime: candle.time,
          scope,
          trendBefore: "bullish",
          trendAfter: "bearish",
          formedAt: candle.time,
          status: "active",
        });
        continue;
      }

      if (
        protectedLow &&
        candle.low < protectedLow.price &&
        candle.close >= protectedLow.price
      ) {
        recordSweep(
          "low",
          protectedLow.price,
          protectedLow.pivotTime,
          candle.time
        );
      }

      if (activeSwingHigh && !brokenSwingIds.has(activeSwingHigh.id)) {
        if (candle.close > activeSwingHigh.price) {
          const broken = activeSwingHigh;
          brokenSwingIds.add(broken.id);
          activeSwingHigh = null;
          protectedLow = findLowestLow(candles, broken.pivotIndex, cIdx);
          breaks.push({
            id: `break:${scope}:BOS:${String(broken.pivotTime)}:${String(candle.time)}`,
            type: "BOS",
            direction: "bullish",
            level: broken.price,
            pivotTime: broken.pivotTime,
            breakTime: candle.time,
            scope,
            trendBefore: "bullish",
            trendAfter: "bullish",
            formedAt: candle.time,
            status: "active",
          });
        } else if (candle.high > activeSwingHigh.price) {
          recordSweep(
            "high",
            activeSwingHigh.price,
            activeSwingHigh.pivotTime,
            candle.time
          );
        }
      }
      continue;
    }

    // trend === "bearish"
    if (protectedHigh && candle.close > protectedHigh.price) {
      const brokenProt = protectedHigh;
      if (brokenProt.swingId) {
        brokenSwingIds.add(brokenProt.swingId);
      }
      if (
        activeSwingHigh &&
        (activeSwingHigh.pivotTime <= brokenProt.pivotTime ||
          candle.close > activeSwingHigh.price)
      ) {
        brokenSwingIds.add(activeSwingHigh.id);
        activeSwingHigh = null;
      }
      trend = "bullish";
      protectedLow = findLowestLow(candles, brokenProt.pivotIndex, cIdx);
      protectedHigh = null;
      breaks.push({
        id: `break:${scope}:CHoCH:${String(brokenProt.pivotTime)}:${String(candle.time)}`,
        type: "CHoCH",
        direction: "bullish",
        level: brokenProt.price,
        pivotTime: brokenProt.pivotTime,
        breakTime: candle.time,
        scope,
        trendBefore: "bearish",
        trendAfter: "bullish",
        formedAt: candle.time,
        status: "active",
      });
      continue;
    }

    if (
      protectedHigh &&
      candle.high > protectedHigh.price &&
      candle.close <= protectedHigh.price
    ) {
      recordSweep(
        "high",
        protectedHigh.price,
        protectedHigh.pivotTime,
        candle.time
      );
    }

    if (activeSwingLow && !brokenSwingIds.has(activeSwingLow.id)) {
      if (candle.close < activeSwingLow.price) {
        const broken = activeSwingLow;
        brokenSwingIds.add(broken.id);
        activeSwingLow = null;
        protectedHigh = findHighestHigh(candles, broken.pivotIndex, cIdx);
        breaks.push({
          id: `break:${scope}:BOS:${String(broken.pivotTime)}:${String(candle.time)}`,
          type: "BOS",
          direction: "bearish",
          level: broken.price,
          pivotTime: broken.pivotTime,
          breakTime: candle.time,
          scope,
          trendBefore: "bearish",
          trendAfter: "bearish",
          formedAt: candle.time,
          status: "active",
        });
      } else if (candle.low < activeSwingLow.price) {
        recordSweep(
          "low",
          activeSwingLow.price,
          activeSwingLow.pivotTime,
          candle.time
        );
      }
    }
  }

  return { breaks, sweeps };
}

/**
 * Selects up to maxEvents structure breaks matching the requested scope,
 * ordered chronologically (most recent last maxEvents by breakTime).
 */
export function selectStructureBreaks(
  internalBreaks: readonly StructureBreak[],
  majorBreaks: readonly StructureBreak[],
  scope: StructureBreakScopeSetting,
  maxEvents = 50
): StructureBreak[] {
  const limit = Math.max(0, Math.floor(maxEvents));

  const combined =
    scope === "internal"
      ? [...internalBreaks]
      : scope === "major"
        ? [...majorBreaks]
        : [...internalBreaks, ...majorBreaks];

  combined.sort((a, b) => a.breakTime - b.breakTime || a.pivotTime - b.pivotTime);

  if (limit === 0 || combined.length <= limit) {
    return combined;
  }
  return combined.slice(combined.length - limit);
}
