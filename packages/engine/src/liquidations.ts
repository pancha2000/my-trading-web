import type { Candle, EstimatedLiqCluster, SwingPoint } from "./types.js";

const LEVERAGE_PROJECTIONS: readonly (readonly [10 | 25 | 50, number])[] = [
  [50, 0.019],
  [25, 0.038],
  [10, 0.095],
];

interface MutableCluster {
  readonly id: string;
  readonly side: "long_liq" | "short_liq";
  readonly leverageTier: 10 | 25 | 50;
  readonly price: number;
  weight: number;
  readonly sourceSwingTime: number;
  readonly formedAt: number;
  status: "active" | "consumed";
  consumedAt?: number;
  readonly estimated: true;
}

function toImmutableCluster(c: MutableCluster): EstimatedLiqCluster {
  return {
    id: c.id,
    side: c.side,
    leverageTier: c.leverageTier,
    price: c.price,
    weight: c.weight,
    sourceSwingTime: c.sourceSwingTime,
    formedAt: c.formedAt,
    status: c.status,
    ...(c.consumedAt !== undefined ? { consumedAt: c.consumedAt } : {}),
    estimated: true,
  };
}

/**
 * Projects estimated leverage liquidation clusters causally below confirmed major lows
 * (`long_liq`) and above confirmed major highs (`short_liq`), merges nearby clusters
 * within `0.5 * ATR(14)`, and consumes clusters once price trades through them.
 */
export function detectEstimatedLiquidations(
  candles: readonly Candle[],
  majorSwings: readonly SwingPoint[],
  atr: readonly number[]
): EstimatedLiqCluster[] {
  const swingsByConfirm = new Map<number, SwingPoint[]>();
  for (const sw of majorSwings) {
    const list = swingsByConfirm.get(sw.confirmIndex);
    if (list) list.push(sw);
    else swingsByConfirm.set(sw.confirmIndex, [sw]);
  }

  const all: MutableCluster[] = [];
  const active: MutableCluster[] = [];

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (!candle) continue;

    // 1. Consume active clusters whose price was traded through after formation
    for (let idx = active.length - 1; idx >= 0; idx--) {
      const cl = active[idx];
      if (!cl || cl.formedAt >= candle.time) continue;
      const swept =
        cl.side === "long_liq"
          ? candle.low <= cl.price
          : candle.high >= cl.price;
      if (swept) {
        cl.status = "consumed";
        cl.consumedAt = candle.time;
        active.splice(idx, 1);
      }
    }

    // 2. Project new clusters from major swings confirmed on bar i
    const confirmed = swingsByConfirm.get(i);
    if (!confirmed) continue;

    const tol = 0.5 * (atr[i] ?? 0);
    for (const sw of confirmed) {
      const side: "long_liq" | "short_liq" =
        sw.type === "low" ? "long_liq" : "short_liq";
      for (const [tier, pct] of LEVERAGE_PROJECTIONS) {
        const projectedPrice =
          side === "long_liq" ? sw.price * (1 - pct) : sw.price * (1 + pct);
        if (!Number.isFinite(projectedPrice) || projectedPrice <= 0) continue;

        let bestMatch: MutableCluster | null = null;
        let bestDist = Infinity;
        if (tol > 0) {
          for (const existing of active) {
            if (existing.side !== side) continue;
            if (existing.sourceSwingTime === sw.pivotTime) continue;
            const dist = Math.abs(existing.price - projectedPrice);
            if (dist <= tol && dist < bestDist) {
              bestDist = dist;
              bestMatch = existing;
            }
          }
        }
        if (bestMatch) {
          bestMatch.weight += 1;
          continue;
        }
        const cl: MutableCluster = {
          id: `estliq:${side}:${String(tier)}x:${String(sw.pivotTime)}`,
          side,
          leverageTier: tier,
          price: projectedPrice,
          weight: 1,
          sourceSwingTime: sw.pivotTime,
          formedAt: sw.formedAt,
          status: "active",
          estimated: true,
        };
        all.push(cl);
        active.push(cl);
      }
    }
  }

  return all.map(toImmutableCluster);
}

/**
 * Selects up to `maxItems` active estimated liquidation clusters prioritized by weight
 * and proximity to `currentPrice`.
 */
export function selectEstimatedLiquidations(
  clusters: readonly EstimatedLiqCluster[],
  currentPrice: number,
  maxItems: number = 6
): EstimatedLiqCluster[] {
  const limit = Math.max(0, Math.floor(maxItems));
  if (limit === 0) return [];

  return clusters
    .filter((c) => c.status === "active")
    .sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      const distA = Math.abs(a.price - currentPrice);
      const distB = Math.abs(b.price - currentPrice);
      if (distA !== distB) return distA - distB;
      return b.formedAt - a.formedAt;
    })
    .slice(0, limit);
}
