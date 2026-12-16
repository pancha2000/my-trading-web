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
  readonly startTime: number;
  readonly formedAt: number;
  readonly formIndex: number;
  lastPivotTime: number;
  lastPivotIndex: number;
  lastTouchIndex: number;
  pivotCount: number;
  touchCount: number;
  qualityTouchCount: number;
  flipCount: number;
  flippedAt?: number;
  strength: number;
  role: SrRole;
  status: SrStatus;
  expiredAt?: number;
  mergedAt?: number;
}

function computeSrStrength(
  pivotCount: number,
  touchCount: number,
  qualityTouchCount: number,
  flipCount: number
): number {
  return pivotCount + touchCount + qualityTouchCount + (flipCount === 1 ? 2 : 0);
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
  candle: Candle,
  currentAtr: number
): void {
  const maxHeight =
    currentAtr > 0 ? 1.5 * currentAtr : Number.POSITIVE_INFINITY;
  let unionLow = candidate.low;
  let unionHigh = candidate.high;
  const mergeable = new Set<MutableSrZone>();

  // Fixed-point expansion over overlapping active zones that keep height <= 1.5 * ATR.
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const z of activeZones) {
      if (mergeable.has(z) || z.status !== "active") continue;
      if (!rangesOverlapOrTouch(unionLow, unionHigh, z.low, z.high)) continue;
      const nextLow = Math.min(unionLow, z.low);
      const nextHigh = Math.max(unionHigh, z.high);
      if (nextHigh - nextLow <= maxHeight + 1e-9) {
        mergeable.add(z);
        if (nextLow < unionLow) {
          unionLow = nextLow;
          expanded = true;
        }
        if (nextHigh > unionHigh) {
          unionHigh = nextHigh;
          expanded = true;
        }
      }
    }
  }

  let proposed: MutableSrZone;
  if (mergeable.size === 0) {
    proposed = candidate;
  } else {
    let startTime = candidate.startTime;
    let lastPivotTime = candidate.lastPivotTime;
    let lastPivotIndex = candidate.lastPivotIndex;
    let lastTouchIndex = candidate.lastTouchIndex;
    let pivotCount = candidate.pivotCount;
    let touchCount = candidate.touchCount;
    let qualityTouchCount = candidate.qualityTouchCount;
    let flipCount = candidate.flipCount;
    let flippedAt = candidate.flippedAt;

    for (const z of mergeable) {
      startTime = Math.min(startTime, z.startTime);
      lastPivotTime = Math.max(lastPivotTime, z.lastPivotTime);
      lastPivotIndex = Math.max(lastPivotIndex, z.lastPivotIndex);
      lastTouchIndex = Math.max(lastTouchIndex, z.lastTouchIndex);
      pivotCount += z.pivotCount;
      touchCount += z.touchCount;
      qualityTouchCount += z.qualityTouchCount;
      if (z.flipCount > flipCount) {
        flipCount = z.flipCount;
      }
      if (
        z.flippedAt !== undefined &&
        (flippedAt === undefined || z.flippedAt > flippedAt)
      ) {
        flippedAt = z.flippedAt;
      }
    }

    const mid = (unionLow + unionHigh) / 2;
    proposed = {
      id: `sr:merge:${String(candle.time)}:${unionLow.toFixed(6)}:${unionHigh.toFixed(6)}`,
      low: unionLow,
      high: unionHigh,
      mid,
      formedAt: candle.time,
      formIndex: cIdx,
      startTime,
      lastPivotTime,
      lastPivotIndex,
      lastTouchIndex,
      pivotCount,
      touchCount,
      qualityTouchCount,
      flipCount,
      ...(flippedAt !== undefined ? { flippedAt } : {}),
      strength: computeSrStrength(
        pivotCount,
        touchCount,
        qualityTouchCount,
        flipCount
      ),
      role: candle.close >= mid ? "support" : "resistance",
      status: "active",
    };
  }

  // Check if proposed zone still overlaps/touches any non-mergeable active zone.
  const blockedOverlaps: MutableSrZone[] = [];
  for (const z of activeZones) {
    if (z.status !== "active" || mergeable.has(z)) continue;
    if (rangesOverlapOrTouch(proposed.low, proposed.high, z.low, z.high)) {
      if (z.strength > proposed.strength) {
        // Existing active zone is stronger -> keep it without creating a giant band.
        return;
      }
      blockedOverlaps.push(z);
    }
  }

  const sameCandleRemoved = new Set<MutableSrZone>();
  for (const z of mergeable) {
    if (z.formIndex === cIdx) {
      sameCandleRemoved.add(z);
    } else {
      z.status = "merged";
      z.mergedAt = candle.time;
    }
  }
  for (const z of blockedOverlaps) {
    if (z.formIndex === cIdx) {
      sameCandleRemoved.add(z);
    } else {
      z.status = "expired";
      z.expiredAt = candle.time;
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

  if (mergeable.size > 0 || blockedOverlaps.length > 0) {
    for (let i = activeZones.length - 1; i >= 0; i--) {
      const z = activeZones[i];
      if (z && (mergeable.has(z) || blockedOverlaps.includes(z))) {
        activeZones.splice(i, 1);
      }
    }
  }

  zones.push(proposed);
  activeZones.push(proposed);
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
    ...(z.lastTouchIndex >= 0 ? { lastTouchIndex: z.lastTouchIndex } : {}),
    pivotCount: z.pivotCount,
    touchCount: z.touchCount,
    qualityTouchCount: z.qualityTouchCount,
    flipCount: z.flipCount,
    ...(z.flippedAt !== undefined ? { flippedAt: z.flippedAt } : {}),
    strength: z.strength,
    role: z.role,
    status: z.status,
    ...(z.expiredAt !== undefined ? { expiredAt: z.expiredAt } : {}),
    ...(z.mergedAt !== undefined ? { mergedAt: z.mergedAt } : {}),
  };
}

/**
 * Detects causal BUY/SELL (Support/Resistance) zones by clustering confirmed major pivots
 * within srAtrTolerance * ATR(14). Prevents runaway multi-ATR merging (> 1.5 * ATR),
 * scores quality reaction closes and clean S/R flips, and invalidates chopped zones (> 3 flips).
 */
export function detectSrZones(
  candles: readonly Candle[],
  majorSwings: readonly SwingPoint[],
  atr: readonly number[],
  config: SrConfig
): SrZone[] {
  const lookback =
    config.srLookbackCandles <= 0
      ? 0
      : Math.max(1, Math.floor(config.srLookbackCandles));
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
    const breakDist = 0.35 * currentAtr;

    // 1. Update active zones formed before this candle
    for (let i = activeZones.length - 1; i >= 0; i--) {
      const z = activeZones[i];
      if (!z || z.status !== "active") {
        activeZones.splice(i, 1);
        continue;
      }
      if (z.formIndex >= cIdx) continue;

      if (lookback > 0) {
        const lastActivityIndex = Math.max(z.lastPivotIndex, z.lastTouchIndex);
        if (cIdx - lastActivityIndex >= lookback) {
          z.status = "expired";
          z.expiredAt = candle.time;
          activeZones.splice(i, 1);
          continue;
        }
      }

      const touched = candle.low <= z.high && candle.high >= z.low;
      if (touched) {
        if (z.role === "support" && candle.close > z.high) {
          z.touchCount += 1;
          if (
            candle.close > candle.open &&
            candle.close - z.high >= 0.5 * currentAtr
          ) {
            z.qualityTouchCount += 1;
            z.lastTouchIndex = cIdx;
          }
          z.strength = computeSrStrength(
            z.pivotCount,
            z.touchCount,
            z.qualityTouchCount,
            z.flipCount
          );
        } else if (z.role === "resistance" && candle.close < z.low) {
          z.touchCount += 1;
          if (
            candle.close < candle.open &&
            z.low - candle.close >= 0.5 * currentAtr
          ) {
            z.qualityTouchCount += 1;
            z.lastTouchIndex = cIdx;
          }
          z.strength = computeSrStrength(
            z.pivotCount,
            z.touchCount,
            z.qualityTouchCount,
            z.flipCount
          );
        }
      }

      let flipped = false;
      if (z.role === "support" && candle.close < z.low - breakDist) {
        z.role = "resistance";
        flipped = true;
      } else if (z.role === "resistance" && candle.close > z.high + breakDist) {
        z.role = "support";
        flipped = true;
      }
      if (flipped) {
        z.flipCount += 1;
        z.flippedAt = candle.time;
        if (z.flipCount > 3) {
          z.status = "expired";
          z.expiredAt = candle.time;
          activeZones.splice(i, 1);
          continue;
        }
        z.strength = computeSrStrength(
          z.pivotCount,
          z.touchCount,
          z.qualityTouchCount,
          z.flipCount
        );
      }
    }

    // 2. Drop pending pivots outside the rolling lookback window (when lookback > 0)
    if (lookback > 0) {
      pendingPivots = pendingPivots.filter(
        (p) => cIdx - p.pivotIndex < lookback
      );
    }

    // 3. Process major swings confirmed on this candle
    const confirmed = swingsByConfirm.get(cIdx);
    if (!confirmed) continue;

    const tol = tolMult * currentAtr;
    const effectivePairTol =
      currentAtr > 0 ? Math.min(tol, 1.5 * currentAtr) : tol;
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
        bestZone.lastPivotTime = Math.max(bestZone.lastPivotTime, p.pivotTime);
        bestZone.lastPivotIndex = Math.max(
          bestZone.lastPivotIndex,
          p.pivotIndex
        );
        bestZone.strength = computeSrStrength(
          bestZone.pivotCount,
          bestZone.touchCount,
          bestZone.qualityTouchCount,
          bestZone.flipCount
        );
        continue;
      }

      let bestPendingIdx = -1;
      let bestPendingDist = Number.POSITIVE_INFINITY;
      for (let qIdx = 0; qIdx < pendingPivots.length; qIdx++) {
        const q = pendingPivots[qIdx];
        if (!q) continue;
        const dist = Math.abs(p.price - q.price);
        if (dist <= effectivePairTol && dist < bestPendingDist) {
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
        let low = rawLow - pad;
        let high = rawHigh + pad;
        if (currentAtr > 0 && high - low > 1.5 * currentAtr) {
          const maxSpan = 1.5 * currentAtr;
          if (rawHigh - rawLow <= maxSpan) {
            const remPad = (maxSpan - (rawHigh - rawLow)) / 2;
            low = rawLow - remPad;
            high = rawHigh + remPad;
          } else {
            const halfCap = 0.75 * currentAtr;
            const center = (rawLow + rawHigh) / 2;
            low = center - halfCap;
            high = center + halfCap;
          }
        }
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
            lastPivotTime: Math.max(p.pivotTime, partner.pivotTime),
            lastPivotIndex: Math.max(p.pivotIndex, partner.pivotIndex),
            lastTouchIndex: -1,
            pivotCount: 2,
            touchCount: 0,
            qualityTouchCount: 0,
            flipCount: 0,
            strength: 2,
            role: candle.close >= mid ? "support" : "resistance",
            status: "active",
          },
          cIdx,
          candle,
          currentAtr
        );
      } else {
        pendingPivots.push(p);
      }
    }
  }

  return zones.map(toImmutableZone);
}

/**
 * Selects up to maxZones active S/R zones, balancing BUY (support <= currentPrice)
 * and SELL (resistance > currentPrice) zones ranked by distance-weighted relevance.
 */
export function selectTopSrZones(
  zones: readonly SrZone[],
  currentPrice: number,
  maxZones: number
): SrZone[] {
  const limit = Math.max(0, Math.floor(maxZones));
  if (limit === 0) return [];

  const priceScale = Math.max(Math.abs(currentPrice) * 0.02, 1e-9);
  const scoreRelevance = (z: SrZone): number =>
    z.strength / (1 + Math.abs(z.mid - currentPrice) / priceScale);

  const compareZones = (a: SrZone, b: SrZone): number => {
    const relA = scoreRelevance(a);
    const relB = scoreRelevance(b);
    if (relB !== relA) return relB - relA;
    if (b.strength !== a.strength) return b.strength - a.strength;
    const distA = Math.abs(a.mid - currentPrice);
    const distB = Math.abs(b.mid - currentPrice);
    if (distA !== distB) return distA - distB;
    return b.formedAt - a.formedAt;
  };

  const active = zones.filter((z) => z.status === "active").sort(compareZones);
  if (active.length <= limit) return active;

  const buyCap = Math.ceil(limit / 2);
  const sellCap = Math.floor(limit / 2);

  const selected: SrZone[] = [];
  const usedIds = new Set<string>();

  const priceInsideZone = (z: SrZone): boolean =>
    z.low <= currentPrice && currentPrice <= z.high;

  for (const z of active) {
    if (selected.length >= buyCap) break;
    if (
      z.role === "support" &&
      (z.mid <= currentPrice || priceInsideZone(z))
    ) {
      selected.push(z);
      usedIds.add(z.id);
    }
  }

  let sellPicked = 0;
  for (const z of active) {
    if (sellPicked >= sellCap) break;
    if (
      !usedIds.has(z.id) &&
      z.role === "resistance" &&
      (z.mid > currentPrice || priceInsideZone(z))
    ) {
      selected.push(z);
      usedIds.add(z.id);
      sellPicked += 1;
    }
  }

  for (const z of active) {
    if (selected.length >= limit) break;
    if (!usedIds.has(z.id)) {
      selected.push(z);
      usedIds.add(z.id);
    }
  }

  return selected.sort(compareZones);
}
