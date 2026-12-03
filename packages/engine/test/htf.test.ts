import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  analyzeHtfOverlay,
  filterClosedHtfCandles,
  findFirstLtfCandleAtOrAfter,
  resolveHtfTimeframes,
  selectFvgs,
  selectLiquidityLevels,
  selectOrderBlocks,
  type Candle,
  type Timeframe,
} from "../src/index.js";

function aggregateCandles(
  ltfCandles: readonly Candle[],
  htf: Timeframe
): Candle[] {
  const bucketSec = TIMEFRAME_SECONDS[htf];
  const groups = new Map<number, Candle[]>();
  for (const c of ltfCandles) {
    const bucket = Math.floor(c.time / bucketSec) * bucketSec;
    const list = groups.get(bucket);
    if (list) list.push(c);
    else groups.set(bucket, [c]);
  }
  const out: Candle[] = [];
  for (const [openTime, bars] of Array.from(groups.entries()).sort(
    (a, b) => a[0] - b[0]
  )) {
    const first = bars[0];
    const last = bars[bars.length - 1];
    if (!first || !last) continue;
    let high = first.high;
    let low = first.low;
    let volume = 0;
    for (const b of bars) {
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
      volume += b.volume;
    }
    out.push({
      time: openTime,
      open: first.open,
      high,
      low,
      close: last.close,
      volume,
    });
  }
  return out;
}

function generate15mSeries(count: number, startUtcSec: number): Candle[] {
  const out: Candle[] = [];
  let price = 40_000;
  for (let i = 0; i < count; i++) {
    const impulse =
      Math.sin(i / 19) * 900 + Math.cos(i / 43) * 1400 + Math.sin(i / 7) * 260;
    const open = price;
    const close = 40_000 + impulse;
    const high = Math.max(open, close) + 90 + ((i * 29) % 70);
    const low = Math.min(open, close) - 90 - ((i * 41) % 70);
    out.push({
      time: startUtcSec + i * 900,
      open,
      high,
      low,
      close,
      volume: 150 + (i % 40) * 12,
    });
    price = close;
  }
  return out;
}

describe("multi-timeframe (HTF) overlay", () => {
  it("resolves default Auto mapping and enforces strictly higher Manual selections", () => {
    const autoFor = (base: Timeframe) =>
      resolveHtfTimeframes(base, {
        enabled: true,
        mode: "auto",
        htf1: null,
        htf2: null,
      });

    expect(autoFor("1m")).toEqual(["15m"]);
    expect(autoFor("3m")).toEqual(["1h"]);
    expect(autoFor("5m")).toEqual(["1h"]);
    expect(autoFor("15m")).toEqual(["4h"]);
    expect(autoFor("30m")).toEqual(["4h"]);
    expect(autoFor("1h")).toEqual(["4h", "1d"]);
    expect(autoFor("2h")).toEqual(["1d"]);
    expect(autoFor("4h")).toEqual(["1d"]);
    expect(autoFor("6h")).toEqual([]);
    expect(autoFor("8h")).toEqual([]);
    expect(autoFor("12h")).toEqual([]);
    expect(autoFor("1d")).toEqual([]);

    expect(
      resolveHtfTimeframes("15m", {
        enabled: true,
        mode: "manual",
        htf1: "5m", // invalid: lower than 15m
        htf2: "4h",
      })
    ).toEqual(["4h"]);

    expect(
      resolveHtfTimeframes("15m", {
        enabled: true,
        mode: "manual",
        htf1: "1h",
        htf2: "1h", // deduplicated
      })
    ).toEqual(["1h"]);

    expect(
      resolveHtfTimeframes("15m", {
        enabled: false,
        mode: "auto",
        htf1: "4h",
        htf2: "1d",
      })
    ).toEqual([]);
  });

  it("aligns strictly to UTC HTF close boundaries and ignores forming HTF candles", () => {
    const day0 = Date.UTC(2025, 0, 1, 0, 0, 0) / 1000;
    // Construct 4 closed 4h candles with a clear bullish FVG on the 3rd (08:00..12:00 UTC)
    // and 4th (12:00..16:00 UTC) so 08:00 forms FVG if we use indices 0,1,2 -> confirmed at close of 08:00 (12:00 UTC).
    const htf4h: Candle[] = [
      { time: day0, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      {
        time: day0 + 4 * 3600,
        open: 101,
        high: 112,
        low: 100,
        close: 111,
        volume: 10,
      },
      {
        // Gap low = 108 > candles[0].high = 102 -> confirms FVG at 08:00 candle close (12:00 UTC)!
        time: day0 + 8 * 3600,
        open: 111,
        high: 115,
        low: 108,
        close: 114,
        volume: 10,
      },
      {
        // Forming 12:00..16:00 bar would fill the FVG if analyzed prematurely (close=90)
        time: day0 + 12 * 3600,
        open: 114,
        high: 115,
        low: 88,
        close: 90,
        volume: 10,
      },
    ];

    // Lower-timeframe 15m candles up to 11:45 UTC (one bar BEFORE 12:00 UTC close of the 08:00 4h bar)
    const ltfBeforeClose: Candle[] = [];
    for (let t = day0; t <= day0 + 11 * 3600 + 45 * 60; t += 900) {
      ltfBeforeClose.push({
        time: t,
        open: 110,
        high: 112,
        low: 109,
        close: 111,
        volume: 1,
      });
    }

    const beforeClose = analyzeHtfOverlay(
      "4h",
      htf4h,
      ltfBeforeClose,
      DEFAULT_ENGINE_CONFIG
    );
    expect(beforeClose.closedHtfCount).toBe(2);
    expect(beforeClose.fvgs).toHaveLength(0);

    // Next 15m candle at exact 12:00 UTC close boundary!
    const closeTime1200 = day0 + 12 * 3600;
    const ltfAtClose: Candle[] = [
      ...ltfBeforeClose,
      {
        // Even though this LTF bar dips below 102, mitigation uses HTF close only!
        time: closeTime1200,
        open: 110,
        high: 111,
        low: 95,
        close: 98,
        volume: 1,
      },
    ];

    const atClose = analyzeHtfOverlay(
      "4h",
      htf4h,
      ltfAtClose,
      DEFAULT_ENGINE_CONFIG
    );
    expect(atClose.closedHtfCount).toBe(3);
    expect(atClose.fvgs).toHaveLength(1);
    const fvg = atClose.fvgs[0];
    expect(fvg?.htf).toBe("4h");
    expect(fvg?.htfCloseTime).toBe(closeTime1200);
    expect(fvg?.visibleFromTime).toBe(closeTime1200);
    expect(fvg?.startTime).toBe(closeTime1200);
    // Still open because the 12:00..16:00 4h candle hasn't closed yet (LTF close does not fill HTF FVG)
    expect(fvg?.status).toBe("open");

    // Binary search aligns cleanly onto 1h UTC boundary from 3m candles
    const ltf3m: Candle[] = [];
    for (let t = day0; t <= day0 + 3600; t += 180) {
      ltf3m.push({ time: t, open: 100, high: 101, low: 99, close: 100, volume: 1 });
    }
    expect(filterClosedHtfCandles(htf4h, "4h", day0 + 4 * 3600)).toHaveLength(1);
    expect(findFirstLtfCandleAtOrAfter(ltf3m, day0 + 3600)).toBe(day0 + 3600);
    expect(findFirstLtfCandleAtOrAfter(ltf3m, day0 + 3600 + 1)).toBeNull();
  });

  it("matches running the HTF engine on HTF candles closed by each LTF prefix (no look-ahead + max 5)", () => {
    const startUtc = Date.UTC(2025, 2, 1, 0, 0, 0) / 1000;
    const ltfCandles = generate15mSeries(640, startUtc); // 40 x 4h bars
    const htfCandles = aggregateCandles(ltfCandles, "4h");

    // Check multiple LTF prefix checkpoints across mid-bar and boundary indices
    for (let k = 80; k < ltfCandles.length; k += 23) {
      const ltfPrefix = ltfCandles.slice(0, k + 1);
      const asOfTime = ltfPrefix[ltfPrefix.length - 1]?.time ?? 0;

      // Full HTF array (including future HTF candles) passed alongside prefix LTF timeline
      const overlay = analyzeHtfOverlay(
        "4h",
        htfCandles,
        ltfPrefix,
        DEFAULT_ENGINE_CONFIG
      );

      // Direct independent run on ONLY the HTF candles closed by `asOfTime`
      const closedHtf = htfCandles.filter(
        (h) => h.time + TIMEFRAME_SECONDS["4h"] <= asOfTime
      );
      const expectedRaw = analyze(closedHtf, DEFAULT_ENGINE_CONFIG);
      expect(overlay.closedHtfCount).toBe(closedHtf.length);
      expect(overlay.rawAnalysis).toEqual(expectedRaw);

      const price = ltfPrefix[ltfPrefix.length - 1]?.close ?? 0;
      const expectedFvgs = selectFvgs(expectedRaw.fvgs, price, true, 5);
      const expectedObs = selectOrderBlocks(
        [...expectedRaw.orderBlocks.internal, ...expectedRaw.orderBlocks.major],
        price,
        false,
        5
      );
      const expectedLiqs = selectLiquidityLevels(
        expectedRaw.liquidity.levels,
        price,
        true,
        5
      );

      expect(overlay.fvgs.length).toBeLessThanOrEqual(5);
      expect(overlay.orderBlocks.length).toBeLessThanOrEqual(5);
      expect(overlay.liquidityLevels.length).toBeLessThanOrEqual(5);

      expect(overlay.fvgs.map((f) => f.id)).toEqual(
        expectedFvgs.map((f) => f.id)
      );
      expect(overlay.orderBlocks.map((o) => o.id)).toEqual(
        expectedObs.map((o) => o.id)
      );
      expect(overlay.liquidityLevels.map((l) => l.id)).toEqual(
        expectedLiqs.map((l) => l.id)
      );

      for (const item of [
        ...overlay.fvgs,
        ...overlay.orderBlocks,
        ...overlay.liquidityLevels,
      ]) {
        expect(item.htfCloseTime).toBeLessThanOrEqual(asOfTime);
        expect(item.visibleFromTime).toBeGreaterThanOrEqual(item.htfCloseTime);
        expect(item.visibleFromTime).toBeLessThanOrEqual(asOfTime);
      }
    }
  });
});
