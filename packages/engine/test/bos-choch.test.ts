import { describe, expect, it } from "vitest";
import type { Candle, SwingPoint } from "../src/types.js";
import { detectStructureBreaks, selectStructureBreaks } from "../src/bosChoch.js";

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

describe("detectStructureBreaks (BOS & CHoCH)", () => {
  it("records a sweep and no BOS when wick pierces swing high but body closes below", () => {
    const candles = [
      bar(0, 95, 100, 94, 98),
      bar(1, 98, 105, 97, 102),
      bar(2, 102, 110, 100, 104), // swing high 110 at idx 2 (confirmed idx 4)
      bar(3, 104, 107, 101, 103),
      bar(4, 103, 106, 99, 102),
      bar(5, 102, 113, 101, 109), // wick above 110, close 109 <= 110 -> sweep only!
    ];
    const swings = [swing(2, "high", 110, 2, "major")];

    const res = detectStructureBreaks(candles, swings, "major");
    expect(res.breaks).toEqual([]);
    expect(res.sweeps).toEqual([
      {
        id: "sweep:major:high:1120:1300",
        side: "high",
        level: 110,
        pivotTime: 1120,
        sweepTime: 1300,
        scope: "major",
        formedAt: 1300,
      },
    ]);
  });

  it("sets initial trend with BOS on first body close above swing high and marks pivot broken once", () => {
    const candles = [
      bar(0, 95, 100, 94, 98),
      bar(1, 98, 105, 97, 102),
      bar(2, 102, 110, 100, 104), // swing high 110 (confirmed idx 4)
      bar(3, 104, 107, 96, 99),
      bar(4, 99, 106, 97, 103),
      bar(5, 103, 114, 102, 112), // body close > 110 -> Bullish BOS
      bar(6, 112, 116, 111, 115), // still above 110 -> pivot 110 already broken, no 2nd BOS!
    ];
    const swings = [swing(2, "high", 110, 2, "major")];

    const res = detectStructureBreaks(candles, swings, "major");
    expect(res.breaks).toEqual([
      {
        id: "break:major:BOS:1120:1300",
        type: "BOS",
        direction: "bullish",
        level: 110,
        pivotTime: 1120,
        breakTime: 1300,
        scope: "major",
        trendBefore: "none",
        trendAfter: "bullish",
        formedAt: 1300,
        status: "active",
      },
    ]);
    expect(res.sweeps).toEqual([]);
  });

  it("emits BOS on body close above swing high in an uptrend and updates protected low", () => {
    const candles = [
      bar(0, 100, 104, 99, 102),
      bar(1, 102, 106, 101, 104),
      bar(2, 104, 110, 103, 105), // H1=110 (confirmed idx 4)
      bar(3, 105, 107, 95, 97), // L1=95 (lowest of leg 1)
      bar(4, 97, 106, 96, 105),
      bar(5, 105, 115, 104, 113), // BOS #1 above 110 -> trend=bullish, protectedLow=95 (idx 3)
      bar(6, 113, 118, 111, 116), // H2=118 (confirmed idx 8)
      bar(7, 116, 117, 108, 110), // L2=108 (lowest of leg 2)
      bar(8, 110, 115, 109, 114),
      bar(9, 114, 121, 113, 120), // BOS #2 above 118 -> protectedLow updates to 108 (idx 7)
    ];
    const swings = [
      swing(2, "high", 110, 2, "major"),
      swing(3, "low", 95, 2, "major"),
      swing(6, "high", 118, 2, "major"),
      swing(7, "low", 108, 2, "major"),
    ];

    const res = detectStructureBreaks(candles, swings, "major");
    expect(res.breaks.map((b) => [b.type, b.direction, b.level, b.breakTime])).toEqual([
      ["BOS", "bullish", 110, candles[5]?.time],
      ["BOS", "bullish", 118, candles[9]?.time],
    ]);
  });

  it("ignores close below non-protected intermediate swing low, then emits CHoCH below protected low", () => {
    const candles = [
      bar(0, 100, 104, 99, 102),
      bar(1, 102, 106, 101, 104),
      bar(2, 104, 110, 103, 105), // H1=110 (confirmed idx 4)
      bar(3, 105, 107, 95, 97), // L1=95 (protected low after BOS #1)
      bar(4, 97, 106, 96, 105),
      bar(5, 105, 115, 104, 113), // BOS #1 above 110 -> trend=bullish, protectedLow=95
      bar(6, 113, 116, 106, 108),
      bar(7, 108, 112, 102, 104), // intermediate swing low L_mid=102 (confirmed idx 9), no new BOS!
      bar(8, 104, 111, 103, 109),
      bar(9, 109, 110, 103, 105),
      bar(10, 105, 106, 99, 100), // closes below intermediate L_mid=102, NOT protectedLow=95 -> NO CHoCH!
      bar(11, 100, 101, 92, 93), // closes below protectedLow=95 -> Bearish CHoCH!
    ];
    const swings = [
      swing(2, "high", 110, 2, "internal"),
      swing(3, "low", 95, 2, "internal"),
      swing(7, "low", 102, 2, "internal"),
    ];

    const res = detectStructureBreaks(candles, swings, "internal");
    expect(res.breaks.map((b) => [b.type, b.direction, b.level, b.breakTime])).toEqual([
      ["BOS", "bullish", 110, candles[5]?.time],
      ["CHoCH", "bearish", 95, candles[11]?.time],
    ]);
  });

  it("flips to bullish with CHoCH after bearish trend breaks protected high", () => {
    const candles = [
      bar(0, 110, 112, 108, 109),
      bar(1, 109, 111, 105, 106),
      bar(2, 106, 108, 100, 104), // L1=100 (confirmed idx 4)
      bar(3, 104, 115, 103, 112), // H1=115 (highest of leg)
      bar(4, 112, 113, 101, 102),
      bar(5, 102, 103, 96, 97), // Bearish BOS below 100 -> trend=bearish, protectedHigh=115 (idx 3)
      bar(6, 97, 105, 96, 104),
      bar(7, 104, 118, 103, 117), // closes above protectedHigh=115 -> Bullish CHoCH!
    ];
    const swings = [
      swing(2, "low", 100, 2, "major"),
      swing(3, "high", 115, 2, "major"),
    ];

    const res = detectStructureBreaks(candles, swings, "major");
    expect(res.breaks.map((b) => [b.type, b.direction, b.level, b.breakTime])).toEqual([
      ["BOS", "bearish", 100, candles[5]?.time],
      ["CHoCH", "bullish", 115, candles[7]?.time],
    ]);
  });

  it("never emits CHoCH when no BOS has defined a protected level yet", () => {
    const candles = [
      bar(0, 100, 105, 99, 102),
      bar(1, 102, 106, 95, 98), // L1=95
      bar(2, 98, 110, 97, 104), // H1=110
      bar(3, 104, 106, 96, 100),
      bar(4, 100, 104, 96, 101),
      bar(5, 101, 102, 92, 93), // First break is below L1 -> labelled BOS (not CHoCH)
    ];
    const swings = [
      swing(1, "low", 95, 2, "major"),
      swing(2, "high", 110, 2, "major"),
    ];

    const res = detectStructureBreaks(candles, swings, "major");
    expect(res.breaks).toHaveLength(1);
    expect(res.breaks[0]?.type).toBe("BOS");
    expect(res.breaks[0]?.direction).toBe("bearish");
  });

  it("follows bullish BOS -> BOS -> CHoCH down -> bearish BOS (no CHoCH until bullish break of protected high)", () => {
    const candles = [
      bar(0, 100, 104, 99, 102),
      bar(1, 102, 106, 101, 104),
      bar(2, 104, 110, 103, 105), // H1=110 (confirmed idx 4)
      bar(3, 105, 107, 95, 97), // L1=95 (lowest of leg 1)
      bar(4, 97, 106, 96, 105),
      bar(5, 105, 115, 104, 113), // BOS #1 bullish (none -> bullish, protLow=95)
      bar(6, 113, 120, 112, 116), // H2=120 (confirmed idx 8)
      bar(7, 116, 118, 106, 108), // L2=106 (lowest of leg 2)
      bar(8, 108, 115, 107, 114),
      bar(9, 114, 125, 113, 123), // BOS #2 bullish (bullish -> bullish, protLow=106)
      bar(10, 123, 124, 103, 104), // CHoCH bearish below protLow=106 (bullish -> bearish, protHigh=125 at idx 9)
      bar(11, 104, 108, 101, 105),
      bar(12, 105, 109, 98, 102), // L3=98 (confirmed idx 14)
      bar(13, 102, 116, 101, 114), // H3=116 (confirmed idx 15; intermediate high < protHigh 125)
      bar(14, 114, 115, 106, 108),
      bar(15, 108, 112, 100, 101),
      bar(16, 101, 104, 94, 95), // Bearish break below L3=98 -> MUST be BOS (bearish -> bearish), protHigh=116!
      bar(17, 95, 117, 94, 115), // Wick above protHigh=116, close 115 <= 116 -> sweep only, NO CHoCH!
      bar(18, 115, 128, 114, 127), // Closes above protHigh=116 -> Bullish CHoCH (bearish -> bullish)!
    ];
    const swings = [
      swing(2, "high", 110, 2, "major"),
      swing(3, "low", 95, 2, "major"),
      swing(6, "high", 120, 2, "major"),
      swing(7, "low", 106, 2, "major"),
      swing(12, "low", 98, 2, "major"),
      swing(13, "high", 116, 2, "major"),
    ];

    const res = detectStructureBreaks(candles, swings, "major");
    expect(
      res.breaks.map((b) => [
        b.type,
        b.direction,
        b.trendBefore,
        b.trendAfter,
        b.breakTime,
      ])
    ).toEqual([
      ["BOS", "bullish", "none", "bullish", candles[5]?.time],
      ["BOS", "bullish", "bullish", "bullish", candles[9]?.time],
      ["CHoCH", "bearish", "bullish", "bearish", candles[10]?.time],
      ["BOS", "bearish", "bearish", "bearish", candles[16]?.time],
      ["CHoCH", "bullish", "bearish", "bullish", candles[18]?.time],
    ]);
  });

  it("tracks internal and major trends independently", () => {
    const candles = [
      bar(0, 100, 102, 99, 101),
      bar(1, 101, 104, 100, 103),
      bar(2, 103, 108, 102, 104), // internal H1=108
      bar(3, 104, 105, 96, 97), // internal L1=96
      bar(4, 97, 106, 97, 105),
      bar(5, 105, 112, 104, 110), // internal BOS bullish
      bar(6, 110, 111, 93, 94), // internal CHoCH bearish
    ];
    const internalSwings = [
      swing(2, "high", 108, 2, "internal"),
      swing(3, "low", 96, 2, "internal"),
    ];
    const majorSwings: SwingPoint[] = []; // no major swings confirmed yet

    const intRes = detectStructureBreaks(candles, internalSwings, "internal");
    const majRes = detectStructureBreaks(candles, majorSwings, "major");
    expect(intRes.breaks.map((b) => [b.type, b.trendAfter])).toEqual([
      ["BOS", "bullish"],
      ["CHoCH", "bearish"],
    ]);
    expect(majRes.breaks).toEqual([]);
  });

  it("selectStructureBreaks selects chronologically by last N events without price-distance filtering", () => {
    const mkBreak = (t: number, scope: "internal" | "major", level: number) => ({
      id: `break:${scope}:BOS:${String(t)}:${String(t + 60)}`,
      type: "BOS" as const,
      direction: "bullish" as const,
      level,
      pivotTime: t,
      breakTime: t + 60,
      scope,
      trendBefore: "bullish" as const,
      trendAfter: "bullish" as const,
      formedAt: t + 60,
      status: "active" as const,
    });

    const internal = [mkBreak(100, "internal", 10), mkBreak(300, "internal", 99999)];
    const major = [mkBreak(200, "major", 50000)];

    const last2 = selectStructureBreaks(internal, major, "both", 2);
    expect(last2.map((b) => b.breakTime)).toEqual([260, 360]);

    const all = selectStructureBreaks(internal, major, "both", 0);
    expect(all).toHaveLength(3);
  });
});
