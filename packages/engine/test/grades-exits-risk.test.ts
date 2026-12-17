import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  QUALITY93B_STRATEGY_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  classifySetupGrade,
  computeCausalReturnCorrelation,
  computeJournalStats,
  detectTradeSetupsWithDiagnostics,
  evaluateSetupsMetrics,
  simulatePortfolioRisk,
  type Candle,
  type EngineConfig,
  type SwingPoint,
  type TrackedTrade,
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
  volume = 250,
  stepSec = 900
): Candle {
  return {
    time: BASE_UTC + idx * stepSec,
    open,
    high,
    low,
    close,
    volume,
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

function buildStrictExitFixture(
  followingBars: readonly Candle[],
  extraInternalSwings: readonly SwingPoint[] = []
): TradeSetupEngineInputs {
  // Bar 0: sweep trig, Bar 1: OB, Bar 2: BOS, Bar 3: rejection close at 104, Bar 4+: live bars
  const bar0 = makeBar(0, 100, 106, 98, 105);
  const bar1 = makeBar(1, 101, 103, 99, 100);
  const bar2 = makeBar(2, 100, 107, 100, 106);
  const bar3 = makeBar(3, 101, 104.5, 99.5, 104); // touches OB [100, 102], closes 104
  const candles = [bar0, bar1, bar2, bar3, ...followingBars];

  // Fill bar (idx 4) opens at 104. stopAnchor=99 - 0.1*4 = 98.6 -> risk = 5.4.
  // +1.0R = 109.4, +0.5R = 106.7, TP1 (structural swing) = 120 (~2.96R >= 2.0R).
  return {
    candles,
    atr: candles.map(() => 4),
    majorSwings: [
      {
        id: "sw:exit:tp",
        scope: "major",
        type: "high",
        price: 120,
        pivotTime: bar2.time,
        pivotIndex: 2,
        formedAt: bar2.time,
        confirmIndex: 2,
        status: "active",
      },
    ],
    internalSwings: extraInternalSwings,
    structureLabels: [],
    majorBreaks: [
      {
        id: "brk:exit:bos",
        type: "BOS",
        direction: "bullish",
        level: 105.5,
        pivotTime: bar0.time,
        breakTime: bar2.time,
        scope: "major",
        trendBefore: "none",
        trendAfter: "bullish",
        formedAt: bar2.time,
        status: "active",
      },
    ],
    internalBreaks: [],
    majorSweeps: [
      {
        id: "swp:exit:low",
        side: "low",
        level: 99,
        pivotTime: bar0.time,
        sweepTime: bar0.time,
        scope: "major",
        formedAt: bar0.time,
      },
    ],
    internalSweeps: [],
    fvgs: [],
    ifvgs: [],
    orderBlocks: [
      {
        id: "ob:exit:bull",
        direction: "bullish",
        scope: "major",
        originTime: bar1.time,
        obTime: bar1.time,
        startTime: bar1.time,
        bodyLow: 100,
        bodyHigh: 102,
        wickLow: 99,
        wickHigh: 103,
        low: 100,
        high: 102,
        quality: "valid",
        status: "active",
        testCount: 0,
        formedAt: bar2.time,
        formIndex: 2,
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
        id: "pd:exit:1",
        high: 120,
        low: 98,
        equilibrium: 109,
        oteLow: 100,
        oteHigh: 105,
        legDirection: "bullish",
        startTime: bar0.time,
        formedAt: bar2.time,
        status: "active",
      },
    ],
    displacements: [],
    srZones: [],
  };
}

describe("Prompt 17: Grades (H17), Causal Exits (H18), and Portfolio Risk (H19)", () => {
  it("defaults all H18 exit options to OFF/0 and computes causal grades + byGrade stats cleanly", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupPartial1rBe).toBe(false);
    expect(DEFAULT_ENGINE_CONFIG.setupTrailStructureAfterTp1).toBe(false);
    expect(DEFAULT_ENGINE_CONFIG.setupTimeStopBars).toBe(0);

    expect(
      classifySetupGrade({
        score: 85,
        htfAligned: true,
        regimeState: "trending",
        family: "poi_rejection",
      })
    ).toBe("A+");
    expect(
      classifySetupGrade({
        score: 70,
        htfAligned: true,
        regimeState: "trending",
        family: "poi_rejection",
      })
    ).toBe("A");
    expect(
      classifySetupGrade({
        score: 60,
        htfAligned: false,
        regimeState: "ranging",
        family: "poi_rejection",
      })
    ).toBe("B");

    const baseSetup: TradeSetup = {
      id: "g:1",
      direction: "long",
      poiKind: "ob",
      poiId: "ob:1",
      poiLow: 99,
      poiHigh: 101,
      entry: 100,
      effectiveEntry: 100,
      stopLoss: 95,
      tp1: 110,
      tp2: null,
      risk: 5,
      tp1Rr: 2,
      tp2Rr: null,
      rewardRisk: 2,
      score: 90,
      reasons: [],
      reasonsLine: "",
      strictMode: true,
      htfAligned: true,
      hasSweep: true,
      hasValidPoiBonus: true,
      inPdZone: true,
      inOteZone: true,
      inKillZone: false,
      hasDisplacement: false,
      dcaEnabled: false,
      dcaAdds: [],
      riskTier: "full",
      riskMultiplier: 1,
      hasVpConfluence: false,
      hasSrConfluence: false,
      hasAbsorption: false,
      formedAt: BASE_UTC,
      formIndex: 0,
      status: "tp1",
      tp1At: BASE_UTC + 900,
      resolvedAt: BASE_UTC + 900,
      realizedR: 2,
    };

    const gradeBSetup: TradeSetup = {
      ...baseSetup,
      id: "g:2",
      score: 60,
      htfAligned: false,
      status: "stopped",
      stoppedAt: BASE_UTC + 1800,
      resolvedAt: BASE_UTC + 1800,
      realizedR: -1,
    };

    const { metrics } = evaluateSetupsMetrics([baseSetup, gradeBSetup], {
      feeRatePerSide: 0,
      slippageRatePerSide: 0,
    });
    expect(metrics.byGrade["A+"].count).toBe(1);
    expect(metrics.byGrade["A+"].winRate).toBe(1);
    expect(metrics.byGrade["A+"].netExpectancy).toBe(2);
    expect(metrics.byGrade.A.count).toBe(0);
    expect(metrics.byGrade.B.count).toBe(1);
    expect(metrics.byGrade.B.winRate).toBe(0);
    expect(metrics.byGrade.B.netExpectancy).toBe(-1);

    const mockTrade = (
      id: string,
      grade: "A+" | "A" | "B",
      realizedR: number
    ): TrackedTrade => ({
      id,
      symbol: "BTCUSDT",
      timeframe: "4h",
      source: "scanner_live",
      mode: "paper",
      direction: "long",
      status: "closed",
      entry1: 100,
      zone2Entry: null,
      zone2Filled: false,
      zone2Skipped: false,
      filledRiskUnits: 1,
      effectiveEntry: 100,
      initialStopLoss: 95,
      currentStopLoss: 95,
      tp1: 110,
      tp2: null,
      tp1Hit: realizedR > 0,
      tp2Hit: false,
      remainingPct: 0,
      realizedR,
      unrealizedR: 0,
      riskMultiplier: 1,
      grade,
      alerts: [],
      notes: "",
      createdAt: BASE_UTC * 1000,
      updatedAt: BASE_UTC * 1000,
      filledAt: BASE_UTC * 1000,
      closedAt: (BASE_UTC + 3600) * 1000,
      closeReason: "done",
      lastEvaluatedBarTime: BASE_UTC,
    });
    const jStats = computeJournalStats([
      mockTrade("t1", "A+", 2.0),
      mockTrade("t2", "B", -1.0),
    ]);
    expect(jStats.byGrade["A+"].count).toBe(1);
    expect(jStats.byGrade["A+"].netExpectancy).toBe(2);
    expect(jStats.byGrade.B.count).toBe(1);
    expect(jStats.byGrade.B.netExpectancy).toBe(-1);
  });

  it("executes setupPartial1rBe conservatively (stop-first on same bar, +1R partial + BE runner)", () => {
    // Case A: Bar 4 fills at 104, reaches +1R (109.4 -> high=110). Bar 5 drops back to BE (104).
    const partialThenBeInputs = buildStrictExitFixture([
      makeBar(4, 104, 110.0, 103.5, 109.0),
      makeBar(5, 108.5, 109.0, 103.5, 104.0),
    ]);
    const partialRes = detectTradeSetupsWithDiagnostics(partialThenBeInputs, {
      setupStrictMode: true,
      setupPartial1rBe: true,
      setupUseHybridConfluence: false,
    });
    expect(partialRes.setups.length).toBe(1);
    expect(partialRes.setups[0]?.status).toBe("tp1");
    expect(partialRes.setups[0]?.realizedR).toBeCloseTo(0.5, 2);

    // Case B: Stop-first when bar 4 hits BOTH SL (98.6) and +1R (109.4)
    const stopFirstInputs = buildStrictExitFixture([
      makeBar(4, 104, 111.0, 98.0, 105.0),
    ]);
    const stopFirstRes = detectTradeSetupsWithDiagnostics(stopFirstInputs, {
      setupStrictMode: true,
      setupPartial1rBe: true,
      setupUseHybridConfluence: false,
    });
    expect(stopFirstRes.setups[0]?.status).toBe("stopped");
    expect(stopFirstRes.setups[0]?.realizedR).toBe(-1);
  });

  it("trails runner stop behind newly confirmed causal swings only after confirmation bar close (setupTrailStructureAfterTp1)", () => {
    // Fill at bar 4 (104). Bar 5 hits TP1=120!
    // An internal swing low at 112 forms at pivotIndex=5 and confirms at confirmIndex=7 (bar 7 close).
    // Bar 6 dips to 111 BEFORE bar 7 confirms -> must NOT stop out at 112!
    // Bar 7 confirms swing low at 112 (close=116 > 112).
    // Bar 8 drops to 111.5 -> NOW stopped out by the causal 112 trailing stop!
    const bar7Time = BASE_UTC + 7 * 900;
    const swings: SwingPoint[] = [
      {
        id: "sw:trail:low1",
        scope: "internal",
        type: "low",
        price: 112,
        pivotTime: BASE_UTC + 5 * 900,
        pivotIndex: 5,
        formedAt: bar7Time,
        confirmIndex: 7,
        status: "active",
      },
    ];
    const trailInputs = buildStrictExitFixture(
      [
        makeBar(4, 104, 108, 103.5, 107),
        makeBar(5, 107, 121, 107, 119), // hits TP1=120
        makeBar(6, 119, 120, 111, 115), // dips below 112 BEFORE swing confirms at bar 7!
        makeBar(7, 115, 118, 114, 116), // swing low 112 confirms on close of bar 7
        makeBar(8, 116, 116.5, 111.5, 112.5), // triggers trailing stop 112 on bar 8!
      ],
      swings
    );

    const trailRes = detectTradeSetupsWithDiagnostics(trailInputs, {
      setupStrictMode: true,
      setupTrailStructureAfterTp1: true,
      setupUseHybridConfluence: false,
    });
    expect(trailRes.setups.length).toBe(1);
    const trailed = trailRes.setups[0];
    expect(trailed?.status).toBe("tp1");
    expect(trailed?.resolvedAt).toBe(BASE_UTC + 8 * 900);
    // 50% at TP1 (120 -> +2.963R) + 50% at causal trail 112 (+1.481R) = ~+2.222R
    expect(trailed?.realizedR).toBeCloseTo(2.222, 2);
  });

  it("closes stalled trades at bar close after setupTimeStopBars without >= +0.5R progress", () => {
    // Entry 104, +0.5R = 106.7, SL = 98.6.
    // Case A: Bars 4..6 drift flat (high <= 105.5 < 106.7), bar 6 (filledIndex=4, 6-4=2 >= 2) closes at 101.3 (-0.5R).
    const flatInputs = buildStrictExitFixture([
      makeBar(4, 104, 105.0, 103.0, 103.5),
      makeBar(5, 103.5, 104.5, 102.0, 102.5),
      makeBar(6, 102.5, 103.0, 101.0, 101.3),
    ]);
    const stalledRes = detectTradeSetupsWithDiagnostics(flatInputs, {
      setupStrictMode: true,
      setupTimeStopBars: 2,
      setupUseHybridConfluence: false,
    });
    expect(stalledRes.setups[0]?.status).toBe("stopped");
    expect(stalledRes.setups[0]?.stoppedAt).toBe(BASE_UTC + 6 * 900);
    expect(stalledRes.setups[0]?.realizedR).toBeCloseTo((101.3 - 104) / 5.4, 4);

    // Case B: Bar 5 touches +0.5R (high=107 >= 106.7) before bar 6 -> time stop must NOT exit!
    const progressedInputs = buildStrictExitFixture([
      makeBar(4, 104, 105.0, 103.0, 104.5),
      makeBar(5, 104.5, 107.0, 103.5, 104.0),
      makeBar(6, 104.0, 104.5, 103.0, 103.5),
    ]);
    const keptOpenRes = detectTradeSetupsWithDiagnostics(progressedInputs, {
      setupStrictMode: true,
      setupTimeStopBars: 2,
      setupUseHybridConfluence: false,
    });
    expect(keptOpenRes.setups[0]?.status).toBe("active");
  });

  it("proves strict no-lookahead truncation equivalence for exit options on real BTCUSDT candles", () => {
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const m15 = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const h1 = aggregateBars(m15, 4);
    const h1Step = TIMEFRAME_SECONDS["1h"];

    const exitConfigs: readonly Partial<EngineConfig>[] = [
      { setupPartial1rBe: true },
      { setupTrailStructureAfterTp1: true },
      { setupTimeStopBars: 6 },
    ];

    for (const override of exitConfigs) {
      const cfg: EngineConfig = {
        ...QUALITY93B_STRATEGY_CONFIG,
        setupHtfMode: "score",
        setupMinScore: 0,
        setupMinRr: 1.5,
        setupRequireRejectionBody: false,
        ...override,
      };
      const fullH1 = analyze(h1, cfg);
      const fullM15 = analyze(m15, cfg, undefined, {
        overlays: [{ htf: "1h", rawAnalysis: fullH1, candles: h1 }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });

      const cutoffIdx = 650;
      const cutoff = m15[cutoffIdx]?.time ?? 0;
      const prefixM15 = m15.slice(0, cutoffIdx + 1);
      const prefixH1 = h1.filter((c) => c.time + h1Step <= cutoff);
      const prefixH1Analysis = analyze(prefixH1, cfg);
      const prefixRes = analyze(prefixM15, cfg, undefined, {
        overlays: [{ htf: "1h", rawAnalysis: prefixH1Analysis, candles: prefixH1 }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });

      expect(
        prefixRes.tradeSetups
          .filter((s) => s.resolvedAt !== undefined && s.resolvedAt <= cutoff)
          .map((s) => ({
            id: s.id,
            status: s.status,
            realizedR: s.realizedR,
            resolvedAt: s.resolvedAt,
            grade: classifySetupGrade(s),
          }))
      ).toEqual(
        fullM15.tradeSetups
          .filter((s) => s.resolvedAt !== undefined && s.resolvedAt <= cutoff)
          .map((s) => ({
            id: s.id,
            status: s.status,
            realizedR: s.realizedR,
            resolvedAt: s.resolvedAt,
            grade: classifySetupGrade(s),
          }))
      );
    }
  });

  it("enforces causal 30d BTC return correlation, maxSimultaneousOpenTrades, maxCorrelatedSameDirTrades, and dailyLossLimitR", () => {
    // 1. Causal 30d correlation invariance despite dramatic post-cutoff divergence
    const btcCandles: Candle[] = Array.from({ length: 60 }, (_, idx) => {
      const px = 40000 * Math.exp(0.005 * Math.sin(idx / 3) + 0.001 * idx);
      return makeBar(idx, px * 0.999, px * 1.005, px * 0.995, px, 1000, 86400);
    });
    const ethCandles: Candle[] = btcCandles.map((b, idx) => {
      // Identical returns up to idx 35 -> correlation ~1.0; inverse huge crash after idx 35!
      const close = idx <= 35 ? b.close * 0.05 : idx % 2 === 0 ? 1000 : 3000;
      return { ...b, open: close, high: close * 1.01, low: close * 0.99, close };
    });

    const cutoffIdx = 34;
    const asOfTime = (btcCandles[cutoffIdx]?.time ?? 0) + 86400;
    const corrFull = computeCausalReturnCorrelation(
      ethCandles,
      btcCandles,
      asOfTime,
      30
    );
    const corrTrunc = computeCausalReturnCorrelation(
      ethCandles.slice(0, cutoffIdx + 1),
      btcCandles.slice(0, cutoffIdx + 1),
      asOfTime,
      30
    );
    expect(corrFull).not.toBeNull();
    expect(corrFull).toBeCloseTo(1, 6);
    expect(corrTrunc).toBe(corrFull);

    // 2. Portfolio simulator rules
    const makeClosedSetup = (
      id: string,
      direction: "long" | "short",
      entryTime: number,
      exitTime: number,
      realizedR: number
    ): TradeSetup => ({
      id,
      direction,
      poiKind: "ob",
      poiId: `ob:${id}`,
      poiLow: 99,
      poiHigh: 101,
      entry: 100,
      effectiveEntry: 100,
      stopLoss: 95,
      tp1: 110,
      tp2: null,
      risk: 5,
      tp1Rr: 2,
      tp2Rr: null,
      rewardRisk: 2,
      score: 85,
      reasons: [],
      reasonsLine: "",
      strictMode: true,
      htfAligned: true,
      hasSweep: true,
      hasValidPoiBonus: true,
      inPdZone: true,
      inOteZone: true,
      inKillZone: false,
      hasDisplacement: false,
      dcaEnabled: false,
      dcaAdds: [],
      riskTier: "full",
      riskMultiplier: 1,
      hasVpConfluence: false,
      hasSrConfluence: false,
      hasAbsorption: false,
      formedAt: entryTime - 900,
      formIndex: 0,
      status: realizedR > 0 ? "tp1" : "stopped",
      filledAt: entryTime,
      ...(realizedR > 0 ? { tp1At: exitTime } : { stoppedAt: exitTime }),
      resolvedAt: exitTime,
      realizedR,
    });

    const day1 = btcCandles[34]?.time ?? BASE_UTC;
    const day2 = day1 + 86400;
    const tA = {
      symbol: "ETHUSDT",
      candles: ethCandles.slice(0, 35),
      setup: makeClosedSetup("p:eth", "long", day1, day1 + 7200, -1),
      feeRatePerSide: 0,
      slippageRatePerSide: 0,
    };
    const tB = {
      symbol: "SOLUSDT",
      candles: ethCandles.slice(0, 35),
      setup: makeClosedSetup("p:sol", "long", day1 + 1000, day1 + 7200, -1),
      feeRatePerSide: 0,
      slippageRatePerSide: 0,
    };
    const tC = {
      symbol: "BNBUSDT",
      candles: ethCandles.slice(0, 35),
      setup: makeClosedSetup("p:bnb", "long", day1 + 2000, day1 + 7200, 2),
      feeRatePerSide: 0,
      slippageRatePerSide: 0,
    };
    const tD = {
      symbol: "ADAUSDT",
      candles: ethCandles.slice(0, 35),
      setup: makeClosedSetup("p:ada", "long", day1 + 9000, day1 + 10000, 2),
      feeRatePerSide: 0,
      slippageRatePerSide: 0,
    };
    const tE = {
      symbol: "XRPUSDT",
      candles: ethCandles.slice(0, 35),
      setup: makeClosedSetup("p:xrp", "long", day2 + 100, day2 + 3600, 2),
      feeRatePerSide: 0,
      slippageRatePerSide: 0,
    };

    // maxSimultaneousOpenTrades=2 blocks tC (3rd concurrent open)
    const simMaxOpen = simulatePortfolioRisk([tA, tB, tC], {
      maxSimultaneousOpenTrades: 2,
    });
    expect(simMaxOpen.accepted.map((x) => x.setup.id)).toEqual(["p:eth", "p:sol"]);
    expect(simMaxOpen.rejected[0]?.reason).toBe("max_open");

    // maxCorrelatedSameDirTrades=2 blocks tC (3rd >0.8 BTC-corr same-dir alt)
    const simCorr = simulatePortfolioRisk([tA, tB, tC], {
      maxCorrelatedSameDirTrades: 2,
      correlationThreshold: 0.8,
      btcCandles: btcCandles.slice(0, 35),
    });
    expect(simCorr.accepted.map((x) => x.setup.id)).toEqual(["p:eth", "p:sol"]);
    expect(simCorr.rejected[0]?.reason).toBe("correlated_same_dir");

    // dailyLossLimitR=2 allows tA (-1R) and tB (-1R) while still open, blocks tD after they settle to -2R on day1, resumes tE on day2!
    const simDaily = simulatePortfolioRisk([tA, tB, tD, tE], {
      dailyLossLimitR: -2,
    });
    expect(simDaily.accepted.map((x) => x.setup.id)).toEqual([
      "p:eth",
      "p:sol",
      "p:xrp",
    ]);
    expect(simDaily.rejected.map((r) => ({ id: r.trade.setup.id, reason: r.reason }))).toEqual([
      { id: "p:ada", reason: "daily_loss_limit" },
    ]);
  });
});
