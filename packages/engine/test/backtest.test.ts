import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  runBacktest,
  runBacktestSuite,
  type Candle,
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
      requireHtfOptions: [false, true],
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
      requireHtf: false,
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
});
