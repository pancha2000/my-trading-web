import { describe, expect, it } from "vitest";
import type { SwingPoint } from "../src/types.js";
import {
  detectPremiumDiscount,
  getActivePremiumDiscount,
} from "../src/premiumDiscount.js";

function majorSwing(
  idx: number,
  type: "high" | "low",
  price: number,
  n = 10
): SwingPoint {
  return {
    id: `swing:major:${type}:${String(1000 + idx * 60)}`,
    scope: "major",
    type,
    price,
    pivotTime: 1000 + idx * 60,
    pivotIndex: idx,
    formedAt: 1000 + (idx + n) * 60,
    confirmIndex: idx + n,
    status: "active",
  };
}

describe("detectPremiumDiscount", () => {
  it("computes 50% equilibrium and bullish OTE 62-79% retracement when latest leg is bullish", () => {
    const low = majorSwing(10, "low", 100);
    const high = majorSwing(25, "high", 200);

    const ranges = detectPremiumDiscount([low, high]);
    expect(ranges).toHaveLength(1);
    const active = getActivePremiumDiscount(ranges);
    expect(active).toMatchObject({
      high: 200,
      low: 100,
      equilibrium: 150,
      legDirection: "bullish",
      startTime: high.pivotTime,
      formedAt: high.formedAt,
      status: "active",
    });
    // 62% to 79% retracement down from 200 toward 100 -> [121, 138]
    expect(active?.oteLow).toBeCloseTo(121, 8);
    expect(active?.oteHigh).toBeCloseTo(138, 8);
  });

  it("computes bearish OTE 62-79% retracement when latest leg is bearish", () => {
    const high = majorSwing(10, "high", 200);
    const low = majorSwing(25, "low", 100);

    const ranges = detectPremiumDiscount([high, low]);
    const active = getActivePremiumDiscount(ranges);
    expect(active).toMatchObject({
      high: 200,
      low: 100,
      equilibrium: 150,
      legDirection: "bearish",
      startTime: low.pivotTime,
      formedAt: low.formedAt,
      status: "active",
    });
    // 62% to 79% retracement up from 100 toward 200 -> [162, 179]
    expect(active?.oteLow).toBeCloseTo(162, 8);
    expect(active?.oteHigh).toBeCloseTo(179, 8);
  });

  it("updates range only after a new major pivot is confirmed and marks previous range superseded", () => {
    const l1 = majorSwing(10, "low", 100); // formedAt 2200
    const h1 = majorSwing(25, "high", 200); // formedAt 3100
    const l2 = majorSwing(40, "low", 120); // formedAt 4000

    const beforeL2 = detectPremiumDiscount([l1, h1]);
    expect(getActivePremiumDiscount(beforeL2)?.low).toBe(100);

    const afterL2 = detectPremiumDiscount([l1, h1, l2]);
    expect(afterL2).toHaveLength(2);
    expect(afterL2[0]?.status).toBe("superseded");
    expect(afterL2[0]?.supersededAt).toBe(l2.formedAt);
    expect(afterL2[1]).toMatchObject({
      high: 200,
      low: 120,
      equilibrium: 160,
      legDirection: "bearish",
      startTime: l2.pivotTime,
      formedAt: l2.formedAt,
      status: "active",
    });
  });

  it("returns empty when only one side of major swing has confirmed", () => {
    expect(detectPremiumDiscount([majorSwing(10, "high", 200)])).toEqual([]);
  });
});
