import { describe, expect, it } from "vitest";
import { DEFAULT_ENGINE_CONFIG, type Candle, type SwingPoint } from "../src/types.js";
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

  it("increments strength on touch-and-close-outside and requires >0.35xATR break to flip role", () => {
    const candles = flatCandles(19, 110, 4);
    // Zone forms at cIdx=10: low=99.6, high=101.4, ATR=4 (0.35*ATR=1.4 -> break below 98.2)
    // cIdx=12: touches zone (low=100) and closes back above (close=105) -> touchCount=1, qualityTouchCount=1
    candles[12] = {
      time: candles[12]?.time ?? 0,
      open: 104,
      high: 106,
      low: 100,
      close: 105,
      volume: 100,
    };
    // cIdx=13: close=98.4 (< 99.6 - 1.0 but >= 99.6 - 1.4 = 98.2) -> does NOT flip under 0.35xATR!
    candles[13] = {
      time: candles[13]?.time ?? 0,
      open: 100,
      high: 101,
      low: 98,
      close: 98.4,
      volume: 100,
    };
    // cIdx=14..18: closes below 99.6 - 1.4 = 98.2 -> close=97 flips support -> resistance
    for (let idx = 14; idx < 19; idx++) {
      candles[idx] = {
        time: candles[idx]?.time ?? 0,
        open: 98,
        high: 99,
        low: 96,
        close: 97,
        volume: 100,
      };
    }

    const atr = Array.from({ length: 19 }, () => 4);
    const swings = [majorLow(2, 100), majorLow(8, 101)];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 1500,
      srAtrTolerance: 0.75,
    });

    expect(zones[0]?.touchCount).toBe(1);
    expect(zones[0]?.qualityTouchCount).toBe(1); // bullish close 105 - 101.4 = 3.6 >= 0.5*4 = 2.0
    expect(zones[0]?.flipCount).toBe(1);
    expect(zones[0]?.flippedAt).toBe(candles[14]?.time);
    // strength = pivotCount(2) + touchCount(1) + qualityTouchCount(1) + flipBonus(2) = 6
    expect(zones[0]?.strength).toBe(6);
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

  it("selectTopSrZones balances BUY/SELL zones around currentPrice using distance-weighted relevance", () => {
    const candles = flatCandles(25, 110, 2);
    const atr = Array.from({ length: 25 }, () => 4);
    // Z1 ~100.25 (strength 3, support <= 110), Z2 ~106.1 (strength 2, support <= 110),
    // Z3 ~115.1 (strength 2, resistance > 110), Z4 ~140.1 (strength 4, resistance > 110 far)
    const swings = [
      majorLow(1, 100),
      majorLow(3, 100.5),
      majorLow(5, 100.2),
      majorLow(7, 106),
      majorLow(9, 106.2),
      majorLow(11, 115),
      majorLow(13, 115.2),
      majorLow(15, 140),
      majorLow(17, 140.2),
      majorLow(19, 140.1),
      majorLow(21, 140.3),
    ];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });
    const top2 = selectTopSrZones(zones, 110, 2);
    expect(top2).toHaveLength(2);
    // ceil(2/2)=1 support (BUY) + floor(2/2)=1 resistance (SELL)
    expect(top2.filter((z) => z.role === "support")).toHaveLength(1);
    expect(top2.filter((z) => z.role === "resistance")).toHaveLength(1);
    // Nearby 106.1 beats far 100.25; nearby 115.1 (dist=5.1) beats very far 140.15 (dist=30.15, strong 4)
    expect(top2.find((z) => z.role === "support")?.mid).toBeCloseTo(106.1, 1);
    expect(top2.find((z) => z.role === "resistance")?.mid).toBeCloseTo(115.1, 1);
  });

  it("merges overlapping and touching S/R zones causally within 1.5xATR height limit", () => {
    // ATR=4 throughout (1.5*ATR=6.0, pad=0.4), srAtrTolerance=0.3 (tol=1.2):
    //   Z1 from 95.3 & 96.3 -> [94.9, 96.7] (mid=95.8, strength 2)
    //   Z2 from 98.9 & 99.9 -> [98.5, 100.3] (mid=99.4, strength 2)
    //   Swings 97.05 & 98.15 (dist to mids 1.25 > 1.2) form candidate [96.65, 98.55] overlapping Z1 & Z2
    //   Union [94.9, 100.3] height 5.4 <= 6.0!
    const candles = flatCandles(26, 120, 2);
    const atr = Array.from({ length: 26 }, () => 4);
    const swings = [
      majorLow(2, 95.3),
      majorLow(6, 96.3),
      majorLow(10, 98.9),
      majorLow(14, 99.9),
      majorLow(16, 97.05),
      majorLow(20, 98.15),
    ];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.3,
    });

    const active = zones.filter((z) => z.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]?.low).toBeCloseTo(94.9, 8);
    expect(active[0]?.high).toBeCloseTo(100.3, 8);
    expect(active[0]?.strength).toBe(6);
    expect(active[0]?.formedAt).toBe(candles[22]?.time);

    const merged = zones.filter((z) => z.status === "merged");
    expect(merged).toHaveLength(2);
    expect(merged.every((z) => z.mergedAt === candles[22]?.time)).toBe(true);
  });

  it("merges zones whose edges touch exactly (z1.high === z2.low) within 1.5xATR", () => {
    const candles = flatCandles(24, 120, 2);
    // Z1 forms at idx 8 with ATR=5 (tol=2.5, pad=0.5) from 98 & 100 -> [97.5, 100.5] (mid=99)
    // Z2 forms at idx 16 with ATR=3 (tol=1.5, pad=0.3, 1.5*ATR=4.5) from 100.8 & 101.7 -> [100.5, 102.0]
    // Notice |100.8 - 99| = 1.8 > tol 1.5, so it forms Z2 touching Z1 at 100.5, union height 4.5 <= 4.5!
    const atr = Array.from({ length: 24 }, (_, idx) => (idx < 12 ? 5 : 3));
    const swings = [
      majorLow(2, 98),
      majorLow(6, 100),
      majorLow(10, 100.8),
      majorLow(14, 101.7),
    ];

    const zones = detectSrZones(candles, swings, atr, {
      srLookbackCandles: 500,
      srAtrTolerance: 0.5,
    });

    const active = zones.filter((z) => z.status === "active");
    expect(active).toHaveLength(1);
    expect(active[0]?.low).toBeCloseTo(97.5, 8);
    expect(active[0]?.high).toBeCloseTo(102.0, 8);
    expect(active[0]?.strength).toBe(4);
  });

  it("prevents runaway giant merged zones exceeding 1.5xATR and caps newly created zones", () => {
    const candles = flatCandles(30, 120, 2);
    // Phase 1 (idx < 18): ATR=10 -> Z1=[95, 101] (height 6), Z2=[103, 109] (height 6)
    // Phase 2 (idx >= 18): ATR=4 (1.5*ATR = 6.0) -> bridging candidate [100.4, 103.1] would create height 14 > 6.0!
    const atr = Array.from({ length: 30 }, (_, idx) => (idx < 18 ? 10 : 4));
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
    // No active zone spans a giant merged band, and active zones never overlap
    expect(active.some((z) => z.high - z.low > 6.5)).toBe(false);
    const sorted = [...active].sort((a, b) => a.low - b.low);
    for (let i = 1; i < sorted.length; i++) {
      expect((sorted[i - 1]?.high ?? 0) < (sorted[i]?.low ?? 0)).toBe(true);
    }

    // Capped at <= 1.5*ATR while still containing both paired pivots when span <= 1.5*ATR
    const wideSwings = [majorLow(2, 100), majorLow(6, 105.6)]; // span=5.6 <= 1.5*4=6 -> paired & padded within 6.0
    const wideZones = detectSrZones(
      flatCandles(15, 120, 2),
      wideSwings,
      Array.from({ length: 15 }, () => 4),
      { srLookbackCandles: 500, srAtrTolerance: 2.5 }
    );
    expect(wideZones).toHaveLength(1);
    expect((wideZones[0]?.high ?? 0) - (wideZones[0]?.low ?? 0)).toBeCloseTo(
      6,
      8
    );
    expect(wideZones[0]?.low ?? Infinity).toBeLessThanOrEqual(100);
    expect(wideZones[0]?.high ?? -Infinity).toBeGreaterThanOrEqual(105.6);

    // Rejects pairing pivots whose span alone exceeds 1.5*ATR even when srAtrTolerance is very wide
    const tooWideZones = detectSrZones(
      flatCandles(15, 120, 2),
      [majorLow(2, 100), majorLow(6, 108)],
      Array.from({ length: 15 }, () => 4),
      { srLookbackCandles: 500, srAtrTolerance: 2.5 }
    );
    expect(tooWideZones).toHaveLength(0);
  });

  it("keeps flipCount <= 3 active and invalidates chopped zones at flipCount > 3; srLookbackCandles=0 disables age expiry", () => {
    const candles = flatCandles(22, 110, 4);
    // Forms at idx 10 around [99.6, 101.4], ATR=4 (0.35*ATR=1.4 -> flip below 98.2 / above 102.8)
    // Flip 1 at idx 12 (support -> resistance): close=97 < 98.2
    candles[12] = {
      time: candles[12]?.time ?? 0,
      open: 100,
      high: 101,
      low: 96,
      close: 97,
      volume: 100,
    };
    // Flip 2 at idx 14 (resistance -> support): close=104 > 102.8
    candles[14] = {
      time: candles[14]?.time ?? 0,
      open: 98,
      high: 105,
      low: 98,
      close: 104,
      volume: 100,
    };
    // Flip 3 at idx 16 (support -> resistance): flipCount === 3 stays ACTIVE!
    candles[16] = {
      time: candles[16]?.time ?? 0,
      open: 102,
      high: 102,
      low: 96,
      close: 97,
      volume: 100,
    };
    // idx 17 holds inside/below 102.8 so flip #4 specifically occurs on idx 18
    candles[17] = {
      time: candles[17]?.time ?? 0,
      open: 97,
      high: 101,
      low: 97,
      close: 100,
      volume: 100,
    };

    const atr22 = Array.from({ length: 22 }, () => 4);
    const swings22 = [majorLow(2, 100), majorLow(8, 101)];
    const atThreeFlips = detectSrZones(candles.slice(0, 18), swings22, atr22, {
      srLookbackCandles: 1500,
      srAtrTolerance: 0.75,
    });
    expect(atThreeFlips[0]?.flipCount).toBe(3);
    expect(atThreeFlips[0]?.status).toBe("active");

    // Flip 4 at idx 18 (resistance -> support): flipCount === 4 > 3 -> expires!
    candles[18] = {
      time: candles[18]?.time ?? 0,
      open: 98,
      high: 105,
      low: 98,
      close: 104,
      volume: 100,
    };
    const atFourFlips = detectSrZones(candles, swings22, atr22, {
      srLookbackCandles: 1500,
      srAtrTolerance: 0.75,
    });
    expect(atFourFlips[0]?.flipCount).toBe(4);
    expect(atFourFlips[0]?.status).toBe("expired");
    expect(atFourFlips[0]?.expiredAt).toBe(candles[18].time);

    // srLookbackCandles = 0 disables age expiry & default 1500/0.75 keeps >500-bar macro zones active
    expect(DEFAULT_ENGINE_CONFIG.srLookbackCandles).toBe(1500);
    expect(DEFAULT_ENGINE_CONFIG.srAtrTolerance).toBe(0.75);
    const longCandles = flatCandles(700, 110, 4);
    const noExpiryZones = detectSrZones(
      longCandles.slice(0, 60),
      [majorLow(2, 100), majorLow(6, 102.5)], // diff=2.5 <= 0.75*4=3.0 (would miss at old 0.5 tol)
      Array.from({ length: 60 }, () => 4),
      { srLookbackCandles: 0, srAtrTolerance: 0.75 }
    );
    expect(noExpiryZones).toHaveLength(1);
    expect(noExpiryZones[0]?.status).toBe("active");

    const macroZones = detectSrZones(
      longCandles,
      [majorLow(2, 100), majorLow(6, 102.5)],
      Array.from({ length: 700 }, () => 4),
      DEFAULT_ENGINE_CONFIG
    );
    expect(macroZones).toHaveLength(1);
    expect(macroZones[0]?.status).toBe("active");
  });

  it("SR-1: keeps lastPivotIndex monotonic when clustering an earlier-pivot swing confirmed later", () => {
    const delayedPivot: SwingPoint = {
      id: "swing:major:low:delayed",
      scope: "major",
      type: "low",
      price: 101.0,
      pivotTime: 1000 + 3 * 60,
      pivotIndex: 3,
      formedAt: 1000 + 8 * 60,
      confirmIndex: 8,
      status: "active",
    };
    const zones = detectSrZones(
      flatCandles(15, 120, 2),
      [majorLow(2, 100), majorLow(5, 101.2), delayedPivot],
      Array.from({ length: 15 }, () => 4),
      { srLookbackCandles: 500, srAtrTolerance: 0.75 }
    );
    expect(zones).toHaveLength(1);
    expect(zones[0]?.lastPivotIndex).toBe(5);
    expect(zones[0]?.lastPivotTime).toBe(1000 + 5 * 60);
  });

  it("SR-2: refreshes lastTouchIndex on quality rejection so active zones do not expire prematurely", () => {
    const candles = flatCandles(35, 120, 2);
    // At candle 20, dip into support zone (~99.6..102.4) and reject strongly (>= 0.5*ATR=2 above z.high)
    candles[20] = {
      time: 1000 + 20 * 60,
      open: 101,
      high: 106,
      low: 101,
      close: 105.5,
      volume: 200,
    };
    const zones = detectSrZones(
      candles,
      [majorLow(2, 100), majorLow(6, 102)],
      Array.from({ length: 35 }, () => 4),
      { srLookbackCandles: 20, srAtrTolerance: 0.75 }
    );
    expect(zones).toHaveLength(1);
    expect(zones[0]?.qualityTouchCount).toBeGreaterThanOrEqual(1);
    expect(zones[0]?.lastTouchIndex).toBe(20);
    // 34 - 6 = 28 > lookback(20), yet 34 - 20 = 14 <= 20 so zone remains active
    expect(zones[0]?.status).toBe("active");
  });

  it("SR-3: includes an active support/resistance zone straddling currentPrice even if z.mid sits on the far side", () => {
    const straddlingSupport = {
      id: "sr:straddle",
      role: "support" as const,
      low: 99,
      high: 101,
      mid: 100,
      startTime: 1000,
      lastPivotTime: 2000,
      lastPivotIndex: 20,
      lastTouchIndex: 22,
      formedAt: 1500,
      formIndex: 10,
      pivotCount: 2,
      touchCount: 3,
      qualityTouchCount: 2,
      flipCount: 0,
      strength: 9,
      status: "active" as const,
    };
    const lowerSupport = {
      ...straddlingSupport,
      id: "sr:lower",
      low: 92,
      high: 94,
      mid: 93,
      strength: 5,
    };
    const selected = selectTopSrZones(
      [straddlingSupport, lowerSupport],
      99.5, // strictly inside [99, 101], though z.mid = 100 > 99.5
      1
    );
    expect(selected.map((z) => z.id)).toEqual(["sr:straddle"]);
  });
});
