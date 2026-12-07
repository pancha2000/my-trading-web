import { describe, expect, it } from "vitest";
import {
  analyze,
  computeAtr,
  DEFAULT_ENGINE_CONFIG,
  detectDisplacements,
  detectFvgs,
  detectInducements,
  detectStructureBreaks,
  detectSwings,
  IncrementalEngineSession,
  selectDisplacements,
  selectInducements,
  type Candle,
  type EngineConfig,
} from "../src/index.js";

function makeCandle(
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

describe("displacement candles", () => {
  it("enforces body >= 1.5x ATR(14), body >= 70% range, and FVG toggle", () => {
    // Warm up 15 baseline bars with range = 10 (open 100, close 102, high 105, low 95)
    // so ATR(14) stays ~10.0 and 1.5 * ATR ~ 15.0.
    const candles: Candle[] = [];
    for (let i = 0; i < 16; i++) {
      candles.push(makeCandle(i, 100, 105, 95, 102));
    }

    // Index 16: Fails ATR check (body = 14 < 1.5 * 10, even though body/range = 70%)
    candles.push(makeCandle(16, 100, 117, 97, 114));
    // Index 17: Overlapping follow-up candle
    candles.push(makeCandle(17, 114, 116, 106, 110));

    // Stabilize baseline
    for (let i = 18; i < 24; i++) {
      candles.push(makeCandle(i, 100, 105, 95, 101));
    }

    // Index 24: Fails 70% range ratio (body = 18 >= 1.5 * ATR, but range = 30 -> 60% < 70%)
    candles.push(makeCandle(24, 100, 124, 94, 118));
    candles.push(makeCandle(25, 118, 120, 110, 112));

    // Stabilize baseline
    for (let i = 26; i < 36; i++) {
      candles.push(makeCandle(i, 100, 105, 95, 101));
    }

    // Index 36: Passes BOTH (>= 1.5x ATR and >= 70% range) AND leaves a bullish FVG at 37
    // candle 35 high = 105; candle 36 open=101, close=126, high=127, low=100 (body=25, range=27 -> 92.6%)
    // candle 37 low = 112 > candle 35 high (105) -> bullish FVG [105, 112]
    candles.push(makeCandle(36, 101, 127, 100, 126));
    candles.push(makeCandle(37, 126, 130, 112, 128));

    // Stabilize around 128
    for (let i = 38; i < 48; i++) {
      candles.push(makeCandle(i, 125, 130, 120, 126));
    }

    // Index 48: Passes BOTH (>= 1.5x ATR and >= 70% range bearish), but leaves NO FVG
    // candle 47 low = 120; candle 48 open=126, close=101, high=127, low=100 (body=25, range=27 -> 92.6%)
    // candle 49 high = 122 > candle 47 low (120) -> overlaps so NO FVG
    candles.push(makeCandle(48, 126, 127, 100, 101));
    candles.push(makeCandle(49, 102, 122, 100, 115));

    const atr = computeAtr(candles, 14);
    const fvgs = detectFvgs(candles, atr, { fvgMinAtrMultiple: 0.1 });

    const withFvg = detectDisplacements(candles, atr, fvgs, {
      displacementOnlyWithFvg: true,
    });
    expect(withFvg).toHaveLength(1);
    expect(withFvg[0]).toMatchObject({
      direction: "bullish",
      candleIndex: 36,
      candleTime: candles[36]?.time,
      formedAt: candles[37]?.time, // causal confirmation when FVG closes at 37!
    });
    expect(withFvg[0]?.fvgId).toBeDefined();

    const withoutFvg = detectDisplacements(candles, atr, fvgs, {
      displacementOnlyWithFvg: false,
    });
    expect(withoutFvg.map((d) => d.candleIndex)).toEqual([36, 48]);
    expect(withoutFvg[0]?.formedAt).toBe(candles[36]?.time);
    expect(withoutFvg[1]?.formedAt).toBe(candles[48]?.time);

    expect(selectDisplacements(withoutFvg, 1)).toHaveLength(1);
    expect(selectDisplacements(withoutFvg, 1)[0]?.candleIndex).toBe(48);
  });
});

describe("inducement (IDM)", () => {
  it("forms causally on internal pullback pivot confirmation after major BOS/CHoCH and marks taken on wick beyond", () => {
    const config: EngineConfig = {
      ...DEFAULT_ENGINE_CONFIG,
      internalSwingN: 2,
      majorSwingN: 4,
    };

    // Build controlled price path:
    //  0..3: climb to major pivot high at index 4 (high = 120)
    //  5..8: decline cleanly so index 4 is major high (confirmed at index 8), bottoming at index 9 (low = 100)
    //  10..13: confirm index 9 major low at index 13
    //  14: bullish major BOS closing above 120 (close = 124)
    //  15..16: extend high to 130, 17: pull back to internal swing low at index 17 (low = 118)
    //  18..19: bounce above 118 -> confirms internal swing low 118 at index 19 (formedAt = t19)
    //  20: normal bar holding 119
    //  21: wick trades below 118 (low = 117.2, close = 121) -> IDM taken at index 21!
    const points: [number, number, number, number][] = [
      [105, 108, 104, 107], // 0
      [107, 110, 106, 109], // 1
      [109, 113, 108, 112], // 2
      [112, 116, 111, 115], // 3
      [115, 120, 114, 118], // 4: major swing high = 120
      [118, 119, 112, 113], // 5
      [113, 115, 108, 109], // 6
      [109, 111, 104, 105], // 7
      [105, 107, 102, 103], // 8 (major high 4 confirms)
      [103, 105, 100, 104], // 9: major swing low = 100
      [104, 109, 103, 108], // 10
      [108, 112, 107, 111], // 11
      [111, 115, 110, 114], // 12
      [114, 118, 113, 117], // 13 (major low 9 confirms)
      [117, 125, 116, 124], // 14: Major Bullish BOS above 120!
      [124, 129, 123, 128], // 15
      [128, 130, 125, 126], // 16
      [126, 126, 118, 119], // 17: Internal swing low = 118 in post-break pullback
      [119, 123, 118.5, 122], // 18
      [122, 126, 120, 125], // 19: Internal swing low 17 confirms here!
      [125, 127, 120, 122], // 20: Stays above 118
      [122, 123, 117.2, 121], // 21: Wick sweeps below 118 -> IDM taken!
    ];
    const candles = points.map(([o, h, l, c], i) => makeCandle(i, o, h, l, c));

    // Before internal pivot confirms (prefix 0..18), no IDM exists yet
    const beforeConfirm = analyze(candles.slice(0, 19), config);
    expect(beforeConfirm.inducements).toHaveLength(0);

    // At index 19 (confirmIndex of internal swing low 17), IDM forms causally as "active"
    const atConfirm = analyze(candles.slice(0, 20), config);
    expect(atConfirm.inducements).toHaveLength(1);
    expect(atConfirm.inducements[0]).toMatchObject({
      direction: "bullish",
      side: "low",
      price: 118,
      pivotTime: candles[17]?.time,
      formedAt: candles[19]?.time,
      status: "active",
    });

    // At index 21 (wick trades below 118), status flips to "taken"
    const full = analyze(candles, config);
    expect(full.inducements).toHaveLength(1);
    expect(full.inducements[0]).toMatchObject({
      side: "low",
      price: 118,
      status: "taken",
      takenAt: candles[21]?.time,
    });

    // IncrementalEngineSession produces identical displacements & inducements
    const session = new IncrementalEngineSession();
    let inc = session.reset(candles.slice(0, 15), config);
    for (let i = 15; i < candles.length; i++) {
      const c = candles[i];
      if (!c) continue;
      inc = session.append(c, config);
    }
    expect(inc.displacements).toEqual(full.displacements);
    expect(inc.inducements).toEqual(full.inducements);

    // Also verify bearish major break -> internal swing high IDM -> wick high > IDM
    const bearCandles = candles.map((c) => ({
      ...c,
      open: 300 - c.open,
      high: 300 - c.low,
      low: 300 - c.high,
      close: 300 - c.close,
    }));
    const bearIntSwings = detectSwings(bearCandles, 2, "internal");
    const bearMajSwings = detectSwings(bearCandles, 4, "major");
    const bearMajBreaks = detectStructureBreaks(
      bearCandles,
      bearMajSwings,
      "major"
    ).breaks;
    const bearIdms = detectInducements(bearCandles, bearMajBreaks, bearIntSwings);
    expect(bearIdms).toHaveLength(1);
    expect(bearIdms[0]).toMatchObject({
      direction: "bearish",
      side: "high",
      price: 300 - 118,
      status: "taken",
      takenAt: candles[21]?.time,
    });

    expect(selectInducements(bearIdms, 5)).toHaveLength(1);
  });
});
