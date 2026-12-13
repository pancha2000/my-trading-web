import { describe, expect, it } from "vitest";
import {
  FIB_OTE_LEVELS,
  computeFibLevels,
  computeMeasureMetrics,
  computePositionMetrics,
  isDrawingVisibleOnTimeframe,
  translateDrawingPayload,
} from "../src/drawings.js";

describe("manual drawings helpers", () => {
  it("evaluates timeframe visibility for 'all' and 'downward' modes", () => {
    expect(
      isDrawingVisibleOnTimeframe({ sourceTf: "15m", visibility: "all" }, "1d")
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe({ sourceTf: "4h", visibility: "all" }, "1m")
    ).toBe(true);

    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "4h"
      )
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "1h"
      )
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "15m"
      )
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "1d"
      )
    ).toBe(false);
  });

  it("computes riskPct, rewardPct, and R:R cleanly for long and short positions", () => {
    const longOk = computePositionMetrics("long_position", 100, 95, 115);
    expect(longOk.valid).toBe(true);
    expect(longOk.riskPct).toBeCloseTo(5, 4);
    expect(longOk.rewardPct).toBeCloseTo(15, 4);
    expect(longOk.rr).toBeCloseTo(3, 4);

    const shortOk = computePositionMetrics("short_position", 100, 105, 90);
    expect(shortOk.valid).toBe(true);
    expect(shortOk.riskPct).toBeCloseTo(5, 4);
    expect(shortOk.rewardPct).toBeCloseTo(10, 4);
    expect(shortOk.rr).toBeCloseTo(2, 4);

    expect(computePositionMetrics("long_position", 100, 102, 110).valid).toBe(
      false
    );
    expect(computePositionMetrics("long_position", 100, 95, 99).valid).toBe(
      false
    );
    expect(computePositionMetrics("short_position", 100, 98, 90).valid).toBe(
      false
    );
    expect(computePositionMetrics("short_position", 100, 105, 102).valid).toBe(
      false
    );
    expect(computePositionMetrics("long_position", 0, -5, 10).valid).toBe(
      false
    );
  });

  it("computes FIB_OTE_LEVELS and computeFibLevels with OTE flags", () => {
    expect(FIB_OTE_LEVELS).toEqual([0, 0.5, 0.618, 0.705, 0.786, 1]);
    // Bullish impulse: p1 low=100 -> p2 high=200
    // 0.618 retracement = 200 + (100 - 200) * 0.618 = 138.2
    const levels = computeFibLevels(100, 200);
    expect(levels).toHaveLength(6);
    const l618 = levels.find((l) => l.ratio === 0.618);
    const l705 = levels.find((l) => l.ratio === 0.705);
    const l786 = levels.find((l) => l.ratio === 0.786);
    const l050 = levels.find((l) => l.ratio === 0.5);
    expect(l618?.price).toBeCloseTo(138.2, 4);
    expect(l618?.isOte).toBe(true);
    expect(l705?.isOte).toBe(true);
    expect(l786?.isOte).toBe(true);
    expect(l050?.price).toBeCloseTo(150, 4);
    expect(l050?.isOte).toBe(false);
  });

  it("translates drawing payloads uniformly, preserves Position R:R, and clamps > 0 prices", () => {
    const pos = translateDrawingPayload(
      {
        kind: "long_position",
        startTime: 1000,
        endTime: 5000,
        entry: 100,
        stopLoss: 95,
        takeProfit: 115,
      },
      600,
      20
    );
    expect(pos.kind).toBe("long_position");
    if (pos.kind === "long_position") {
      expect(pos.startTime).toBe(1600);
      expect(pos.endTime).toBe(5600);
      expect(pos.entry).toBe(120);
      expect(pos.stopLoss).toBe(115);
      expect(pos.takeProfit).toBe(135);
      expect(
        computePositionMetrics("long_position", pos.entry, pos.stopLoss, pos.takeProfit).rr
      ).toBeCloseTo(3, 4);
    }

    // Large negative delta clamps deltaPrice safely so stopLoss remains > 0 while preserving height & R:R
    const clamped = translateDrawingPayload(
      {
        kind: "long_position",
        startTime: 1000,
        endTime: 5000,
        entry: 100,
        stopLoss: 95,
        takeProfit: 115,
      },
      0,
      -500
    );
    if (clamped.kind === "long_position") {
      expect(clamped.stopLoss).toBeGreaterThan(0);
      expect(clamped.entry - clamped.stopLoss).toBeCloseTo(5, 4);
      expect(
        computePositionMetrics(
          "long_position",
          clamped.entry,
          clamped.stopLoss,
          clamped.takeProfit
        ).rr
      ).toBeCloseTo(3, 4);
    }

    const hrayMoved = translateDrawingPayload(
      { kind: "hray", p1: { time: 1000, price: 50 } },
      300,
      10
    );
    expect(hrayMoved).toEqual({ kind: "hray", p1: { time: 1300, price: 60 } });

    const fibMoved = translateDrawingPayload(
      {
        kind: "fib",
        p1: { time: 1000, price: 100 },
        p2: { time: 2000, price: 200 },
      },
      100,
      -20
    );
    expect(fibMoved).toEqual({
      kind: "fib",
      p1: { time: 1100, price: 80 },
      p2: { time: 2100, price: 180 },
    });
  });

  it("computes measure ruler metrics accurately", () => {
    const m = computeMeasureMetrics(
      { time: 1000, price: 100 },
      { time: 1000 + 3600 * 5, price: 112.5 },
      3600
    );
    expect(m.priceDiff).toBeCloseTo(12.5, 4);
    expect(m.priceDiffPct).toBeCloseTo(12.5, 4);
    expect(m.barCount).toBe(5);
    expect(m.durationSec).toBe(18000);
  });
});
