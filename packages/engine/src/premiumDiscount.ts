import type {
  PremiumDiscountRange,
  PremiumDiscountStatus,
  SwingPoint,
} from "./types.js";

interface MutableRange {
  readonly id: string;
  readonly high: number;
  readonly low: number;
  readonly equilibrium: number;
  readonly oteLow: number;
  readonly oteHigh: number;
  readonly legDirection: "bullish" | "bearish";
  readonly startTime: number;
  readonly formedAt: number;
  status: PremiumDiscountStatus;
  supersededAt?: number;
}

function toImmutableRange(r: MutableRange): PremiumDiscountRange {
  return {
    id: r.id,
    high: r.high,
    low: r.low,
    equilibrium: r.equilibrium,
    oteLow: r.oteLow,
    oteHigh: r.oteHigh,
    legDirection: r.legDirection,
    startTime: r.startTime,
    formedAt: r.formedAt,
    status: r.status,
    ...(r.supersededAt !== undefined ? { supersededAt: r.supersededAt } : {}),
  };
}

/**
 * Computes causal Premium/Discount ranges from confirmed major swing highs and
 * major swing lows per spec section 6.5.
 */
export function detectPremiumDiscount(
  majorSwings: readonly SwingPoint[]
): PremiumDiscountRange[] {
  const ordered = [...majorSwings].sort(
    (a, b) => a.confirmIndex - b.confirmIndex || a.pivotIndex - b.pivotIndex
  );

  const ranges: MutableRange[] = [];
  let latestHigh: SwingPoint | null = null;
  let latestLow: SwingPoint | null = null;

  let i = 0;
  while (i < ordered.length) {
    const first = ordered[i];
    if (!first) {
      i += 1;
      continue;
    }
    const batchConfirmIdx = first.confirmIndex;
    const batchFormedAt = first.formedAt;

    while (i < ordered.length && ordered[i]?.confirmIndex === batchConfirmIdx) {
      const s = ordered[i];
      if (s) {
        if (s.type === "high") latestHigh = s;
        else latestLow = s;
      }
      i += 1;
    }

    if (!latestHigh || !latestLow) continue;
    if (latestHigh.price <= latestLow.price) continue;

    const high = latestHigh.price;
    const low = latestLow.price;
    const span = high - low;
    const equilibrium = (high + low) / 2;

    const legDirection: "bullish" | "bearish" =
      latestHigh.pivotTime >= latestLow.pivotTime ? "bullish" : "bearish";
    const oteLow =
      legDirection === "bullish" ? high - 0.79 * span : low + 0.62 * span;
    const oteHigh =
      legDirection === "bullish" ? high - 0.62 * span : low + 0.79 * span;

    const prev = ranges[ranges.length - 1];
    if (prev && prev.status === "active") {
      prev.status = "superseded";
      prev.supersededAt = batchFormedAt;
    }

    ranges.push({
      id: `pd:${String(latestHigh.pivotTime)}:${String(latestLow.pivotTime)}:${String(batchFormedAt)}`,
      high,
      low,
      equilibrium,
      oteLow,
      oteHigh,
      legDirection,
      startTime: Math.max(latestHigh.pivotTime, latestLow.pivotTime),
      formedAt: batchFormedAt,
      status: "active",
    });
  }

  return ranges.map(toImmutableRange);
}

/**
 * Returns the currently active Premium/Discount range (if any).
 */
export function getActivePremiumDiscount(
  ranges: readonly PremiumDiscountRange[]
): PremiumDiscountRange | null {
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = ranges[i];
    if (r && r.status === "active") return r;
  }
  return null;
}
