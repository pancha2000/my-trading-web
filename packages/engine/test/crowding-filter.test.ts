import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  IncrementalEngineSession,
  analyze,
  detectTradeSetupsWithDiagnostics,
  evaluateCausalCrowdingFilter,
  type Candle,
  type EngineConfig,
  type HistoricalFundingPoint,
  type HistoricalOpenInterestPoint,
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

function buildCrowdingFixture(): TradeSetupEngineInputs {
  const bar0 = makeBar(0, 100, 106, 98, 105);
  const bar1 = makeBar(1, 101, 103, 99, 100);
  const bar2 = makeBar(2, 100, 107, 100, 106);
  const bar3 = makeBar(3, 101, 104.5, 99.5, 104); // setup forms at bar3.time
  const bar4 = makeBar(4, 104, 121, 103.5, 119);
  const candles = [bar0, bar1, bar2, bar3, bar4];

  return {
    candles,
    atr: candles.map(() => 4),
    majorSwings: [
      {
        id: "sw:crd:tp",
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
    internalSwings: [],
    structureLabels: [],
    majorBreaks: [
      {
        id: "brk:crd:bos",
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
        id: "swp:crd:low",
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
        id: "ob:crd:bull",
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
        id: "pd:crd:1",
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

function makeFlatFundingHistory(
  endSec: number,
  count: number,
  latestOverride?: number,
  futureSpike?: { readonly time: number; readonly rate: number }
): HistoricalFundingPoint[] {
  const out: HistoricalFundingPoint[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const fundingTime = endSec - i * 28_800;
    const isLatest = i === 0;
    out.push({
      fundingTime,
      fundingRate:
        isLatest && latestOverride !== undefined ? latestOverride : 0.0001,
    });
  }
  if (futureSpike) {
    out.push({
      fundingTime: futureSpike.time,
      fundingRate: futureSpike.rate,
    });
  }
  return out;
}

describe("Prompt 14: Crowding Filter (Funding Percentile & OI Change, H12 & H13)", () => {
  it("computes causal mid-rank funding percentile accurately (flat 0.0001 => 0.50, extremes block crowded side)", () => {
    const formSec = BASE_UTC + 3 * 900;
    const flatFunding = makeFlatFundingHistory(formSec, 30);

    const flatLong = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_only",
      sortedFundingRates: flatFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: [],
      oiMode: "off",
      oiLookbackBars: 0,
    });
    expect(flatLong.allowed).toBe(true);
    expect(flatLong.fundingPct).toBeCloseTo(0.5, 6);

    const crowdedLongFunding = makeFlatFundingHistory(formSec, 30, 0.0012);
    const blockedLong = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_only",
      sortedFundingRates: crowdedLongFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: [],
      oiMode: "off",
      oiLookbackBars: 0,
    });
    expect(blockedLong.allowed).toBe(false);
    expect(blockedLong.blockedBy).toBe("funding");
    expect(blockedLong.fundingPct).toBeCloseTo(1, 6);

    // Opposite direction (short) is allowed under high positive funding
    const allowedShortOnHighFunding = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "short",
      mode: "funding_only",
      sortedFundingRates: crowdedLongFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: [],
      oiMode: "off",
      oiLookbackBars: 0,
    });
    expect(allowedShortOnHighFunding.allowed).toBe(true);

    // Negative extreme blocks short, allows long
    const crowdedShortFunding = makeFlatFundingHistory(formSec, 30, -0.0008);
    const blockedShort = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "short",
      mode: "funding_only",
      sortedFundingRates: crowdedShortFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: [],
      oiMode: "off",
      oiLookbackBars: 0,
    });
    expect(blockedShort.allowed).toBe(false);
    expect(blockedShort.blockedBy).toBe("funding");
    expect(blockedShort.fundingPct).toBeCloseTo(0, 6);
  });

  it("evaluates OI confirm_rising and block_falling modes causally and fails open if insufficient history", () => {
    const formSec = BASE_UTC + 3 * 900;
    const flatFunding = makeFlatFundingHistory(formSec, 20);
    const risingOi: HistoricalOpenInterestPoint[] = [
      { time: BASE_UTC, sumOpenInterest: 1000 },
      { time: BASE_UTC + 900, sumOpenInterest: 1020 },
      { time: BASE_UTC + 1800, sumOpenInterest: 1050 },
      { time: formSec, sumOpenInterest: 1100 },
      { time: formSec + 900, sumOpenInterest: 500 }, // future drop must be ignored!
    ];
    const flatOi: HistoricalOpenInterestPoint[] = [
      { time: BASE_UTC, sumOpenInterest: 1000 },
      { time: BASE_UTC + 900, sumOpenInterest: 1000 },
      { time: BASE_UTC + 1800, sumOpenInterest: 1000 },
      { time: formSec, sumOpenInterest: 1000 },
    ];
    const fallingOi: HistoricalOpenInterestPoint[] = [
      { time: BASE_UTC, sumOpenInterest: 1100 },
      { time: BASE_UTC + 900, sumOpenInterest: 1080 },
      { time: BASE_UTC + 1800, sumOpenInterest: 1040 },
      { time: formSec, sumOpenInterest: 990 },
    ];

    const resRising = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_and_oi",
      sortedFundingRates: flatFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: risingOi,
      oiMode: "confirm_rising",
      oiLookbackBars: 2,
    });
    expect(resRising.allowed).toBe(true);
    expect(resRising.oiDeltaPct).toBeGreaterThan(0);

    const resFlatConfirm = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_and_oi",
      sortedFundingRates: flatFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: flatOi,
      oiMode: "confirm_rising",
      oiLookbackBars: 2,
    });
    expect(resFlatConfirm.allowed).toBe(false);
    expect(resFlatConfirm.blockedBy).toBe("oi");

    const resFlatBlockFalling = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_and_oi",
      sortedFundingRates: flatFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: flatOi,
      oiMode: "block_falling",
      oiLookbackBars: 2,
    });
    expect(resFlatBlockFalling.allowed).toBe(true);

    const resFallingBlocked = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_and_oi",
      sortedFundingRates: flatFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: fallingOi,
      oiMode: "block_falling",
      oiLookbackBars: 2,
    });
    expect(resFallingBlocked.allowed).toBe(false);
    expect(resFallingBlocked.blockedBy).toBe("oi");

    // Insufficient OI points before formSec -> fails open cleanly
    const resShortHistory = evaluateCausalCrowdingFilter({
      timeSec: formSec,
      direction: "long",
      mode: "funding_and_oi",
      sortedFundingRates: flatFunding,
      fundingWindowDays: 30,
      fundingHighPct: 0.9,
      fundingLowPct: 0.1,
      sortedOpenInterest: [{ time: formSec, sumOpenInterest: 990 }],
      oiMode: "confirm_rising",
      oiLookbackBars: 2,
    });
    expect(resShortHistory.allowed).toBe(true);
  });

  it("blocks setups in detectTradeSetupsWithDiagnostics on crowded funding/OI without leaking future prints", () => {
    const inputs = buildCrowdingFixture();
    const c0 = inputs.candles[0];
    const c1 = inputs.candles[1];
    const c2 = inputs.candles[2];
    const c3 = inputs.candles[3];
    if (!c0 || !c1 || !c2 || !c3) throw new Error("missing fixture bars");
    const formTime = c3.time;

    const baseline = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupCrowdingFilter: "off",
    });
    expect(baseline.setups.length).toBe(1);
    expect(baseline.setups[0]?.direction).toBe("long");

    // Future extreme funding AFTER formTime must NOT block setup at formTime
    const futureSpikeFunding = makeFlatFundingHistory(formTime, 25, 0.0001, {
      time: formTime + 900,
      rate: 0.005,
    });
    const allowedWithFutureSpike = detectTradeSetupsWithDiagnostics(
      { ...inputs, derivatives: { fundingRates: futureSpikeFunding } },
      {
        setupStrictMode: true,
        setupCrowdingFilter: "funding_only",
        setupCrowdingFundingWindowDays: 30,
        setupCrowdingFundingHighPct: 0.9,
        setupCrowdingFundingLowPct: 0.1,
      }
    );
    expect(allowedWithFutureSpike.setups.length).toBe(1);

    // Causal extreme funding AT formTime MUST block the long setup
    const causalSpikeFunding = makeFlatFundingHistory(formTime, 25, 0.005);
    const blockedByFunding = detectTradeSetupsWithDiagnostics(
      { ...inputs, derivatives: { fundingRates: causalSpikeFunding } },
      {
        setupStrictMode: true,
        setupCrowdingFilter: "funding_only",
        setupCrowdingFundingWindowDays: 30,
        setupCrowdingFundingHighPct: 0.9,
        setupCrowdingFundingLowPct: 0.1,
      }
    );
    expect(blockedByFunding.setups.length).toBe(0);
    expect(blockedByFunding.funnel.blockedByShock).toBeGreaterThanOrEqual(1);

    // Causal falling OI at formTime blocks in funding_and_oi mode
    const fallingOi: HistoricalOpenInterestPoint[] = [
      { time: c0.time, sumOpenInterest: 1500 },
      { time: c1.time, sumOpenInterest: 1400 },
      { time: c2.time, sumOpenInterest: 1300 },
      { time: formTime, sumOpenInterest: 1200 },
    ];
    const blockedByOi = detectTradeSetupsWithDiagnostics(
      {
        ...inputs,
        derivatives: {
          fundingRates: makeFlatFundingHistory(formTime, 25),
          openInterestHist: fallingOi,
        },
      },
      {
        setupStrictMode: true,
        setupCrowdingFilter: "funding_and_oi",
        setupCrowdingOiMode: "block_falling",
        setupCrowdingOiLookbackBars: 2,
      }
    );
    expect(blockedByOi.setups.length).toBe(0);
    expect(blockedByOi.funnel.blockedByShock).toBeGreaterThanOrEqual(1);
  });

  it("maintains strict no-lookahead prefix invariance on btcusdt-15m-1000.json with analyze() and IncrementalEngineSession", () => {
    const raw = JSON.parse(
      readFileSync(
        resolve(__dirname, "./fixtures/btcusdt-15m-1000.json"),
        "utf-8"
      )
    ) as Candle[];
    const candles = raw.slice(0, 500);
    const firstBar = candles[0];
    const lastBar = candles[candles.length - 1];
    if (!firstBar || !lastBar) throw new Error("missing btc candles");
    const firstTime = firstBar.time;
    const lastTime = lastBar.time;

    // Build oscillating synthetic funding (every 8h) and OI (every 1h) covering full + future horizon
    const fundingRates: HistoricalFundingPoint[] = [];
    for (let t = firstTime - 15 * 86400, k = 0; t <= lastTime + 5 * 86400; t += 28_800, k++) {
      fundingRates.push({
        fundingTime: t,
        fundingRate: Math.sin(k * 0.45) * 0.0005,
      });
    }
    const openInterestHist: HistoricalOpenInterestPoint[] = [];
    for (let t = firstTime - 86400, k = 0; t <= lastTime + 5 * 86400; t += 3600, k++) {
      openInterestHist.push({
        time: t,
        sumOpenInterest: 50_000 + Math.sin(k * 0.35) * 2_500,
      });
    }

    const cfg: EngineConfig = {
      ...DEFAULT_ENGINE_CONFIG,
      setupHtfMode: "score",
      setupCrowdingFilter: "funding_and_oi",
      setupCrowdingFundingWindowDays: 14,
      setupCrowdingFundingHighPct: 0.85,
      setupCrowdingFundingLowPct: 0.15,
      setupCrowdingOiMode: "block_falling",
      setupCrowdingOiLookbackBars: 2,
    };

    const cutoffIdx = 360;
    const cutoffBar = candles[cutoffIdx - 1];
    if (!cutoffBar) throw new Error("missing cutoff bar");
    const cutoffTime = cutoffBar.time;
    const truncatedDerivatives = {
      fundingRates: fundingRates.filter((f) => f.fundingTime <= cutoffTime),
      openInterestHist: openInterestHist.filter((o) => o.time <= cutoffTime),
    };
    const fullDerivatives = { fundingRates, openInterestHist };

    const fullRes = analyze(candles, cfg, undefined, undefined, fullDerivatives);
    const prefixRes = analyze(
      candles.slice(0, cutoffIdx),
      cfg,
      undefined,
      undefined,
      truncatedDerivatives
    );

    const normalize = (s: { id: string; direction: string; entry: number; formedAt: number }) => ({
      id: s.id,
      direction: s.direction,
      entry: s.entry,
      formedAt: s.formedAt,
    });

    const fullUpToCutoff = fullRes.tradeSetups
      .filter((s) => s.formedAt <= cutoffTime)
      .map(normalize);
    const prefixAll = prefixRes.tradeSetups.map(normalize);
    expect(prefixAll).toEqual(fullUpToCutoff);

    // IncrementalEngineSession matches analyze() identically when derivatives are set
    const session = new IncrementalEngineSession(1000);
    const sessionRes = session.reset(candles, cfg, undefined, fullDerivatives);
    expect(sessionRes.tradeSetups).toEqual(fullRes.tradeSetups);
  });
});
