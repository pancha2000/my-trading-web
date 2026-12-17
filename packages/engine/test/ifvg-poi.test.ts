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
  stepSec = 900
): Candle {
  return {
    time: BASE_UTC + idx * stepSec,
    open,
    high,
    low,
    close,
    volume: 200,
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

describe("H9: IFVG as POI / Confluence (setupUseIfvgPoi & setupIfvgConfluenceScore)", () => {
  it("defaults setupUseIfvgPoi=false and setupIfvgConfluenceScore=0 with identical golden output", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupUseIfvgPoi).toBe(false);
    expect(DEFAULT_ENGINE_CONFIG.setupIfvgConfluenceScore).toBe(0);
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const res = analyze(candles, DEFAULT_ENGINE_CONFIG);
    for (const s of res.tradeSetups) {
      expect(s.poiKind).not.toBe("ifvg");
      expect(s.reasons).not.toContain("IFVG");
    }
  });

  it("uses causal IFVG as POI when setupUseIfvgPoi=true and honors mitigation/age bounds", () => {
    // bar 0: prior swing anchor
    // bar 1: bearish FVG inverted -> bullish IFVG [99, 102] formedAt = t1
    // bar 2: dips into [99, 102] (low=100) and closes bullish 103
    // bar 3: enters on open=103 and hits TP1=114
    const candles = [
      makeBar(0, 105, 106, 100, 101),
      makeBar(1, 98, 104, 98, 103.5),
      makeBar(2, 102.5, 103.5, 100.0, 103.0),
      makeBar(3, 103.0, 115.0, 102.5, 114.5),
    ];
    const t0 = candles[0]?.time ?? BASE_UTC;
    const t1 = candles[1]?.time ?? BASE_UTC;

    const baseInputs: TradeSetupEngineInputs = {
      candles,
      atr: candles.map(() => 4),
      majorSwings: [
        {
          id: "sw:ifvg:tp",
          scope: "major",
          type: "high",
          price: 114,
          pivotTime: t1,
          pivotIndex: 1,
          formedAt: t1,
          confirmIndex: 1,
          status: "active",
        },
      ],
      internalSwings: [],
      structureLabels: [],
      majorBreaks: [
        {
          id: "brk:ifvg:bos",
          type: "BOS",
          direction: "bullish",
          level: 103,
          pivotTime: t0,
          breakTime: t1,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: t1,
          status: "active",
        },
      ],
      internalBreaks: [],
      majorSweeps: [
        {
          id: "swp:ifvg:1",
          side: "low",
          level: 99,
          pivotTime: t0,
          sweepTime: t1,
          scope: "major",
          formedAt: t1,
        },
      ],
      internalSweeps: [],
      fvgs: [],
      ifvgs: [
        {
          id: "ifvg:bull:1",
          sourceFvgId: "fvg:bear:1",
          direction: "bullish",
          low: 99,
          high: 102,
          formedAt: t1,
          formIndex: 1,
          startTime: t1,
          status: "open",
          testCount: 0,
        },
      ],
      orderBlocks: [],
      breakers: [],
      liquidityLevels: [],
      liquiditySweeps: [],
      sessionLevels: [],
      sessionSweeps: [],
      killZones: [],
      inducements: [],
      premiumDiscount: [
        {
          id: "pd:ifvg:1",
          high: 120,
          low: 90,
          equilibrium: 105,
          oteLow: 96,
          oteHigh: 101.4,
          legDirection: "bullish",
          startTime: t0,
          formedAt: t0,
          status: "active",
        },
      ],
      displacements: [],
      srZones: [],
    };

    const offRes = detectTradeSetupsWithDiagnostics(baseInputs, {
      setupStrictMode: true,
      setupUseIfvgPoi: false,
      setupMinRr: 2,
    });
    expect(offRes.setups).toHaveLength(0);

    const onRes = detectTradeSetupsWithDiagnostics(baseInputs, {
      setupStrictMode: true,
      setupUseIfvgPoi: true,
      setupIfvgConfluenceScore: 10,
      setupMinRr: 2,
    });
    expect(onRes.setups).toHaveLength(1);
    expect(onRes.setups[0]?.poiKind).toBe("ifvg");
    expect(onRes.setups[0]?.poiId).toBe("ifvg:bull:1");
    expect(onRes.setups[0]?.reasons).toContain("IFVG");

    // Causal age cap rejects IFVG older than setupPoiMaxAgeBars when formed at index 0 & tested at index 3
    const agedCandles = [
      makeBar(0, 98, 104, 98, 103.5),
      makeBar(1, 104, 105, 103.5, 104.5), // stays above 102
      makeBar(2, 104.5, 105, 103.5, 104.0), // stays above 102
      makeBar(3, 102.5, 103.5, 100.0, 103.0),
      makeBar(4, 103.0, 115.0, 102.5, 114.5),
    ];
    const agedRes = detectTradeSetupsWithDiagnostics(
      {
        ...baseInputs,
        candles: agedCandles,
        atr: agedCandles.map(() => 4),
        majorSweeps: [
          {
            id: "swp:aged:1",
            side: "low",
            level: 99,
            pivotTime: agedCandles[0]?.time ?? BASE_UTC,
            sweepTime: agedCandles[2]?.time ?? BASE_UTC,
            scope: "major",
            formedAt: agedCandles[2]?.time ?? BASE_UTC,
          },
        ],
        ifvgs: [
          {
            id: "ifvg:aged:1",
            sourceFvgId: "fvg:bear:aged",
            direction: "bullish",
            low: 99,
            high: 102,
            formedAt: agedCandles[0]?.time ?? BASE_UTC,
            formIndex: 0,
            startTime: agedCandles[0]?.time ?? BASE_UTC,
            status: "open",
            testCount: 0,
          },
        ],
      },
      {
        setupStrictMode: true,
        setupUseIfvgPoi: true,
        setupPoiMaxAgeBars: 2, // 3 - 0 = 3 > 2 -> excluded
        setupMinRr: 2,
      }
    );
    expect(agedRes.setups).toHaveLength(0);

    // Causal mitigation cap: bar 1 dips to 99.5 (mitigates 2.5/3.0 = 83% > 70% cap) -> bar 2 skipped
    const mitigatedCandles = [
      makeBar(0, 98, 104, 98, 103.5),
      makeBar(1, 101.0, 102.0, 99.5, 99.6), // mitigates >70% without close <99
      makeBar(2, 99.4, 100.5, 99.1, 100.2),
      makeBar(3, 100.2, 115.0, 100.0, 114.5),
    ];
    const mitigatedRes = detectTradeSetupsWithDiagnostics(
      {
        ...baseInputs,
        candles: mitigatedCandles,
        majorBreaks: [
          {
            id: "brk:mit:1",
            type: "BOS",
            direction: "bullish",
            level: 103,
            pivotTime: mitigatedCandles[0]?.time ?? BASE_UTC,
            breakTime: mitigatedCandles[0]?.time ?? BASE_UTC,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: mitigatedCandles[0]?.time ?? BASE_UTC,
            status: "active",
          },
        ],
        majorSweeps: [
          {
            id: "swp:mit:1",
            side: "low",
            level: 99,
            pivotTime: mitigatedCandles[0]?.time ?? BASE_UTC,
            sweepTime: mitigatedCandles[1]?.time ?? BASE_UTC,
            scope: "major",
            formedAt: mitigatedCandles[1]?.time ?? BASE_UTC,
          },
        ],
        ifvgs: [
          {
            id: "ifvg:mit:1",
            sourceFvgId: "fvg:bear:mit",
            direction: "bullish",
            low: 99,
            high: 102,
            formedAt: mitigatedCandles[0]?.time ?? BASE_UTC,
            formIndex: 0,
            startTime: mitigatedCandles[0]?.time ?? BASE_UTC,
            status: "open",
            testCount: 0,
          },
        ],
      },
      {
        setupStrictMode: true,
        setupUseIfvgPoi: true,
        setupFvgMaxMitigationPct: 0.7,
        setupMinRr: 2,
      }
    );
    expect(mitigatedRes.setups).toHaveLength(0);
  });

  it("adds +setupIfvgConfluenceScore cleanly when an active causal IFVG overlaps an OB POI", () => {
    const candles = [
      makeBar(0, 105, 106, 100, 101),
      makeBar(1, 98, 104, 98, 103.5),
      makeBar(2, 102.5, 103.5, 100.0, 103.0),
      makeBar(3, 103.0, 115.0, 102.5, 114.5),
    ];
    const t0 = candles[0]?.time ?? BASE_UTC;
    const t1 = candles[1]?.time ?? BASE_UTC;

    const inputs: TradeSetupEngineInputs = {
      candles,
      atr: candles.map(() => 4),
      majorSwings: [
        {
          id: "sw:conf:tp",
          scope: "major",
          type: "high",
          price: 114,
          pivotTime: t1,
          pivotIndex: 1,
          formedAt: t1,
          confirmIndex: 1,
          status: "active",
        },
      ],
      internalSwings: [],
      structureLabels: [],
      majorBreaks: [
        {
          id: "brk:conf:1",
          type: "BOS",
          direction: "bullish",
          level: 103,
          pivotTime: t0,
          breakTime: t1,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: t1,
          status: "active",
        },
      ],
      internalBreaks: [],
      majorSweeps: [
        {
          id: "swp:conf:1",
          side: "low",
          level: 99,
          pivotTime: t0,
          sweepTime: t1,
          scope: "major",
          formedAt: t1,
        },
      ],
      internalSweeps: [],
      fvgs: [],
      ifvgs: [
        {
          id: "ifvg:overlap:1",
          sourceFvgId: "fvg:bear:ov",
          direction: "bullish",
          low: 99.5,
          high: 102.5,
          formedAt: t1,
          formIndex: 1,
          startTime: t1,
          status: "open",
          testCount: 0,
        },
      ],
      orderBlocks: [
        {
          id: "ob:conf:1",
          direction: "bullish",
          scope: "major",
          originTime: t1,
          obTime: t1,
          startTime: t1,
          bodyLow: 99,
          bodyHigh: 102,
          wickLow: 99,
          wickHigh: 102,
          low: 99,
          high: 102,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: t1,
          formIndex: 1,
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
          id: "pd:conf:1",
          high: 120,
          low: 90,
          equilibrium: 105,
          oteLow: 96,
          oteHigh: 101.4,
          legDirection: "bullish",
          startTime: t0,
          formedAt: t0,
          status: "active",
        },
      ],
      displacements: [],
      srZones: [],
    };

    const base = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMinRr: 2,
      setupIfvgConfluenceScore: 0,
    });
    const boosted = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupMinRr: 2,
      setupIfvgConfluenceScore: 15,
    });

    expect(base.setups).toHaveLength(1);
    expect(boosted.setups).toHaveLength(1);
    expect((boosted.setups[0]?.score ?? 0) - (base.setups[0]?.score ?? 0)).toBe(15);
    expect(boosted.setups[0]?.reasons).toContain("IFVG");
  });

  it("proves strict no-lookahead truncation equivalence for IFVG POI & confluence on 1,000 real BTCUSDT candles", () => {
    const fixturePath = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
    const candles = JSON.parse(readFileSync(fixturePath, "utf-8")) as Candle[];
    const htfCandles = aggregateBars(candles, 4);
    const htfStep = TIMEFRAME_SECONDS["1h"];
    const fullHtf = analyze(htfCandles, QUALITY93B_STRATEGY_CONFIG);

    const cfg: EngineConfig = {
      ...QUALITY93B_STRATEGY_CONFIG,
      setupMinScore: 0,
      setupMinRr: 1.5,
      setupUseIfvgPoi: true,
      setupIfvgConfluenceScore: 15,
    };

    const fullRes = analyze(candles, cfg, undefined, {
      overlays: [{ htf: "1h", rawAnalysis: fullHtf }],
      enabled: true,
      mode: cfg.setupHtfMode,
    });

    for (const k of [250, 500, 750, 950]) {
      const cutoff = candles[k]?.time ?? 0;
      const prefixCandles = candles.slice(0, k + 1);
      const closedHtf = htfCandles.filter((hc) => hc.time + htfStep <= cutoff);
      const prefixHtf = analyze(closedHtf, cfg);
      const prefixRes = analyze(prefixCandles, cfg, undefined, {
        overlays: [{ htf: "1h", rawAnalysis: prefixHtf }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });

      expect(
        prefixRes.tradeSetups.map((s) => ({
          id: s.id,
          poiKind: s.poiKind,
          score: s.score,
          formedAt: s.formedAt,
          entry: s.entry,
          stopLoss: s.stopLoss,
          tp1: s.tp1,
        }))
      ).toEqual(
        fullRes.tradeSetups
          .filter((s) => s.formedAt <= cutoff)
          .map((s) => ({
            id: s.id,
            poiKind: s.poiKind,
            score: s.score,
            formedAt: s.formedAt,
            entry: s.entry,
            stopLoss: s.stopLoss,
            tp1: s.tp1,
          }))
      );
    }

    const session = new IncrementalEngineSession();
    session.reset(candles, DEFAULT_ENGINE_CONFIG, {
      overlays: [{ htf: "1h", rawAnalysis: fullHtf }],
      enabled: true,
      mode: cfg.setupHtfMode,
    });
    const reconfigRes = session.reconfig(cfg);
    expect(reconfigRes.tradeSetups).toEqual(fullRes.tradeSetups);
  });
});
