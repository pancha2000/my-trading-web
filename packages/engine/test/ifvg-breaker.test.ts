import { describe, expect, it } from "vitest";
import {
  computeAtr,
  detectBreakers,
  detectFvgs,
  detectIfvgs,
  selectBreakers,
  selectIfvgs,
  type Candle,
  type OrderBlock,
  type StructureBreak,
} from "../src/index.js";

function c(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return { time, open, high, low, close, volume: 100 };
}

describe("IFVG detector", () => {
  it("flips filled bullish FVG to bearish IFVG using original full gap, tracks tested & invalidated, ignores wick-only fill", () => {
    const candles: Candle[] = [
      c(0, 99, 102, 98, 101), // 0: prev2.high = 102
      c(10, 101, 109, 100, 108), // 1: impulse
      c(20, 108, 112, 107, 111), // 2: bullish FVG [102, 107] formed
      c(30, 110, 111, 104, 109), // 3: partial mitigation (shrinks FVG to [102, 104])
      c(40, 109, 110, 100, 103), // 4: wick below 102, closes inside (not filled)
      c(50, 103, 104, 99, 100), // 5: body close 100 < 102 -> FVG filled -> Bearish IFVG [102, 107] formedAt=50
      c(60, 100, 106, 99, 104), // 6: price enters original full gap [102, 107] -> IFVG tested
      c(70, 104, 109, 103, 108), // 7: close 108 > 107 -> IFVG invalidated
    ];

    const atr = computeAtr(candles, 14);
    const fvgs = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0 });
    expect(fvgs).toHaveLength(1);

    // Before fill (up to index 4): wick-only breach must not create an IFVG
    expect(detectIfvgs(candles.slice(0, 5), detectFvgs(candles.slice(0, 5), atr.slice(0, 5), { fvgMinAtrMultiple: 0 }))).toHaveLength(0);

    // At fill candle (index 5): Bearish IFVG formed with original [102, 107] gap
    const atFillFvgs = detectFvgs(candles.slice(0, 6), atr.slice(0, 6), {
      fvgMinAtrMultiple: 0,
    });
    const atFill = detectIfvgs(candles.slice(0, 6), atFillFvgs);
    expect(atFill).toHaveLength(1);
    expect(atFill[0]).toMatchObject({
      sourceFvgId: fvgs[0]?.id,
      direction: "bearish",
      low: 102,
      high: 107,
      formedAt: 50,
      status: "open",
      testCount: 0,
    });

    // At index 6: tested
    const atTestFvgs = detectFvgs(candles.slice(0, 7), atr.slice(0, 7), {
      fvgMinAtrMultiple: 0,
    });
    const atTest = detectIfvgs(candles.slice(0, 7), atTestFvgs);
    expect(atTest[0]?.status).toBe("tested");
    expect(atTest[0]?.testCount).toBe(1);
    expect(atTest[0]?.testedAt).toBe(60);

    // At index 7: body close > 107 -> invalidated and hidden when hideInvalidated=true
    const full = detectIfvgs(candles, fvgs);
    expect(full[0]?.status).toBe("invalidated");
    expect(full[0]?.invalidatedAt).toBe(70);
    expect(selectIfvgs(full, 105, true, 10)).toHaveLength(0);
    expect(selectIfvgs(full, 105, false, 10)).toHaveLength(1);
  });

  it("flips filled bearish FVG to bullish IFVG and invalidates on close below low", () => {
    const candles: Candle[] = [
      c(0, 111, 112, 108, 109), // 0: prev2.low = 108
      c(10, 109, 110, 101, 102), // 1: bearish impulse
      c(20, 102, 104, 100, 101), // 2: bearish FVG [104, 108]
      c(30, 101, 111, 101, 110), // 3: close 110 > 108 -> filled -> Bullish IFVG [104, 108]
      c(40, 110, 111, 104, 109), // 4: retest into [104, 108] -> tested (low 104 <= high[2]=104, no extra FVG)
      c(50, 109, 109, 102, 103), // 5: close 103 < 104 -> invalidated
    ];

    const atr = computeAtr(candles, 14);
    const fvgs = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0 });
    const ifvgs = detectIfvgs(candles, fvgs);
    expect(ifvgs).toHaveLength(1);
    expect(ifvgs[0]?.direction).toBe("bullish");
    expect(ifvgs[0]?.low).toBe(104);
    expect(ifvgs[0]?.high).toBe(108);
    expect(ifvgs[0]?.formedAt).toBe(30);
    expect(ifvgs[0]?.testedAt).toBe(40);
    expect(ifvgs[0]?.status).toBe("invalidated");
    expect(ifvgs[0]?.invalidatedAt).toBe(50);
  });
});

describe("Breaker block detector", () => {
  it("flips invalidated bullish OB -> bearish breaker, tags confirmed vs weak by same-scope opposite break, and respects body/wick zone", () => {
    const candles: Candle[] = [
      c(10, 105, 106, 99, 101), // OB candle
      c(20, 101, 104, 100, 103),
      c(30, 103, 102, 95, 97), // invalidates bullish OB
      c(40, 97, 103, 96, 99), // tests breaker body [101, 105]
      c(50, 99, 107, 98, 106), // closes above 105 -> invalidates breaker
    ];

    const bullishObConfirmed: OrderBlock = {
      id: "ob:major:bullish:10:20",
      direction: "bullish",
      scope: "major",
      originTime: 10,
      obTime: 10,
      startTime: 10,
      bodyLow: 101,
      bodyHigh: 105,
      wickLow: 99,
      wickHigh: 106,
      low: 101,
      high: 105,
      quality: "valid",
      status: "invalidated",
      testCount: 1,
      formedAt: 20,
      formIndex: 1,
      invalidatedAt: 30,
    };

    const secondInvalidatedObWeak: OrderBlock = {
      id: "ob:major:bearish:10:20",
      direction: "bearish",
      scope: "major",
      originTime: 10,
      obTime: 10,
      startTime: 10,
      bodyLow: 95,
      bodyHigh: 98,
      wickLow: 94,
      wickHigh: 99,
      low: 95,
      high: 98,
      quality: "weak",
      status: "invalidated",
      testCount: 0,
      formedAt: 20,
      formIndex: 1,
      invalidatedAt: 40,
    };

    const breaks: StructureBreak[] = [
      // Opposite (bearish) major break occurring between OB formedAt=20 and invalidatedAt=30
      {
        id: "brk:major:CHoCH:30",
        type: "CHoCH",
        direction: "bearish",
        level: 98,
        pivotTime: 10,
        breakTime: 30,
        scope: "major",
        trendBefore: "bullish",
        trendAfter: "bearish",
        formedAt: 30,
        status: "active",
      },
    ];

    // Up to candle 40 (index 3): first breaker is tested, second just formed (weak, active)
    const upTo40 = detectBreakers(
      candles.slice(0, 4),
      [bullishObConfirmed, secondInvalidatedObWeak],
      breaks
    );
    expect(upTo40).toHaveLength(2);
    expect(upTo40[0]).toMatchObject({
      sourceObId: bullishObConfirmed.id,
      direction: "bearish",
      scope: "major",
      low: 101,
      high: 105,
      quality: "confirmed",
      status: "tested",
      testCount: 1,
      formedAt: 30,
      testedAt: 40,
    });
    expect(upTo40[1]).toMatchObject({
      sourceObId: secondInvalidatedObWeak.id,
      direction: "bullish",
      scope: "major",
      low: 95,
      high: 98,
      quality: "weak",
      status: "active",
      formedAt: 40,
    });

    // hideWeak removes weak breaker, keeps confirmed
    expect(selectBreakers(upTo40, 99, true, true, 10).map((b) => b.id)).toEqual([
      upTo40[0]?.id,
    ]);

    // At candle 50 (index 4): bearish breaker closes > 105 -> invalidated & hidden by default
    const full = detectBreakers(
      candles,
      [bullishObConfirmed, secondInvalidatedObWeak],
      breaks
    );
    expect(full[0]?.status).toBe("invalidated");
    expect(full[0]?.invalidatedAt).toBe(50);
    expect(selectBreakers(full, 100, false, true, 10).map((b) => b.id)).toEqual([
      full[1]?.id,
    ]);
    expect(selectBreakers(full, 100, false, false, 10)).toHaveLength(2);
  });
});
