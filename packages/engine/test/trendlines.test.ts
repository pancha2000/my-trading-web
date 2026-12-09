import { describe, expect, it } from "vitest";
import {
  detectTrendlines,
  projectTrendlinePriceAtTime,
  selectTopTrendlines,
} from "../src/trendlines.js";
import type { Candle, SwingPoint } from "../src/types.js";

function bar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return {
    time: 1_700_000_000 + idx * 900,
    open,
    high,
    low,
    close,
    volume: 100,
  };
}

function majorSwing(
  idx: number,
  type: "high" | "low",
  price: number,
  confirmOffset = 3
): SwingPoint {
  return {
    id: `sw:major:${type}:${String(idx)}`,
    scope: "major",
    type,
    price,
    pivotTime: 1_700_000_000 + idx * 900,
    pivotIndex: idx,
    formedAt: 1_700_000_000 + (idx + confirmOffset) * 900,
    confirmIndex: idx + confirmOffset,
    status: "active",
  };
}

describe("detectTrendlines", () => {
  it("detects ascending support and descending resistance lines, counts touches, and handles causal break + retest", () => {
    // 32 bars: ascending support line from A(idx=2, low=100) to B(idx=14, low=112) => slopePerBar = 1.0
    // Line price at k: 100 + (k - 2)
    // Intermediate wick touch at idx=8 (line=106, low=106, body stays above 107)
    // Break below on bar 20: line=118, close=114 (< 118 - 0.35*2 = 117.3)
    // Retest on bar 23: line=121, high=121.2 (within 0.35*2 = 0.7 of 121)
    const candles: Candle[] = Array.from({ length: 28 }, (_, i) => {
      const linePrice = 100 + (i - 2);
      if (i === 2) return bar(i, 102, 105, 100, 104);
      if (i === 8) return bar(i, 108, 111, 106.1, 109); // intermediate touch (>= 5 bars from idx 2 and idx 14)
      if (i === 14) return bar(i, 114, 117, 112, 116);
      if (i === 20) return bar(i, 119, 120, 113, 114); // decisive body-close breakdown below line 118
      if (i === 23) return bar(i, 116, 121.2, 115, 117); // retest of broken line 121
      if (i > 20) return bar(i, 115, 118, 114, 116);
      return bar(i, linePrice + 3, linePrice + 6, linePrice + 2, linePrice + 4);
    });
    const atr = candles.map(() => 2);
    const swings: SwingPoint[] = [
      majorSwing(2, "low", 100, 2), // confirmIndex = 4
      majorSwing(14, "low", 112, 2), // confirmIndex = 16 -> forms support trendline
    ];

    const lines = detectTrendlines(candles, swings, atr);
    expect(lines).toHaveLength(1);
    const sup = lines[0];
    expect(sup).toBeDefined();
    if (!sup) throw new Error("expected support trendline");

    expect(sup.side).toBe("support");
    expect(sup.startIndex).toBe(2);
    expect(sup.anchorIndex).toBe(14);
    expect(sup.formIndex).toBe(16);
    expect(sup.formedAt).toBe(candles[16]?.time);
    expect(sup.slopePerBar).toBeCloseTo(1, 6);
    expect(sup.touchCount).toBeGreaterThanOrEqual(3); // A(2), intermediate(8), B(14)
    expect(sup.status).toBe("broken");
    expect(sup.brokenIndex).toBe(20);
    expect(sup.brokenAt).toBe(candles[20]?.time);
    expect(sup.brokenPrice).toBeCloseTo(118, 6);
    expect(sup.retestedAt).toBe(candles[23]?.time);

    // Price projection at anchor 14 equals 112
    expect(projectTrendlinePriceAtTime(sup, sup.anchorTime)).toBeCloseTo(112, 6);
  });

  it("rejects candidate trendlines when any candle body cuts through the line beyond 0.15 * ATR", () => {
    // Descending resistance from A(idx=2, high=130) to B(idx=14, high=118) => line(k) = 130 - (k - 2)
    // At idx=9 line is 123, candle body reaches 125 (> 123 + 0.15*2 = 123.3) -> MUST BE REJECTED!
    const candles: Candle[] = Array.from({ length: 20 }, (_, i) => {
      const linePrice = 130 - (i - 2);
      if (i === 2) return bar(i, 127, 130, 125, 126);
      if (i === 9) return bar(i, 121, 126, 120, 125); // body cut above line!
      if (i === 14) return bar(i, 115, 118, 113, 114);
      return bar(i, linePrice - 4, linePrice - 2, linePrice - 6, linePrice - 5);
    });
    const atr = candles.map(() => 2);
    const swings: SwingPoint[] = [
      majorSwing(2, "high", 130, 2),
      majorSwing(14, "high", 118, 2),
    ];

    expect(detectTrendlines(candles, swings, atr)).toHaveLength(0);
  });

  it("selectTopTrendlines prioritizes active high-touch lines and deduplicates near-identical projected prices", () => {
    const baseTime = 1_700_000_000;
    const nowTime = baseTime + 20 * 900;
    // Two support lines whose projected price at nowTime is 120 vs 121 (within 1.5% -> 1.8)
    const activeLowTouch = {
      id: "tl:sup:1",
      side: "support" as const,
      startTime: baseTime,
      startPrice: 100,
      startIndex: 0,
      anchorTime: nowTime - 900,
      anchorPrice: 119,
      anchorIndex: 19,
      slopePerSec: 20 / (20 * 900),
      slopePerBar: 1,
      touchCount: 2,
      touchTimes: [baseTime, nowTime - 900],
      formedAt: nowTime - 900,
      formIndex: 19,
      status: "active" as const,
    };
    const activeHighTouch = {
      ...activeLowTouch,
      id: "tl:sup:2",
      startPrice: 101,
      anchorPrice: 120,
      touchCount: 4,
    };
    const brokenLine = {
      ...activeLowTouch,
      id: "tl:res:broken",
      side: "resistance" as const,
      startPrice: 140,
      slopePerSec: -0.001,
      slopePerBar: -0.9,
      status: "broken" as const,
      brokenAt: nowTime - 1800,
    };

    const topActiveOnly = selectTopTrendlines(
      [activeLowTouch, activeHighTouch, brokenLine],
      nowTime,
      125,
      3,
      false
    );
    expect(topActiveOnly.map((l) => l.id)).toEqual(["tl:sup:2"]);

    const withBroken = selectTopTrendlines(
      [activeLowTouch, activeHighTouch, brokenLine],
      nowTime,
      125,
      3,
      true
    );
    expect(withBroken.map((l) => l.id)).toEqual(["tl:sup:2", "tl:res:broken"]);
  });
});
