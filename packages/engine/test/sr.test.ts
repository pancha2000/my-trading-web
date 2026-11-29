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
});
