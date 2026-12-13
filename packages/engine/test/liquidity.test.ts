import { describe, expect, it } from "vitest";
import type { Candle, SwingPoint } from "../src/types.js";
import {
  detectLiquidity,
  selectLiquidityLevels,
  selectLiquiditySweeps,
} from "../src/liquidity.js";

function barAt(
  timeSec: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return { time: timeSec, open, high, low, close, volume: 100 };
}

function bar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return barAt(1000 + idx * 60, open, high, low, close);
}

function swing(
  idx: number,
  type: "high" | "low",
  price: number,
  n = 2,
  scope: "internal" | "major" = "major"
): SwingPoint {
  return {
    id: `swing:${scope}:${type}:${String(1000 + idx * 60)}`,
    scope,
    type,
    price,
    pivotTime: 1000 + idx * 60,
    pivotIndex: idx,
    formedAt: 1000 + (idx + n) * 60,
    confirmIndex: idx + n,
    status: "active",
  };
}

describe("detectLiquidity", () => {
  it("forms EQH when two swing highs are within 0.1 x ATR(14) and keeps level frozen at formation", () => {
    const candles = Array.from({ length: 14 }, (_, i) =>
      bar(i, 95, 99, 94, 96)
    );
    const atr = Array.from({ length: 14 }, () => 10); // tol = 0.1 * 10 = 1.0
    const swings = [
      swing(2, "high", 100.0, 2, "major"), // confirmed at idx 4
      swing(8, "high", 100.6, 2, "major"), // confirmed at idx 10, diff=0.6 <= 1.0
    ];

    const res = detectLiquidity(candles, swings, atr, {
      liquidityAtrTolerance: 0.1,
    });

    expect(res.levels).toHaveLength(1);
    expect(res.levels[0]).toMatchObject({
      kind: "EQH",
      side: "high",
      price: 100.6,
      startTime: swings[0]?.pivotTime,
      formedAt: candles[10]?.time,
      status: "active",
    });
    expect(res.sweeps).toEqual([]);
  });

  it("ignores swing pairs farther apart than 0.1 x ATR(14)", () => {
    const candles = Array.from({ length: 14 }, (_, i) =>
      bar(i, 95, 99, 94, 96)
    );
    const atr = Array.from({ length: 14 }, () => 10); // tol = 1.0
    const swings = [
      swing(2, "low", 90.0, 2, "major"),
      swing(8, "low", 91.5, 2, "major"), // diff = 1.5 > 1.0
    ];

    const res = detectLiquidity(candles, swings, atr, {
      liquidityAtrTolerance: 0.1,
    });
    expect(res.levels).toEqual([]);
  });

  it("marks swept and keeps level on wick-only break, then consumes and removes on body close beyond", () => {
    const candles = Array.from({ length: 15 }, (_, i) =>
      bar(i, 95, 99, 94, 96)
    );
    // EQH formed at idx 10 at price 100.5
    // idx 11: wick above 100.5 (high=102), close back inside (close=99) -> sweep! level stays as "swept"
    candles[11] = bar(11, 96, 102, 95, 99);
    // idx 12: body close above 100.5 (close=101) -> consumed! no sweep recorded on idx 12!
    candles[12] = bar(12, 99, 102, 98, 101);

    const atr = Array.from({ length: 15 }, () => 10);
    const swings = [
      swing(2, "high", 100.0, 2, "major"),
      swing(8, "high", 100.5, 2, "major"),
    ];

    const afterSweep = detectLiquidity(
      candles.slice(0, 12),
      swings,
      atr.slice(0, 12),
      { liquidityAtrTolerance: 0.1 }
    );
    expect(afterSweep.levels[0]?.status).toBe("swept");
    expect(afterSweep.levels[0]?.sweptAt).toBe(candles[11].time);
    expect(afterSweep.sweeps).toHaveLength(1);
    expect(afterSweep.sweeps[0]).toMatchObject({
      kind: "EQH",
      side: "high",
      level: 100.5,
      time: candles[11].time,
    });
    expect(selectLiquidityLevels(afterSweep.levels, 99, true, 10)).toHaveLength(
      1
    );

    const afterClose = detectLiquidity(candles, swings, atr, {
      liquidityAtrTolerance: 0.1,
    });
    expect(afterClose.levels[0]?.status).toBe("consumed");
    expect(afterClose.levels[0]?.consumedAt).toBe(candles[12].time);
    // Only the wick-only sweep on idx 11, no sweep on idx 12
    expect(afterClose.sweeps).toHaveLength(1);
    expect(selectLiquidityLevels(afterClose.levels, 101, true, 10)).toEqual([]);
  });

  it("handles EQL wick sweep and body close consumption", () => {
    const candles = Array.from({ length: 15 }, (_, i) =>
      bar(i, 105, 108, 102, 106)
    );
    // EQL at 100.0 formed at idx 10
    candles[11] = bar(11, 104, 105, 98.5, 101); // wick < 100, close >= 100 -> sweep
    candles[12] = bar(12, 101, 102, 97, 98); // close < 100 -> consumed

    const atr = Array.from({ length: 15 }, () => 10);
    const swings = [
      swing(2, "low", 100.4, 2, "major"),
      swing(8, "low", 100.0, 2, "major"),
    ];

    const res = detectLiquidity(candles, swings, atr, {
      liquidityAtrTolerance: 0.1,
    });
    expect(res.levels[0]?.kind).toBe("EQL");
    expect(res.levels[0]?.status).toBe("consumed");
    expect(res.sweeps).toHaveLength(1);
    expect(res.sweeps[0]?.time).toBe(candles[11].time);
  });

  it("computes PDH, PDL, PWH, PWL on UTC day/week boundaries and tracks sweeps", () => {
    // 2026-11-23 is Monday 00:00 UTC (epoch 1795392000)
    const daySec = 86400;
    const mon = Date.UTC(2026, 10, 23, 0, 0, 0) / 1000;
    const sunNext = Date.UTC(2026, 10, 29, 12, 0, 0) / 1000; // same week (Sunday)
    const nextMon0 = Date.UTC(2026, 10, 30, 0, 0, 0) / 1000; // new day AND new week!
    const nextMon1 = nextMon0 + 3600;

    const candles: Candle[] = [
      barAt(mon, 100, 110, 95, 105),
      barAt(mon + daySec, 105, 120, 92, 115), // Tuesday: weekly high 120, weekly low 92
      barAt(sunNext, 115, 118, 100, 112), // Sunday: PDH=118, PDL=100; Week PWH=120, PWL=92
      barAt(nextMon0, 112, 119, 108, 114), // sweeps Sunday PDH=118 (close 114 <= 118)!
      barAt(nextMon1, 114, 125, 113, 122), // closes > PWH=120 -> consumes PWH and PDH!
    ];
    const atr = candles.map(() => 5);

    const afterMon0 = detectLiquidity(candles.slice(0, 4), [], atr.slice(0, 4));
    const pdh = [...afterMon0.levels].reverse().find((l) => l.kind === "PDH");
    const pdl = [...afterMon0.levels].reverse().find((l) => l.kind === "PDL");
    const pwh = [...afterMon0.levels].reverse().find((l) => l.kind === "PWH");
    const pwl = [...afterMon0.levels].reverse().find((l) => l.kind === "PWL");

    expect(pdh?.price).toBe(118);
    expect(pdh?.status).toBe("swept");
    expect(pdl?.price).toBe(100);
    expect(pdl?.status).toBe("active");
    expect(pwh?.price).toBe(120);
    expect(pwh?.status).toBe("active");
    expect(pwl?.price).toBe(92);
    expect(pwl?.status).toBe("active");
    expect(afterMon0.sweeps.map((s) => [s.kind, s.level])).toEqual([
      ["PDL", 95],
      ["PDH", 118],
    ]);

    const afterMon1 = detectLiquidity(candles, [], atr);
    expect(
      [...afterMon1.levels].reverse().find((l) => l.kind === "PWH")?.status
    ).toBe("consumed");
    expect(
      [...afterMon1.levels].reverse().find((l) => l.kind === "PDH")?.status
    ).toBe("consumed");
  });

  it("reports a sweep only when the sweep candle closes (prefix check) and supports maxSweeps=0 (all)", () => {
    const candles = Array.from({ length: 15 }, (_, i) =>
      bar(i, 95, 99, 94, 96)
    );
    candles[11] = bar(11, 96, 102, 95, 99); // sweep candle at idx 11
    const atr = Array.from({ length: 15 }, () => 10);
    const swings = [
      swing(2, "high", 100.0, 2, "major"),
      swing(8, "high", 100.5, 2, "major"),
    ];

    // Prefix 0..10 (before idx 11 closes): level is active, NO sweep yet
    const beforeSweep = detectLiquidity(
      candles.slice(0, 11),
      swings,
      atr.slice(0, 11),
      { liquidityAtrTolerance: 0.1 }
    );
    expect(beforeSweep.levels[0]?.status).toBe("active");
    expect(beforeSweep.sweeps).toEqual([]);

    // Prefix 0..11 (at idx 11 close): sweep appears with levelFormedAt and sweep time
    const atSweep = detectLiquidity(
      candles.slice(0, 12),
      swings,
      atr.slice(0, 12),
      { liquidityAtrTolerance: 0.1 }
    );
    expect(atSweep.levels[0]?.status).toBe("swept");
    expect(atSweep.sweeps).toHaveLength(1);
    expect(atSweep.sweeps[0]).toMatchObject({
      kind: "EQH",
      level: 100.5,
      levelFormedAt: candles[10]?.time,
      time: candles[11].time,
      formedAt: candles[11].time,
    });

    // selectLiquiditySweeps: 0 = all, positive N = last N
    expect(selectLiquiditySweeps(atSweep.sweeps, true, 0)).toHaveLength(1);
    expect(selectLiquiditySweeps(atSweep.sweeps, true, 20)).toHaveLength(1);
  });

  it("emits only one sweep record on the first wick-through across 5 consecutive wick-only candles and does not re-arm (F19)", () => {
    const candles = Array.from({ length: 20 }, (_, i) =>
      bar(i, 95, 99, 94, 96)
    );
    // EQH at 100.5 formed at idx 10.
    // Five consecutive wick-only candles (idx 11..15) wick above 100.5 and close back inside (<= 100.5).
    candles[11] = bar(11, 96, 102.0, 95, 99);
    candles[12] = bar(12, 99, 102.5, 97, 98);
    candles[13] = bar(13, 98, 101.8, 96, 97);
    candles[14] = bar(14, 97, 103.0, 96, 99);
    candles[15] = bar(15, 99, 101.2, 97, 98);
    // idx 16 closes inside without sweeping, idx 17 wicks again -> must NOT re-arm!
    candles[16] = bar(16, 98, 99.5, 95, 97);
    candles[17] = bar(17, 97, 102.0, 96, 99);

    const atr = Array.from({ length: 20 }, () => 10);
    const swings = [
      swing(2, "high", 100.0, 2, "major"),
      swing(8, "high", 100.5, 2, "major"),
    ];

    const res = detectLiquidity(candles, swings, atr, {
      liquidityAtrTolerance: 0.1,
    });
    expect(res.levels).toHaveLength(1);
    expect(res.levels[0]?.status).toBe("swept");
    expect(res.levels[0]?.sweptAt).toBe(candles[11].time);
    expect(res.sweeps).toHaveLength(1);
    expect(res.sweeps[0]?.time).toBe(candles[11].time);

    // Same rule for EQL (low side): 5 consecutive wick-only lows produce 1 sweep record
    const lowCandles = Array.from({ length: 18 }, (_, i) =>
      bar(i, 105, 108, 102, 106)
    );
    lowCandles[11] = bar(11, 104, 105, 98.5, 101);
    lowCandles[12] = bar(12, 101, 103, 98.0, 102);
    lowCandles[13] = bar(13, 102, 104, 97.5, 101);
    lowCandles[14] = bar(14, 101, 103, 99.0, 102);
    lowCandles[15] = bar(15, 102, 104, 98.2, 103);

    const lowSwings = [
      swing(2, "low", 100.4, 2, "major"),
      swing(8, "low", 100.0, 2, "major"),
    ];
    const lowRes = detectLiquidity(lowCandles, lowSwings, atr.slice(0, 18), {
      liquidityAtrTolerance: 0.1,
    });
    expect(lowRes.levels[0]?.status).toBe("swept");
    expect(lowRes.levels[0]?.sweptAt).toBe(lowCandles[11].time);
    expect(lowRes.sweeps).toHaveLength(1);
    expect(lowRes.sweeps[0]?.time).toBe(lowCandles[11].time);
  });
});
