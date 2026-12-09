import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { formatAiSnapshot } from "../src/aiSnapshot.js";
import { buildScenarioMap } from "../src/scenarioMap.js";
import { evaluateMtfLiveEntries } from "../src/mtfEntry.js";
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
});
