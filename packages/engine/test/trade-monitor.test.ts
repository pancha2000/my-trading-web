import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import {
  computeJournalStats,
  evaluateTrackedTradeLifecycle,
  type TrackedTrade,
} from "../src/tradeMonitor.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type Candle,
} from "../src/types.js";

function makeTrade(overrides: Partial<TrackedTrade> = {}): TrackedTrade {
  const createdAt = 1_700_000_000_000;
  return {
    id: "trade:test:1",
    symbol: "BTCUSDT",
    timeframe: "4h",
    source: "scanner_live",
    mode: "paper",
    direction: "long",
    status: "pending",
    entry1: 100,
    zone2Entry: 96,
    zone2Filled: false,
    zone2Skipped: false,
    filledRiskUnits: 0,
    effectiveEntry: 100,
    initialStopLoss: 92,
    currentStopLoss: 92,
    tp1: 116,
    tp2: 128,
    tp1Hit: false,
    tp2Hit: false,
    remainingPct: 100,
    realizedR: 0,
    unrealizedR: 0,
    riskMultiplier: 1,
    alerts: [],
    notes: "",
    createdAt,
    updatedAt: createdAt,
    filledAt: null,
    closedAt: null,
    closeReason: null,
    lastEvaluatedBarTime: null,
    ...overrides,
  };
}

function makeBar(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1000
): Candle {
  return { time, open, high, low, close, volume };
}

function makeBullAnalysis(): AnalysisResult {
  const empty = analyze([], DEFAULT_ENGINE_CONFIG);
  return {
    ...empty,
    structure: { labels: [], trend: "bullish" },
    structureBreaks: {
      internal: [],
      major: [
        {
          id: "brk:bull",
          type: "BOS",
          direction: "bullish",
          level: 105,
          pivotTime: 1_699_800_000,
          breakTime: 1_699_900_000,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: 1_699_900_000,
          status: "active",
        },
      ],
    },
  };
}

function makeBearAnalysis(): AnalysisResult {
  const empty = analyze([], DEFAULT_ENGINE_CONFIG);
  return {
    ...empty,
    structure: { labels: [], trend: "bearish" },
    structureBreaks: {
      internal: [],
      major: [
        {
          id: "brk:bear",
          type: "CHoCH",
          direction: "bearish",
          level: 95,
          pivotTime: 1_699_800_000,
          breakTime: 1_699_900_000,
          scope: "major",
          trendBefore: "bullish",
          trendAfter: "bearish",
          formedAt: 1_699_900_000,
          status: "active",
        },
      ],
    },
  };
}

describe("Phase 9.6 tradeMonitor lifecycle & journal stats", () => {
  it("enforces pre-fill auto-cancel guards: front-run TP1, volatility shock, HTF flip, and >48h stale", () => {
    const bull = makeBullAnalysis();
    const bear = makeBearAnalysis();
    const t0 = 1_700_000_000;

    // 1. Front-run TP1 before entry1 touched -> expired CANCEL_FRONT_RUN
    const frontRun = evaluateTrackedTradeLifecycle(makeTrade(), {
      candles15m: [makeBar(t0 + 900, 108, 117, 107, 115)],
      h4Analysis: bull,
      d1Analysis: bull,
      currentPrice: 115,
      nowMs: (t0 + 900) * 1000,
    });
    expect(frontRun.status).toBe("expired");
    expect(frontRun.closeReason).toBe("Front-run TP1 before fill");
    expect(frontRun.alerts.some((a) => a.code === "CANCEL_FRONT_RUN")).toBe(true);

    // 2. Active Volatility Shock into entry -> cancelled CANCEL_SHOCK
    const shockH4: AnalysisResult = {
      ...bull,
      atr: [2, 2, 2, 2],
      orderFlow: {
        deltas: [
          { time: t0 - 14400, buyVolume: 100, sellVolume: 50, delta: 50, cvd: 50, deltaRatio: 0.3, isExact: true },
          { time: t0, buyVolume: 200, sellVolume: 800, delta: -600, cvd: -550, deltaRatio: -0.6, isExact: true },
        ],
        absorptions: [],
        shocks: [
          {
            id: "shock:1",
            direction: "down",
            time: t0,
            candleIndex: 1,
            rangeAtrMultiple: 4.5,
            volumeRatio: 4.0,
            cooldownUntilIndex: 5, // active on index 1
            formedAt: t0,
          },
        ],
      },
    };
    const shockCancel = evaluateTrackedTradeLifecycle(makeTrade(), {
      candles15m: [makeBar(t0 + 900, 104, 105, 99, 100)],
      h4Analysis: shockH4,
      d1Analysis: bull,
      currentPrice: 100,
      nowMs: (t0 + 900) * 1000,
    });
    expect(shockCancel.status).toBe("cancelled");
    expect(shockCancel.alerts.some((a) => a.code === "CANCEL_SHOCK")).toBe(true);

    // 3. HTF flip opposite (1D & 4h bearish on long) -> cancelled CANCEL_HTF_BREAK
    const htfCancel = evaluateTrackedTradeLifecycle(makeTrade(), {
      candles15m: [makeBar(t0 + 900, 105, 106, 103, 104)],
      h4Analysis: bear,
      d1Analysis: bear,
      currentPrice: 104,
      nowMs: (t0 + 900) * 1000,
    });
    expect(htfCancel.status).toBe("cancelled");
    expect(htfCancel.alerts.some((a) => a.code === "CANCEL_HTF_BREAK")).toBe(true);

    // 4. Unfilled > 48h -> expired CANCEL_STALE
    const stale = evaluateTrackedTradeLifecycle(makeTrade(), {
      candles15m: [makeBar(t0 + 49 * 3600, 105, 106, 103, 104)],
      h4Analysis: bull,
      d1Analysis: bull,
      currentPrice: 104,
      nowMs: (t0 + 49 * 3600) * 1000,
    });
    expect(stale.status).toBe("expired");
    expect(stale.alerts.some((a) => a.code === "CANCEL_STALE")).toBe(true);
  });

  it("handles Zone 2 fill, Zone 2 skip guard (capping loss at ~-0.5R), and stop-first ordering", () => {
    const bull = makeBullAnalysis();
    const bear = makeBearAnalysis();
    const t0 = 1_700_000_000;

    // Bar 1 touches entry1 (100), not zone2 (96) -> active at 0.5 units
    const step1 = evaluateTrackedTradeLifecycle(makeTrade(), {
      candles15m: [makeBar(t0 + 900, 102, 103, 99, 101)],
      h4Analysis: bull,
      d1Analysis: bull,
      currentPrice: 101,
      nowMs: (t0 + 900) * 1000,
    });
    expect(step1.status).toBe("active");
    expect(step1.filledRiskUnits).toBe(0.5);
    expect(step1.effectiveEntry).toBe(100);
    expect(step1.zone2Filled).toBe(false);

    // If HTF flips opposite while Zone 2 not yet filled -> SKIP_ZONE_2, then SL hit caps loss at ~ -0.5R
    const skipped = evaluateTrackedTradeLifecycle(step1, {
      candles15m: [makeBar(t0 + 1800, 100, 101, 91.5, 92)],
      h4Analysis: bear,
      d1Analysis: bear,
      currentPrice: 92,
      nowMs: (t0 + 1800) * 1000,
    });
    expect(skipped.zone2Skipped).toBe(true);
    expect(skipped.alerts.some((a) => a.code === "SKIP_ZONE_2")).toBe(true);
    expect(skipped.status).toBe("closed");
    expect(skipped.realizedR).toBeCloseTo(-0.5, 1);
    expect(skipped.realizedR).toBeGreaterThan(-0.6);

    // Without HTF flip: Bar 2 touches zone2 (96) -> fills 1.0 units, average entry = (100+96)/2 = 98
    const step2 = evaluateTrackedTradeLifecycle(step1, {
      candles15m: [makeBar(t0 + 1800, 99, 100, 95.5, 99)],
      h4Analysis: bull,
      d1Analysis: bull,
      currentPrice: 99,
      nowMs: (t0 + 1800) * 1000,
    });
    expect(step2.zone2Filled).toBe(true);
    expect(step2.filledRiskUnits).toBe(1);
    expect(step2.effectiveEntry).toBeCloseTo(98, 4);
  });

  it("manages 50% TP1 + Smart BE + 30% TP2 + 20% trailing runner + weakening alerts + idempotency", () => {
    const bull = makeBullAnalysis();
    const t0 = 1_700_000_000;
    const singleZone = makeTrade({ zone2Entry: null });

    // Fill on bar 1
    const active = evaluateTrackedTradeLifecycle(singleZone, {
      candles15m: [makeBar(t0 + 900, 101, 102, 99.5, 101)],
      h4Analysis: bull,
      d1Analysis: bull,
      currentPrice: 101,
      nowMs: (t0 + 900) * 1000,
    });
    expect(active.status).toBe("active");
    expect(active.filledRiskUnits).toBe(1);

    // Bar 2 wicks TP1 (116) but closes at 114 (< 116): TP1_HIT booked (50%), Smart BE waits for close > TP1
    const wickTp1 = evaluateTrackedTradeLifecycle(active, {
      candles15m: [makeBar(t0 + 1800, 101, 117, 101, 114)],
      h4Analysis: bull,
      d1Analysis: bull,
      currentPrice: 114,
      nowMs: (t0 + 1800) * 1000,
    });
    expect(wickTp1.tp1Hit).toBe(true);
    expect(wickTp1.remainingPct).toBe(50);
    expect(wickTp1.currentStopLoss).toBe(92); // Smart BE waits for close > tp1
    expect(wickTp1.realizedR).toBeCloseTo(1.0, 1); // 50% * 2R = +1R (minus small fee)

    // Bar 3 closes > TP1 (118 > 116) -> MOVE_SL_BE moves SL to effectiveEntry (100)
    // Also include opposite bearish absorption on H4 at t0 + 2700 with unrealizedR >= 0.8 -> WEAKENING alert
    const weakH4: AnalysisResult = {
      ...bull,
      orderFlow: {
        deltas: [
          { time: t0 + 2700, buyVolume: 500, sellVolume: 600, delta: -100, cvd: -100, deltaRatio: -0.1, isExact: true },
        ],
        absorptions: [
          {
            id: "abs:bear:1",
            direction: "bearish",
            time: t0 + 2700,
            candleIndex: 0,
            price: 119,
            volumeRatio: 2.2,
            delta: 300,
            formedAt: t0 + 2700,
          },
        ],
        shocks: [],
      },
      swings: {
        internal: [
          {
            id: "sw:int:low",
            scope: "internal",
            type: "low",
            price: 120,
            pivotTime: t0 + 1800,
            pivotIndex: 2,
            formedAt: t0 + 2700,
            confirmIndex: 5,
            status: "active",
          },
        ],
        major: [],
      },
    };

    const closedAboveTp1 = evaluateTrackedTradeLifecycle(wickTp1, {
      candles15m: [makeBar(t0 + 2700, 114, 119, 113, 118)],
      h4Analysis: weakH4,
      d1Analysis: bull,
      currentPrice: 118,
      nowMs: (t0 + 2700) * 1000,
    });
    expect(closedAboveTp1.currentStopLoss).toBe(100);
    expect(closedAboveTp1.alerts.some((a) => a.code === "MOVE_SL_BE")).toBe(true);
    expect(closedAboveTp1.alerts.some((a) => a.code === "WEAKENING")).toBe(true);

    // Bar 4 hits TP2 (128) -> books 30% (remainingPct = 20), locks SL at TP1 (116), and trails to swing low 120!
    const hitTp2 = evaluateTrackedTradeLifecycle(closedAboveTp1, {
      candles15m: [makeBar(t0 + 3600, 118, 129, 117, 128)],
      h4Analysis: weakH4,
      d1Analysis: bull,
      currentPrice: 128,
      nowMs: (t0 + 3600) * 1000,
    });
    expect(hitTp2.tp2Hit).toBe(true);
    expect(hitTp2.remainingPct).toBe(20);
    expect(hitTp2.currentStopLoss).toBe(120); // Trailed past TP1 (116) to confirmed swing low (120)
    expect(hitTp2.alerts.some((a) => a.code === "TP2_HIT")).toBe(true);
    expect(hitTp2.alerts.some((a) => a.code === "TRAIL_SL")).toBe(true);

    // Re-evaluating with same candles is completely idempotent
    const repeat = evaluateTrackedTradeLifecycle(hitTp2, {
      candles15m: [makeBar(t0 + 3600, 118, 129, 117, 128)],
      h4Analysis: weakH4,
      d1Analysis: bull,
      currentPrice: 128,
      nowMs: (t0 + 3600) * 1000,
    });
    expect(repeat.realizedR).toBe(hitTp2.realizedR);
    expect(repeat.alerts.length).toBe(hitTp2.alerts.length);
  });

  it("computes accurate journal stats across closed, active, pending, and cancelled trades", () => {
    const trades: TrackedTrade[] = [
      makeTrade({ id: "t1", status: "closed", realizedR: 2.0 }),
      makeTrade({ id: "t2", status: "closed", realizedR: -1.0 }),
      makeTrade({ id: "t3", status: "closed", realizedR: 1.5 }),
      makeTrade({ id: "t4", status: "active", unrealizedR: 0.4 }),
      makeTrade({ id: "t5", status: "pending" }),
      makeTrade({ id: "t6", status: "cancelled" }),
      makeTrade({ id: "t7", status: "expired" }),
    ];

    const stats = computeJournalStats(trades);
    expect(stats.total).toBe(7);
    expect(stats.pending).toBe(1);
    expect(stats.active).toBe(1);
    expect(stats.closed).toBe(3);
    expect(stats.cancelledOrExpired).toBe(2);
    expect(stats.winRate).toBeCloseTo(2 / 3, 4);
    expect(stats.totalR).toBeCloseTo(2.5, 4);
    expect(stats.avgR).toBeCloseTo(2.5 / 3, 4);
    expect(stats.profitFactor).toBeCloseTo(3.5, 4);
    expect(stats.maxDrawdown).toBeCloseTo(1.0, 4);
  });
});
