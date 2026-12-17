import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  IncrementalEngineSession,
  QUALITY93B_STRATEGY_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  detectTradeSetupsWithDiagnostics,
  validateCandleSeriesQuality,
  type Candle,
  type EngineConfig,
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

function buildBlackoutFixture(options: {
  readonly shockOnBarIdx2?: boolean;
  readonly futureShockOnBarIdx4?: boolean;
}): TradeSetupEngineInputs {
  const bar0 = makeBar(0, 100, 106, 98, 105);
  const bar1 = makeBar(1, 101, 103, 99, 100);
  // Bar 2 optional huge TR >= 3.0 * 4 = 12 (normal bar TR = 7 < 12; shock bar TR = 16 >= 12)
  const bar2 = options.shockOnBarIdx2
    ? makeBar(2, 100, 115, 99, 106)
    : makeBar(2, 100, 107, 100, 106);
  const bar3 = makeBar(3, 101, 104.5, 99.5, 104); // Setup forms here at bar3.time!
  const bar4 = options.futureShockOnBarIdx4
    ? makeBar(4, 104, 140, 103, 120)
    : makeBar(4, 104, 121, 103.5, 119);
  const candles = [bar0, bar1, bar2, bar3, bar4];

  return {
    candles,
    atr: candles.map(() => 4),
    majorSwings: [
      {
        id: "sw:blk:tp",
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
        id: "brk:blk:bos",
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
        id: "swp:blk:low",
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
        id: "ob:blk:bull",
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
        id: "pd:blk:1",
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

describe("Prompt 19: Data Quality Validator & Shock / News Blackout Filter", () => {
  it("validates kline quality cleanly (insufficient history, gaps, duplicates, non-monotonic, halted flat runs)", () => {
    const clean600 = Array.from({ length: 600 }, (_, i) =>
      makeBar(i, 100, 102, 99, 101, 500)
    );
    const cleanReport = validateCandleSeriesQuality(clean600);
    expect(cleanReport.valid).toBe(true);
    expect(cleanReport.insufficientHistory).toBe(false);
    expect(cleanReport.gapCount).toBe(0);
    expect(cleanReport.duplicateCount).toBe(0);
    expect(cleanReport.nonMonotonicCount).toBe(0);
    expect(cleanReport.haltedOrFlat).toBe(false);

    // Insufficient history (< 500)
    const shortRes = validateCandleSeriesQuality(clean600.slice(0, 120));
    expect(shortRes.valid).toBe(false);
    expect(shortRes.insufficientHistory).toBe(true);
    expect(shortRes.issues.some((x) => x.startsWith("insufficient_history"))).toBe(true);

    // Gap + duplicate + non-monotonic detection
    const corrupted: Candle[] = [
      ...clean600.slice(0, 10),
      clean600[9] as Candle, // duplicate timestamp
      { ...(clean600[8] as Candle) }, // non-monotonic step backward
      makeBar(15, 100, 102, 99, 101, 500), // gap from 10 to 15
    ];
    const corruptRes = validateCandleSeriesQuality(corrupted, { minCandles: 10 });
    expect(corruptRes.valid).toBe(false);
    expect(corruptRes.duplicateCount).toBe(1);
    expect(corruptRes.nonMonotonicCount).toBe(1);
    expect(corruptRes.gapCount).toBeGreaterThanOrEqual(1);

    // Halted zero-volume / flat consecutive run (>= 5)
    const halted: Candle[] = Array.from({ length: 510 }, (_, i) =>
      i >= 500 ? makeBar(i, 100, 100, 100, 100, 0) : makeBar(i, 100, 102, 99, 101, 300)
    );
    const haltedRes = validateCandleSeriesQuality(halted);
    expect(haltedRes.valid).toBe(false);
    expect(haltedRes.haltedOrFlat).toBe(true);
    expect(haltedRes.maxConsecutiveZeroVolumeBars).toBe(10);
    expect(haltedRes.maxConsecutiveFlatBars).toBe(10);
  });

  it("defaults shock & news blackout fields to OFF/0 and suppresses setups causally when configured", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupShockBlackoutAtrMult).toBe(0);
    expect(DEFAULT_ENGINE_CONFIG.setupShockBlackoutBars).toBe(0);
    expect(DEFAULT_ENGINE_CONFIG.newsBlackoutWindowsUtc).toEqual([]);
    expect(DEFAULT_ENGINE_CONFIG.newsBlackoutMinutes).toBe(0);

    // Normal series + future spike at bar 4 must NOT block bar 3 setup
    const normalWithFutureSpike = buildBlackoutFixture({
      shockOnBarIdx2: false,
      futureShockOnBarIdx4: true,
    });
    const baseRes = detectTradeSetupsWithDiagnostics(normalWithFutureSpike, {
      setupStrictMode: true,
      setupUseHybridConfluence: false,
      setupShockBlackoutAtrMult: 3.0,
      setupShockBlackoutBars: 4,
    });
    expect(baseRes.setups.length).toBe(1);

    // Preceding shock candle at bar 2 (within 4 bars of bar 3) blocks bar 3 setup
    const priorShock = buildBlackoutFixture({ shockOnBarIdx2: true });
    const shockBlocked = detectTradeSetupsWithDiagnostics(priorShock, {
      setupStrictMode: true,
      setupUseHybridConfluence: false,
      setupShockBlackoutAtrMult: 3.0,
      setupShockBlackoutBars: 4,
    });
    expect(shockBlocked.setups.length).toBe(0);
    expect(shockBlocked.funnel.blockedByShock).toBeGreaterThanOrEqual(1);

    // News blackout window around bar 3 (bar3.time + 1800s within ±45m) blocks setup; outside window passes!
    const bar3Time = BASE_UTC + 3 * 900;
    const newsBlocked = detectTradeSetupsWithDiagnostics(normalWithFutureSpike, {
      setupStrictMode: true,
      setupUseHybridConfluence: false,
      newsBlackoutWindowsUtc: [bar3Time + 1800],
      newsBlackoutMinutes: 45,
    });
    expect(newsBlocked.setups.length).toBe(0);
    expect(newsBlocked.funnel.blockedByShock).toBeGreaterThanOrEqual(1);

    const newsClear = detectTradeSetupsWithDiagnostics(normalWithFutureSpike, {
      setupStrictMode: true,
      setupUseHybridConfluence: false,
      newsBlackoutWindowsUtc: [bar3Time + 3600],
      newsBlackoutMinutes: 30,
    });
    expect(newsClear.setups.length).toBe(1);
  });

  it("proves strict no-lookahead truncation equivalence for shock & news blackouts on real BTCUSDT candles", () => {
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const m15 = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const h1 = aggregateBars(m15, 4);
    const h1Step = TIMEFRAME_SECONDS["1h"];
    const eventTime = m15[400]?.time ?? 0;

    const cfg: EngineConfig = {
      ...QUALITY93B_STRATEGY_CONFIG,
      setupHtfMode: "score",
      setupMinScore: 0,
      setupMinRr: 1.5,
      setupRequireRejectionBody: false,
      setupShockBlackoutAtrMult: 2.5,
      setupShockBlackoutBars: 4,
      newsBlackoutWindowsUtc: [eventTime],
      newsBlackoutMinutes: 60,
    };

    const fullH1 = analyze(h1, cfg);
    const fullM15 = analyze(m15, cfg, undefined, {
      overlays: [{ htf: "1h", rawAnalysis: fullH1, candles: h1 }],
      enabled: true,
      mode: cfg.setupHtfMode,
    });
    expect(fullM15.tradeSetups.length).toBeGreaterThan(0);

    for (const cutoffIdx of [300, 500, 750]) {
      const cutoff = m15[cutoffIdx]?.time ?? 0;
      const prefixM15 = m15.slice(0, cutoffIdx + 1);
      const prefixH1 = h1.filter((c) => c.time + h1Step <= cutoff);
      const prefixH1Res = analyze(prefixH1, cfg);
      const prefixRes = analyze(prefixM15, cfg, undefined, {
        overlays: [{ htf: "1h", rawAnalysis: prefixH1Res, candles: prefixH1 }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });

      expect(
        prefixRes.tradeSetups.map((s) => ({
          id: s.id,
          formedAt: s.formedAt,
          entry: s.entry,
          stopLoss: s.stopLoss,
          tp1: s.tp1,
          score: s.score,
        }))
      ).toEqual(
        fullM15.tradeSetups
          .filter((s) => s.formedAt <= cutoff)
          .map((s) => ({
            id: s.id,
            formedAt: s.formedAt,
            entry: s.entry,
            stopLoss: s.stopLoss,
            tp1: s.tp1,
            score: s.score,
          }))
      );
    }

    const session = new IncrementalEngineSession();
    session.reset(m15, DEFAULT_ENGINE_CONFIG, {
      overlays: [{ htf: "1h", rawAnalysis: fullH1, candles: h1 }],
      enabled: true,
      mode: cfg.setupHtfMode,
    });
    expect(session.reconfig(cfg).tradeSetups).toEqual(fullM15.tradeSetups);
  });
});
