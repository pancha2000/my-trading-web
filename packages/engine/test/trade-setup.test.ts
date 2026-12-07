import { describe, expect, it } from "vitest";
import {
  analyze,
  applyHtfAlignmentToTradeSetups,
  computeTradeSetupStats,
  DEFAULT_ENGINE_CONFIG,
  detectTradeSetups,
  IncrementalEngineSession,
  selectTradeSetups,
  type AnalysisResult,
  type Candle,
  type TradeSetupEngineInputs,
} from "../src/index.js";

function bar(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return {
    time: 1_700_000_000 + idx * 900,
    open,
    high,
    low,
    close,
    volume: 100,
  };
}

function at(candles: readonly Candle[], idx: number): Candle {
  const c = candles[idx];
  if (!c) throw new Error(`missing candle at ${String(idx)}`);
  return c;
}

function buildBaseInputs(candles: readonly Candle[]): TradeSetupEngineInputs {
  return {
    candles,
    atr: candles.map(() => 10),
    majorSwings: [],
    internalSwings: [],
    structureLabels: [],
    majorBreaks: [],
    internalBreaks: [],
    majorSweeps: [],
    internalSweeps: [],
    fvgs: [],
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
        id: "pd:base",
        high: 160,
        low: 90,
        equilibrium: 125,
        oteLow: 104.7,
        oteHigh: 116.6,
        legDirection: "bullish",
        startTime: candles[0]?.time ?? 0,
        formedAt: candles[0]?.time ?? 0,
        status: "active",
      },
    ],
    displacements: [],
  };
}

describe("trade setups (Phase 6e)", () => {
  it("computes long and short entry modes, ATR stop, TP1/TP2, min R:R filter, and score reasons", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116),
      bar(2, 116, 117, 108, 109), // Candle 2 trades into bullish OB [100, 110] inside discount (<125)
      bar(3, 109, 114, 107, 113), // Keeps pending -> fills at nearEdge (110)
      bar(4, 112, 115, 104, 114), // Fills midpoint 105 -> active
      bar(5, 114, 125, 113, 124), // Hits TP1 (120) after fill -> tp1
    ];

    const base = buildBaseInputs(candles);
    const inputs: TradeSetupEngineInputs = {
      ...base,
      majorBreaks: [
        {
          id: "brk:maj:1",
          type: "BOS",
          direction: "bullish",
          level: 130,
          pivotTime: at(candles, 0).time,
          breakTime: at(candles, 0).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(candles, 0).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "lsw:1",
          levelId: "lvl:eql",
          kind: "EQL",
          side: "low",
          level: 108,
          sweepPrice: 107.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:bull:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 100,
          bodyHigh: 110,
          wickLow: 99,
          wickHigh: 111,
          low: 100,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:tp1",
          type: "high",
          scope: "internal",
          price: 120,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:tp2",
          type: "high",
          scope: "internal",
          price: 140,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
      killZones: [
        {
          id: "kz:nyAm",
          kind: "nyAmKz",
          dayKey: 20231114,
          startTime: at(candles, 2).time,
          endTime: at(candles, 2).time,
          formedAt: at(candles, 2).time,
          closed: false,
        },
      ],
      displacements: [
        {
          id: "disp:bull:0",
          direction: "bullish",
          candleTime: at(candles, 0).time,
          candleIndex: 0,
          open: 100,
          high: 120,
          low: 100,
          close: 118,
          body: 18,
          range: 20,
          atr: 10,
          atrMultiple: 1.8,
          bodyRatio: 0.9,
          formedAt: at(candles, 1).time,
        },
      ],
    };

    // Midpoint entry = 105, SL = 100 - 0.1*10 = 99, risk = 6, TP1 = 120 (2.5R), TP2 = 140 (5.83R)
    const midSetups = detectTradeSetups(inputs, {
      setupEntryMode: "midpoint",
      setupMinRr: 2,
    });
    expect(midSetups).toHaveLength(1);
    const s = midSetups[0];
    if (!s) throw new Error("expected setup");
    expect(s.direction).toBe("long");
    expect(s.entry).toBeCloseTo(105);
    expect(s.stopLoss).toBeCloseTo(99);
    expect(s.tp1).toBe(120);
    expect(s.tp2).toBe(140);
    expect(s.rewardRisk).toBeCloseTo((140 - 105) / 6);
    expect(s.score).toBe(80); // Sweep(20) + ValidOB(20) + Discount(15) + KZ(15) + Disp(10)
    expect(s.reasons).toContain("Valid OB");
    expect(s.reasons).toContain("Sweep before entry");
    expect(s.reasons).toContain("Kill zone");
    expect(s.status).toBe("tp1");

    // Near edge entry = 110, SL = 99, risk = 11 -> TP1 120 is < 1R (11), so TP1 = 140 (~2.73R)
    const edgeSetups = detectTradeSetups(inputs, {
      setupEntryMode: "nearEdge",
      setupMinRr: 2,
    });
    expect(edgeSetups).toHaveLength(1);
    expect(edgeSetups[0]?.entry).toBe(110);
    expect(edgeSetups[0]?.tp1).toBe(140);

    // Filtered out if minRr exceeds realized R:R
    expect(
      detectTradeSetups(inputs, { setupEntryMode: "midpoint", setupMinRr: 7 })
    ).toHaveLength(0);

    // Causal HTF alignment bonus (+20 -> 100) only when HTF agrees
    const mockHtfAgree: AnalysisResult = {
      ...analyze([], DEFAULT_ENGINE_CONFIG),
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "htf:brk:1",
            type: "BOS",
            direction: "bullish",
            level: 120,
            pivotTime: at(candles, 0).time - 7200,
            breakTime: at(candles, 0).time - 3600,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: at(candles, 0).time - 3600, // closes on LTF before setup formedAt
            status: "active",
          },
        ],
      },
    };
    const aligned = applyHtfAlignmentToTradeSetups(
      midSetups,
      [{ htf: "1h", rawAnalysis: mockHtfAgree }],
      true
    );
    expect(aligned[0]?.htfAligned).toBe(true);
    expect(aligned[0]?.score).toBe(100);
    expect(aligned[0]?.reasons).toContain("HTF aligned");

    // When HTF overlay is off, HTF alignment is NOT counted
    const disabledHtf = applyHtfAlignmentToTradeSetups(
      midSetups,
      [{ htf: "1h", rawAnalysis: mockHtfAgree }],
      false
    );
    expect(disabledHtf[0]?.htfAligned).toBe(false);
    expect(disabledHtf[0]?.score).toBe(80);
  });

  it("enforces short setup in premium, conservative stop-first ordering, TP2 progression, 100-bar expiry, and stats", () => {
    const candles = [
      bar(0, 145, 148, 142, 146),
      bar(1, 146, 150, 144, 147),
      bar(2, 138, 146, 136, 139), // Short setup forms in premium (>125) touching FVG [140, 150]; entry = 145, SL = 151
      bar(3, 139, 147, 137, 141), // Bar 3 touches entry 145 -> active!
      bar(4, 140, 152, 125, 128), // Bar 4 touches BOTH SL (151) and TP1 (132)/TP2 (126) -> STOP FIRST -> stopped!
    ];

    const base = buildBaseInputs(candles);
    const shortInputs: TradeSetupEngineInputs = {
      ...base,
      majorBreaks: [
        {
          id: "brk:bear:1",
          type: "CHoCH",
          direction: "bearish",
          level: 135,
          pivotTime: at(candles, 0).time,
          breakTime: at(candles, 1).time,
          scope: "major",
          trendBefore: "bullish",
          trendAfter: "bearish",
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
      fvgs: [
        {
          id: "fvg:bear:1",
          direction: "bearish",
          initialLow: 140,
          initialHigh: 150,
          low: 140,
          high: 150,
          formedAt: at(candles, 1).time,
          formIndex: 1,
          startTime: at(candles, 1).time,
          status: "open",
        },
      ],
      internalSwings: [
        {
          id: "sw:low:tp1",
          type: "low",
          scope: "internal",
          price: 132,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:low:tp2",
          type: "low",
          scope: "internal",
          price: 126,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
    };

    const stoppedRes = detectTradeSetups(shortInputs, { setupMinRr: 2 });
    expect(stoppedRes).toHaveLength(1);
    expect(stoppedRes[0]).toMatchObject({
      direction: "short",
      entry: 145,
      stopLoss: 151,
      status: "stopped",
      filledAt: candles[3]?.time,
      stoppedAt: candles[4]?.time,
      realizedR: -1,
    });

    // Replace Bar 4 & Bar 5 so TP1 hits first then TP2
    const tpCandles = [
      ...candles.slice(0, 4),
      bar(4, 141, 142, 131, 133), // hits TP1 (132), not SL (151)
      bar(5, 133, 134, 125, 126), // hits TP2 (126)
    ];
    const tpRes = detectTradeSetups(
      {
        ...shortInputs,
        candles: tpCandles,
        atr: tpCandles.map(() => 10),
      },
      { setupMinRr: 2 }
    );
    expect(tpRes[0]).toMatchObject({
      status: "tp2",
      tp1At: tpCandles[4]?.time,
      tp2At: tpCandles[5]?.time,
      resolvedAt: tpCandles[5]?.time,
    });
    expect(tpRes[0]?.realizedR).toBeCloseTo((145 - 126) / 6);

    // Expiry after 100 candles without touching entry 145
    const noFillCandles: Candle[] = [...candles.slice(0, 3)];
    for (let idx = 3; idx <= 103; idx++) {
      noFillCandles.push(bar(idx, 138, 141, 136, 139)); // stays below entry 145
    }
    const at100 = detectTradeSetups(
      {
        ...shortInputs,
        candles: noFillCandles.slice(0, 103), // j - formIndex <= 100
        atr: noFillCandles.slice(0, 103).map(() => 10),
      },
      { setupMinRr: 2 }
    );
    expect(at100[0]?.status).toBe("pending");

    const after100 = detectTradeSetups(
      {
        ...shortInputs,
        candles: noFillCandles, // index 103 -> 103 - 2 = 101 > 100
        atr: noFillCandles.map(() => 10),
      },
      { setupMinRr: 2 }
    );
    expect(after100[0]).toMatchObject({
      status: "expired",
      expiredAt: noFillCandles[103]?.time,
      resolvedAt: noFillCandles[103]?.time,
    });

    // Stats computation across tp2, stopped, and expired
    const tpItem = tpRes[0];
    const stopItem = stoppedRes[0];
    const expItem = after100[0];
    if (!tpItem || !stopItem || !expItem) throw new Error("missing setups");
    const stats = computeTradeSetupStats([tpItem, stopItem, expItem]);
    expect(stats.total).toBe(3);
    expect(stats.resolved).toBe(2);
    expect(stats.wins).toBe(1);
    expect(stats.losses).toBe(1);
    expect(stats.expired).toBe(1);
    expect(stats.winRate).toBeCloseTo(0.5);
    expect(stats.averageR).toBeCloseTo((((145 - 126) / 6) - 1) / 2);
    expect(selectTradeSetups(tpRes, 5)).toHaveLength(1);
  });

  it("matches IncrementalEngineSession and satisfies no-look-ahead prefix invariance", () => {
    const candles: Candle[] = [];
    let price = 1000;
    for (let i = 0; i < 240; i++) {
      const wave =
        Math.sin(i / 6) * 40 + Math.cos(i / 17) * 90 + Math.sin(i / 2) * 15;
      const open = price;
      const close = 1000 + wave;
      const high = Math.max(open, close) + 12 + ((i * 23) % 10);
      const low = Math.min(open, close) - 12 - ((i * 29) % 10);
      candles.push(bar(i, open, high, low, close));
      price = close;
    }

    const config = { ...DEFAULT_ENGINE_CONFIG, setupMinRr: 1.5 };
    const full = analyze(candles, config);

    const session = new IncrementalEngineSession();
    let inc = session.reset(candles.slice(0, 120), config);
    for (let i = 120; i < candles.length; i++) {
      const c = candles[i];
      if (c) inc = session.append(c, config);
    }
    expect(inc.tradeSetups).toEqual(full.tradeSetups);

    for (const k of [40, 80, 120, 160, 200]) {
      const cutoff = at(candles, k).time;
      const prefix = analyze(candles.slice(0, k + 1), config);

      const expected = full.tradeSetups
        .filter((s) => s.formedAt <= cutoff)
        .map((s) => {
          const isExpired = s.expiredAt !== undefined && s.expiredAt <= cutoff;
          const isStopped = s.stoppedAt !== undefined && s.stoppedAt <= cutoff;
          const isTp2 = s.tp2At !== undefined && s.tp2At <= cutoff;
          const isTp1 = s.tp1At !== undefined && s.tp1At <= cutoff;
          const isFilled = s.filledAt !== undefined && s.filledAt <= cutoff;
          return {
            id: s.id,
            entry: s.entry,
            stopLoss: s.stopLoss,
            tp1: s.tp1,
            tp2: s.tp2,
            score: s.score,
            formedAt: s.formedAt,
            status: isExpired
              ? "expired"
              : isStopped
                ? "stopped"
                : isTp2
                  ? "tp2"
                  : isTp1
                    ? "tp1"
                    : isFilled
                      ? "active"
                      : "pending",
          };
        });

      const actual = prefix.tradeSetups.map((s) => ({
        id: s.id,
        entry: s.entry,
        stopLoss: s.stopLoss,
        tp1: s.tp1,
        tp2: s.tp2,
        score: s.score,
        formedAt: s.formedAt,
        status: s.status,
      }));
      expect(actual).toEqual(expected);
    }
  });
});
