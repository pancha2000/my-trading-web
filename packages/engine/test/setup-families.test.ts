import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  IncrementalEngineSession,
  QUALITY93B_STRATEGY_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  detectTradeSetupsWithDiagnostics,
  evaluateSetupsMetrics,
  type Candle,
  type EngineConfig,
  type TradeSetup,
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
    volume: 200,
  };
}

function aggregateBars(candles: readonly Candle[], factor: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i + factor <= candles.length; i += factor) {
    const chunk = candles.slice(i, i + factor);
    const first = chunk[0];
    const last = chunk[chunk.length - 1];
    if (!first || !last) continue;
    out.push({
      time: first.time,
      open: first.open,
      high: Math.max(...chunk.map((b) => b.high)),
      low: Math.min(...chunk.map((b) => b.low)),
      close: last.close,
      volume: chunk.reduce((s, b) => s + b.volume, 0),
    });
  }
  return out;
}

describe("Independent Setup Families (H15 trend_pullback & H16 breakout_retest)", () => {
  it("keeps DEFAULT_ENGINE_CONFIG setupFamilies=['poi_rejection'] with omitted family field", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupFamilies).toEqual(["poi_rejection"]);
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const res = analyze(candles, DEFAULT_ENGINE_CONFIG);
    for (const setup of res.tradeSetups) {
      expect(setup.family).toBeUndefined();
    }
  });

  it("H15 trend_pullback enters post-BOS on unmitigated OB or OTE (0.618-0.786) without requiring a sweep", () => {
    // 6-bar synthetic sequence:
    // bar 0: impulse start low=96
    // bar 1: impulse BOS closes 116 (major BOS formedAt = bar 1)
    // bar 2: pullback dips into OB [101, 104] & OTE 0.618-0.786 (~100.3-103.6) and closes bullish 103.5
    const candles = [
      makeBar(0, 97, 104, 96, 103),
      makeBar(1, 103, 117, 102, 116),
      makeBar(2, 102, 104.5, 101, 103.8),
      makeBar(3, 103.8, 124, 103.5, 122),
    ];
    const t0 = candles[0]?.time ?? BASE_UTC;
    const t1 = candles[1]?.time ?? BASE_UTC;

    const inputs: TradeSetupEngineInputs = {
      candles,
      atr: candles.map(() => 4),
      majorSwings: [
        {
          id: "sw:target:high",
          scope: "major",
          type: "high",
          price: 124,
          pivotTime: t1,
          pivotIndex: 1,
          formedAt: t1,
          confirmIndex: 1,
          status: "active",
        },
      ],
      internalSwings: [],
      structureLabels: [],
      majorBreaks: [
        {
          id: "brk:bos:1",
          type: "BOS",
          direction: "bullish",
          level: 112,
          pivotTime: t0,
          breakTime: t1,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: t1,
          status: "active",
        },
      ],
      internalBreaks: [],
      majorSweeps: [], // No sweep -> poi_rejection skips, trend_pullback triggers
      internalSweeps: [],
      fvgs: [],
      orderBlocks: [
        {
          id: "ob:pb:1",
          direction: "bullish",
          scope: "major",
          originTime: t0,
          obTime: t0,
          startTime: t0,
          bodyLow: 101,
          bodyHigh: 104,
          wickLow: 100.5,
          wickHigh: 104,
          low: 101,
          high: 104,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: t0,
          formIndex: 0,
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
          id: "pd:pb:1",
          high: 116,
          low: 96,
          equilibrium: 106,
          oteLow: 100.2,
          oteHigh: 103.6,
          legDirection: "bullish",
          startTime: t0,
          formedAt: t1,
          status: "active",
        },
      ],
      displacements: [],
      srZones: [],
    };

    const poiOnly = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupFamilies: ["poi_rejection"],
    });
    expect(poiOnly.setups).toHaveLength(0);

    const pbOnly = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupFamilies: ["trend_pullback"],
      setupMinRr: 2,
    });
    expect(pbOnly.setups).toHaveLength(1);
    expect(pbOnly.setups[0]?.family).toBe("trend_pullback");
    expect(pbOnly.setups[0]?.id).toContain("setup:pb:long");
    expect(pbOnly.setups[0]?.inOteZone).toBe(true);
    expect(pbOnly.setups[0]?.score).toBeGreaterThanOrEqual(50);

    // Without OB, falls back to causal 0.618-0.786 OTE band on bar 2
    const oteOnly = detectTradeSetupsWithDiagnostics(
      { ...inputs, orderBlocks: [] },
      {
        setupStrictMode: true,
        setupFamilies: ["trend_pullback"],
        setupMinRr: 2,
      }
    );
    expect(oteOnly.setups).toHaveLength(1);
    expect(oteOnly.setups[0]?.family).toBe("trend_pullback");
    expect(oteOnly.setups[0]?.poiId).toBe("ote:pd:pb:1");
  });

  it("H16 breakout_retest triggers on decisive S/R breakout close + clean retest confirmation and enforces cross-family dedupe", () => {
    // S/R zone [99, 101], ATR = 4 -> breakPad = 1.4 -> close > 102.4 triggers breakout watcher
    // bar 0: inside S/R (close=100.5)
    // bar 1: decisive bullish breakout (open=100.5, close=104.5 > 102.4)
    // bar 2: clean retest into [99, 101] (low=99.8) + bullish close above 101 (close=102.2)
    // bar 3: enters on open=102.2 -> runs to TP1=114
    const candles = [
      makeBar(0, 99.5, 101.0, 99.0, 100.5),
      makeBar(1, 100.5, 105.0, 100.0, 104.5),
      makeBar(2, 101.2, 102.5, 99.8, 102.2),
      makeBar(3, 102.2, 115.0, 101.5, 114.5),
    ];
    const t0 = candles[0]?.time ?? BASE_UTC;
    const t1 = candles[1]?.time ?? BASE_UTC;

    const inputs: TradeSetupEngineInputs = {
      candles,
      atr: candles.map(() => 4),
      majorSwings: [
        {
          id: "sw:br:tp",
          scope: "major",
          type: "high",
          price: 114,
          pivotTime: t1,
          pivotIndex: 1,
          formedAt: t1,
          confirmIndex: 1,
          status: "active",
        },
      ],
      internalSwings: [],
      structureLabels: [],
      majorBreaks: [
        {
          id: "brk:br:bos",
          type: "BOS",
          direction: "bullish",
          level: 103,
          pivotTime: t0,
          breakTime: t1,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: t1,
          status: "active",
        },
      ],
      internalBreaks: [],
      majorSweeps: [
        {
          id: "swp:br:1",
          side: "low",
          level: 99.5,
          pivotTime: t0,
          sweepTime: t1,
          scope: "major",
          formedAt: t1,
        },
      ],
      internalSweeps: [],
      fvgs: [],
      orderBlocks: [
        // Exact overlapping OB [99, 101] so both poi_rejection and breakout_retest look at the same zone on bar 2
        {
          id: "ob:br:overlap",
          direction: "bullish",
          scope: "major",
          originTime: t0,
          obTime: t0,
          startTime: t0,
          bodyLow: 99,
          bodyHigh: 101,
          wickLow: 99,
          wickHigh: 101,
          low: 99,
          high: 101,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: t0,
          formIndex: 0,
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
          id: "pd:br:1",
          high: 120,
          low: 90,
          equilibrium: 105,
          oteLow: 96,
          oteHigh: 101.4,
          legDirection: "bullish",
          startTime: t0,
          formedAt: t0,
          status: "active",
        },
      ],
      displacements: [],
      srZones: [
        {
          id: "sr:res:broken",
          low: 99,
          high: 101,
          mid: 100,
          startTime: t0 - 900,
          lastPivotTime: t0 - 900,
          lastPivotIndex: 0,
          formedAt: t0 - 900,
          formIndex: 0,
          pivotCount: 2,
          touchCount: 2,
          qualityTouchCount: 1,
          flipCount: 0,
          strength: 5,
          role: "resistance",
          status: "active",
        },
      ],
    };

    // Breakout retest alone emits cleanly
    const brOnly = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupFamilies: ["breakout_retest"],
      setupMinRr: 2,
    });
    expect(brOnly.setups).toHaveLength(1);
    expect(brOnly.setups[0]?.family).toBe("breakout_retest");
    expect(brOnly.setups[0]?.status).toBe("tp1");

    // When all 3 families enabled even with maxConcurrentTrades=3, duplicate suppression keeps 1 setup per zone/dir/window
    const combined = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMaxConcurrentTrades: 3,
      setupFamilies: ["poi_rejection", "trend_pullback", "breakout_retest"],
      setupMinRr: 2,
    });
    expect(combined.setups).toHaveLength(1);
    expect(combined.setups[0]?.family).toBe("poi_rejection");

    // BacktestMetrics aggregates per-family stats cleanly via byFamily
    const mockResolved = (family: TradeSetup["family"], status: TradeSetup["status"], realizedR: number): TradeSetup => ({
      ...(brOnly.setups[0] ?? (() => { throw new Error("missing base"); })()),
      id: `mock:${String(family)}:${String(realizedR)}`,
      family,
      status,
      realizedR,
      resolvedAt: t1 + 1800,
    });
    const metricsRes = evaluateSetupsMetrics([
      mockResolved("poi_rejection", "tp1", 2.0),
      mockResolved("trend_pullback", "stopped", -1.0),
      mockResolved("breakout_retest", "tp1", 2.5),
    ]);
    expect(metricsRes.metrics.byFamily.poi_rejection.trades).toBe(1);
    expect(metricsRes.metrics.byFamily.poi_rejection.totalR).toBeGreaterThan(1.5);
    expect(metricsRes.metrics.byFamily.trend_pullback.trades).toBe(1);
    expect(metricsRes.metrics.byFamily.trend_pullback.totalR).toBeLessThan(-0.9);
    expect(metricsRes.metrics.byFamily.breakout_retest.trades).toBe(1);
    expect(metricsRes.metrics.byFamily.breakout_retest.totalR).toBeGreaterThan(2.0);
  });

  it("proves strict no-lookahead truncation equivalence for trend_pullback, breakout_retest, and combined families", () => {
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const htfCandles = aggregateBars(candles, 4);
    const htfStep = TIMEFRAME_SECONDS["1h"];
    const fullHtf = analyze(htfCandles, QUALITY93B_STRATEGY_CONFIG);

    const familyConfigs: readonly (readonly EngineConfig["setupFamilies"][number][])[] = [
      ["trend_pullback"],
      ["breakout_retest"],
      ["poi_rejection", "trend_pullback", "breakout_retest"],
    ];

    for (const famList of familyConfigs) {
      const cfg: EngineConfig = {
        ...QUALITY93B_STRATEGY_CONFIG,
        setupHtfMode: "score",
        setupMinScore: 0,
        setupMinRr: 1.5,
        setupFamilies: famList,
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
            family: s.family,
            formedAt: s.formedAt,
            entry: s.entry,
            stopLoss: s.stopLoss,
            tp1: s.tp1,
          }))
        ).toEqual(
          fullRes.tradeSetups
            .filter((s) => s.formedAt <= cutoff)
            .map((s) => ({
              id: s.id,
              family: s.family,
              formedAt: s.formedAt,
              entry: s.entry,
              stopLoss: s.stopLoss,
              tp1: s.tp1,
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
