import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ENGINE_CONFIG,
  IncrementalEngineSession,
  QUALITY93B_STRATEGY_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  computeVolumeProfileWindow,
  detectTradeSetupsWithDiagnostics,
  extractVolumeProfileHvnZones,
  type Candle,
  type EngineConfig,
  type TradeSetupEngineInputs,
} from "../src/index.js";

const BASE_UTC = 1_700_006_400;

function makeVolBar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 200,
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

function buildLongPoiFixture(options: {
  readonly priorBars?: readonly Candle[];
  readonly rejectionVolume: number;
  readonly targetPrice?: number;
  readonly futureShockVolume?: number;
}): TradeSetupEngineInputs {
  // 22 baseline bars so SMA(20) is well-defined before rejection at bar 23 (t23).
  const prior =
    options.priorBars ??
    Array.from({ length: 20 }, (_, i) =>
      makeVolBar(i, 106, 108, 105, 106.5, 200)
    );
  const baseCount = prior.length;
  const barTrig = makeVolBar(baseCount, 100, 106, 98, 105, 200);
  const barOb = makeVolBar(baseCount + 1, 101, 103, 99, 100, 200);
  const barBreak = makeVolBar(baseCount + 2, 100, 107, 100, 106, 200);
  const barRej = makeVolBar(
    baseCount + 3,
    102,
    103.5,
    100,
    103,
    options.rejectionVolume
  );
  const barFill = makeVolBar(
    baseCount + 4,
    103,
    120,
    102.5,
    118,
    options.futureShockVolume ?? 200
  );
  const candles = [...prior, barTrig, barOb, barBreak, barRej, barFill];
  const tTrig = barTrig.time;
  const tOb = barOb.time;
  const tBreak = barBreak.time;
  const tpPrice = options.targetPrice ?? 120;

  return {
    candles,
    atr: candles.map(() => 4),
    majorSwings: [
      {
        id: "sw:vol:tp",
        scope: "major",
        type: "high",
        price: tpPrice,
        pivotTime: tBreak,
        pivotIndex: baseCount + 2,
        formedAt: tBreak,
        confirmIndex: baseCount + 2,
        status: "active",
      },
    ],
    internalSwings: [],
    structureLabels: [],
    majorBreaks: [
      {
        id: "brk:vol:bos",
        type: "BOS",
        direction: "bullish",
        level: 105.5,
        pivotTime: tTrig,
        breakTime: tBreak,
        scope: "major",
        trendBefore: "none",
        trendAfter: "bullish",
        formedAt: tBreak,
        status: "active",
      },
    ],
    internalBreaks: [],
    majorSweeps: [
      {
        id: "swp:vol:low",
        side: "low",
        level: 99,
        pivotTime: tTrig,
        sweepTime: tTrig,
        scope: "major",
        formedAt: tTrig,
      },
    ],
    internalSweeps: [],
    fvgs: [],
    ifvgs: [],
    orderBlocks: [
      {
        id: "ob:vol:bull",
        direction: "bullish",
        scope: "major",
        originTime: tOb,
        obTime: tOb,
        startTime: tOb,
        bodyLow: 100,
        bodyHigh: 102,
        wickLow: 99,
        wickHigh: 103,
        low: 100,
        high: 102,
        quality: "valid",
        status: "active",
        testCount: 0,
        formedAt: tBreak,
        formIndex: baseCount + 2,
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
        id: "pd:vol:1",
        high: 120,
        low: 98,
        equilibrium: 109,
        oteLow: 100,
        oteHigh: 105,
        legDirection: "bullish",
        startTime: tTrig,
        formedAt: tBreak,
        status: "active",
      },
    ],
    displacements: [],
    srZones: [],
  };
}

describe("H10 & H11: Relative Volume Gate & Causal Volume Profile Setup Inputs", () => {
  it("defaults setupMinRelVolume=0, setupVpConfluence=false, setupVpConfluenceScore=0, and setupAvoidLowVolumeNodeTp=false without altering default behavior", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupMinRelVolume).toBe(0);
    expect(DEFAULT_ENGINE_CONFIG.setupVpConfluence).toBe(false);
    expect(DEFAULT_ENGINE_CONFIG.setupVpConfluenceScore).toBe(0);
    expect(DEFAULT_ENGINE_CONFIG.setupAvoidLowVolumeNodeTp).toBe(false);

    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const res = analyze(candles, DEFAULT_ENGINE_CONFIG);
    for (const s of res.tradeSetups) {
      expect(s.reasons).not.toContain("VP POC/HVN");
    }
  });

  it("enforces setupMinRelVolume >= K * SMA(20) strictly on closed bars ending at formedAt (H10)", () => {
    // 23 prior bars with vol=200 + rejection bar (index 23) with vol=220 -> SMA(20) = (19*200 + 220)/20 = 201 -> ratio = 1.0945
    // Boosted rejection bar vol=500 -> SMA(20) = (19*200 + 500)/20 = 215 -> ratio = 2.325 >= 1.5
    const weakVolInputs = buildLongPoiFixture({
      rejectionVolume: 220,
      futureShockVolume: 500_000, // Future bar huge spike must never affect formedAt
    });
    const strongVolInputs = buildLongPoiFixture({
      rejectionVolume: 500,
    });

    const offRes = detectTradeSetupsWithDiagnostics(weakVolInputs, {
      setupUseHybridConfluence: false,
      setupMinRelVolume: 0,
    });
    expect(offRes.setups.length).toBe(1);

    const filteredOut = detectTradeSetupsWithDiagnostics(weakVolInputs, {
      setupUseHybridConfluence: false,
      setupMinRelVolume: 1.5,
    });
    expect(filteredOut.setups.length).toBe(0);
    expect(filteredOut.funnel.failedRejection).toBeGreaterThanOrEqual(1);

    const passedRes = detectTradeSetupsWithDiagnostics(strongVolInputs, {
      setupUseHybridConfluence: false,
      setupMinRelVolume: 1.5,
    });
    expect(passedRes.setups.length).toBe(1);
  });

  it("awards causal VP POC/HVN confluence score when setupVpConfluence is enabled (H11)", () => {
    // Concentrate historical volume right around POI [100, 102] so POC/HVN overlaps POI cleanly
    const prior = Array.from({ length: 20 }, (_, i) =>
      makeVolBar(i, 100.5, 102.0, 100.0, 101.2, i % 2 === 0 ? 900 : 1200)
    );
    const inputs = buildLongPoiFixture({
      priorBars: prior,
      rejectionVolume: 200,
      targetPrice: 120,
    });

    const baseRes = detectTradeSetupsWithDiagnostics(inputs, {
      setupUseHybridConfluence: false,
      setupVpConfluence: false,
      vpLookbackCandles: 30,
      vpBins: 24,
    });
    expect(baseRes.setups.length).toBe(1);
    const baseSetup = baseRes.setups[0];
    expect(baseSetup).toBeDefined();
    expect(baseSetup?.hasVpConfluence).toBe(false);
    expect(baseSetup?.reasons).not.toContain("VP POC/HVN");

    const vpDefaultBonusRes = detectTradeSetupsWithDiagnostics(inputs, {
      setupUseHybridConfluence: false,
      setupVpConfluence: true,
      vpLookbackCandles: 30,
      vpBins: 24,
    });
    expect(vpDefaultBonusRes.setups.length).toBe(1);
    const bonusSetup = vpDefaultBonusRes.setups[0];
    expect(bonusSetup?.hasVpConfluence).toBe(true);
    expect(bonusSetup?.reasons).toContain("VP POC/HVN");
    expect(bonusSetup?.score).toBe(Math.min(100, (baseSetup?.score ?? 0) + 10));

    const customBonusRes = detectTradeSetupsWithDiagnostics(inputs, {
      setupUseHybridConfluence: false,
      setupVpConfluence: true,
      setupVpConfluenceScore: 15,
      vpLookbackCandles: 30,
      vpBins: 24,
    });
    expect(customBonusRes.setups[0]?.score).toBe(
      Math.min(100, (baseSetup?.score ?? 0) + 15)
    );
  });

  it("caps TP1 before an intervening HVN wall or rejects setup if pre-HVN R:R < minRr (setupAvoidLowVolumeNodeTp)", () => {
    // Entry is 103, stopAnchor 99 - 0.1*4 = 98.6 -> risk = 4.4. Min 2R TP >= 111.8.
    // Case A: Heavy volume wall clustered around [113, 115] BEFORE structural TP 120.
    // Expect TP1 to snap to front edge of that HVN wall (~112..113.5, well before 120) since R:R >= 2.0!
    const wallAt114Prior: Candle[] = [
      makeVolBar(0, 99, 116, 98, 101, 50), // Establishes VP span [98, 116]
      ...Array.from({ length: 19 }, (_, idx) =>
        makeVolBar(idx + 1, 113.2, 115.2, 113.0, 114.8, 2500)
      ),
    ];
    const snapInputs = buildLongPoiFixture({
      priorBars: wallAt114Prior,
      rejectionVolume: 200,
      targetPrice: 120,
    });

    const snapOff = detectTradeSetupsWithDiagnostics(snapInputs, {
      setupUseHybridConfluence: false,
      setupAvoidLowVolumeNodeTp: false,
      vpLookbackCandles: 30,
      vpBins: 24,
    });
    expect(snapOff.setups[0]?.tp1).toBe(120);

    const snapOn = detectTradeSetupsWithDiagnostics(snapInputs, {
      setupUseHybridConfluence: false,
      setupAvoidLowVolumeNodeTp: true,
      vpLookbackCandles: 30,
      vpBins: 24,
    });
    expect(snapOn.setups.length).toBe(1);
    const snappedSetup = snapOn.setups[0];
    expect(snappedSetup).toBeDefined();
    expect(snappedSetup?.tp1).toBeLessThan(114);
    expect(snappedSetup?.tp1Rr).toBeGreaterThanOrEqual(2);

    // Case B: Heavy volume wall right at [106, 108] (< 111.8 = 2R) blocking TP 120 -> must reject!
    const wallAt107Prior: Candle[] = [
      makeVolBar(0, 99, 116, 98, 101, 50),
      ...Array.from({ length: 19 }, (_, idx) =>
        makeVolBar(idx + 1, 106.2, 108.0, 106.0, 107.6, 2500)
      ),
    ];
    const rejectInputs = buildLongPoiFixture({
      priorBars: wallAt107Prior,
      rejectionVolume: 200,
      targetPrice: 120,
    });
    const rejectRes = detectTradeSetupsWithDiagnostics(rejectInputs, {
      setupUseHybridConfluence: false,
      setupAvoidLowVolumeNodeTp: true,
      vpLookbackCandles: 30,
      vpBins: 24,
    });
    expect(rejectRes.setups.length).toBe(0);
    expect(rejectRes.funnel.noTargetOrLowRr).toBeGreaterThanOrEqual(1);
  });

  it("proves strict no-lookahead truncation equivalence for setupMinRelVolume, setupVpConfluence, and setupAvoidLowVolumeNodeTp on real BTCUSDT candles", () => {
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const m15 = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const h1 = aggregateBars(m15, 4);
    const h1Step = TIMEFRAME_SECONDS["1h"];

    const cfg: EngineConfig = {
      ...QUALITY93B_STRATEGY_CONFIG,
      setupHtfMode: "score",
      setupMinScore: 0,
      setupMinRr: 1.5,
      setupRequireRejectionBody: false,
      setupMinRelVolume: 0.8,
      setupVpConfluence: true,
      setupVpConfluenceScore: 15,
      setupAvoidLowVolumeNodeTp: true,
    };

    const fullH1Analysis = analyze(h1, cfg);
    const fullM15 = analyze(m15, cfg, undefined, {
      overlays: [{ htf: "1h", rawAnalysis: fullH1Analysis, candles: h1 }],
      enabled: true,
      mode: cfg.setupHtfMode,
    });

    expect(fullM15.tradeSetups.length).toBeGreaterThan(0);

    for (const cutoffIdx of [350, 550, 750, 950]) {
      const cutoff = m15[cutoffIdx]?.time ?? 0;
      const m15Prefix = m15.slice(0, cutoffIdx + 1);
      const h1Prefix = h1.filter((c) => c.time + h1Step <= cutoff);
      const h1PrefixAnalysis = analyze(h1Prefix, cfg);
      const prefixRes = analyze(m15Prefix, cfg, undefined, {
        overlays: [{ htf: "1h", rawAnalysis: h1PrefixAnalysis, candles: h1Prefix }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });

      expect(
        prefixRes.tradeSetups.map((s) => ({
          id: s.id,
          entry: s.entry,
          stopLoss: s.stopLoss,
          tp1: s.tp1,
          score: s.score,
          hasVpConfluence: s.hasVpConfluence,
          reasons: s.reasons,
          formedAt: s.formedAt,
        }))
      ).toEqual(
        fullM15.tradeSetups
          .filter((s) => s.formedAt <= cutoff)
          .map((s) => ({
            id: s.id,
            entry: s.entry,
            stopLoss: s.stopLoss,
            tp1: s.tp1,
            score: s.score,
            hasVpConfluence: s.hasVpConfluence,
            reasons: s.reasons,
            formedAt: s.formedAt,
          }))
      );
    }

    for (const expected of fullM15.tradeSetups.slice(0, 6)) {
      const m15Prefix = m15.slice(0, expected.formIndex + 1);
      const vpFullAtForm = computeVolumeProfileWindow(
        m15,
        expected.formIndex,
        cfg.vpLookbackCandles,
        cfg.vpBins
      );
      const vpTruncAtForm = computeVolumeProfileWindow(
        m15Prefix,
        m15Prefix.length - 1,
        cfg.vpLookbackCandles,
        cfg.vpBins
      );
      expect(vpTruncAtForm).toEqual(vpFullAtForm);
      expect(extractVolumeProfileHvnZones(vpTruncAtForm)).toEqual(
        extractVolumeProfileHvnZones(vpFullAtForm)
      );
    }

    // Also verify IncrementalEngineSession reconfig toggles flags cleanly
    const session = new IncrementalEngineSession();
    session.reset(m15, DEFAULT_ENGINE_CONFIG, {
      overlays: [{ htf: "1h", rawAnalysis: fullH1Analysis, candles: h1 }],
      enabled: true,
      mode: cfg.setupHtfMode,
    });
    const reconfigRes = session.reconfig(cfg);
    expect(reconfigRes.tradeSetups).toEqual(fullM15.tradeSetups);
  });
});
