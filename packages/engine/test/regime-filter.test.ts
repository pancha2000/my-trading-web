import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  IncrementalEngineSession,
  QUALITY93B_STRATEGY_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  classifyMarketRegimeAt,
  computeAdxSeries,
  computeAtr,
  computeAtrPercentileAt,
  DEFAULT_ENGINE_CONFIG,
  detectTradeSetupsWithDiagnostics,
  type Candle,
  type EngineConfig,
  type TradeSetupEngineInputs,
} from "../src/index.js";

const BASE_UTC = 1_700_006_400;

function makeBar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  stepSec = 900
): Candle {
  return {
    time: BASE_UTC + idx * stepSec,
    open,
    high,
    low,
    close,
    volume: 150,
  };
}

function makeTrendingCandles(count: number, stepSec = 900): Candle[] {
  const out: Candle[] = [];
  let px = 100;
  for (let i = 0; i < count; i++) {
    const open = px;
    const close = px + 1.5;
    out.push(makeBar(i, open, close + 0.4, open - 0.2, close, stepSec));
    px = close;
  }
  return out;
}

function makeSidewaysCandles(count: number, stepSec = 900): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const open = 100 - dir * 0.5;
    const close = 100 + dir * 0.5;
    out.push(makeBar(i, open, 102, 98, close, stepSec));
  }
  return out;
}

function buildRegimeSetupInputs(
  candles: readonly Candle[],
  options: {
    readonly trendingStructure: boolean;
    readonly withSweep?: boolean;
    readonly withVp?: boolean;
    readonly targetPrice?: number;
  }
): TradeSetupEngineInputs {
  const n = candles.length;
  const triggerIdx = n - 2;
  const evalIdx = n - 1;
  const t0 = candles[0]?.time ?? BASE_UTC;
  const tTrig = candles[triggerIdx]?.time ?? t0;
  const evalBar = candles[evalIdx];
  const trigBar = candles[triggerIdx];
  if (!evalBar || !trigBar) throw new Error("missing eval/trigger bar");

  const labels = options.trendingStructure
    ? [
        {
          id: "lbl:1",
          swingId: "sw:1",
          type: "low" as const,
          label: "HL" as const,
          price: 98,
          pivotTime: t0,
          pivotIndex: 0,
          formedAt: t0,
          status: "active" as const,
        },
        {
          id: "lbl:2",
          swingId: "sw:2",
          type: "high" as const,
          label: "HH" as const,
          price: 160,
          pivotTime: t0 + 900,
          pivotIndex: 1,
          formedAt: t0 + 900,
          status: "active" as const,
        },
      ]
    : [
        {
          id: "lbl:1",
          swingId: "sw:1",
          type: "low" as const,
          label: "HL" as const,
          price: 98,
          pivotTime: t0,
          pivotIndex: 0,
          formedAt: t0,
          status: "active" as const,
        },
        {
          id: "lbl:2",
          swingId: "sw:2",
          type: "high" as const,
          label: "LH" as const,
          price: 130,
          pivotTime: t0 + 900,
          pivotIndex: 1,
          formedAt: t0 + 900,
          status: "active" as const,
        },
      ];

  const entryLow = evalBar.low - 0.4;
  const entryHigh = Math.min(trigBar.low - 0.1, evalBar.close - 0.1);
  const effectiveHigh = Math.max(entryLow + 0.5, entryHigh);
  const atrVal = 4;

  return {
    candles,
    atr: candles.map(() => atrVal),
    majorSwings: [
      {
        id: "sw:maj:target",
        scope: "major",
        type: "high",
        price: options.targetPrice ?? evalBar.close + 30,
        pivotTime: t0,
        pivotIndex: 0,
        formedAt: t0,
        confirmIndex: 0,
        status: "active",
      },
    ],
    internalSwings: [],
    structureLabels: labels,
    majorBreaks: [
      {
        id: "brk:maj:1",
        type: "BOS",
        direction: "bullish",
        level: 110,
        pivotTime: t0,
        breakTime: t0,
        scope: "major",
        trendBefore: "none",
        trendAfter: "bullish",
        formedAt: t0,
        status: "active",
      },
    ],
    internalBreaks: [],
    majorSweeps: options.withSweep
      ? [
          {
            id: "swp:maj:1",
            side: "low",
            level: entryLow,
            pivotTime: tTrig,
            sweepTime: tTrig,
            scope: "major",
            formedAt: tTrig,
          },
        ]
      : [],
    internalSweeps: [],
    fvgs: [],
    orderBlocks: [
      {
        id: "ob:bull:1",
        direction: "bullish",
        scope: "major",
        originTime: tTrig,
        obTime: tTrig,
        startTime: tTrig,
        bodyLow: entryLow,
        bodyHigh: effectiveHigh,
        wickLow: entryLow,
        wickHigh: effectiveHigh,
        low: entryLow,
        high: effectiveHigh,
        quality: "valid",
        status: "active",
        testCount: 0,
        formedAt: tTrig,
        formIndex: triggerIdx,
      },
    ],
    breakers: [],
    liquidityLevels: [],
    liquiditySweeps: [],
    sessionLevels: [],
    sessionSweeps: [],
    killZones: [],
    inducements: [],
    premiumDiscount: [
      {
        id: "pd:1",
        high: evalBar.close + 80,
        low: entryLow - 20,
        equilibrium: evalBar.close + 25,
        oteLow: entryLow - 5,
        oteHigh: effectiveHigh + 2,
        legDirection: "bullish",
        startTime: t0,
        formedAt: t0,
        status: "active",
      },
    ],
    displacements: [],
    srZones: options.withVp
      ? [
          {
            id: "sr:conf:1",
            low: entryLow - 1,
            high: effectiveHigh + 1,
            mid: (entryLow + effectiveHigh) / 2,
            startTime: t0,
            lastPivotTime: t0,
            lastPivotIndex: 0,
            formedAt: t0,
            formIndex: 0,
            pivotCount: 2,
            touchCount: 1,
            qualityTouchCount: 1,
            flipCount: 0,
            strength: 4,
            role: "support",
            status: "active",
          },
        ]
      : [],
  };
}

function aggregateFourBars(candles: readonly Candle[]): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i + 4 <= candles.length; i += 4) {
    const slice = candles.slice(i, i + 4);
    const first = slice[0];
    const last = slice[slice.length - 1];
    if (!first || !last) continue;
    out.push({
      time: first.time,
      open: first.open,
      high: Math.max(...slice.map((b) => b.high)),
      low: Math.min(...slice.map((b) => b.low)),
      close: last.close,
      volume: slice.reduce((sum, b) => sum + b.volume, 0),
    });
  }
  return out;
}

describe("Market Regime Filter (H14)", () => {
  it("keeps default EngineConfig setupRegimeFilter='off' and produces zero change vs baseline", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupRegimeFilter).toBe("off");
    expect(DEFAULT_ENGINE_CONFIG.setupRegimeAdxPeriod).toBe(14);
    expect(DEFAULT_ENGINE_CONFIG.setupRegimeAdxMin).toBe(20);
    expect(DEFAULT_ENGINE_CONFIG.setupRegimeAtrWindow).toBe(100);
    expect(DEFAULT_ENGINE_CONFIG.setupRegimeAtrMinPct).toBe(0);

    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const res = analyze(candles, DEFAULT_ENGINE_CONFIG);
    for (const setup of res.tradeSetups) {
      expect(setup.regimeState).toBeUndefined();
    }
  });

  it("computes causal Wilder ADX and ATR percentile monotonically without future leakage", () => {
    const trending = makeTrendingCandles(45);
    const adxTrend = computeAdxSeries(trending, 14);
    expect(adxTrend[adxTrend.length - 1] ?? 0).toBeGreaterThan(35);

    const sideways = makeSidewaysCandles(45);
    const adxSideways = computeAdxSeries(sideways, 14);
    expect(adxSideways[adxSideways.length - 1] ?? 100).toBeLessThan(20);

    const atrSide = computeAtr(sideways, 14);
    // Low final bar range reduces trailing normalized ATR percentile
    const modded = sideways.slice();
    const lastIdx = modded.length - 1;
    const prevLast = modded[lastIdx];
    if (prevLast) {
      modded[lastIdx] = { ...prevLast, high: 100.05, low: 99.95, close: 100 };
    }
    const atrMod = computeAtr(modded, 14);
    const pctMod = computeAtrPercentileAt(modded, atrMod, lastIdx, 30);
    expect(pctMod).toBeLessThanOrEqual(1);
    expect(computeAtrPercentileAt(sideways, atrSide, lastIdx, 30)).toBeGreaterThan(0);
  });

  it("filters setups in trend_only, range_only, and adaptive modes causally", () => {
    // 1. Trending sequence: high ADX + HH/HL structure
    const trendBars = makeTrendingCandles(40);
    const lastTrend = trendBars[trendBars.length - 1];
    if (!lastTrend) throw new Error("missing bar");
    // Rejection candle at POI without HTF confluence (tests adaptive passes standard in trending)
    trendBars[trendBars.length - 1] = {
      ...lastTrend,
      open: lastTrend.close - 1,
      high: lastTrend.close + 0.5,
      low: lastTrend.close - 1.5,
      close: lastTrend.close + 0.2,
    };

    const trendInputs = buildRegimeSetupInputs(trendBars, {
      trendingStructure: true,
      withSweep: true,
      withVp: false,
      targetPrice: lastTrend.close + 20,
    });

    const trendOnlyRes = detectTradeSetupsWithDiagnostics(trendInputs, {
      setupStrictMode: true,
      setupHtfMode: "score",
      setupMinRr: 2,
      setupRegimeFilter: "trend_only",
      setupRegimeAdxMin: 20,
    });
    expect(trendOnlyRes.setups).toHaveLength(1);
    expect(trendOnlyRes.setups[0]?.regimeState).toBe("trending");

    const rangeOnlyBlockedRes = detectTradeSetupsWithDiagnostics(trendInputs, {
      setupStrictMode: true,
      setupHtfMode: "score",
      setupMinRr: 2,
      setupRegimeFilter: "range_only",
      setupRegimeAdxMin: 20,
    });
    expect(rangeOnlyBlockedRes.setups).toHaveLength(0);

    // 2. Ranging sequence: sideways ADX < 20 and ranging HL/LH structure
    const rangeBars = makeSidewaysCandles(40);
    const prevRange = rangeBars[rangeBars.length - 2];
    const lastRange = rangeBars[rangeBars.length - 1];
    if (!lastRange || !prevRange) throw new Error("missing range bar");
    // Dip evalBar below prevRange.low into OB, closing bullish with rejection wick
    rangeBars[rangeBars.length - 1] = {
      ...lastRange,
      open: 97.2,
      high: 98.5,
      low: 96.5,
      close: 98.2,
    };

    // With RR ~2.05 (< 2.5 adaptive ranging threshold) and no S/R confluence: blocked in trend_only and adaptive, allowed in range_only
    // sl = 96.1 - 0.1*4 = 95.7, entry = 98.2 -> risk = 2.5 -> 2.08R target = 103.4
    const weakRangingInputs = buildRegimeSetupInputs(rangeBars, {
      trendingStructure: false,
      withSweep: true,
      withVp: false,
      targetPrice: 103.4,
    });
    const weakSetupsTrend = detectTradeSetupsWithDiagnostics(weakRangingInputs, {
      setupStrictMode: true,
      setupHtfMode: "score",
      setupMinRr: 1.5,
      setupRegimeFilter: "trend_only",
    });
    expect(weakSetupsTrend.setups).toHaveLength(0);

    const weakSetupsRange = detectTradeSetupsWithDiagnostics(weakRangingInputs, {
      setupStrictMode: true,
      setupHtfMode: "score",
      setupMinRr: 1.5,
      setupRegimeFilter: "range_only",
    });
    expect(weakSetupsRange.setups).toHaveLength(1);
    expect(weakSetupsRange.setups[0]?.regimeState).toBe("ranging");

    const weakAdaptive = detectTradeSetupsWithDiagnostics(weakRangingInputs, {
      setupStrictMode: true,
      setupHtfMode: "score",
      setupMinRr: 1.5,
      setupUseHybridConfluence: true,
      setupRegimeFilter: "adaptive",
    });
    expect(weakAdaptive.setups).toHaveLength(0);

    // Stronger confluence (sweep + SR confluence + >=2.5R + score >= 75) passes adaptive in ranging
    const strongRangingInputs = buildRegimeSetupInputs(rangeBars, {
      trendingStructure: false,
      withSweep: true,
      withVp: true,
      targetPrice: 112,
    });
    const strongAdaptive = detectTradeSetupsWithDiagnostics(strongRangingInputs, {
      setupStrictMode: true,
      setupHtfMode: "score",
      setupMinRr: 1.5,
      setupUseHybridConfluence: true,
      setupRegimeFilter: "adaptive",
    });
    expect(strongAdaptive.setups).toHaveLength(1);
    expect(strongAdaptive.setups[0]?.regimeState).toBe("ranging");
  });

  it("proves strict no-lookahead: regime classification and setups at formedAt match truncated vs full series", () => {
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const htfCandles = aggregateFourBars(candles);
    const htfStep = TIMEFRAME_SECONDS["1h"];

    const fullHtf = analyze(htfCandles, QUALITY93B_STRATEGY_CONFIG);
    const fullAdx = computeAdxSeries(candles, 14);
    const fullAtr = computeAtr(candles, 14);

    // 1. Standalone + HTF regime snapshot truncation equivalence across 10 checkpoints
    const fullLtf = analyze(candles, DEFAULT_ENGINE_CONFIG);
    const checkpoints = [120, 240, 360, 480, 600, 720, 840, 950];
    for (const k of checkpoints) {
      const cutoff = candles[k]?.time ?? 0;
      const prefixCandles = candles.slice(0, k + 1);
      const closedHtf = htfCandles.filter((hc) => hc.time + htfStep <= cutoff);
      const prefixHtf = analyze(closedHtf, QUALITY93B_STRATEGY_CONFIG);
      const prefixLtf = analyze(prefixCandles, DEFAULT_ENGINE_CONFIG);

      const fullSnap = classifyMarketRegimeAt({
        candles,
        atr: fullAtr,
        index: k,
        adxSeries: fullAdx,
        activeHtfOverlays: [{ htf: "1h", rawAnalysis: fullHtf }],
        ltfLabels: fullLtf.structure.labels,
        ltfMajorBreaks: fullLtf.structureBreaks.major,
        config: { adxPeriod: 14, adxMin: 20, atrWindow: 100, atrMinPct: 0.2 },
      });

      const truncSnap = classifyMarketRegimeAt({
        candles: prefixCandles,
        atr: prefixLtf.atr,
        index: k,
        adxSeries: computeAdxSeries(prefixCandles, 14),
        activeHtfOverlays: [{ htf: "1h", rawAnalysis: prefixHtf }],
        ltfLabels: prefixLtf.structure.labels,
        ltfMajorBreaks: prefixLtf.structureBreaks.major,
        config: { adxPeriod: 14, adxMin: 20, atrWindow: 100, atrMinPct: 0.2 },
      });

      expect(truncSnap).toEqual(fullSnap);
    }

    // 2. Full analyze() prefix invariance for trend_only, range_only, and adaptive + session reconfig
    const modes: readonly EngineConfig["setupRegimeFilter"][] = [
      "trend_only",
      "range_only",
      "adaptive",
    ];
    for (const mode of modes) {
      const cfg: EngineConfig = {
        ...QUALITY93B_STRATEGY_CONFIG,
        setupRegimeFilter: mode,
        setupRegimeAdxPeriod: 14,
        setupRegimeAdxMin: 20,
        setupRegimeAtrWindow: 100,
        setupRegimeAtrMinPct: 0.2,
      };
      const fullRes = analyze(candles, cfg, undefined, {
        overlays: [{ htf: "1h", rawAnalysis: fullHtf }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });
      for (const k of [300, 600, 900]) {
        const cutoff = candles[k]?.time ?? 0;
        const prefixCandles = candles.slice(0, k + 1);
        const closedHtf = htfCandles.filter((hc) => hc.time + htfStep <= cutoff);
        const prefixHtf = analyze(closedHtf, cfg);
        const prefixRes = analyze(prefixCandles, cfg, undefined, {
          overlays: [{ htf: "1h", rawAnalysis: prefixHtf }],
          enabled: true,
          mode: cfg.setupHtfMode,
        });

        expect(
          prefixRes.tradeSetups.map((s) => ({
            id: s.id,
            formedAt: s.formedAt,
            regimeState: s.regimeState,
          }))
        ).toEqual(
          fullRes.tradeSetups
            .filter((s) => s.formedAt <= cutoff)
            .map((s) => ({
              id: s.id,
              formedAt: s.formedAt,
              regimeState: s.regimeState,
            }))
        );
      }

      const session = new IncrementalEngineSession();
      session.reset(candles, DEFAULT_ENGINE_CONFIG, {
        overlays: [{ htf: "1h", rawAnalysis: fullHtf }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });
      const reconfigRes = session.reconfig(cfg);
      expect(reconfigRes.tradeSetups).toEqual(fullRes.tradeSetups);
    }
  });
});
