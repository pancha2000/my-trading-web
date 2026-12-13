import type {
  Candle,
  LiquidityLevel,
  LiquidityLevelKind,
  LiquidityLevelStatus,
  LiquidityLevelSweep,
  SwingPoint,
} from "./types.js";

export interface LiquidityConfig {
  readonly liquidityAtrTolerance?: number;
}

export interface LiquidityResult {
  readonly levels: readonly LiquidityLevel[];
  readonly sweeps: readonly LiquidityLevelSweep[];
}

interface MutableLevel {
  readonly id: string;
  readonly kind: LiquidityLevelKind;
  readonly side: "high" | "low";
  readonly price: number;
  readonly startTime: number;
  readonly formedAt: number;
  readonly formIndex: number;
  pivotCount: number;
  status: LiquidityLevelStatus;
  sweptAt?: number;
  consumedAt?: number;
  expiredAt?: number;
}

interface PeriodBucket {
  readonly index: number;
  high: number;
  low: number;
  highTime: number;
  lowTime: number;
}

function utcDayIndex(timeSec: number): number {
  return Math.floor(timeSec / 86400);
}

function utcWeekIndex(timeSec: number): number {
  // 1970-01-05 (Monday 00:00 UTC) is day 4 -> (day + 3) / 7 aligns weeks to Monday 00:00 UTC.
  return Math.floor((utcDayIndex(timeSec) + 3) / 7);
}

function isPeriodKind(kind: LiquidityLevelKind): boolean {
  return kind === "PDH" || kind === "PDL" || kind === "PWH" || kind === "PWL";
}

function toImmutableLevel(l: MutableLevel): LiquidityLevel {
  return {
    id: l.id,
    kind: l.kind,
    side: l.side,
    price: l.price,
    startTime: l.startTime,
    formedAt: l.formedAt,
    formIndex: l.formIndex,
    pivotCount: l.pivotCount,
    status: l.status,
    ...(l.sweptAt !== undefined ? { sweptAt: l.sweptAt } : {}),
    ...(l.consumedAt !== undefined ? { consumedAt: l.consumedAt } : {}),
    ...(l.expiredAt !== undefined ? { expiredAt: l.expiredAt } : {}),
  };
}

/**
 * Detects EQH/EQL clusters (frozen causally at formation) and previous
 * UTC day/week highs and lows (PDH, PDL, PWH, PWL), tracking wick-only sweeps
 * and body-close consumption.
 * Decision: a swept level stays marked "swept" until a body close consumes it.
 */
export function detectLiquidity(
  candles: readonly Candle[],
  swings: readonly SwingPoint[],
  atr: readonly number[],
  config: LiquidityConfig = {}
): LiquidityResult {
  const tolMult = Math.max(0, config.liquidityAtrTolerance ?? 0.1);

  const swingsByConfirm = new Map<number, SwingPoint[]>();
  for (const s of swings) {
    const bucket = swingsByConfirm.get(s.confirmIndex);
    if (bucket) {
      bucket.push(s);
    } else {
      swingsByConfirm.set(s.confirmIndex, [s]);
    }
  }

  const levels: MutableLevel[] = [];
  const activeLevels: MutableLevel[] = [];
  const sweeps: LiquidityLevelSweep[] = [];
  let pendingHighs: SwingPoint[] = [];
  let pendingLows: SwingPoint[] = [];

  let currentDay: PeriodBucket | null = null;
  let currentWeek: PeriodBucket | null = null;

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;

    // 1. Check UTC day / week rollovers -> emit previous completed period PDH/PDL/PWH/PWL
    const dayIdx = utcDayIndex(candle.time);
    if (currentDay === null) {
      currentDay = {
        index: dayIdx,
        high: candle.high,
        low: candle.low,
        highTime: candle.time,
        lowTime: candle.time,
      };
    } else if (dayIdx > currentDay.index) {
      for (let i = activeLevels.length - 1; i >= 0; i--) {
        const l = activeLevels[i];
        if (l && (l.kind === "PDH" || l.kind === "PDL")) {
          l.status = "expired";
          l.expiredAt = candle.time;
          activeLevels.splice(i, 1);
        }
      }
      const pdh: MutableLevel = {
        id: `liq:PDH:${String(currentDay.index)}:${String(candle.time)}`,
        kind: "PDH",
        side: "high",
        price: currentDay.high,
        startTime: currentDay.highTime,
        formedAt: candle.time,
        formIndex: cIdx,
        pivotCount: 1,
        status: "active",
      };
      const pdl: MutableLevel = {
        id: `liq:PDL:${String(currentDay.index)}:${String(candle.time)}`,
        kind: "PDL",
        side: "low",
        price: currentDay.low,
        startTime: currentDay.lowTime,
        formedAt: candle.time,
        formIndex: cIdx,
        pivotCount: 1,
        status: "active",
      };
      levels.push(pdh, pdl);
      activeLevels.push(pdh, pdl);
      currentDay = {
        index: dayIdx,
        high: candle.high,
        low: candle.low,
        highTime: candle.time,
        lowTime: candle.time,
      };
    } else {
      if (candle.high > currentDay.high) {
        currentDay.high = candle.high;
        currentDay.highTime = candle.time;
      }
      if (candle.low < currentDay.low) {
        currentDay.low = candle.low;
        currentDay.lowTime = candle.time;
      }
    }

    const weekIdx = utcWeekIndex(candle.time);
    if (currentWeek === null) {
      currentWeek = {
        index: weekIdx,
        high: candle.high,
        low: candle.low,
        highTime: candle.time,
        lowTime: candle.time,
      };
    } else if (weekIdx > currentWeek.index) {
      for (let i = activeLevels.length - 1; i >= 0; i--) {
        const l = activeLevels[i];
        if (l && (l.kind === "PWH" || l.kind === "PWL")) {
          l.status = "expired";
          l.expiredAt = candle.time;
          activeLevels.splice(i, 1);
        }
      }
      const pwh: MutableLevel = {
        id: `liq:PWH:${String(currentWeek.index)}:${String(candle.time)}`,
        kind: "PWH",
        side: "high",
        price: currentWeek.high,
        startTime: currentWeek.highTime,
        formedAt: candle.time,
        formIndex: cIdx,
        pivotCount: 1,
        status: "active",
      };
      const pwl: MutableLevel = {
        id: `liq:PWL:${String(currentWeek.index)}:${String(candle.time)}`,
        kind: "PWL",
        side: "low",
        price: currentWeek.low,
        startTime: currentWeek.lowTime,
        formedAt: candle.time,
        formIndex: cIdx,
        pivotCount: 1,
        status: "active",
      };
      levels.push(pwh, pwl);
      activeLevels.push(pwh, pwl);
      currentWeek = {
        index: weekIdx,
        high: candle.high,
        low: candle.low,
        highTime: candle.time,
        lowTime: candle.time,
      };
    } else {
      if (candle.high > currentWeek.high) {
        currentWeek.high = candle.high;
        currentWeek.highTime = candle.time;
      }
      if (candle.low < currentWeek.low) {
        currentWeek.low = candle.low;
        currentWeek.lowTime = candle.time;
      }
    }

    // 2. Test existing non-consumed/non-expired levels for sweeps or consumption
    for (let i = activeLevels.length - 1; i >= 0; i--) {
      const lvl = activeLevels[i];
      if (!lvl || lvl.status === "consumed" || lvl.status === "expired") {
        activeLevels.splice(i, 1);
        continue;
      }
      if (!isPeriodKind(lvl.kind) && lvl.formIndex >= cIdx) continue;

      if (lvl.side === "high") {
        if (candle.close > lvl.price) {
          lvl.status = "consumed";
          lvl.consumedAt = candle.time;
          activeLevels.splice(i, 1);
        } else if (lvl.status === "active" && candle.high > lvl.price) {
          // Emit once on first wick-through; closed-back-inside levels stay swept and do not re-arm.
          lvl.status = "swept";
          lvl.sweptAt = candle.time;
          sweeps.push({
            id: `liqsweep:${lvl.id}:${String(candle.time)}`,
            levelId: lvl.id,
            kind: lvl.kind,
            side: "high",
            level: lvl.price,
            sweepPrice: candle.high,
            levelStartTime: lvl.startTime,
            levelFormedAt: lvl.formedAt,
            time: candle.time,
            formedAt: candle.time,
          });
        }
      } else {
        if (candle.close < lvl.price) {
          lvl.status = "consumed";
          lvl.consumedAt = candle.time;
          activeLevels.splice(i, 1);
        } else if (lvl.status === "active" && candle.low < lvl.price) {
          lvl.status = "swept";
          lvl.sweptAt = candle.time;
          sweeps.push({
            id: `liqsweep:${lvl.id}:${String(candle.time)}`,
            levelId: lvl.id,
            kind: lvl.kind,
            side: "low",
            level: lvl.price,
            sweepPrice: candle.low,
            levelStartTime: lvl.startTime,
            levelFormedAt: lvl.formedAt,
            time: candle.time,
            formedAt: candle.time,
          });
        }
      }
    }

    // 3. Prune pending single swings already broken by a body close
    pendingHighs = pendingHighs.filter((q) => candle.close <= q.price);
    pendingLows = pendingLows.filter((q) => candle.close >= q.price);

    // 4. Process newly confirmed swings at cIdx for EQH / EQL
    const confirmed = swingsByConfirm.get(cIdx);
    if (!confirmed) continue;

    const tol = tolMult * (atr[cIdx] ?? 0);

    for (const p of confirmed) {
      const targetKind: LiquidityLevelKind = p.type === "high" ? "EQH" : "EQL";

      let matchedLevel: MutableLevel | undefined;
      let bestLevelDist = Number.POSITIVE_INFINITY;
      for (const lvl of activeLevels) {
        if (lvl.kind !== targetKind) continue;
        const dist = Math.abs(p.price - lvl.price);
        if (dist <= tol && dist < bestLevelDist) {
          bestLevelDist = dist;
          matchedLevel = lvl;
        }
      }

      if (matchedLevel) {
        matchedLevel.pivotCount += 1;
        continue;
      }

      const pool = p.type === "high" ? pendingHighs : pendingLows;
      let bestIdx = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < pool.length; i++) {
        const q = pool[i];
        if (!q) continue;
        const dist = Math.abs(p.price - q.price);
        if (dist <= tol && dist < bestDist) {
          bestDist = dist;
          bestIdx = i;
        }
      }

      if (bestIdx !== -1) {
        const partner = pool[bestIdx];
        pool.splice(bestIdx, 1);
        if (!partner) continue;

        const price =
          p.type === "high"
            ? Math.max(p.price, partner.price)
            : Math.min(p.price, partner.price);

        const created: MutableLevel = {
          id: `liq:${targetKind}:${String(partner.pivotTime)}:${String(p.pivotTime)}`,
          kind: targetKind,
          side: p.type,
          price,
          startTime: partner.pivotTime,
          formedAt: candle.time,
          formIndex: cIdx,
          pivotCount: 2,
          status: "active",
        };
        levels.push(created);
        activeLevels.push(created);
      } else {
        pool.push(p);
      }
    }
  }

  return {
    levels: levels.map(toImmutableLevel),
    sweeps,
  };
}

/**
 * Selects up to maxItems non-consumed, non-expired liquidity levels nearest to
 * currentPrice (optionally filtering out PDH/PDL/PWH/PWL).
 */
export function selectLiquidityLevels(
  levels: readonly LiquidityLevel[],
  currentPrice: number,
  includePeriodLevels: boolean,
  maxItems = 10
): LiquidityLevel[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) return [];

  return levels
    .filter((l) => {
      if (l.status === "consumed" || l.status === "expired") return false;
      if (!includePeriodLevels && isPeriodKind(l.kind)) return false;
      return true;
    })
    .sort((a, b) => {
      const distA = Math.abs(a.price - currentPrice);
      const distB = Math.abs(b.price - currentPrice);
      if (distA !== distB) return distA - distB;
      return b.formedAt - a.formedAt;
    })
    .slice(0, limit);
}

/**
 * Filters liquidity sweeps matching enabled level types and returns the most
 * recent maxItems sweeps (0 = all sweeps).
 */
export function selectLiquiditySweeps(
  sweeps: readonly LiquidityLevelSweep[],
  includePeriodLevels: boolean,
  maxItems = 20
): LiquidityLevelSweep[] {
  const limit = Math.max(0, Math.floor(maxItems));
  const filtered = sweeps.filter(
    (s) => includePeriodLevels || !isPeriodKind(s.kind)
  );
  if (limit === 0 || filtered.length <= limit) return filtered;
  return filtered.slice(filtered.length - limit);
}
