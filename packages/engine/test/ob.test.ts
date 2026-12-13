import { describe, expect, it } from "vitest";
import type { Candle, FvgZone, StructureBreak } from "../src/types.js";
import { detectOrderBlocks, selectOrderBlocks } from "../src/ob.js";

function bar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return {
    time: 1000 + idx * 60,
    open,
    high,
    low,
    close,
    volume: 100,
  };
}

function makeBreak(
  pivotTime: number,
  breakTime: number,
  direction: "bullish" | "bearish",
  scope: "internal" | "major" = "major"
): StructureBreak {
  return {
    id: `break:${scope}:BOS:${String(pivotTime)}:${String(breakTime)}`,
    type: "BOS",
    direction,
    level: direction === "bullish" ? 110 : 90,
    pivotTime,
    breakTime,
    scope,
    trendBefore: direction,
    trendAfter: direction,
    formedAt: breakTime,
    status: "active",
  };
}

describe("detectOrderBlocks", () => {
  it("finds bullish OB on last down candle in [o, d-1] and uses body zone by default", () => {
    const candles = [
      bar(0, 105, 110, 104, 108), // opposing swing high at idx 0
      bar(1, 108, 109, 103, 104), // bearish
      bar(2, 104, 105, 98, 100), // origin o=2 (lowest low=98), bearish close<open
      bar(3, 100, 104, 99, 103), // bullish, close 103 <= prev high 105 (not displacement)
      bar(4, 103, 105, 99.5, 101), // last bearish candle in [o, d-1]: body [101, 103], wick [99.5, 105]
      bar(5, 101, 112, 100.5, 111), // displacement d=5 (close 111 > prev high 105) and BOS break!
    ];
    const brk = makeBreak(candles[0]?.time ?? 0, candles[5]?.time ?? 0, "bullish");

    const obs = detectOrderBlocks(candles, [brk], []);
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({
      direction: "bullish",
      scope: "major",
      originTime: candles[2]?.time,
      obTime: candles[4]?.time,
      low: 101,
      high: 103,
      wickLow: 99.5,
      wickHigh: 105,
      quality: "weak",
      status: "active",
      testCount: 0,
      formedAt: candles[5]?.time,
    });
  });

  it("looks up to 3 candles before origin o when no bearish candle exists in [o, d-1]", () => {
    const candles = [
      bar(0, 108, 110, 106, 107), // opposing pivot at idx 0, bearish!
      bar(1, 107, 108, 102, 103), // bearish (2 before o=3)
      bar(2, 103, 106, 101, 105), // bullish (1 before o=3)
      bar(3, 101, 104, 97, 103), // origin o=3 (lowest low=97), bullish!
      bar(4, 103, 112, 102, 111), // displacement d=4 (close 111 > high[3]=104) & break
    ];
    const brk = makeBreak(candles[0]?.time ?? 0, candles[4]?.time ?? 0, "bullish");

    const obs = detectOrderBlocks(candles, [brk], []);
    expect(obs).toHaveLength(1);
    expect(obs[0]?.obTime).toBe(candles[1]?.time);
    expect(obs[0]?.low).toBe(103);
    expect(obs[0]?.high).toBe(107);
  });

  it("returns no OB when no opposing candle exists in [o, d-1] or 3 candles before o", () => {
    const candles = [
      bar(0, 100, 105, 99, 104), // bullish
      bar(1, 104, 106, 102, 105), // bullish
      bar(2, 101, 104, 96, 103), // origin o=2, bullish
      bar(3, 103, 112, 102, 111), // displacement d=3 & break
    ];
    const brk = makeBreak(candles[0]?.time ?? 0, candles[3]?.time ?? 0, "bullish");

    expect(detectOrderBlocks(candles, [brk], [])).toEqual([]);
  });

  it("detects bearish OB mirror and marks valid when impulse leg has a same-direction FVG", () => {
    const candles = [
      bar(0, 95, 96, 90, 92), // opposing swing low at idx 0
      bar(1, 92, 104, 91, 102), // origin o=1 (highest high=104), bullish
      bar(2, 102, 103, 95, 96), // displacement d=2 (close 96 < low[1]=91? No, low[1]=91)
      bar(3, 96, 97, 88, 89), // displacement d=3 (close 89 < low[2]=95) and break!
    ];
    const brk = makeBreak(candles[0]?.time ?? 0, candles[3]?.time ?? 0, "bearish");
    const fvg: FvgZone = {
      id: "fvg:bearish:1180",
      direction: "bearish",
      initialLow: 97,
      initialHigh: 101,
      low: 97,
      high: 101,
      formedAt: candles[3]?.time ?? 0,
      formIndex: 3,
      startTime: candles[3]?.time ?? 0,
      status: "open",
    };

    const obs = detectOrderBlocks(candles, [brk], [fvg], {
      obUseWick: true,
      obRequireFvg: true,
    });
    expect(obs).toHaveLength(1);
    expect(obs[0]).toMatchObject({
      direction: "bearish",
      obTime: candles[1]?.time,
      low: 91,
      high: 104,
      quality: "valid",
    });
  });

  it("tracks tested count and invalidates (removes from selection) on close beyond OB low", () => {
    const candles = [
      bar(0, 105, 110, 104, 108),
      bar(1, 108, 109, 98, 100), // origin o=1 (low=98), bearish [100, 108]
      bar(2, 100, 113, 99.5, 112), // d=2 & BOS break
      bar(3, 112, 113, 106, 110), // enters [100, 108], closes 110 >= 98 -> tested (1)
      bar(4, 110, 111, 104, 109), // enters [100, 108] again -> tested (2)
      bar(5, 109, 109, 96, 97), // closes 97 < 98 (OB far edge low) -> invalidated!
    ];
    const brk = makeBreak(candles[0]?.time ?? 0, candles[2]?.time ?? 0, "bullish");

    const after4 = detectOrderBlocks(candles.slice(0, 5), [brk], []);
    expect(after4[0]?.status).toBe("tested");
    expect(after4[0]?.testCount).toBe(2);
    expect(selectOrderBlocks(after4, 109, false, 10)).toHaveLength(1);

    const after5 = detectOrderBlocks(candles, [brk], []);
    expect(after5[0]?.status).toBe("invalidated");
    expect(after5[0]?.invalidatedAt).toBe(candles[5]?.time);
    expect(selectOrderBlocks(after5, 97, false, 10)).toEqual([]);
  });

  it("defaults invalidation to match the drawn/traded zone (body in body mode, wick in wick mode) and supports explicit overrides (F20)", () => {
    // Bullish OB candle at idx 1: open=106, high=108, low=96, close=101 -> bodyLow=101, wickLow=96
    const candles = [
      bar(0, 105, 110, 104, 108),
      bar(1, 106, 108, 96, 101), // origin o=1 (lowest low=96), body [101, 106], wick [96, 108]
      bar(2, 101, 113, 100, 112), // d=2 & BOS break
      bar(3, 103, 104, 98, 99), // closes at 99: below bodyLow (101) but above wickLow (96)
      bar(4, 99, 100, 94, 95), // closes at 95: below wickLow (96)
    ];
    const brk = makeBreak(candles[0]?.time ?? 0, candles[2]?.time ?? 0, "bullish");

    // Default (obUseWick=false, obInvalidateMode omitted): invalidates on bodyLow (spec 6.3)
    const defaultAfter3 = detectOrderBlocks(candles.slice(0, 4), [brk], []);
    expect(defaultAfter3[0]?.status).toBe("invalidated");
    expect(defaultAfter3[0]?.invalidatedAt).toBe(candles[3]?.time);

    // Wick zone mode (obUseWick=true, obInvalidateMode omitted): invalidates on wickLow
    const defaultWickZoneAfter3 = detectOrderBlocks(
      candles.slice(0, 4),
      [brk],
      [],
      { obUseWick: true }
    );
    expect(defaultWickZoneAfter3[0]?.status).toBe("tested");
    const defaultWickZoneAfter4 = detectOrderBlocks(candles, [brk], [], {
      obUseWick: true,
    });
    expect(defaultWickZoneAfter4[0]?.status).toBe("invalidated");
    expect(defaultWickZoneAfter4[0]?.invalidatedAt).toBe(candles[4]?.time);

    // Explicit overrides still work cleanly
    const explicitWickAfter3 = detectOrderBlocks(candles.slice(0, 4), [brk], [], {
      obInvalidateMode: "wick",
    });
    expect(explicitWickAfter3[0]?.status).toBe("tested");

    const explicitBodyAfter3 = detectOrderBlocks(candles.slice(0, 4), [brk], [], {
      obInvalidateMode: "body",
    });
    expect(explicitBodyAfter3[0]?.status).toBe("invalidated");
    expect(explicitBodyAfter3[0]?.invalidatedAt).toBe(candles[3]?.time);

    const explicitWickAfter4 = detectOrderBlocks(candles, [brk], [], {
      obInvalidateMode: "wick",
    });
    expect(explicitWickAfter4[0]?.status).toBe("invalidated");
    expect(explicitWickAfter4[0]?.invalidatedAt).toBe(candles[4]?.time);
  });
});
