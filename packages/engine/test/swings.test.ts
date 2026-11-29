import { describe, expect, it } from "vitest";
import type { Candle } from "../src/index.js";
import { computeAtr } from "../src/atr.js";
import { detectSwings } from "../src/swings.js";

function makeCandles(
  bars: ReadonlyArray<{ h: number; l: number; o?: number; c?: number }>
): Candle[] {
  return bars.map((b, idx) => ({
    time: 1000 + idx * 60,
    open: b.o ?? (b.h + b.l) / 2,
    high: b.h,
    low: b.l,
    close: b.c ?? (b.h + b.l) / 2,
    volume: 100,
  }));
}

describe("computeAtr", () => {
  it("computes causal Wilder ATR(14) matching manual calculation", () => {
    const candles = makeCandles(
      Array.from({ length: 16 }, () => ({ h: 110, l: 100, o: 105, c: 105 }))
    );
    const atr = computeAtr(candles, 14);
    expect(atr).toHaveLength(16);
    expect(atr[0]).toBe(10);
    expect(atr[13]).toBeCloseTo(10, 8);
    expect(atr[15]).toBeCloseTo(10, 8);
  });

  it("never uses future candles when computing ATR at index k", () => {
    const candles = makeCandles([
      { h: 102, l: 100, c: 101 },
      { h: 105, l: 101, c: 104 },
      { h: 108, l: 102, c: 103 },
      { h: 150, l: 90, c: 120 },
    ]);
    const prefix = computeAtr(candles.slice(0, 3), 14);
    const full = computeAtr(candles, 14);
    expect(full.slice(0, 3)).toEqual(prefix);
  });
});

describe("detectSwings", () => {
  it("detects pivot high and low only after N subsequent candles close", () => {
    // N = 2: pivot high at idx 2 (h=20) confirmed at idx 4 (time=1240)
    const candles = makeCandles([
      { h: 10, l: 5 },
      { h: 15, l: 6 },
      { h: 20, l: 7 },
      { h: 16, l: 6 },
      { h: 14, l: 8 },
    ]);

    // Before idx 4 closes (only 4 candles: 0..3), pivot at idx 2 is NOT confirmed
    expect(detectSwings(candles.slice(0, 4), 2, "internal")).toEqual([]);

    const swings = detectSwings(candles, 2, "internal");
    expect(swings).toEqual([
      {
        id: "swing:internal:high:1120",
        scope: "internal",
        type: "high",
        price: 20,
        pivotTime: 1120,
        pivotIndex: 2,
        formedAt: 1240,
        confirmIndex: 4,
        status: "active",
      },
    ]);
  });

  it("reports only the first candle when equal highs occur inside the window", () => {
    // Equal highs at idx 2 and idx 3 (h=25), N = 2
    const candles = makeCandles([
      { h: 10, l: 5 },
      { h: 15, l: 6 },
      { h: 25, l: 7 },
      { h: 25, l: 8 },
      { h: 18, l: 6 },
      { h: 12, l: 7 },
    ]);

    const highs = detectSwings(candles, 2, "internal").filter(
      (s) => s.type === "high"
    );
    expect(highs).toHaveLength(1);
    expect(highs[0]?.pivotIndex).toBe(2);
    expect(highs[0]?.formedAt).toBe(1240);
  });

  it("reports only the first candle when equal lows occur inside the window", () => {
    const candles = makeCandles([
      { h: 20, l: 15 },
      { h: 18, l: 12 },
      { h: 16, l: 5 },
      { h: 17, l: 5 },
      { h: 19, l: 11 },
      { h: 20, l: 13 },
    ]);

    const lows = detectSwings(candles, 2, "major").filter(
      (s) => s.type === "low"
    );
    expect(lows).toHaveLength(1);
    expect(lows[0]?.pivotIndex).toBe(2);
    expect(lows[0]?.scope).toBe("major");
  });
});
