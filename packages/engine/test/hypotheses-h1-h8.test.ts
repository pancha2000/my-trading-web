import { describe, expect, it } from "vitest";
import realCandles from "./fixtures/btcusdt-15m-1000.json" with { type: "json" };
import {
  analyze,
  DEFAULT_ENGINE_CONFIG,
  DEFAULT_STRATEGY_PROFILE,
  detectTradeSetups,
  detectTradeSetupsWithDiagnostics,
  QUALITY93B_STRATEGY_PROFILE,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
  type TradeSetupEngineInputs,
} from "../src/index.js";

const BASE_UTC = 1_700_006_400; // Clean UTC day start

function bar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  timeOverride?: number
): Candle {
  return {
    time: timeOverride ?? BASE_UTC + idx * 900,
    open,
    high,
    low,
    close,
    volume: 150,
  };
}

function at(candles: readonly Candle[], idx: number): Candle {
  const c = candles[idx];
  if (!c) throw new Error(`missing candle at ${String(idx)}`);
  return c;
}

function firstItem<T>(arr: readonly T[], name: string): T {
  const item = arr[0];
  if (item === undefined) throw new Error(`missing first ${name}`);
  return item;
}

function buildBullishInputs(
  candles: readonly Candle[],
  atrVal = 5
): TradeSetupEngineInputs {
  const t0 = at(candles, 0).time;
  return {
    candles,
    atr: candles.map(() => atrVal),
    majorSwings: [
      {
        id: "sw:maj:high",
        scope: "major",
        type: "high",
        price: 170,
        pivotTime: t0,
        pivotIndex: 0,
        formedAt: t0,
        confirmIndex: 0,
        status: "active",
      },
    ],
    internalSwings: [],
    structureLabels: [],
    majorBreaks: [
      {
        id: "brk:maj:1",
        type: "BOS",
        direction: "bullish",
        level: 130,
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
    majorSweeps: [
      {
        id: "swp:maj:1",
        side: "low",
        level: 100,
        pivotTime: t0,
        sweepTime: at(candles, 1).time,
        scope: "major",
        formedAt: at(candles, 1).time,
      },
    ],
    internalSweeps: [],
    fvgs: [],
    orderBlocks: [
      {
        id: "ob:bull:1",
        direction: "bullish",
        scope: "major",
        originTime: t0,
        obTime: t0,
        startTime: t0,
        bodyLow: 100,
        bodyHigh: 106,
        wickLow: 100,
        wickHigh: 106,
        low: 100,
        high: 106,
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
        id: "pd:1",
        high: 170,
        low: 90,
        equilibrium: 130,
        oteLow: 106.8,
        oteHigh: 120.4,
        legDirection: "bullish",
        startTime: t0,
        formedAt: t0,
        status: "active",
      },
    ],
    displacements: [],
  };
}

describe("Hypotheses H1-H8 opt-in EngineConfig parameters", () => {
  it("keeps existing default and quality93b profiles disabled on H1-H8 opt-ins", () => {
    expect(DEFAULT_STRATEGY_PROFILE.config.setupConfirmEntryMode).toBe("none");
    expect(DEFAULT_STRATEGY_PROFILE.config.setupMinNetRr).toBe(0);
    expect(DEFAULT_STRATEGY_PROFILE.config.setupTriggerScope).toBe("all");
    expect(DEFAULT_STRATEGY_PROFILE.config.setupMinAtrPct).toBe(0);
    expect(DEFAULT_STRATEGY_PROFILE.config.setupTrailRunnerOnSwing).toBe(false);
    expect(DEFAULT_STRATEGY_PROFILE.config.setupHtfEmaPeriod).toBe(0);
    expect(DEFAULT_STRATEGY_PROFILE.config.setupPoiMaxAgeBars).toBe(0);
    expect(DEFAULT_STRATEGY_PROFILE.config.setupMaxConsecutiveLosses).toBe(0);
    expect(QUALITY93B_STRATEGY_PROFILE.config.setupConfirmEntryMode).toBe("none");
    expect(QUALITY93B_STRATEGY_PROFILE.config.setupHtfEmaPeriod).toBe(0);
    expect(QUALITY93B_STRATEGY_PROFILE.config.setupPoiMaxAgeBars).toBe(0);
    expect(QUALITY93B_STRATEGY_PROFILE.config.setupDailyLossLimitR).toBe(0);
  });

  it("H1: confirmation entry requires engulfing or micro-BOS when enabled", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 110, 112, 107, 108), // bearish bar & sweep
      bar(2, 104, 106.5, 103.5, 106), // bullish bounce touching OB [100,106], does NOT engulf bar 1 (106 < 110) or break 2-bar high (122)
      bar(3, 106, 109, 105, 108), // small bullish inside bar
      bar(4, 108, 130, 107, 129),
    ];
    const inputs = buildBullishInputs(candles, 5);

    const baseline = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupMinRr: 2,
      setupMinRiskPct: 0.004,
      triggerLookbackBars: 10,
    });
    expect(baseline.length).toBe(1);

    // Non-engulfing bounce rejected by engulfing confirmation
    const engulfBlocked = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupConfirmEntryMode: "engulfing",
      setupMinRr: 2,
      setupMinRiskPct: 0.004,
      triggerLookbackBars: 10,
    });
    expect(engulfBlocked.setups.length).toBe(0);
    expect(engulfBlocked.funnel.failedRejection).toBeGreaterThan(0);

    // Replace bar 2 with a real bullish engulfing candle over bar 1 [open 110, close 108]
    const engulfCandles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 109, 110, 106.5, 107), // bearish prev
      bar(2, 105, 111.5, 104.5, 111), // opens <= 107, closes > 109 while touching OB [100, 106]
      bar(3, 111, 130, 110, 129),
    ];
    const engulfAccepted = detectTradeSetups(
      buildBullishInputs(engulfCandles, 5),
      {
        setupStrictMode: true,
        setupConfirmEntryMode: "engulfing",
        setupMinRr: 2,
        setupMinRiskPct: 0.004,
        triggerLookbackBars: 10,
      }
    );
    expect(engulfAccepted.length).toBe(1);
    expect(engulfAccepted[0]?.formedAt).toBe(at(engulfCandles, 2).time);

    // micro_bos: closes above max(prev1.high, prev2.high) = 109
    const microBosCandles = [
      bar(0, 108, 109, 106, 107),
      bar(1, 107, 108, 104, 106),
      bar(2, 105, 111, 104.5, 110.5), // closes 110.5 > max(109, 108) while touching OB [100,106]
      bar(3, 110.5, 130, 110, 129),
    ];
    const microBosAccepted = detectTradeSetups(
      buildBullishInputs(microBosCandles, 5),
      {
        setupStrictMode: true,
        setupConfirmEntryMode: "micro_bos",
        setupMinRr: 2,
        setupMinRiskPct: 0.004,
        triggerLookbackBars: 10,
      }
    );
    expect(microBosAccepted.length).toBe(1);
  });

  it("H2: minimum post-cost net RR filter rejects narrow-risk high-fee setups", () => {
    // Entry ~ 103.5, stopLoss = 103 - 0.1*1 = 102.9 => risk = 0.6 (~0.58% of entry).
    // Round-trip cost at 0.001 per side => estCostR = 2 * 0.001 * 103.5 / 0.6 = 0.345R.
    // TP1 = 104.76 => gross tp1Rr = 2.10, netTp1Rr = 2.10 - 0.345 = 1.755 < 1.9!
    const candles = [
      bar(0, 105, 105.5, 104, 104.2),
      bar(1, 104.2, 104.5, 103.2, 103.4),
      bar(2, 103.2, 103.8, 102.95, 103.5),
      bar(3, 103.5, 106, 103.4, 105.5),
    ];
    const base = buildBullishInputs(candles, 1);
    const inputs: TradeSetupEngineInputs = {
      ...base,
      majorSwings: [
        {
          id: "sw:maj:h2",
          scope: "major",
          type: "high",
          price: 104.8,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
      orderBlocks: [
        {
          ...firstItem(base.orderBlocks, "ob"),
          low: 103.0,
          high: 103.6,
          bodyLow: 103.0,
          bodyHigh: 103.6,
          wickLow: 103.0,
          wickHigh: 103.6,
        },
      ],
    };

    const noNetFilter = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupMinRr: 2,
      setupMinNetRr: 0,
      setupMinRiskPct: 0.004,
      triggerLookbackBars: 10,
    });
    expect(noNetFilter.length).toBe(1);

    const highNetFilter = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMinRr: 2,
      setupMinNetRr: 1.9,
      setupCostRatePerSide: 0.001,
      setupMinRiskPct: 0.004,
      triggerLookbackBars: 10,
    });
    expect(highNetFilter.setups.length).toBe(0);
    expect(highNetFilter.funnel.noTargetOrLowRr).toBeGreaterThan(0);
  });

  it("H3: respects setupRequireKillZone and setupTriggerScope=external", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 110, 112, 107, 108),
      bar(2, 104, 107, 103, 106),
      bar(3, 106, 125, 105, 124),
    ];
    const base = buildBullishInputs(candles, 5);
    const internalOnlyInputs: TradeSetupEngineInputs = {
      ...base,
      majorSweeps: [],
      internalSweeps: [
        {
          id: "swp:int:1",
          side: "low",
          level: 105,
          pivotTime: at(candles, 0).time,
          sweepTime: at(candles, 1).time,
          scope: "internal",
          formedAt: at(candles, 1).time,
        },
      ],
    };

    const allTriggers = detectTradeSetups(internalOnlyInputs, {
      setupStrictMode: true,
      setupTriggerScope: "all",
      triggerLookbackBars: 10,
    });
    expect(allTriggers.length).toBe(1);

    const extOnly = detectTradeSetupsWithDiagnostics(internalOnlyInputs, {
      setupStrictMode: true,
      setupTriggerScope: "external",
      triggerLookbackBars: 10,
    });
    expect(extOnly.setups.length).toBe(0);
    expect(extOnly.funnel.noRecentTrigger).toBeGreaterThan(0);

    const kzBlocked = detectTradeSetupsWithDiagnostics(base, {
      setupStrictMode: true,
      setupRequireKillZone: true,
      triggerLookbackBars: 10,
    });
    expect(kzBlocked.setups.length).toBe(0);
    expect(kzBlocked.funnel.failedKillZone).toBeGreaterThan(0);
  });

  it("H4: ATR% regime gate and single-bar range spike filter skip extreme or dead volatility", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 110, 112, 107, 108),
      bar(2, 103, 120, 102, 106), // range = 18 = 3.6 * ATR(5)
      bar(3, 106, 130, 105, 129),
    ];
    const inputs = buildBullishInputs(candles, 5); // atr / close = 5 / 106 ~ 0.047

    // Dead chop filter: minAtrPct = 0.06 > 0.047 -> blocked
    const minAtrBlocked = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMinAtrPct: 0.06,
      triggerLookbackBars: 10,
    });
    expect(minAtrBlocked.setups.length).toBe(0);
    expect(minAtrBlocked.funnel.blockedByShock).toBeGreaterThan(0);

    // High volatility regime filter: maxAtrPct = 0.03 < 0.047 -> blocked
    const maxAtrBlocked = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMaxAtrPct: 0.03,
      triggerLookbackBars: 10,
    });
    expect(maxAtrBlocked.setups.length).toBe(0);
    expect(maxAtrBlocked.funnel.blockedByShock).toBeGreaterThan(0);

    // Single-bar range spike filter: 18 / 5 = 3.6 > 2.5 -> blocked
    const spikeBlocked = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMaxBarRangeAtr: 2.5,
      triggerLookbackBars: 10,
    });
    expect(spikeBlocked.setups.length).toBe(0);
    expect(spikeBlocked.funnel.blockedByShock).toBeGreaterThan(0);
  });

  it("H5: structure swing trailing runner stop and internal-swing TP exclusion", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 110, 112, 107, 108),
      bar(2, 104, 107, 103, 106), // forms setup: SL = 99.5, fills at bar 3 open = 106 -> risk = 6.5
      bar(3, 106, 116, 105, 115), // active
      bar(4, 115, 122, 114, 121), // hits TP1 (120, >1.5R) -> runner BE armed (106)
      bar(5, 121, 122, 113, 119), // internal swing low pivot @ 113
      bar(6, 119, 123, 118, 122), // confirms internal swing low @ 113 at bar 6 -> trailingSL = 113
      bar(7, 122, 122, 112.5, 114), // drops through trailed SL 113 (without reaching TP2 = 170)
    ];
    const base = buildBullishInputs(candles, 5);
    const inputs: TradeSetupEngineInputs = {
      ...base,
      majorSwings: [
        firstItem(base.majorSwings, "majorSwing"),
        {
          id: "sw:maj:tp1",
          scope: "major",
          type: "high",
          price: 120,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 0).time,
          confirmIndex: 0,
          status: "active",
        },
      ],
      internalSwings: [
        {
          id: "sw:int:tp_early",
          scope: "internal",
          type: "high",
          price: 117,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 0).time,
          confirmIndex: 0,
          status: "active",
        },
        {
          id: "sw:int:trail_low",
          scope: "internal",
          type: "low",
          price: 113,
          pivotTime: at(candles, 5).time,
          pivotIndex: 5,
          formedAt: at(candles, 6).time,
          confirmIndex: 6,
          status: "active",
        },
      ],
    };

    // Exclude internal swing target (117) -> tp1 picks major 120 instead of 117
    const fixedBe = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "structureBe",
      setupExcludeInternalSwingTargets: true,
      setupTrailRunnerOnSwing: false,
      setupMinRr: 2,
      triggerLookbackBars: 10,
    });
    expect(fixedBe.length).toBe(1);
    expect(fixedBe[0]?.tp1).toBe(120);
    // Without swing trailing, bar 7 low 112.5 does NOT hit BE 106 -> runner still open!
    expect(fixedBe[0]?.resolvedAt).toBeUndefined();

    // With swing trailing ON, runner stops at trailed swing low 113 on bar 7 -> banks > 0.5 * tp1Rr
    const trailed = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "structureBe",
      setupExcludeInternalSwingTargets: true,
      setupTrailRunnerOnSwing: true,
      setupMinRr: 2,
      triggerLookbackBars: 10,
    });
    expect(trailed.length).toBe(1);
    expect(trailed[0]?.resolvedAt).toBe(at(candles, 7).time);
    expect(trailed[0]?.realizedR ?? 0).toBeGreaterThan(
      0.5 * (trailed[0]?.tp1Rr ?? 0)
    );
  });

  it("H6: HTF EMA slope filter blocks entries when closed HTF momentum disagrees", () => {
    const candles = [
      bar(0, 120, 122, 118, 120, BASE_UTC + 100 * 3600),
      bar(1, 110, 112, 107, 108, BASE_UTC + 101 * 3600),
      bar(2, 104, 107, 103, 106, BASE_UTC + 102 * 3600),
      bar(3, 106, 130, 105, 129, BASE_UTC + 103 * 3600),
    ];
    const inputs = buildBullishInputs(candles, 5);
    const stubHtfAnalysis: AnalysisResult = {
      atr: [],
      swings: { internal: [], major: [] },
      structure: { labels: [], trend: "bullish" },
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "htf:bos:1",
            type: "BOS",
            direction: "bullish",
            level: 110,
            pivotTime: BASE_UTC,
            breakTime: BASE_UTC,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: BASE_UTC,
            status: "active",
          },
        ],
      },
      sweeps: { internal: [], major: [] },
      srZones: [],
      fvgs: [],
      ifvgs: [],
      orderBlocks: { internal: [], major: [] },
      breakers: { internal: [], major: [] },
      liquidity: { levels: [], sweeps: [] },
      premiumDiscount: [],
      sessions: { bands: [], killZones: [], levels: [], sweeps: [] },
      displacements: [],
      inducements: [],
      tradeSetups: [],
      orderFlow: { deltas: [], absorptions: [], shocks: [] },
      volumeProfile: null,
      estimatedLiquidations: [],
      trendlines: [],
      lastClosedTime: BASE_UTC + 14400 * 24,
    };

    // Build falling 4h candles (so close < EMA and EMA falling despite older bullish BOS)
    const fallingHtf: Candle[] = Array.from({ length: 26 }, (_, k) => {
      const px = 200 - k * 2;
      return bar(k, px + 1, px + 2, px - 1, px, BASE_UTC + k * 14400);
    });
    const blockedByEma = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupHtfMode: "required",
      setupHtfEmaPeriod: 10,
      triggerLookbackBars: 10,
      htfContext: {
        enabled: true,
        mode: "required",
        overlays: [
          { htf: "4h", rawAnalysis: stubHtfAnalysis, candles: fallingHtf },
        ],
      },
    });
    expect(blockedByEma.setups.length).toBe(0);
    expect(blockedByEma.funnel.failedHtf).toBeGreaterThan(0);

    // Rising 4h candles pass H6 EMA slope filter
    const risingHtf: Candle[] = Array.from({ length: 26 }, (_, k) => {
      const px = 100 + k * 2;
      return bar(k, px - 1, px + 2, px - 2, px, BASE_UTC + k * 14400);
    });
    const passedEma = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupHtfMode: "required",
      setupHtfEmaPeriod: 10,
      triggerLookbackBars: 10,
      htfContext: {
        enabled: true,
        mode: "required",
        overlays: [
          { htf: "4h", rawAnalysis: stubHtfAnalysis, candles: risingHtf },
        ],
      },
    });
    expect(passedEma.length).toBe(1);
  });

  it("H7: POI max age cap skips stale OBs/FVGs and enforces optional FVG POI min ATR", () => {
    const candles = Array.from({ length: 16 }, (_, idx) => {
      if (idx === 13) return bar(idx, 110, 112, 107, 108); // late sweep
      if (idx === 14) return bar(idx, 104, 107, 103, 106); // touches bar-0 OB at age 14 bars
      if (idx === 15) return bar(idx, 106, 130, 105, 129);
      return bar(idx, 115, 117, 112, 114);
    });
    const base = buildBullishInputs(candles, 5);
    const swp0 = firstItem(base.majorSweeps, "majorSweep");
    const inputs: TradeSetupEngineInputs = {
      ...base,
      majorSweeps: [
        {
          ...swp0,
          sweepTime: at(candles, 13).time,
          formedAt: at(candles, 13).time,
        },
      ],
    };

    const allowedFresh = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupPoiMaxAgeBars: 20,
      triggerLookbackBars: 10,
    });
    expect(allowedFresh.length).toBe(1);

    const skippedStale = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupPoiMaxAgeBars: 10, // age = 14 > 10
      triggerLookbackBars: 10,
    });
    expect(skippedStale.setups.length).toBe(0);
    expect(skippedStale.funnel.noTouchedPoi).toBeGreaterThanOrEqual(1);

    // Optional min FVG ATR size filter
    const thinFvgInputs: TradeSetupEngineInputs = {
      ...base,
      orderBlocks: [],
      fvgs: [
        {
          id: "fvg:thin:1",
          direction: "bullish",
          initialLow: 104,
          initialHigh: 105, // 1 / 5 = 0.2 ATR < 0.3
          low: 104,
          high: 105,
          formedAt: at(candles, 2).time,
          formIndex: 2,
          startTime: at(candles, 2).time,
          status: "open",
        },
      ],
    };
    expect(
      detectTradeSetups(thinFvgInputs, {
        setupStrictMode: true,
        setupFvgPoiMinAtr: 0.3,
        triggerLookbackBars: 15,
      }).length
    ).toBe(0);
  });

  it("H8: consecutive-loss cooldown and daily loss circuit breaker block entries causally", () => {
    // Set up 3 sequential OB/sweep opportunities in one UTC day; bars 2->3 loses (-1R), bar 5->6 loses (-1R), bar 8->9 would trade
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 110, 112, 107, 108), // sweep 1
      bar(2, 104, 107, 103, 106), // OB1 setup 1
      bar(3, 106, 107, 98, 105), // fills 106, stopped <= 99.5 -> loss #1 (-1R)
      bar(4, 110, 112, 107, 108), // sweep 2
      bar(5, 104, 107, 103, 106), // OB2 setup 2
      bar(6, 106, 107, 98, 105), // fills 106, stopped <= 99.5 -> loss #2 (-2R total)
      bar(7, 110, 112, 107, 108), // sweep 3
      bar(8, 104, 107, 103, 106), // OB3 same UTC day -> blocked by dailyLossLimit OR consec cooldown
      bar(9, 106, 130, 105, 129),
    ];
    const base = buildBullishInputs(candles, 5);
    const swp0 = firstItem(base.majorSweeps, "majorSweep");
    const ob0 = firstItem(base.orderBlocks, "orderBlock");
    const inputs: TradeSetupEngineInputs = {
      ...base,
      majorSweeps: [
        { ...swp0, id: "swp:1", sweepTime: at(candles, 1).time, formedAt: at(candles, 1).time },
        { ...swp0, id: "swp:2", sweepTime: at(candles, 4).time, formedAt: at(candles, 4).time },
        { ...swp0, id: "swp:3", sweepTime: at(candles, 7).time, formedAt: at(candles, 7).time },
      ],
      orderBlocks: [
        { ...ob0, id: "ob:1" },
        { ...ob0, id: "ob:2" },
        { ...ob0, id: "ob:3" },
      ],
    };

    const unrestricted = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupMaxConsecutiveLosses: 0,
      setupDailyLossLimitR: 0,
      triggerLookbackBars: 10,
    });
    expect(unrestricted.length).toBe(3);

    const consecCooled = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupMaxConsecutiveLosses: 2,
      setupLossCooldownBars: 5,
      triggerLookbackBars: 10,
    });
    expect(consecCooled.length).toBe(2);

    const dailyLocked = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupDailyLossLimitR: 1.5,
      triggerLookbackBars: 10,
    });
    expect(dailyLocked.length).toBe(2);
  });

  it("preserves no-look-ahead prefix invariance on real candles when H1-H8 flags are enabled", () => {
    const window = (realCandles as readonly Candle[]).slice(0, 400);
    const cfg: EngineConfig = {
      ...DEFAULT_ENGINE_CONFIG,
      setupConfirmEntryMode: "micro_bos",
      setupMinNetRr: 1.5,
      setupTriggerScope: "external",
      setupMinAtrPct: 0.001,
      setupMaxBarRangeAtr: 4.0,
      setupTrailRunnerOnSwing: true,
      setupExcludeInternalSwingTargets: true,
      setupPoiMaxAgeBars: 150,
      setupMaxConsecutiveLosses: 2,
      setupLossCooldownBars: 8,
      setupDailyLossLimitR: 2.0,
    };

    const full = analyze(window, cfg);
    for (const k of [150, 260, 350]) {
      const cutoff = at(window, k).time;
      const prefix = analyze(window.slice(0, k + 1), cfg);
      expect(prefix.tradeSetups.map((s) => s.id)).toEqual(
        full.tradeSetups.filter((s) => s.formedAt <= cutoff).map((s) => s.id)
      );
    }
  });
});
