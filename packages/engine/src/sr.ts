import type { Candle, SrRole, SrStatus, SrZone, SwingPoint } from "./types.js";

export interface SrConfig {
  readonly srLookbackCandles: number;
  readonly srAtrTolerance: number;
}

interface MutableSrZone {
  readonly id: string;
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly startTime: number;
  lastPivotTime: number;
  lastPivotIndex: number;
  pivotCount: number;
  touchCount: number;
  strength: number;
  role: SrRole;
  status: SrStatus;
  expiredAt?: number;
  mergedAt?: number;
}

function rangesOverlapOrTouch(
  lowA: number,
  highA: number,
  lowB: number,
  highB: number
): boolean {
  return lowA <= highB && lowB <= highA;
}

function insertAndMergeZone(
  zones: MutableSrZone[],
  activeZones: MutableSrZone[],
  candidate: MutableSrZone,
  cIdx: number,
  candle: Candle
): void {
  let unionLow = candidate.low;
  let unionHigh = candidate.high;
  const overlapping = new Set<MutableSrZone>();

  // Fixed-point expansion in case candidate bridges two previously disjoint zones.
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const z of activeZones) {
      if (overlapping.has(z) || z.status !== "active") continue;
      if (rangesOverlapOrTouch(unionLow, unionHigh, z.low, z.high)) {
        overlapping.add(z);
        if (z.low < unionLow) {
          unionLow = z.low;
          expanded = true;
        }
        if (z.high > unionHigh) {
          unionHigh = z.high;
          expanded = true;
        }
      }
    }
  }

  if (overlapping.size === 0) {
    zones.push(candidate);
    activeZones.push(candidate);
    return;
  }

  let startTime = candidate.startTime;
  let lastPivotTime = candidate.lastPivotTime;
  let lastPivotIndex = candidate.lastPivotIndex;
  let pivotCount = candidate.pivotCount;
  let touchCount = candidate.touchCount;
  let strength = candidate.strength;

  const sameCandleRemoved = new Set<MutableSrZone>();
  for (const z of overlapping) {
    startTime = Math.min(startTime, z.startTime);
    lastPivotTime = Math.max(lastPivotTime, z.lastPivotTime);
    lastPivotIndex = Math.max(lastPivotIndex, z.lastPivotIndex);
    pivotCount += z.pivotCount;
    touchCount += z.touchCount;
    strength += z.strength;

    if (z.formIndex === cIdx) {
      sameCandleRemoved.add(z);
    } else {
      z.status = "merged";
      z.mergedAt = candle.time;
    }
  }

  if (sameCandleRemoved.size > 0) {
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      if (z && sameCandleRemoved.has(z)) {
        zones.splice(i, 1);
      }
    }
  }

  for (let i = activeZones.length - 1; i >= 0; i--) {
    const z = activeZones[i];
    if (z && overlapping.has(z)) {
      activeZones.splice(i, 1);
    }
  }

  const mid = (unionLow + unionHigh) / 2;
  const merged: MutableSrZone = {
    id: `sr:merge:${String(candle.time)}:${unionLow.toFixed(6)}:${unionHigh.toFixed(6)}`,
    low: unionLow,
    high: unionHigh,
    mid,
    formedAt: candle.time,
    formIndex: cIdx,
    startTime,
    lastPivotTime,
    lastPivotIndex,
    pivotCount,
    touchCount,
    strength,
    role: candle.close >= mid ? "support" : "resistance",
    status: "active",
  };
  zones.push(merged);
  activeZones.push(merged);
}

function toImmutableZone(z: MutableSrZone): SrZone {
  return {
    id: z.id,
    low: z.low,
    high: z.high,
    mid: z.mid,
    formedAt: z.formedAt,
    formIndex: z.formIndex,
    startTime: z.startTime,
    lastPivotTime: z.lastPivotTime,
    lastPivotIndex: z.lastPivotIndex,
    pivotCount: z.pivotCount,
    touchCount: z.touchCount,
    strength: z.strength,
    role: z.role,
    status: z.status,
    ...(z.expiredAt !== undefined ? { expiredAt: z.expiredAt } : {}),
    ...(z.mergedAt !== undefined ? { mergedAt: z.mergedAt } : {}),
  };
}

/**
 * Detects causal Support/Resistance zones by clustering confirmed major pivots
 * within srAtrTolerance * ATR(14). Zone bounds are frozen at formation using the
 * confirmation candle's ATR(14). Overlapping or touching zones merge causally
 * into a new zone (union bounds, summed strength) at the later formedAt.
 */
export function detectSrZones(
  candles: readonly Candle[],
  majorSwings: readonly SwingPoint[],
  atr: readonly number[],
  config: SrConfig
): SrZone[] {
  const lookback = Math.max(1, Math.floor(config.srLookbackCandles));
  const tolMult = Math.max(0, config.srAtrTolerance);

  const swingsByConfirm = new Map<number, SwingPoint[]>();
  for (const s of majorSwings) {
    const bucket = swingsByConfirm.get(s.confirmIndex);
    if (bucket) {
      bucket.push(s);
    } else {
      swingsByConfirm.set(s.confirmIndex, [s]);
    }
  }

  const zones: MutableSrZone[] = [];
  const activeZones: MutableSrZone[] = [];
  let pendingPivots: SwingPoint[] = [];

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;
    const currentAtr = atr[cIdx] ?? 0;
    const breakDist = 0.25 * currentAtr;

    // 1. Update active zones formed before this candle
    for (let i = activeZones.length - 1; i >= 0; i--) {
      const z = activeZones[i];
      if (!z || z.status !== "active") {
        activeZones.splice(i, 1);
        continue;
      }
      if (z.formIndex >= cIdx) continue;

      if (cIdx - z.lastPivotIndex >= lookback) {
        z.status = "expired";
        z.expiredAt = candle.time;
        activeZones.splice(i, 1);
        continue;
      }

      const touched = candle.low <= z.high && candle.high >= z.low;
      if (touched) {
        if (z.role === "support" && candle.close > z.high) {
          z.touchCount += 1;
          z.strength = z.pivotCount + z.touchCount;
        } else if (z.role === "resistance" && candle.close < z.low) {
          z.touchCount += 1;
          z.strength = z.pivotCount + z.touchCount;
        }
      }

      if (z.role === "support" && candle.close < z.low - breakDist) {
        z.role = "resistance";
      } else if (z.role === "resistance" && candle.close > z.high + breakDist) {
        z.role = "support";
      }
    }

    // 2. Drop pending pivots outside the rolling lookback window
    pendingPivots = pendingPivots.filter(
      (p) => cIdx - p.pivotIndex < lookback
    );

    // 3. Process major swings confirmed on this candle
    const confirmed = swingsByConfirm.get(cIdx);
    if (!confirmed) continue;

    const tol = tolMult * currentAtr;
    const pad = 0.1 * currentAtr;

    for (const p of confirmed) {
      let bestZone: MutableSrZone | undefined;
      let bestZoneDist = Number.POSITIVE_INFINITY;

      for (const z of activeZones) {
        if (z.status !== "active") continue;
        const dist = Math.abs(p.price - z.mid);
        if (dist <= tol && dist < bestZoneDist) {
          bestZone = z;
          bestZoneDist = dist;
        }
      }

      if (bestZone) {
        bestZone.pivotCount += 1;
        bestZone.lastPivotTime = p.pivotTime;
        bestZone.lastPivotIndex = p.pivotIndex;
        bestZone.strength = bestZone.pivotCount + bestZone.touchCount;
        continue;
      }

      let bestPendingIdx = -1;
      let bestPendingDist = Number.POSITIVE_INFINITY;
      for (let qIdx = 0; qIdx < pendingPivots.length; qIdx++) {
        const q = pendingPivots[qIdx];
        if (!q) continue;
        const dist = Math.abs(p.price - q.price);
        if (dist <= tol && dist < bestPendingDist) {
          bestPendingDist = dist;
          bestPendingIdx = qIdx;
        }
      }

      if (bestPendingIdx !== -1) {
        const partner = pendingPivots[bestPendingIdx];
        pendingPivots.splice(bestPendingIdx, 1);
        if (!partner) continue;

        const rawLow = Math.min(p.price, partner.price);
        const rawHigh = Math.max(p.price, partner.price);
        const low = rawLow - pad;
        const high = rawHigh + pad;
        const mid = (low + high) / 2;

        insertAndMergeZone(
          zones,
          activeZones,
          {
            id: `sr:${String(candle.time)}:${String(partner.pivotTime)}:${String(p.pivotTime)}`,
            low,
            high,
            mid,
            formedAt: candle.time,
            formIndex: cIdx,
            startTime: Math.min(p.pivotTime, partner.pivotTime),
            lastPivotTime: p.pivotTime,
            lastPivotIndex: p.pivotIndex,
            pivotCount: 2,
            touchCount: 0,
            strength: 2,
            role: candle.close >= mid ? "support" : "resistance",
            status: "active",
          },
          cIdx,
          candle
        );
      } else {
        pendingPivots.push(p);
      }
    }
  }

  return zones.map(toImmutableZone);
}

/**
 * Selects up to maxZones active S/R zones, prioritizing highest strength and
 * nearest distance to currentPrice.
 */
export function selectTopSrZones(
  zones: readonly SrZone[],
  currentPrice: number,
  maxZones: number
): SrZone[] {
  const limit = Math.max(0, Math.floor(maxZones));
  if (limit === 0) return [];

  return zones
    .filter((z) => z.status === "active")
    .sort((a, b) => {
      if (b.strength !== a.strength) return b.strength - a.strength;
      const distA = Math.abs(a.mid - currentPrice);
      const distB = Math.abs(b.mid - currentPrice);
      if (distA !== distB) return distA - distB;
      return b.formedAt - a.formedAt;
    })
    .slice(0, limit);
}
