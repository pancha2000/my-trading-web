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
      atr: [1.8, 1.8, 1.8],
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
});
