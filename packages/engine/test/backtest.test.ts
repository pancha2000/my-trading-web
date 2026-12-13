import { describe, expect, it } from "vitest";
import {
  aggregateMatrixRows,
  classifySymbol,
  computeTradeNetR,
  DEFAULT_ENGINE_CONFIG,
  DEFAULT_MATRIX_VARIANTS,
  evaluateProposalCriteria,
  evaluateRollingWalkForward,
  evaluateSetupsMetrics,
  formatProfitFactor,
  pickBestTrainRow,
  runBacktest,
  runBacktestSuite,
  type BacktestSweepRow,
  type Candle,
  type MatrixComparisonRow,
  type TradeSetup,
} from "../src/index.js";

function generateBacktestSeries(length: number, stepSec = 900): Candle[] {
  const out: Candle[] = [];
  let price = 30000;
  for (let i = 0; i < length; i++) {
    const trend = i * 4;
    const wave =
      Math.sin(i / 6) * 420 +
      Math.cos(i / 17) * 780 +
      Math.sin(i / 3) * 160;
    const open = price;
    const close = 30000 + trend + wave;
    const high = Math.max(open, close) + 120 + ((i * 23) % 80);
    const low = Math.min(open, close) - 120 - ((i * 31) % 80);
    out.push({
      time: 1_700_000_000 + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 150 + (i % 40) * 10,
    });
    price = close;
  }
  return out;
}

describe("headless backtest runner, sweep & walk-forward (Phase 7)", () => {
  it("runs sweep and 70/30 walk-forward validation with consistent metrics", () => {
    const candles = generateBacktestSeries(500);
    const htfCandles = generateBacktestSeries(140, 3600);

    const suite = runBacktestSuite(candles, {
      htfSeries: [{ htf: "1h", candles: htfCandles }],
      minRrValues: [1, 1.5, 2],
      entryModes: ["midpoint", "nearEdge"],
      slAtrBuffers: [0.1, 0.2],
      htfModes: ["score", "required"],
      requireKillZoneOptions: [false],
      dcaOptions: [false, true],
      runWalkForward: true,
    });

    expect(suite.candleCount).toBe(500);
    expect(suite.sweep.length).toBe(3 * 2 * 2 * 2 * 1 * 2);
    expect(suite.dcaOff.params.dcaEnabled).toBe(false);
    expect(suite.dcaOn.params.dcaEnabled).toBe(true);

    // Every resolved stopped trade in dcaOff must equal exactly -1R
    for (const s of suite.dcaOff.setups) {
      if (s.status === "stopped") {
        expect(s.realizedR).toBe(-1);
      }
      expect(s.risk).toBeGreaterThanOrEqual(0.002 * s.entry);
    }

    // Metrics consistency checks
    const m = suite.dcaOff.metrics;
    expect(m.totalTrades).toBe(m.wins + m.losses);
    if (m.totalTrades > 0) {
      expect(m.winRate + m.lossRate).toBeCloseTo(1);
      expect(m.expectancy).toBeCloseTo(m.avgR);
    }

    // Walk-forward split is exact 70% / 30%
    expect(suite.walkForward).not.toBeNull();
    expect(suite.walkForward?.trainCandleCount).toBe(350);
    expect(suite.walkForward?.testCandleCount).toBe(150);
    expect(suite.walkForward?.bestParams).toBeDefined();
    expect(typeof suite.walkForward?.remainsProfitable).toBe("boolean");
  });

  it("satisfies causal no-look-ahead prefix invariance across runBacktest", () => {
    const candles = generateBacktestSeries(260);
    const htfCandles = generateBacktestSeries(80, 3600);
    const params = {
      minRr: 1.5,
      entryMode: "midpoint" as const,
      slAtrBuffer: 0.1,
      htfMode: "score" as const,
      requireKillZone: false,
      dcaEnabled: false,
    };

    const full = runBacktest(candles, params, DEFAULT_ENGINE_CONFIG, undefined, [
      { htf: "1h", candles: htfCandles },
    ]);

    for (const k of [80, 120, 170, 220]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = runBacktest(
        candles.slice(0, k + 1),
        params,
        DEFAULT_ENGINE_CONFIG,
        undefined,
        [{ htf: "1h", candles: htfCandles }]
      );

      const expectedResolved = full.setups
        .filter((s) => s.resolvedAt !== undefined && s.resolvedAt <= cutoff)
        .map((s) => ({
          id: s.id,
          entry: s.entry,
          stopLoss: s.stopLoss,
          tp1: s.tp1,
          tp2: s.tp2,
          status: s.status,
          realizedR: s.realizedR,
        }));

      const actualResolved = prefix.setups
        .filter((s) => s.resolvedAt !== undefined)
        .map((s) => ({
          id: s.id,
          entry: s.entry,
          stopLoss: s.stopLoss,
          tp1: s.tp1,
          tp2: s.tp2,
          status: s.status,
          realizedR: s.realizedR,
        }));

      expect(actualResolved).toEqual(expectedResolved);

      // Every resolved equity curve point before cutoff matches
      expect(
        prefix.equityCurve.map((p) => ({
          time: p.time,
          tradeR: p.tradeR,
          status: p.status,
        }))
      ).toEqual(
        full.equityCurve
          .filter((p) => p.time <= cutoff)
          .map((p) => ({
            time: p.time,
            tradeR: p.tradeR,
            status: p.status,
          }))
      );
    }
  });

  it("deducts round-trip fees (0.04%/side) and slippage (0.01%/side) from every resolved trade", () => {
    const baseSetup: TradeSetup = {
      id: "bt:cost:1",
      direction: "long",
      poiKind: "ob",
      poiId: "ob:cost:1",
      poiLow: 9900,
      poiHigh: 10000,
      entry: 10000,
      effectiveEntry: 10000,
      stopLoss: 9900,
      tp1: 10200,
      tp2: 10400,
      risk: 100, // 1% stop -> roundTripCost = 2 * (0.0004 + 0.0001) * 10000 / 100 = 0.10R
      tp1Rr: 2,
      tp2Rr: 4,
      rewardRisk: 4,
      score: 80,
      reasons: ["Valid OB", "Discount"],
      reasonsLine: "Valid OB · Discount",
      htfAligned: true,
      hasSweep: true,
      hasValidPoiBonus: true,
      inPdZone: true,
      inKillZone: false,
      hasDisplacement: false,
      dcaEnabled: false,
      dcaAdds: [],
      strictMode: true,
      inOteZone: false,
      riskTier: "full",
      riskMultiplier: 1,
      hasVpConfluence: false,
      hasSrConfluence: false,
      hasAbsorption: false,
      formedAt: 1_700_000_000,
      formIndex: 10,
      status: "stopped",
      resolvedAt: 1_700_003_600,
      realizedR: -1,
    };
    const tp1BeSetup: TradeSetup = {
      ...baseSetup,
      id: "bt:cost:2",
      status: "tp1",
      resolvedAt: 1_700_007_200,
      realizedR: 0.5 * 2, // +1.0R gross -> +0.90R net
    };

    const res = evaluateSetupsMetrics([baseSetup, tp1BeSetup], {
      feeRatePerSide: 0.0004,
      slippageRatePerSide: 0.0001,
    });

    expect(res.equityCurve[0]?.tradeR).toBeCloseTo(-1.1);
    expect(res.equityCurve[1]?.tradeR).toBeCloseTo(0.9);
    expect(res.metrics.totalR).toBeCloseTo(-0.2);
    expect(
      computeTradeNetR(baseSetup, {
        feeRatePerSide: 0.0004,
        slippageRatePerSide: 0.0001,
      })
    ).toBeCloseTo(-1.1);
    expect(
      computeTradeNetR(tp1BeSetup, {
        feeRatePerSide: 0.0004,
        slippageRatePerSide: 0.0001,
      })
    ).toBeCloseTo(0.9);
  });

  it("satisfies no-look-ahead invariance in Strict V2 mode", () => {
    const candles = generateBacktestSeries(260);
    const htfCandles = generateBacktestSeries(80, 3600);
    const params = {
      strictMode: true,
      triggerLookbackBars: 5,
      htfMode: "score" as const,
      minRr: 1.5,
      entryMode: "midpoint" as const,
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      requireRejectionBody: true,
      requireKillZone: false,
      dcaEnabled: true,
    };

    const full = runBacktest(candles, params, DEFAULT_ENGINE_CONFIG, undefined, [
      { htf: "1h", candles: htfCandles },
    ]);

    for (const k of [80, 120, 170, 220]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = runBacktest(
        candles.slice(0, k + 1),
        params,
        DEFAULT_ENGINE_CONFIG,
        undefined,
        [{ htf: "1h", candles: htfCandles }]
      );

      expect(
        prefix.equityCurve.map((p) => ({
          time: p.time,
          tradeR: p.tradeR,
          status: p.status,
        }))
      ).toEqual(
        full.equityCurve
          .filter((p) => p.time <= cutoff)
          .map((p) => ({
            time: p.time,
            tradeR: p.tradeR,
            status: p.status,
          }))
      );
    }
  });

  it("exposes TradeSetupFunnel on runBacktest and aggregates Phase 8b matrix variants", () => {
    const candles = generateBacktestSeries(260);
    const bt = runBacktest(candles, { minRr: 2, entryMode: "midpoint" });
    expect(bt.funnel.totalBars).toBe(260);
    expect(bt.funnel.filled).toBeGreaterThanOrEqual(0);

    expect(DEFAULT_MATRIX_VARIANTS.map((v) => v.label)).toEqual([
      "Strict ON | Single TP | HTF Score",
      "Strict ON | Single TP | HTF Required",
      "Strict ON | Partial BE | HTF Score",
      "Strict OFF | Single TP | HTF Score",
    ]);

    const dummyMetrics = evaluateSetupsMetrics([]).metrics;
    const rows: MatrixComparisonRow[] = [
      {
        symbol: "BTCUSDT",
        timeframe: "15m",
        variant: "Strict ON | Single TP | HTF Score",
        candleCount: 1000,
        trainCandles: 700,
        testCandles: 300,
        train: {
          ...dummyMetrics,
          totalTrades: 10,
          wins: 6,
          losses: 4,
          totalR: 8,
          grossProfitR: 12,
          grossLossR: 4,
        },
        test: {
          ...dummyMetrics,
          totalTrades: 5,
          wins: 3,
          losses: 2,
          totalR: 4,
          grossProfitR: 6,
          grossLossR: 2,
        },
        remainsProfitable: true,
      },
      {
        symbol: "ETHUSDT",
        timeframe: "15m",
        variant: "Strict ON | Single TP | HTF Score",
        candleCount: 1000,
        trainCandles: 700,
        testCandles: 300,
        train: {
          ...dummyMetrics,
          totalTrades: 10,
          wins: 4,
          losses: 6,
          totalR: -2,
          grossProfitR: 4,
          grossLossR: 6,
        },
        test: {
          ...dummyMetrics,
          totalTrades: 5,
          wins: 2,
          losses: 3,
          totalR: 1,
          grossProfitR: 4,
          grossLossR: 3,
        },
        remainsProfitable: true,
      },
    ];
    const agg = aggregateMatrixRows(rows);
    expect(agg).toHaveLength(1);
    expect(agg[0]?.trainTrades).toBe(20);
    expect(agg[0]?.trainWinRate).toBeCloseTo(0.5);
    expect(agg[0]?.trainTotalR).toBeCloseTo(6);
    expect(agg[0]?.trainAvgR).toBeCloseTo(0.3);
    expect(agg[0]?.trainProfitFactor).toBeCloseTo(16 / 10);
    expect(agg[0]?.testTrades).toBe(10);
    expect(agg[0]?.testWinRate).toBeCloseTo(0.5);
    expect(agg[0]?.testAvgR).toBeCloseTo(0.5);
    expect(agg[0]?.testProfitFactor).toBeCloseTo(10 / 5);
  });

  it("models symbol-class slippage, higher stop slippage, funding costs, 1.5x stress, and open TP1 runners (F7/F8)", () => {
    const winJan: TradeSetup = {
      id: "m:1",
      direction: "long",
      poiKind: "ob",
      poiId: "ob:m1",
      poiLow: 9900,
      poiHigh: 10000,
      entry: 10000,
      effectiveEntry: 10000,
      stopLoss: 9900,
      tp1: 10200,
      tp2: null,
      risk: 100,
      tp1Rr: 2,
      tp2Rr: null,
      rewardRisk: 2,
      score: 80,
      reasons: [],
      reasonsLine: "",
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
      formedAt: Date.UTC(2026, 0, 10, 0, 0) / 1000,
      filledAt: Date.UTC(2026, 0, 10, 0, 15) / 1000,
      tp1At: Date.UTC(2026, 0, 10, 9, 0) / 1000,
      resolvedAt: Date.UTC(2026, 0, 10, 9, 0) / 1000,
      formIndex: 1,
      status: "tp1",
      realizedR: 2,
    };
    const lossFeb: TradeSetup = {
      ...winJan,
      id: "m:2",
      direction: "short",
      formedAt: Date.UTC(2026, 1, 5, 0, 0) / 1000,
      filledAt: Date.UTC(2026, 1, 5, 0, 15) / 1000,
      tp1At: undefined,
      stoppedAt: Date.UTC(2026, 1, 5, 4, 0) / 1000,
      resolvedAt: Date.UTC(2026, 1, 5, 4, 0) / 1000,
      status: "stopped",
      realizedR: -1,
    };
    // Open TP1 runner (tp2 non-null, resolvedAt undefined) MUST NOT be counted as closed win!
    const openRunner: TradeSetup = {
      ...winJan,
      id: "m:3",
      tp2: 10400,
      tp2Rr: 4,
      rewardRisk: 4,
      tp1At: Date.UTC(2026, 1, 10, 8, 0) / 1000,
      resolvedAt: undefined,
      status: "tp1",
      realizedR: 1,
    };

    expect(classifySymbol("BTCUSDT")).toBe("major");
    expect(classifySymbol("ETHUSDT")).toBe("major");
    expect(classifySymbol("SOLUSDT")).toBe("alt");

    // SOLUSDT ("alt" = 0.0003 base slippage), stop exit pays 2x slippage (0.0006):
    // lossFeb: entryCost = (0.0004 + 0.0003) = 0.0007; exitCost = (0.0004 + 0.0006) = 0.0010 -> total 0.0017 * 100 = 0.17R -> -1.17R
    const altStopNet = computeTradeNetR(lossFeb, { symbol: "SOLUSDT" });
    expect(altStopNet).toBeCloseTo(-1.17, 6);

    // Major BTCUSDT 1.5x stress cost on winJan (TP exit -> 1x slippage):
    // base round-trip = 2 * (0.0004 + 0.0001) * 100 = 0.10R; x1.5 = 0.15R -> +1.85R
    const stressWin = computeTradeNetR(winJan, {
      symbol: "BTCUSDT",
      costMultiplier: 1.5,
    });
    expect(stressWin).toBeCloseTo(1.85, 6);

    // Historical funding rate: winJan held across 08:00 UTC (+0.0005 long pays -> 0.05R)
    const fundingNet = computeTradeNetR(winJan, {
      symbol: "BTCUSDT",
      fundingCostEnabled: true,
      fundingRates: [
        {
          fundingTime: Date.UTC(2026, 0, 10, 8, 0) / 1000,
          fundingRate: 0.0005,
        },
      ],
    });
    expect(fundingNet).toBeCloseTo(2 - 0.1 - 0.05, 6);

    // Rich metrics + open TP1 runner excluded from headline wins/totalTrades + PF null when no losses
    const allWinsOnly = evaluateSetupsMetrics([winJan, openRunner], {
      symbol: "BTCUSDT",
    });
    expect(allWinsOnly.metrics.totalTrades).toBe(1);
    expect(allWinsOnly.metrics.wins).toBe(1);
    expect(allWinsOnly.metrics.losses).toBe(0);
    expect(allWinsOnly.metrics.openTp1Runners).toBe(1);
    expect(allWinsOnly.metrics.profitFactor).toBeNull();
    expect(formatProfitFactor(allWinsOnly.metrics.profitFactor)).toBe(
      "n/a, no losses"
    );

    const combined = evaluateSetupsMetrics([winJan, lossFeb, openRunner], {
      symbol: "BTCUSDT",
    });
    expect(combined.metrics.totalTrades).toBe(2);
    expect(combined.metrics.openTp1Runners).toBe(1);
    expect(combined.metrics.longestLosingStreak).toBe(1);
    expect(combined.metrics.top5ShareOfProfit).toBeCloseTo(1, 6);
    expect(combined.metrics.avgWinR).toBeCloseTo(1.9, 6);
    expect(combined.metrics.avgLossR).toBeCloseTo(-1.11, 6);
    expect(combined.metrics.byDirection.long.trades).toBe(1);
    expect(combined.metrics.byDirection.short.trades).toBe(1);
    expect(combined.metrics.byMonth.map((m) => m.month)).toEqual([
      "2026-01",
      "2026-02",
    ]);
  });

  it("ranks by net expectancy with minTrainTrades=100, runs 6-window rolling WF, and evaluates Section 4.5 criteria (F6)", () => {
    const baseMetrics = evaluateSetupsMetrics([]).metrics;
    const makeRow = (
      minRr: number,
      totalTrades: number,
      expectancy: number,
      profitFactor: number | null,
      maxDrawdown = 5
    ): BacktestSweepRow => ({
      params: {
        htfMode: "score",
        minRr,
        entryMode: "midpoint",
        slAtrBuffer: 0.1,
        requireKillZone: false,
        dcaEnabled: false,
      },
      metrics: {
        ...baseMetrics,
        totalTrades,
        expectancy,
        avgR: expectancy,
        profitFactor,
        maxDrawdown,
      },
    });

    // Small-sample lucky row (12 trades, PF null / exp 0.8) MUST lose to 120-trade row with positive expectancy!
    const picked = pickBestTrainRow(
      [
        makeRow(3, 12, 0.8, null),
        makeRow(2, 120, 0.22, 1.5),
        makeRow(1.5, 110, 0.31, 1.4),
      ],
      100
    );
    expect(picked?.params.minRr).toBe(1.5); // Ranked by net expectancy (0.31 > 0.22) among >=100 trade rows

    // Rolling WF on synthetic series produces up to 6 windows cleanly
    const candles = generateBacktestSeries(600);
    const rolling = evaluateRollingWalkForward(candles, {
      windowCount: 6,
      minTrainTrades: 100,
      minTestTrades: 50,
    });
    expect(rolling).not.toBeNull();
    expect(rolling?.windows.length).toBeGreaterThanOrEqual(4);

    // Proposal pass/fail checklist helper
    const criteria = evaluateProposalCriteria({
      pooledOosMetrics: {
        ...baseMetrics,
        totalTrades: 340,
        expectancy: 0.18,
        avgR: 0.18,
        profitFactor: 1.42,
        maxDrawdown: 11.2,
        totalR: 61.2,
      },
      stressedOosMetrics: {
        ...baseMetrics,
        totalTrades: 340,
        expectancy: 0.11,
        avgR: 0.11,
        profitFactor: 1.24,
        maxDrawdown: 13.0,
        totalR: 37.4,
      },
      oosTradesPerSymbol: {
        BTCUSDT: 90,
        ETHUSDT: 85,
        SOLUSDT: 95,
        BNBUSDT: 70,
      },
      oosTotalRPerSymbol: {
        BTCUSDT: 18,
        ETHUSDT: 15,
        SOLUSDT: 20,
        BNBUSDT: 8.2,
      },
      positiveWindows: 5,
      totalWindows: 6,
    });
    expect(criteria.every((c) => c.passed)).toBe(true);
  });
});
