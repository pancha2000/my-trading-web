import { describe, expect, it } from "vitest";
import { evaluatePinnedItems, isPinVisibleOnTimeframe } from "../src/pins.js";
import type { Candle, PinnedItem } from "../src/types.js";

function cBar(idx: number, open: number, high: number, low: number, close: number): Candle {
  return {
    time: 1_700_000_000 + idx * 900,
    open,
    high,
    low,
    close,
    volume: 100,
  };
}

describe("cross-timeframe pins & downward visibility", () => {
  it("enforces downward-only timeframe visibility (currentTf <= sourceTf)", () => {
    expect(isPinVisibleOnTimeframe("1d", "1d")).toBe(true);
    expect(isPinVisibleOnTimeframe("1d", "4h")).toBe(true);
    expect(isPinVisibleOnTimeframe("1d", "15m")).toBe(true);
    expect(isPinVisibleOnTimeframe("4h", "15m")).toBe(true);
    expect(isPinVisibleOnTimeframe("15m", "1h")).toBe(false);
    expect(isPinVisibleOnTimeframe("4h", "1d")).toBe(false);
  });

  it("causally evaluates broken status for bands, trendlines, and VP levels strictly after formedAt", () => {
    const candles = [
      cBar(0, 100, 104, 98, 102),
      cBar(1, 102, 106, 101, 105),
      cBar(2, 105, 107, 94, 95), // breaks bullish band [98, 103] (95 < 98 - 0.35*4 = 96.6)
      cBar(3, 95, 115, 94, 114), // breaks ascending/descending trendline & tests VP 110
    ];
    const atr = candles.map(() => 4);

    const t0 = candles[0]?.time ?? 0;
    const t1 = candles[1]?.time ?? 0;

    const pins: PinnedItem[] = [
      {
        id: "pin:sr:1d",
        symbol: "BTCUSDT",
        sourceTf: "1d",
        kind: "sr",
        label: "1D BUY ZONE",
        direction: "bullish",
        payload: {
          shape: "band",
          low: 98,
          high: 103,
          mid: 100.5,
          startTime: t0,
          formedAt: t0,
        },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
      {
        id: "pin:tl:4h",
        symbol: "BTCUSDT",
        sourceTf: "4h",
        kind: "trendline",
        label: "4h TL RES",
        direction: "bearish",
        payload: {
          shape: "trendline",
          side: "resistance",
          startTime: t0,
          startPrice: 108,
          anchorTime: t1,
          anchorPrice: 108,
          slopePerSec: 0,
          formedAt: t1,
        },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
      {
        id: "pin:vp:1h",
        symbol: "BTCUSDT",
        sourceTf: "1h",
        kind: "vp",
        label: "1h POC",
        direction: "neutral",
        payload: {
          shape: "line",
          price: 110,
          startTime: t0,
          formedAt: t1,
        },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
      {
        id: "pin:ltf:15m",
        symbol: "BTCUSDT",
        sourceTf: "15m",
        kind: "fvg",
        label: "15m FVG",
        direction: "bullish",
        payload: {
          shape: "band",
          low: 99,
          high: 101,
          mid: 100,
          startTime: t0,
          formedAt: t0,
        },
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ];

    // On 1h, 15m pin is filtered out; 1d, 4h, 1h are visible
    const evaluated = evaluatePinnedItems(pins, "1h", candles, atr);
    expect(evaluated.map((p) => p.id)).toEqual([
      "pin:sr:1d",
      "pin:tl:4h",
      "pin:vp:1h",
    ]);

    expect(evaluated[0]?.broken).toBe(true);
    expect(evaluated[0]?.brokenAt).toBe(candles[2]?.time);

    expect(evaluated[1]?.broken).toBe(true);
    expect(evaluated[1]?.brokenAt).toBe(candles[3]?.time);

    expect(evaluated[2]?.broken).toBe(false);
    expect(evaluated[2]?.tested).toBe(true);
  });
});
