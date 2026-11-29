import { describe, expect, it } from "vitest";
import type { Candle } from "../src/types.js";
import { detectFvgs, selectFvgs } from "../src/fvg.js";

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

describe("detectFvgs", () => {
  it("creates a bullish FVG when candle 3 closes with low[i] > high[i-2] and gap >= minAtr * ATR", () => {
    const candles = [
      bar(0, 99, 100, 98, 99.5), // high[0] = 100
      bar(1, 100, 106, 99.5, 105.5), // displacement candle
      bar(2, 105.5, 108, 103, 107), // low[2] = 103 > 100 -> gap = 3 >= 0.1 * 10 = 1
    ];
    const atr = [10, 10, 10];

    // Before candle 2 closes, no FVG exists
    expect(detectFvgs(candles.slice(0, 2), atr.slice(0, 2))).toEqual([]);

    const fvgs = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0.1 });
    expect(fvgs).toEqual([
      {
        id: "fvg:bullish:1120",
        direction: "bullish",
        initialLow: 100,
        initialHigh: 103,
        low: 100,
        high: 103,
        formedAt: 1120,
        formIndex: 2,
        startTime: 1120,
        status: "open",
      },
    ]);
  });

  it("creates a bearish FVG when candle 3 closes with high[i] < low[i-2]", () => {
    const candles = [
      bar(0, 112, 114, 110, 111), // low[0] = 110
      bar(1, 111, 111, 103, 104),
      bar(2, 104, 106, 101, 102), // high[2] = 106 < 110 -> gap = 4
    ];
    const atr = [10, 10, 10];

    const fvgs = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0.1 });
    expect(fvgs).toHaveLength(1);
    expect(fvgs[0]).toMatchObject({
      direction: "bearish",
      initialLow: 106,
      initialHigh: 110,
      low: 106,
      high: 110,
      formedAt: 1120,
      status: "open",
    });
  });

  it("ignores gaps smaller than minAtrMultiple * ATR(14)", () => {
    const candles = [
      bar(0, 99, 100, 98, 99.5), // high[0] = 100
      bar(1, 100, 103, 99.5, 102),
      bar(2, 102, 104, 100.5, 103), // gap = 0.5 < 0.1 * 10 = 1.0 -> ignored!
    ];
    const atr = [10, 10, 10];

    expect(detectFvgs(candles, atr, { fvgMinAtrMultiple: 0.1 })).toEqual([]);
  });

  it("shrinks unfilled zone on partial mitigation and marks filled on close beyond far edge", () => {
    const candles = [
      bar(0, 99, 100, 98, 99.5),
      bar(1, 100, 108, 99.5, 107),
      bar(2, 107, 110, 106, 109), // Bullish FVG [100, 106], ATR=10
      bar(3, 109, 111, 103, 108), // Dips to 103, closes 108 -> partially_mitigated, shrinks to [100, 103]
      bar(4, 108, 109, 98, 99), // Closes 99 < 100 (far edge) -> filled!
    ];
    const atr = [10, 10, 10, 10, 10];

    const after3 = detectFvgs(candles.slice(0, 4), atr.slice(0, 4), {
      fvgMinAtrMultiple: 0.1,
    });
    expect(after3[0]?.status).toBe("partially_mitigated");
    expect(after3[0]?.low).toBe(100);
    expect(after3[0]?.high).toBe(103);
    expect(after3[0]?.mitigatedAt).toBe(candles[3]?.time);

    const after4 = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0.1 });
    expect(after4[0]?.status).toBe("filled");
    expect(after4[0]?.filledAt).toBe(candles[4]?.time);

    // Hidden by default when hideFilled = true
    expect(selectFvgs(after4, 99, true, 10)).toEqual([]);
    // Visible when hideFilled = false
    expect(selectFvgs(after4, 99, false, 10)).toHaveLength(1);
  });

  it("handles bearish partial mitigation and fill on close above far edge", () => {
    const candles = [
      bar(0, 112, 114, 110, 111),
      bar(1, 111, 111, 103, 104),
      bar(2, 104, 105, 101, 102), // Bearish FVG [105, 110]
      bar(3, 102, 107, 101, 103), // Wicks up to 107 -> shrinks to [107, 110]
      bar(4, 103, 112, 102, 111), // Closes 111 > 110 -> filled!
    ];
    const atr = [10, 10, 10, 10, 10];

    const after3 = detectFvgs(candles.slice(0, 4), atr.slice(0, 4), {
      fvgMinAtrMultiple: 0.1,
    });
    expect(after3[0]?.status).toBe("partially_mitigated");
    expect(after3[0]?.low).toBe(107);
    expect(after3[0]?.high).toBe(110);

    const after4 = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0.1 });
    expect(after4[0]?.status).toBe("filled");
    expect(after4[0]?.filledAt).toBe(candles[4]?.time);
  });

  it("keeps unfilled FVGs open beyond 500 candles by default and expires only when fvgMaxAgeCandles > 0", () => {
    const candles: Candle[] = [
      bar(0, 99, 100, 98, 99.5),
      bar(1, 100, 108, 99.5, 107),
      bar(2, 107, 110, 106, 109), // FVG formed at idx 2
    ];
    for (let i = 3; i <= 600; i++) {
      candles.push(bar(i, 109, 111, 108, 110));
    }
    const atr = Array.from({ length: candles.length }, () => 10);

    // Default (fvgMaxAgeCandles = 0): still open and selected after 600 candles
    const defaultResult = detectFvgs(candles, atr);
    expect(defaultResult).toHaveLength(1);
    expect(defaultResult[0]?.status).toBe("open");
    expect(selectFvgs(defaultResult, 110, true, 10)).toHaveLength(1);

    // Explicit max age = 500: open before 500 candles, expired at 500 candles
    const beforeExpiry = detectFvgs(candles.slice(0, 502), atr.slice(0, 502), {
      fvgMinAtrMultiple: 0.1,
      fvgMaxAgeCandles: 500,
    });
    expect(beforeExpiry[0]?.status).toBe("open");

    const atExpiry = detectFvgs(candles.slice(0, 503), atr.slice(0, 503), {
      fvgMinAtrMultiple: 0.1,
      fvgMaxAgeCandles: 500,
    });
    expect(atExpiry[0]?.status).toBe("expired");
    expect(atExpiry[0]?.expiredAt).toBe(candles[502]?.time);
  });

  it("excludes zero-height wick-mitigated FVGs from selectFvgs when hideFilled is true", () => {
    const candles = [
      bar(0, 99, 100, 98, 99.5),
      bar(1, 100, 108, 99.5, 107),
      bar(2, 107, 110, 106, 109), // Bullish FVG [100, 106]
      bar(3, 109, 110, 99, 102), // Wick pierces far edge 100, closes inside at 102 -> low===high===100
    ];
    const atr = [10, 10, 10, 10];
    const fvgs = detectFvgs(candles, atr);
    expect(fvgs[0]?.status).toBe("partially_mitigated");
    expect(fvgs[0]?.low).toBe(100);
    expect(fvgs[0]?.high).toBe(100);
    expect(selectFvgs(fvgs, 102, true, 10)).toEqual([]);
  });
});
