import { describe, expect, it } from "vitest";
import fixtureCandles from "./fixtures/btcusdt-15m-1000.json" with { type: "json" };
import {
  analyze,
  DEFAULT_ENGINE_CONFIG,
  type Candle,
} from "../src/index.js";

const candles = fixtureCandles as readonly Candle[];

describe("BTCUSDT 15m 1000-candle golden snapshot & real-data causality", () => {
  it("matches deterministic golden summary snapshot", () => {
    const res = analyze(candles, DEFAULT_ENGINE_CONFIG);

    const summary = {
      candleCount: candles.length,
      lastClosedTime: res.lastClosedTime,
      lastAtr: Number((res.atr[res.atr.length - 1] ?? 0).toFixed(4)),
      internalSwings: res.swings.internal.length,
      majorSwings: res.swings.major.length,
      structureTrend: res.structure.trend,
      structureLabels: res.structure.labels.length,
      internalBreaks: res.structureBreaks.internal.length,
      majorBreaks: res.structureBreaks.major.length,
      srZones: res.srZones.length,
      fvgs: res.fvgs.length,
      internalObs: res.orderBlocks.internal.length,
      majorObs: res.orderBlocks.major.length,
      liquidityLevels: res.liquidity.levels.length,
      liquiditySweeps: res.liquidity.sweeps.length,
      pdRanges: res.premiumDiscount.length,
    };

    expect(summary).toMatchInlineSnapshot(`
      {
        "candleCount": 1000,
        "fvgs": 159,
        "internalBreaks": 55,
        "internalObs": 54,
        "internalSwings": 196,
        "lastAtr": 194.1958,
        "lastClosedTime": 1796127300,
        "liquidityLevels": 25,
        "liquiditySweeps": 16,
        "majorBreaks": 23,
        "majorObs": 23,
        "majorSwings": 63,
        "pdRanges": 62,
        "srZones": 17,
        "structureLabels": 53,
        "structureTrend": "bullish",
      }
    `);
  });

  it("satisfies no-look-ahead property on real 1000-candle BTCUSDT 15m data", () => {
    const full = analyze(candles, DEFAULT_ENGINE_CONFIG);
    const checkpoints = [120, 250, 480, 720, 950];

    for (const k of checkpoints) {
      const cutoff = candles[k]?.time ?? 0;
      const prefix = analyze(candles.slice(0, k + 1), DEFAULT_ENGINE_CONFIG);

      expect(prefix.swings.internal).toEqual(
        full.swings.internal.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.swings.major).toEqual(
        full.swings.major.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.structureBreaks.internal).toEqual(
        full.structureBreaks.internal.filter((b) => b.formedAt <= cutoff)
      );
      expect(prefix.structureBreaks.major).toEqual(
        full.structureBreaks.major.filter((b) => b.formedAt <= cutoff)
      );
      expect(prefix.liquidity.sweeps).toEqual(
        full.liquidity.sweeps.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.fvgs.map((f) => f.id)).toEqual(
        full.fvgs.filter((f) => f.formedAt <= cutoff).map((f) => f.id)
      );
      expect(prefix.orderBlocks.major.map((o) => o.id)).toEqual(
        full.orderBlocks.major
          .filter((o) => o.formedAt <= cutoff)
          .map((o) => o.id)
      );
      expect(prefix.ifvgs.map((z) => z.id)).toEqual(
        full.ifvgs.filter((z) => z.formedAt <= cutoff).map((z) => z.id)
      );
      expect(prefix.breakers.major.map((b) => b.id)).toEqual(
        full.breakers.major
          .filter((b) => b.formedAt <= cutoff)
          .map((b) => b.id)
      );
      expect(prefix.sessions.sweeps).toEqual(
        full.sessions.sweeps.filter((s) => s.formedAt <= cutoff)
      );
      expect(prefix.sessions.levels.map((l) => l.id)).toEqual(
        full.sessions.levels
          .filter((l) => l.formedAt <= cutoff)
          .map((l) => l.id)
      );
      expect(prefix.displacements).toEqual(
        full.displacements.filter((d) => d.formedAt <= cutoff)
      );
      expect(prefix.inducements.map((idm) => idm.id)).toEqual(
        full.inducements
          .filter((idm) => idm.formedAt <= cutoff)
          .map((idm) => idm.id)
      );
      expect(prefix.tradeSetups.map((s) => s.id)).toEqual(
        full.tradeSetups
          .filter((s) => s.formedAt <= cutoff)
          .map((s) => s.id)
      );
    }
  });
});
