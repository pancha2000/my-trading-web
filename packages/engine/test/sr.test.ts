import { describe, expect, it } from "vitest";
import type { Candle, SwingPoint } from "../src/types.js";
import { detectSrZones, selectTopSrZones } from "../src/sr.js";

function flatCandles(count: number, baseClose = 100, range = 4): Candle[] {
  return Array.from({ length: count }, (_, idx) => ({
    time: 1000 + idx * 60,
    open: baseClose,
    high: baseClose + range / 2,
    low: baseClose - range / 2,
    close: baseClose,
    volume: 100,
  }));
}

function majorLow(idx: number, price: number, n = 2): SwingPoint {
  return {
    id: `swing:major:low:${String(1000 + idx * 60)}`,
    scope: "major",
    type: "low",
    price,
    pivotTime: 1000 + idx * 60,
    pivotIndex: idx,
    formedAt: 1000 + (idx + n) * 60,
    confirmIndex: idx + n,
    status: "active",
  };
}

describe("detectSrZones", () => {
  it("clusters two nearby major pivots into a padded S/R zone", () => {
    const candles = flatCandles(20, 110, 4); // ATR = 4
    const atr = Array.from({ length: 20 }, () => 4);
    const swings = [majorLow(2, 100), majorLow(8, 101)]; // diff=1 <= 0.5*4=2

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });

    expect(zones).toHaveLength(1);
    const z = zones[0];
    expect(z?.low).toBeCloseTo(100 - 0.4, 8);
    expect(z?.high).toBeCloseTo(101 + 0.4, 8);
    expect(z?.strength).toBe(2);
    expect(z?.role).toBe("support"); // close 110 >= mid 100.5
    expect(z?.formedAt).toBe(candles[10]?.time);
    expect(z?.startTime).toBe(candles[2]?.time);
  });

  it("increments strength on touch-and-close-outside and flips role on >0.25xATR break", () => {
    const candles = flatCandles(18, 110, 4);
    // Zone forms at cIdx=10: low=99.6, high=101.4, ATR=4 (0.25*ATR=1.0)
    // cIdx=12: touches zone (low=100) and closes back above (close=105) -> touchCount=1, strength=3
    candles[12] = {
      time: candles[12]?.time ?? 0,
      open: 104,
      high: 106,
      low: 100,
      close: 105,
      volume: 100,
    };
    // cIdx=14..17: closes below 99.6 - 1.0 = 98.6 -> close=97 flips support -> resistance
    for (let idx = 14; idx < 18; idx++) {
      candles[idx] = {
        time: candles[idx]?.time ?? 0,
        open: 98,
        high: 99,
        low: 96,
        close: 97,
        volume: 100,
      };
    }

    const atr = Array.from({ length: 18 }, () => 4);
    const swings = [majorLow(2, 100), majorLow(8, 101)];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });

    expect(zones[0]?.touchCount).toBe(1);
    expect(zones[0]?.strength).toBe(3);
    expect(zones[0]?.role).toBe("resistance");
  });

  it("expires zones whose last pivot falls outside lookback window", () => {
    const candles = flatCandles(40, 110, 4);
    const atr = Array.from({ length: 40 }, () => 4);
    const swings = [majorLow(2, 100), majorLow(6, 101)];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 20,
      srAtrTolerance: 0.5,
    });

    expect(zones[0]?.status).toBe("expired");
    expect(zones[0]?.expiredAt).toBe(candles[26]?.time);
  });

  it("selectTopSrZones ranks active zones by strength then proximity", () => {
    const candles = flatCandles(25, 110, 2); // 109..111, untouched by zones below 106
    const atr = Array.from({ length: 25 }, () => 4);
    // Zone A around 100 (strength 3), Zone B around 104 (strength 2), Zone C around 120 (strength 2)
    const swings = [
      majorLow(1, 100),
      majorLow(3, 100.5),
      majorLow(5, 100.2),
      majorLow(7, 104),
      majorLow(9, 104.2),
      majorLow(11, 120),
      majorLow(13, 120.2),
    ];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });
    const top2 = selectTopSrZones(zones, 106, 2);
    expect(top2).toHaveLength(2);
    expect(top2[0]?.strength).toBe(3);
    expect(top2[1]?.mid).toBeCloseTo(104.1, 1);
  });

  it("merges overlapping and touching S/R zones causally with union bounds and summed strength", () => {
    // Candles 0..17 have ATR=10 (tol=5, pad=1):
    //   Z1 from 96 & 100 -> [95, 101] (mid=98, strength 2)
    //   Z2 from 106 & 110 -> [105, 111] (mid=108, strength 2) -> Wait: use 104 & 108 -> [103, 109] (mid=106)
    // Candles 18..27 have ATR=4 (tol=2, pad=0.4):
    //   100.8 (dist to 98=2.8 > 2, dist to 106=5.2 > 2) -> pending
    //   102.7 (dist to 106=3.3 > 2, dist to 100.8=1.9 <= 2) -> candidate [100.4, 103.1] overlaps BOTH Z1 & Z2!
    const candles = flatCandles(28, 120, 2);
    const atr = Array.from({ length: 28 }, (_, idx) => (idx < 18 ? 10 : 4));
    const swings = [
      majorLow(2, 96),
      majorLow(8, 100),
      majorLow(10, 104),
      majorLow(14, 108),
      majorLow(16, 100.8),
      majorLow(20, 102.7),
    ];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });

    const active = zones.filter((z) => z.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]?.low).toBeCloseTo(95, 8);
    expect(active[0]?.high).toBeCloseTo(109, 8);
    expect(active[0]?.strength).toBe(6);
    expect(active[0]?.formedAt).toBe(candles[22]?.time);

    // Prior overlapping zones remain in history with status="merged"
    const merged = zones.filter((z) => z.status === "merged");
    expect(merged).toHaveLength(2);
    expect(merged.every((z) => z.mergedAt === candles[22]?.time)).toBe(true);
  });

  it("merges zones whose edges touch exactly (z1.high === z2.low)", () => {
    const candles = flatCandles(24, 120, 2);
    // Z1 forms at idx 8 with ATR=5 (tol=2.5, pad=0.5) from 98 & 100 -> [97.5, 100.5] (mid=99)
    // Z2 forms at idx 16 with ATR=2 (tol=1.0, pad=0.2) from 100.7 & 101.5 -> [100.5, 101.7]
    // Notice |100.7 - 99| = 1.7 > tol 1.0 so it forms Z2, whose low 100.5 touches Z1.high 100.5!
    const atr = Array.from({ length: 24 }, (_, idx) => (idx < 12 ? 5 : 2));
    const swings = [
      majorLow(2, 98),
      majorLow(6, 100),
      majorLow(10, 100.7),
      majorLow(14, 101.5),
    ];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });

    const active = zones.filter((z) => z.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]?.low).toBeCloseTo(97.5, 8);
    expect(active[0]?.high).toBeCloseTo(101.7, 8);
    expect(active[0]?.strength).toBe(4);
  });
});
