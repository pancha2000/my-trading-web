import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { formatAiSnapshot } from "../src/aiSnapshot.js";
import { buildScenarioMap } from "../src/scenarioMap.js";
import {
  detectPreEntryWatchPlans,
  evaluateMtfLiveEntries,
  watchPlanToInspectEntry,
} from "../src/mtfEntry.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type DailyBtcBiasResult,
  type TradeSetup,
} from "../src/types.js";

function makeLiveSetup(overrides: Partial<TradeSetup> = {}): TradeSetup {
  return {
    id: "setup:live:1",
    direction: "long",
    poiKind: "ob",
    poiId: "ob:live:1",
    poiLow: 95,
    poiHigh: 100,
    entry: 99,
    effectiveEntry: 99,
    stopLoss: 93,
    tp1: 112,
    tp2: null,
    risk: 6,
    tp1Rr: 2.17,
    tp2Rr: null,
    rewardRisk: 2.17,
    score: 85,
    reasons: ["HTF aligned", "Sweep before entry", "Valid OB", "Discount"],
    reasonsLine: "HTF aligned · Sweep before entry · Valid OB · Discount",
    strictMode: true,
    htfAligned: true,
    hasSweep: true,
    hasValidPoiBonus: true,
    inPdZone: true,
    inOteZone: false,
    inKillZone: false,
    hasDisplacement: false,
    dcaEnabled: false,
    dcaAdds: [],
    riskTier: "full",
    riskMultiplier: 1,
    hasVpConfluence: false,
    hasSrConfluence: false,
    hasAbsorption: false,
    atrValue: 2,
    formedAt: 1_700_000_000,
    formIndex: 20,
    status: "active",
    ...overrides,
    realizedR: overrides.realizedR ?? null,
  };
}

describe("evaluateMtfLiveEntries & formatAiSnapshot", () => {
  it("filters ONLY active/pending entries and downgrades riskTier to half on BTC RANGING or extreme crowded funding", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const live = makeLiveSetup({ status: "active" });
    const closed = makeLiveSetup({
      id: "setup:closed",
      status: "stopped",
      realizedR: -1,
    });
    const expired = makeLiveSetup({
      id: "setup:expired",
      status: "expired",
    });

    const h4WithSetups: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      tradeSetups: [closed, expired, live],
    };
    const d1Bull: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "brk:d1",
            type: "BOS",
            direction: "bullish",
            level: 105,
            pivotTime: 1_699_700_000,
            breakTime: 1_699_800_000,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: 1_699_800_000,
            status: "active",
          },
        ],
      },
    };

    const rangingBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "RANGING",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bearish",
      inDiscount: false,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: false,
      prevWeekHigh: 70000,
      prevWeekLow: 60000,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["1D vs 4h conflict"],
      computedAt: 1_700_000_000_000,
    };

    const entries = evaluateMtfLiveEntries({
      symbol: "ETHUSDT",
      d1Analysis: d1Bull,
      h4Analysis: h4WithSetups,
      h1Analysis: empty,
      m15Analysis: empty,
      dailyBtcBias: rangingBias,
      derivatives: {
        fundingRate: 0.0008, // extreme positive funding -> crowded long!
        fundingExtreme: true,
        openInterest: 500000,
        oiChange24hPct: 5,
      },
    });

    expect(entries).toHaveLength(1);
    expect(entries[0]?.setup.id).toBe("setup:live:1");
    expect(entries[0]?.riskTier).toBe("half");
    expect(entries[0]?.riskMultiplier).toBe(0.5);
    expect(entries[0]?.warnings.length).toBeGreaterThanOrEqual(2);
    expect(entries[0]?.inspectArtifacts.confirmations.length).toBeGreaterThan(0);

    const scenarioMap = buildScenarioMap({
      symbol: "ETHUSDT",
      currentPrice: 102,
      d1Analysis: d1Bull,
      h4Analysis: h4WithSetups,
    });
    const snapshot = formatAiSnapshot({
      symbol: "ETHUSDT",
      timeframe: "4h",
      currentPrice: 102,
      dailyBtcBias: rangingBias,
      mtfTrends: {
        d1: "bullish",
        h4: "bullish",
        h1: "ranging",
        m15: "ranging",
      },
      analysis: h4WithSetups,
      derivatives: {
        fundingRate: 0.0008,
        fundingExtreme: true,
        openInterest: 500000,
        oiChange24hPct: 5,
      },
      liveEntries: entries,
      scenarioMap,
    });

    expect(snapshot).toContain("ETHUSDT");
    expect(snapshot).toContain("RANGING");
    expect(snapshot).toContain("Half (0.5x)");
    expect(snapshot).toContain("Analysis only");
  });

  it("tags pending as fresh, active near entry as active_near_entry, and active >=35% toward TP1 as running_late", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const pendingSetup = makeLiveSetup({
      id: "setup:pending",
      status: "pending",
      entry: 100,
      effectiveEntry: 100,
      tp1: 120,
    });
    const nearSetup = makeLiveSetup({
      id: "setup:near",
      status: "active",
      entry: 100,
      effectiveEntry: 100,
      tp1: 120,
    });
    const lateSetup = makeLiveSetup({
      id: "setup:late",
      status: "active",
      entry: 100,
      effectiveEntry: 100,
      tp1: 120,
    });

    const d1Bull: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "brk:d1",
            type: "BOS",
            direction: "bullish",
            level: 105,
            pivotTime: 1_699_700_000,
            breakTime: 1_699_800_000,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: 1_699_800_000,
            status: "active",
          },
        ],
      },
    };
    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: true,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: true,
      prevWeekHigh: 70000,
      prevWeekLow: 60000,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish alignment"],
      computedAt: 1_700_000_000_000,
    };

    const nearEntries = evaluateMtfLiveEntries({
      symbol: "BTCUSDT",
      currentPrice: 104, // 20% of 100->120
      d1Analysis: d1Bull,
      h4Analysis: { ...empty, tradeSetups: [pendingSetup, nearSetup] },
      h1Analysis: empty,
      m15Analysis: empty,
      dailyBtcBias: buyBias,
    });

    const pEntry = nearEntries.find((e) => e.setup.id === "setup:pending");
    const nEntry = nearEntries.find((e) => e.setup.id === "setup:near");
    expect(pEntry?.chaseStatus).toBe("fresh");
    expect(pEntry?.progressToTp1Pct).toBe(0);
    expect(nEntry?.chaseStatus).toBe("active_near_entry");
    expect(nEntry?.progressToTp1Pct).toBeCloseTo(20, 1);

    const lateEntries = evaluateMtfLiveEntries({
      symbol: "BTCUSDT",
      currentPrice: 109, // 45% of 100->120 >= 35%
      d1Analysis: d1Bull,
      h4Analysis: { ...empty, tradeSetups: [lateSetup] },
      h1Analysis: empty,
      m15Analysis: empty,
      dailyBtcBias: buyBias,
    });
    expect(lateEntries[0]?.chaseStatus).toBe("running_late");
    expect(lateEntries[0]?.progressToTp1Pct).toBeCloseTo(45, 1);
    expect(
      lateEntries[0]?.warnings.some((w) => w.includes("late to chase"))
    ).toBe(true);
  });

  it("detects 1-3 untouched Pre-Entry Watch Plans with Zone2 inside Hard SL, converts to Inspect entry, and formats AI Snapshot", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const d1Analysis: AnalysisResult = {
      ...empty,
      atr: [2, 2, 2],
      structure: { labels: [], trend: "bullish" },
      premiumDiscount: [
        {
          id: "pd:1d",
          high: 112,
          low: 90,
          equilibrium: 101,
          oteLow: 94,
          oteHigh: 98,
          legDirection: "bullish",
          startTime: 1_699_000_000,
          formedAt: 1_699_800_000,
          status: "active",
        },
      ],
      liquidity: {
        levels: [
          {
            id: "liq:eqh:1",
            kind: "EQH",
            side: "high",
            price: 110,
            startTime: 1_699_500_000,
            formedAt: 1_699_800_000,
            formIndex: 2,
            pivotCount: 2,
            status: "active",
          },
          {
            id: "liq:pdh:1",
            kind: "PDH",
            side: "high",
            price: 115,
            startTime: 1_699_600_000,
            formedAt: 1_699_800_000,
            formIndex: 2,
            pivotCount: 1,
            status: "active",
          },
        ],
        sweeps: [],
      },
    };

    const h4Analysis: AnalysisResult = {
      ...empty,
      atr: [1.8, 1.8, 1.8],
      structure: { labels: [], trend: "bullish" },
      srZones: [
        {
          id: "sr:sup:near",
          low: 97.5,
          high: 98.8,
          mid: 98.15,
          formedAt: 1_699_900_000,
          formIndex: 5,
          startTime: 1_699_700_000,
          lastPivotTime: 1_699_900_000,
          lastPivotIndex: 5,
          pivotCount: 2,
          touchCount: 2,
          qualityTouchCount: 1,
          flipCount: 0,
          strength: 5,
          role: "support",
          status: "active",
        },
      ],
      orderBlocks: {
        internal: [],
        major: [
          {
            id: "ob:bull:near",
            direction: "bullish",
            scope: "major",
            quality: "valid",
            originTime: 1_699_800_000,
            obTime: 1_699_820_000,
            startTime: 1_699_820_000,
            low: 97.2,
            high: 98.6,
            bodyLow: 97.4,
            bodyHigh: 98.4,
            wickLow: 97.2,
            wickHigh: 98.6,
            formedAt: 1_699_920_000,
            formIndex: 6,
            testCount: 0,
            status: "active",
          },
          {
            id: "ob:bull:deep",
            direction: "bullish",
            scope: "major",
            quality: "valid",
            originTime: 1_699_600_000,
            obTime: 1_699_620_000,
            startTime: 1_699_620_000,
            low: 92.0,
            high: 93.5,
            bodyLow: 92.2,
            bodyHigh: 93.3,
            wickLow: 92.0,
            wickHigh: 93.5,
            formedAt: 1_699_720_000,
            formIndex: 3,
            testCount: 0,
            status: "active",
          },
        ],
      },
      volumeProfile: {
        startTime: 1_699_000_000,
        endTime: 1_699_950_000,
        formedAt: 1_699_950_000,
        lookbackUsed: 200,
        totalVolume: 10000,
        poc: 98.0,
        vah: 104,
        val: 93.0,
        lvns: [],
        bins: [],
      },
    };

    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: false,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: false,
      prevWeekHigh: null,
      prevWeekLow: null,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish"],
      computedAt: 1_700_000_000_000,
    };

    const plans = detectPreEntryWatchPlans({
      symbol: "ETHUSDT",
      currentPrice: 99.1,
      d1Analysis,
      h4Analysis,
      dailyBtcBias: buyBias,
      maxPlans: 3,
    });

    expect(plans.length).toBeGreaterThanOrEqual(1);
    expect(plans.length).toBeLessThanOrEqual(3);

    const approachingPlan = plans.find((p) => p.status === "approaching");
    expect(approachingPlan).toBeDefined();
    expect(approachingPlan?.direction).toBe("long");
    expect(approachingPlan?.zone2Entry).toBeGreaterThan(
      approachingPlan?.stopLoss ?? Infinity
    );
    expect(approachingPlan?.zone2Entry).toBeLessThan(
      approachingPlan?.entry1 ?? 0
    );
    expect(approachingPlan?.rewardRisk).toBeGreaterThanOrEqual(1.8);
    expect(approachingPlan?.cancelRules.length).toBeGreaterThanOrEqual(3);

    const deeperPlan = plans.find((p) => p.entry1 < 95);
    expect(deeperPlan?.status).toBe("watching");

    if (approachingPlan) {
      const inspectEntry = watchPlanToInspectEntry(approachingPlan);
      expect(inspectEntry.category).toBe("Watch Plan");
      expect(inspectEntry.chaseStatus).toBe("fresh");
      expect(inspectEntry.setup.zone2Entry).toBe(approachingPlan.zone2Entry);
    }

    const scenarioMap = buildScenarioMap({
      symbol: "ETHUSDT",
      currentPrice: 99.1,
      d1Analysis,
      h4Analysis,
    });
    const snapshot = formatAiSnapshot({
      symbol: "ETHUSDT",
      timeframe: "4h",
      currentPrice: 99.1,
      dailyBtcBias: buyBias,
      mtfTrends: { d1: "bullish", h4: "bullish", h1: "bullish", m15: "ranging" },
      analysis: h4Analysis,
      liveEntries: [],
      watchPlans: plans,
      scenarioMap,
    });
    expect(snapshot).toContain("Pre-Entry Watch Plans");
    expect(snapshot).toContain("APPROACHING");
  });

  it("assigns riskTier 'half' when Watch Plan score < 70 even with aligned trends and matching BTC bias", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const d1Bull: AnalysisResult = {
      ...empty,
      atr: [2, 2, 2],
      structure: { labels: [], trend: "bullish" },
      liquidity: {
        levels: [
          {
            id: "liq:eqh:lowscore",
            kind: "EQH",
            side: "high",
            price: 112,
            startTime: 1_699_500_000,
            formedAt: 1_699_800_000,
            formIndex: 2,
            pivotCount: 2,
            status: "active",
          },
        ],
        sweeps: [],
      },
    };
    const h4Bull: AnalysisResult = {
      ...empty,
      atr: [2.2, 2.2, 2.2],
      structure: { labels: [], trend: "bullish" },
      orderBlocks: {
        internal: [],
        major: [
          {
            id: "ob:lowscore",
            direction: "bullish",
            scope: "major",
            quality: "valid",
            originTime: 1_699_800_000,
            obTime: 1_699_820_000,
            startTime: 1_699_820_000,
            low: 97.5,
            high: 98.5,
            bodyLow: 97.6,
            bodyHigh: 98.4,
            wickLow: 97.5,
            wickHigh: 98.5,
            formedAt: 1_699_920_000,
            formIndex: 6,
            testCount: 0,
            status: "active",
          },
        ],
      },
    };
    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: true,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: false,
      prevWeekHigh: null,
      prevWeekLow: null,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish"],
      computedAt: 1_700_000_000_000,
    };

    const plans = detectPreEntryWatchPlans({
      symbol: "SOLUSDT",
      currentPrice: 99.0,
      d1Analysis: d1Bull,
      h4Analysis: h4Bull,
      dailyBtcBias: buyBias,
    });

    // ob (40) + 1D+4h aligned (15) = 55 (< 70) -> must be half risk
    expect(plans).toHaveLength(1);
    expect(plans[0]?.score).toBeLessThan(70);
    expect(plans[0]?.riskTier).toBe("half");
    expect(plans[0]?.riskMultiplier).toBe(0.5);
  });

  it("excludes breached/stale setups via currentPrice or closed LTF bars and preserves negative drawdown %", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const t0 = 1_700_000_000;
    const d1Bull: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "brk:d1",
            type: "BOS",
            direction: "bullish",
            level: 105,
            pivotTime: t0 - 200_000,
            breakTime: t0 - 100_000,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: t0 - 100_000,
            status: "active",
          },
        ],
      },
    };
    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: true,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: false,
      prevWeekHigh: null,
      prevWeekLow: null,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish"],
      computedAt: t0 * 1000,
    };

    const activeLong = makeLiveSetup({
      id: "setup:dd:1",
      entry: 100,
      effectiveEntry: 100,
      stopLoss: 92,
      tp1: 116,
      formedAt: t0,
      filledAt: t0 + 900,
      status: "active",
    });

    // 1. Price in drawdown toward SL (96 on entry 100, tp1 116 -> -25% toward TP1, 50% toward SL)
    const ddEntries = evaluateMtfLiveEntries({
      symbol: "BTCUSDT",
      currentPrice: 96,
      nowSec: t0 + 3600,
      d1Analysis: d1Bull,
      h4Analysis: { ...empty, tradeSetups: [activeLong] },
      h1Analysis: empty,
      m15Analysis: empty,
      dailyBtcBias: buyBias,
    });
    expect(ddEntries).toHaveLength(1);
    expect(ddEntries[0]?.chaseStatus).toBe("in_drawdown");
    expect(ddEntries[0]?.progressToTp1Pct).toBeCloseTo(-25, 1);

    // 2. Excluded when currentPrice breaches SL or reaches TP1
    expect(
      evaluateMtfLiveEntries({
        symbol: "BTCUSDT",
        currentPrice: 91.5,
        nowSec: t0 + 3600,
        d1Analysis: d1Bull,
        h4Analysis: { ...empty, tradeSetups: [activeLong] },
        h1Analysis: empty,
        m15Analysis: empty,
        dailyBtcBias: buyBias,
      })
    ).toHaveLength(0);
    expect(
      evaluateMtfLiveEntries({
        symbol: "BTCUSDT",
        currentPrice: 116.5,
        nowSec: t0 + 3600,
        d1Analysis: d1Bull,
        h4Analysis: { ...empty, tradeSetups: [activeLong] },
        h1Analysis: empty,
        m15Analysis: empty,
        dailyBtcBias: buyBias,
      })
    ).toHaveLength(0);

    // 3. Excluded when an intermediate closed LTF candle breached SL even if currentPrice recovered
    expect(
      evaluateMtfLiveEntries({
        symbol: "BTCUSDT",
        currentPrice: 99,
        ltfCandles: [
          { time: t0 + 1800, open: 98, high: 99, low: 91.5, close: 97, volume: 100 },
        ],
        nowSec: t0 + 3600,
        d1Analysis: d1Bull,
        h4Analysis: { ...empty, tradeSetups: [activeLong] },
        h1Analysis: empty,
        m15Analysis: empty,
        dailyBtcBias: buyBias,
      })
    ).toHaveLength(0);

    // 4. Excluded when stale (> 4 bars on 4h = > 16h)
    expect(
      evaluateMtfLiveEntries({
        symbol: "BTCUSDT",
        currentPrice: 101,
        nowSec: t0 + 20 * 3600,
        d1Analysis: d1Bull,
        h4Analysis: { ...empty, tradeSetups: [activeLong] },
        h1Analysis: empty,
        m15Analysis: empty,
        dailyBtcBias: buyBias,
      })
    ).toHaveLength(0);
  });

  it("MTF-2: evaluates 15m scalp HTF OB and trendline alignment causally as of setup.formedAt", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const t0 = 1_700_000_000;
    const d1Bull: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "brk:d1:causal",
            type: "BOS",
            direction: "bullish",
            level: 105,
            pivotTime: t0 - 200_000,
            breakTime: t0 - 100_000,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: t0 - 100_000,
            status: "active",
          },
        ],
      },
    };
    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: true,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: false,
      prevWeekHigh: null,
      prevWeekLow: null,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish"],
      computedAt: t0 * 1000,
    };

    const m15Scalp = makeLiveSetup({
      id: "setup:m15:causal",
      entry: 100,
      effectiveEntry: 100,
      stopLoss: 96,
      tp1: 112,
      formedAt: t0,
      status: "pending",
    });

    // Future HTF OB (formedAt > setup.formedAt) must NOT count as causal confirmation
    const h4WithFutureOb: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: d1Bull.structureBreaks,
      orderBlocks: {
        internal: [],
        major: [
          {
            id: "ob:future",
            direction: "bullish",
            scope: "major",
            quality: "valid",
            originTime: t0 + 3600,
            obTime: t0 + 7200,
            startTime: t0 + 7200,
            low: 98,
            high: 102,
            bodyLow: 98.5,
            bodyHigh: 101.5,
            wickLow: 98,
            wickHigh: 102,
            testCount: 0,
            formIndex: 5,
            status: "active",
            formedAt: t0 + 7200,
          },
        ],
      },
    };
    const rejectedFuture = evaluateMtfLiveEntries({
      symbol: "BTCUSDT",
      currentPrice: 100,
      nowSec: t0 + 900,
      d1Analysis: d1Bull,
      h4Analysis: h4WithFutureOb,
      h1Analysis: empty,
      m15Analysis: { ...empty, tradeSetups: [m15Scalp] },
      dailyBtcBias: buyBias,
    });
    expect(rejectedFuture).toHaveLength(0);

    // Causal HTF trendline broken AFTER setup.formedAt must still count as active at setup.formedAt
    const h4WithCausalTrendline: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: d1Bull.structureBreaks,
      trendlines: [
        {
          id: "tl:support:causal",
          side: "support",
          startTime: t0 - 10 * 14_400,
          startPrice: 90,
          startIndex: 0,
          anchorTime: t0 - 5 * 14_400,
          anchorPrice: 95,
          anchorIndex: 5,
          slopePerSec: 1 / 14_400,
          slopePerBar: 1,
          touchCount: 2,
          touchTimes: [t0 - 10 * 14_400, t0 - 5 * 14_400],
          formedAt: t0 - 14_400,
          formIndex: 7,
          status: "broken",
          brokenAt: t0 + 14_400,
          brokenIndex: 12,
          brokenPrice: 99,
        },
      ],
    };
    const acceptedCausal = evaluateMtfLiveEntries({
      symbol: "BTCUSDT",
      currentPrice: 100,
      nowSec: t0 + 900,
      d1Analysis: d1Bull,
      h4Analysis: h4WithCausalTrendline,
      h1Analysis: empty,
      m15Analysis: { ...empty, tradeSetups: [m15Scalp] },
      dailyBtcBias: buyBias,
    });
    expect(acceptedCausal).toHaveLength(1);
    expect(acceptedCausal[0]?.setup.id).toBe("setup:m15:causal");
  });

  it("MTF-3 & MTF-4: watch plans skip consumed swing targets, skip >70% mitigated FVGs, enforce 4h SL floor, and convert deterministically", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const t0 = 1_700_000_000;
    const d1Bull: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "brk:d1:wp",
            type: "BOS",
            direction: "bullish",
            level: 105,
            pivotTime: t0 - 200_000,
            breakTime: t0 - 100_000,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: t0 - 100_000,
            status: "active",
          },
        ],
      },
    };
    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: true,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: false,
      prevWeekHigh: null,
      prevWeekLow: null,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish"],
      computedAt: t0 * 1000,
    };

    const h4Base: AnalysisResult = {
      ...empty,
      atr: [3.0, 3.0, 3.0],
      structure: { labels: [], trend: "bullish" },
      fvgs: [
        {
          id: "fvg:over70",
          direction: "bullish",
          low: 99.1,
          high: 100.0,
          initialLow: 90.0,
          initialHigh: 100.0, // 91% mitigated -> should be skipped
          startTime: t0 - 28_800,
          formedAt: t0 - 28_800,
          formIndex: 2,
          status: "partially_mitigated",
        },
        {
          id: "fvg:valid50",
          direction: "bullish",
          low: 95.0,
          high: 100.0,
          initialLow: 90.0,
          initialHigh: 100.0, // 50% mitigated -> keep remaining [95, 100]
          startTime: t0 - 14_400,
          formedAt: t0 - 14_400,
          formIndex: 3,
          status: "partially_mitigated",
        },
      ],
      swings: {
        internal: [],
        major: [
          {
            id: "sw:swept",
            scope: "major",
            type: "high",
            price: 112, // swept by candle below
            pivotTime: t0 - 100_000,
            pivotIndex: 1,
            formedAt: t0 - 90_000,
            confirmIndex: 3,
            status: "active",
          },
          {
            id: "sw:active",
            scope: "major",
            type: "high",
            price: 120,
            pivotTime: t0 - 60_000,
            pivotIndex: 5,
            formedAt: t0 - 50_000,
            confirmIndex: 7,
            status: "active",
          },
        ],
      },
    };
    const h4Candles = [
      { time: t0 - 100_000, open: 100, high: 112, low: 99, close: 105, volume: 100 },
      { time: t0 - 80_000, open: 105, high: 113, low: 104, close: 106, volume: 100 }, // consumes sw:swept (112)
      { time: t0 - 60_000, open: 106, high: 120, low: 105, close: 110, volume: 100 },
      { time: t0 - 14_400, open: 108, high: 109, low: 103, close: 104, volume: 100 },
    ];

    const plans = detectPreEntryWatchPlans({
      symbol: "SOLUSDT",
      currentPrice: 104,
      d1Analysis: d1Bull,
      h4Analysis: h4Base,
      h4Candles,
      dailyBtcBias: buyBias,
    });
    expect(plans).toHaveLength(1);
    expect(plans[0]?.zoneKind).toBe("fvg");
    expect(plans[0]?.zoneLow).toBe(95);
    expect(plans[0]?.zoneHigh).toBe(100);
    // Consumed swing 112 was skipped so TP1 targets 120
    expect(plans[0]?.tp1).toBe(120);

    // MTF-3 SL floor: tight 0.7% SL rejected on SOLUSDT (< 1.0%) but allowed on BTCUSDT (>= 0.6%)
    const tightSlH4: AnalysisResult = {
      ...empty,
      atr: [0.4, 0.4, 0.4],
      structure: { labels: [], trend: "bullish" },
      orderBlocks: {
        internal: [],
        major: [
          {
            id: "ob:tight",
            direction: "bullish",
            scope: "major",
            quality: "valid",
            originTime: t0 - 20_000,
            obTime: t0 - 10_000,
            startTime: t0 - 10_000,
            low: 99.4,
            high: 100.6, // mid=100, sl=99.4 - 0.1 = 99.3 -> risk=0.7%
            bodyLow: 99.5,
            bodyHigh: 100.5,
            wickLow: 99.4,
            wickHigh: 100.6,
            testCount: 0,
            formIndex: 4,
            status: "active",
            formedAt: t0 - 10_000,
          },
        ],
      },
      swings: {
        internal: [],
        major: [
          {
            id: "sw:tight:tp",
            scope: "major",
            type: "high",
            price: 105,
            pivotTime: t0 - 30_000,
            pivotIndex: 1,
            formedAt: t0 - 20_000,
            confirmIndex: 3,
            status: "active",
          },
        ],
      },
    };
    expect(
      detectPreEntryWatchPlans({
        symbol: "SOLUSDT",
        currentPrice: 102,
        d1Analysis: d1Bull,
        h4Analysis: tightSlH4,
        dailyBtcBias: buyBias,
      })
    ).toHaveLength(0);
    expect(
      detectPreEntryWatchPlans({
        symbol: "BTCUSDT",
        currentPrice: 102,
        d1Analysis: d1Bull,
        h4Analysis: tightSlH4,
        dailyBtcBias: buyBias,
      })
    ).toHaveLength(1);

    // MTF-4: deterministic timestamp + htfAligned reflects plan confirmation ("htf": false)
    const counterPlans = detectPreEntryWatchPlans({
      symbol: "BTCUSDT",
      currentPrice: 104,
      d1Analysis: { ...empty, structure: { labels: [], trend: "bearish" } },
      h4Analysis: h4Base,
      h4Candles,
      dailyBtcBias: { ...buyBias, bias: "RANGING", d1Trend: "bearish" },
    });
    expect(counterPlans).toHaveLength(1);
    const counterPlan = counterPlans[0];
    if (!counterPlan) throw new Error("Expected counter plan");
    const inspected = watchPlanToInspectEntry(counterPlan);
    expect(inspected.setup.htfAligned).toBe(false);
    expect(inspected.setup.formedAt).toBe(t0 - 14_400);
    expect(inspected.setup.hasValidPoiBonus).toBe(false);
  });
});
