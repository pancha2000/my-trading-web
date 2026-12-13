import { describe, expect, it } from "vitest";
import {
  analyze,
  applyHtfAlignmentToTradeSetups,
  computeTradeNetR,
  computeTradeSetupStats,
  DEFAULT_ENGINE_CONFIG,
  detectTradeSetups,
  detectTradeSetupsWithDiagnostics,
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
      setupStrictMode: false,
      setupExitMode: "partialBe",
      setupEntryMode: "midpoint",
      setupUseHybridConfluence: false,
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
    expect(s.score).toBe(90); // Sweep(20) + ValidOB(20) + Discount(15) + KZ(15) + Disp(10) + OTE(10)
    expect(s.reasons).toContain("OTE 62-79%");
    expect(s.reasons).toContain("Valid OB");
    expect(s.reasons).toContain("Sweep before entry");
    expect(s.reasons).toContain("Kill zone");
    expect(s.status).toBe("tp1");

    // Near edge entry = 110, SL = 99, risk = 11 -> TP1 120 is < 1R (11), so TP1 = 140 (~2.73R)
    const edgeSetups = detectTradeSetups(inputs, {
      setupStrictMode: false,
      setupEntryMode: "nearEdge",
      setupMinRr: 2,
    });
    expect(edgeSetups).toHaveLength(1);
    expect(edgeSetups[0]?.entry).toBe(110);
    expect(edgeSetups[0]?.tp1).toBe(140);

    // Filtered out if minRr exceeds realized R:R
    expect(
      detectTradeSetups(inputs, {
        setupStrictMode: false,
        setupEntryMode: "midpoint",
        setupMinRr: 7,
      })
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
    expect(disabledHtf[0]?.score).toBe(90);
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

    const stoppedRes = detectTradeSetups(shortInputs, {
      setupStrictMode: false,
      setupExitMode: "partialBe",
      setupMinRr: 2,
    });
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
      { setupStrictMode: false, setupExitMode: "partialBe", setupMinRr: 2 }
    );
    expect(tpRes[0]).toMatchObject({
      status: "tp2",
      tp1At: tpCandles[4]?.time,
      tp2At: tpCandles[5]?.time,
      resolvedAt: tpCandles[5]?.time,
    });
    expect(tpRes[0]?.realizedR).toBeCloseTo(
      0.5 * ((145 - 132) / 6) + 0.5 * ((145 - 126) / 6)
    );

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
      { setupStrictMode: false, setupMinRr: 2 }
    );
    expect(at100[0]?.status).toBe("pending");

    const after100 = detectTradeSetups(
      {
        ...shortInputs,
        candles: noFillCandles, // index 103 -> 103 - 2 = 101 > 100
        atr: noFillCandles.map(() => 10),
      },
      { setupStrictMode: false, setupMinRr: 2 }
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
    expect(stats.averageR).toBeCloseTo(
      ((0.5 * ((145 - 132) / 6) + 0.5 * ((145 - 126) / 6)) - 1) / 2
    );
    // By default, selectTradeSetups shows active/pending only (no historical resolved setups)
    expect(selectTradeSetups(tpRes, 5)).toHaveLength(0);
    expect(selectTradeSetups(tpRes, 5, true)).toHaveLength(1);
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

  it("skips tiny risk setups (< 0.002 * entry), records realizedR on tp1->sl and -1R on stopped, and enforces Safe DCA rules", () => {
    // 1. Tiny risk (< 0.002 * entry) must skip setup generation
    const highPriceCandles = [
      bar(0, 50000, 50010, 49990, 50005),
      bar(1, 50005, 50010, 49992, 50002),
      bar(2, 50002, 50004, 49996, 49998), // touches tight OB [49995, 50000]
      bar(3, 49998, 50300, 49997, 50250),
    ];
    const tinyInputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(highPriceCandles),
      atr: highPriceCandles.map(() => 5), // SL buffer = 0.5 -> entry 49997.5, sl 49994.5 => risk 3 < 0.002 * 49997.5 (99.995)
      premiumDiscount: [
        {
          id: "pd:hi",
          high: 50500,
          low: 49900,
          equilibrium: 50200,
          oteLow: 50026,
          oteHigh: 50128,
          legDirection: "bullish",
          startTime: at(highPriceCandles, 0).time,
          formedAt: at(highPriceCandles, 0).time,
          status: "active",
        },
      ],
      majorBreaks: [
        {
          id: "brk:hi",
          type: "BOS",
          direction: "bullish",
          level: 50100,
          pivotTime: at(highPriceCandles, 0).time,
          breakTime: at(highPriceCandles, 0).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(highPriceCandles, 0).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:hi",
          levelId: "lvl:hi",
          kind: "EQL",
          side: "low",
          level: 49992,
          sweepPrice: 49991,
          levelStartTime: at(highPriceCandles, 0).time,
          levelFormedAt: at(highPriceCandles, 0).time,
          time: at(highPriceCandles, 1).time,
          formedAt: at(highPriceCandles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:tiny",
          direction: "bullish",
          scope: "major",
          originTime: at(highPriceCandles, 0).time,
          obTime: at(highPriceCandles, 0).time,
          startTime: at(highPriceCandles, 0).time,
          bodyLow: 49995,
          bodyHigh: 50000,
          wickLow: 49995,
          wickHigh: 50000,
          low: 49995,
          high: 50000,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(highPriceCandles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:hi1",
          type: "high",
          scope: "internal",
          price: 50250,
          pivotTime: at(highPriceCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(highPriceCandles, 1).time,
          status: "active",
        },
      ],
    };
    expect(detectTradeSetups(tinyInputs, { setupMinRr: 2 })).toHaveLength(0);

    // 2. tp1 -> hitSl sets realizedR = tp1Rr (not null) and resolvedAt, while direct stop returns -1
    const tp1ThenSlCandles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116),
      bar(2, 116, 117, 108, 109), // setup forms on OB [100, 110]: entry 105, SL 99, risk 6
      bar(3, 109, 111, 104, 110), // fills entry 105 -> active
      bar(4, 110, 122, 109, 121), // hits TP1 (120) -> tp1
      bar(5, 121, 122, 98, 100), // later hits SL -> locks TP1 with realizedR === tp1Rr
    ];
    const tp1LockInputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(tp1ThenSlCandles),
      majorBreaks: [
        {
          id: "brk:lock",
          type: "BOS",
          direction: "bullish",
          level: 130,
          pivotTime: at(tp1ThenSlCandles, 0).time,
          breakTime: at(tp1ThenSlCandles, 0).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(tp1ThenSlCandles, 0).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "lsw:lock",
          levelId: "lvl:lock",
          kind: "EQL",
          side: "low",
          level: 108,
          sweepPrice: 107.5,
          levelStartTime: at(tp1ThenSlCandles, 0).time,
          levelFormedAt: at(tp1ThenSlCandles, 0).time,
          time: at(tp1ThenSlCandles, 1).time,
          formedAt: at(tp1ThenSlCandles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:lock",
          direction: "bullish",
          scope: "major",
          originTime: at(tp1ThenSlCandles, 0).time,
          obTime: at(tp1ThenSlCandles, 0).time,
          startTime: at(tp1ThenSlCandles, 0).time,
          bodyLow: 100,
          bodyHigh: 110,
          wickLow: 99,
          wickHigh: 111,
          low: 100,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(tp1ThenSlCandles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:lock:1",
          type: "high",
          scope: "internal",
          price: 120,
          pivotTime: at(tp1ThenSlCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(tp1ThenSlCandles, 1).time,
          status: "active",
        },
        {
          id: "sw:lock:2",
          type: "high",
          scope: "internal",
          price: 140,
          pivotTime: at(tp1ThenSlCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(tp1ThenSlCandles, 1).time,
          status: "active",
        },
      ],
    };
    const lockRes = detectTradeSetups(tp1LockInputs, {
      setupStrictMode: false,
      setupExitMode: "partialBe",
      setupMinRr: 2,
    });
    expect(lockRes[0]).toMatchObject({
      status: "tp1",
      resolvedAt: at(tp1ThenSlCandles, 5).time,
    });
    expect(lockRes[0]?.realizedR).toBeCloseTo(0.5 * 2.5);

    // Stopped trade returns exact -1R
    const stoppedCandles = [
      ...tp1ThenSlCandles.slice(0, 4),
      bar(4, 110, 111, 98, 99), // direct stop at 99 -> -1R
    ];
    const directStop = detectTradeSetups(
      { ...tp1LockInputs, candles: stoppedCandles, atr: stoppedCandles.map(() => 10) },
      { setupStrictMode: false, setupMinRr: 2 }
    );
    expect(directStop[0]?.status).toBe("stopped");
    expect(directStop[0]?.realizedR).toBe(-1);

    // 3. Safe DCA: default OFF, when ON adds max 2 times at 0.5x on deeper zones inside [SL, entry]
    expect(DEFAULT_ENGINE_CONFIG.setupDcaEnabled).toBe(false);
    const dcaCandles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116),
      bar(2, 115, 116, 111, 112), // forms on OB1 [110, 116]: entry=113, SL=99, risk=14? wait use atr=10 => SL=109, risk=4? Wait 4 < 0.002*113 ok!
      bar(3, 112, 114, 112, 113), // fills initial entry 113
      bar(4, 113, 113.5, 108, 109), // hits deeper FVG1 midpoint 109 (0.5x add #1)
      bar(5, 109, 110, 104, 106), // hits deeper FVG2 midpoint 105 (0.5x add #2)
      bar(6, 106, 107, 101.5, 102), // hits FVG3 midpoint 102 -> ignored because max 2 adds!
      bar(7, 102, 145, 102, 144), // runs to TP2 145
    ];
    const dcaInputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(dcaCandles),
      majorBreaks: [
        {
          id: "brk:dca",
          type: "BOS",
          direction: "bullish",
          level: 130,
          pivotTime: at(dcaCandles, 0).time,
          breakTime: at(dcaCandles, 0).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(dcaCandles, 0).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:dca",
          levelId: "lvl:dca",
          kind: "EQL",
          side: "low",
          level: 111,
          sweepPrice: 110.5,
          levelStartTime: at(dcaCandles, 0).time,
          levelFormedAt: at(dcaCandles, 0).time,
          time: at(dcaCandles, 1).time,
          formedAt: at(dcaCandles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:dca:top",
          direction: "bullish",
          scope: "major",
          originTime: at(dcaCandles, 0).time,
          obTime: at(dcaCandles, 0).time,
          startTime: at(dcaCandles, 0).time,
          bodyLow: 110,
          bodyHigh: 116,
          wickLow: 110,
          wickHigh: 116,
          low: 110,
          high: 116,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(dcaCandles, 0).time,
          formIndex: 0,
        },
      ],
      fvgs: [
        {
          id: "fvg:dca:1",
          direction: "bullish",
          initialLow: 108,
          initialHigh: 110,
          low: 108,
          high: 110,
          formedAt: at(dcaCandles, 1).time,
          formIndex: 1,
          startTime: at(dcaCandles, 1).time,
          status: "open",
        },
        {
          id: "fvg:dca:2",
          direction: "bullish",
          initialLow: 104,
          initialHigh: 106,
          low: 104,
          high: 106,
          formedAt: at(dcaCandles, 1).time,
          formIndex: 1,
          startTime: at(dcaCandles, 1).time,
          status: "open",
        },
        {
          id: "fvg:dca:3",
          direction: "bullish",
          initialLow: 101,
          initialHigh: 103,
          low: 101,
          high: 103,
          formedAt: at(dcaCandles, 1).time,
          formIndex: 1,
          startTime: at(dcaCandles, 1).time,
          status: "open",
        },
      ],
      internalSwings: [
        {
          id: "sw:dca:1",
          type: "high",
          scope: "internal",
          price: 128,
          pivotTime: at(dcaCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(dcaCandles, 1).time,
          status: "active",
        },
        {
          id: "sw:dca:2",
          type: "high",
          scope: "internal",
          price: 145,
          pivotTime: at(dcaCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(dcaCandles, 1).time,
          status: "active",
        },
      ],
    };
    const dcaOff = detectTradeSetups(dcaInputs, {
      setupStrictMode: false,
      setupMinRr: 2,
      setupSlAtrBuffer: 1.0, // SL = 110 - 1.0*10 = 100
      setupDcaEnabled: false,
    });
    expect(dcaOff[0]?.dcaAdds).toHaveLength(0);

    const dcaOn = detectTradeSetups(dcaInputs, {
      setupStrictMode: false,
      setupMinRr: 2,
      setupSlAtrBuffer: 1.0, // SL = 100, risk = 13
      setupDcaEnabled: true,
    });
    expect(dcaOn[0]?.dcaEnabled).toBe(true);
    expect(dcaOn[0]?.dcaAdds).toHaveLength(2);
    expect(dcaOn[0]?.dcaAdds.map((a) => a.sizeMultiplier)).toEqual([0.5, 0.5]);
    expect(dcaOn[0]?.effectiveEntry).toBeCloseTo(
      (113 + 0.5 * 109 + 0.5 * 105) / 2
    );
    // Target at 128 (1.15R < 2R) is skipped; 145 (2.46R) is selected as single TP1
    expect(dcaOn[0]?.tp1).toBe(145);
    expect(dcaOn[0]?.tp2).toBeNull();
    expect(dcaOn[0]?.status).toBe("tp1");
  });
});

describe("trade setups V2 strict mode (Phase 8)", () => {
  it("enforces triggerLookbackBars = 5, rejection candle close, next-candle open fill, and gap expiry", () => {
    // 1. Trigger at bar 1; rejection candle at bar 7 (6 bars later) exceeds triggerLookbackBars = 5
    const lateCandles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116), // sweep at bar 1
      bar(2, 116, 117, 114, 115),
      bar(3, 115, 116, 114, 115),
      bar(4, 115, 116, 114, 115),
      bar(5, 115, 116, 114, 115),
      bar(6, 115, 116, 114, 115),
      bar(7, 108, 116, 107, 115), // bullish rejection touching OB [105, 110], 6 bars after bar 1 -> blocked!
      bar(8, 115, 125, 114, 124),
    ];
    const baseLate = buildBaseInputs(lateCandles);
    const lateInputs: TradeSetupEngineInputs = {
      ...baseLate,
      atr: lateCandles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:v2:late",
          type: "BOS",
          direction: "bullish",
          level: 130,
          pivotTime: at(lateCandles, 0).time,
          breakTime: at(lateCandles, 0).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(lateCandles, 0).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:v2:late",
          levelId: "lvl:v2:late",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(lateCandles, 0).time,
          levelFormedAt: at(lateCandles, 0).time,
          time: at(lateCandles, 1).time,
          formedAt: at(lateCandles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:v2:late",
          direction: "bullish",
          scope: "major",
          originTime: at(lateCandles, 0).time,
          obTime: at(lateCandles, 0).time,
          startTime: at(lateCandles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 104,
          wickHigh: 111,
          low: 105,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(lateCandles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:v2:tp1",
          type: "high",
          scope: "internal",
          price: 135,
          pivotTime: at(lateCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(lateCandles, 1).time,
          status: "active",
        },
        {
          id: "sw:v2:tp2",
          type: "high",
          scope: "internal",
          price: 155,
          pivotTime: at(lateCandles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(lateCandles, 1).time,
          status: "active",
        },
      ],
    };

    expect(
      detectTradeSetups(lateInputs, {
        setupStrictMode: true,
        triggerLookbackBars: 5,
        setupMinRr: 2,
      })
    ).toHaveLength(0);

    // 2. Move rejection to bar 4 (within 5 bars), but fail rejection body (<50%) first
    const weakBodyCandles = [
      ...lateCandles.slice(0, 4),
      bar(4, 108, 118, 106, 109), // touches OB [105, 110], bullish body=1, range=12 (<50%) -> skipped!
      bar(5, 111, 120, 111, 118), // stays above OB [105, 110]
    ];
    expect(
      detectTradeSetups(
        {
          ...lateInputs,
          candles: weakBodyCandles,
          atr: weakBodyCandles.map(() => 10),
        },
        {
          setupStrictMode: true,
          triggerLookbackBars: 5,
          setupRequireRejectionBody: true,
          setupMinRr: 2,
        }
      )
    ).toHaveLength(0);

    // 3. Valid rejection at bar 4 (body 7 >= 0.5*10=5, close=115 >= poiLow=105), fills at bar 5 open (114.5)
    //    then bar 6 hits TP1 (135), bar 7 hits breakeven (entry 114.5) -> realizedR = 0.5 * tp1Rr!
    const validStrictCandles = [
      ...lateCandles.slice(0, 4),
      bar(4, 108, 116, 106, 115), // rejection close at bar 4: arms setup!
      bar(5, 114.5, 120, 113, 119), // next candle open fills at 114.5!
      bar(6, 119, 136, 118, 134), // hits TP1 (135) -> closes 50%, moves SL to BE (114.5)
      bar(7, 134, 135, 114, 116), // drops to 114 <= BE (114.5) -> realizedR = 0.5 * tp1Rr!
    ];
    const strictSetups = detectTradeSetups(
      {
        ...lateInputs,
        candles: validStrictCandles,
        atr: validStrictCandles.map(() => 10),
      },
      {
        setupStrictMode: true,
        setupExitMode: "partialBe",
        triggerLookbackBars: 5,
        setupRequireRejectionBody: true,
        setupMinRr: 2,
      }
    );
    expect(strictSetups).toHaveLength(1);
    const st = strictSetups[0];
    if (!st) throw new Error("expected strict setup");
    expect(st.entry).toBe(114.5); // filled at bar 5 open
    expect(st.filledAt).toBe(at(validStrictCandles, 5).time);
    expect(st.status).toBe("tp1");
    expect(st.resolvedAt).toBe(at(validStrictCandles, 7).time);
    expect(st.realizedR).toBeCloseTo(0.5 * st.tp1Rr);

    // If next candle open gaps past SL (<= stopLoss), cancel/expire immediately
    const gapPastSlCandles = [
      ...validStrictCandles.slice(0, 5),
      bar(5, 95, 100, 94, 98), // open=95 < SL (103) -> expires immediately
    ];
    const gapRes = detectTradeSetups(
      {
        ...lateInputs,
        candles: gapPastSlCandles,
        atr: gapPastSlCandles.map(() => 10),
      },
      {
        setupStrictMode: true,
        triggerLookbackBars: 5,
        setupMinRr: 2,
      }
    );
    expect(gapRes[0]?.status).toBe("expired");

    // 4. TP1 then TP2 yields 0.5 * tp1Rr + 0.5 * tp2Rr
    const tp2Candles = [
      ...validStrictCandles.slice(0, 7),
      bar(7, 134, 156, 133, 155), // hits TP2 (155)
    ];
    const tp2Res = detectTradeSetups(
      {
        ...lateInputs,
        candles: tp2Candles,
        atr: tp2Candles.map(() => 10),
      },
      {
        setupStrictMode: true,
        setupExitMode: "partialBe",
        triggerLookbackBars: 5,
        setupRequireRejectionBody: true,
        setupMinRr: 2,
      }
    );
    expect(tp2Res[0]?.status).toBe("tp2");
    expect(tp2Res[0]?.realizedR).toBeCloseTo(
      0.5 * (tp2Res[0]?.tp1Rr ?? 0) + 0.5 * (tp2Res[0]?.tp2Rr ?? 0)
    );
  });

  it("blocks opposing or ranging HTF in required mode, allows in score mode, skips > 3*ATR risk, and caps Smart DCA at 1.5R after CHoCH in drawdown", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116), // sweep bar 1
      bar(2, 108, 116, 106, 115), // rejection bar 2 touching OB [105, 110]
      bar(3, 114, 118, 112, 113), // fills at bar 3 open = 114, ends in drawdown (< 114)
      bar(4, 113, 113.5, 108, 111), // drawdown (<114) AND internal bullish CHoCH forms at bar 4!
      bar(5, 112, 113, 110, 112.5), // next candle open (112) fills 0.5x DCA add #1!
      bar(6, 112.5, 113, 100, 101), // hits SL (103) -> total worst-case risk <= 1.5R
    ];
    const base = buildBaseInputs(candles);
    const smartInputs: TradeSetupEngineInputs = {
      ...base,
      atr: candles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:sm:1",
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
      internalBreaks: [
        {
          id: "brk:int:choch:4",
          type: "CHoCH",
          direction: "bullish",
          level: 113,
          pivotTime: at(candles, 2).time,
          breakTime: at(candles, 4).time,
          scope: "internal",
          trendBefore: "bearish",
          trendAfter: "bullish",
          formedAt: at(candles, 4).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:sm:1",
          levelId: "lvl:sm:1",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:sm:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 104,
          wickHigh: 111,
          low: 105,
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
          id: "sw:sm:tp1",
          type: "high",
          scope: "internal",
          price: 138,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:sm:tp2",
          type: "high",
          scope: "internal",
          price: 160,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
    };

    // 1. Oversized risk (> 3 * ATR) is skipped when atr = 2 (bar 2 risk 10.2 > 6, bar 5 risk 7.7 > 6)
    expect(
      detectTradeSetups(
        { ...smartInputs, atr: candles.map(() => 2) },
        { setupStrictMode: true, setupMaxRiskAtr: 3.0, setupMinRr: 2 }
      )
    ).toHaveLength(0);

    // 2. Smart DCA adds on bar 5 open (112) after bar 4 internal CHoCH in drawdown, worst-case risk <= 1.5R
    const smartRes = detectTradeSetups(smartInputs, {
      setupStrictMode: true,
      setupMaxRiskAtr: 3.0,
      setupMinRr: 2,
      setupDcaEnabled: true,
    });
    expect(smartRes).toHaveLength(1);
    const s = smartRes[0];
    if (!s) throw new Error("expected smart setup");
    expect(s.dcaAdds).toHaveLength(1);
    expect(s.dcaAdds[0]?.price).toBe(112);
    expect(s.dcaAdds[0]?.filledAt).toBe(at(candles, 5).time);
    expect(s.status).toBe("stopped");
    // Worst-case stop loss is capped >= -1.5R!
    expect(s.realizedR).toBeGreaterThanOrEqual(-1.5);
    expect(s.realizedR).toBeLessThan(-1.0);

    // 3. HTF Mode: opposing / ranging blocked in "required", allowed in "score"
    const htfRanging: AnalysisResult = analyze([], DEFAULT_ENGINE_CONFIG);
    const htfBearish: AnalysisResult = {
      ...htfRanging,
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "htf:bear",
            type: "BOS",
            direction: "bearish",
            level: 100,
            pivotTime: at(candles, 0).time - 7200,
            breakTime: at(candles, 0).time - 3600,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bearish",
            formedAt: at(candles, 0).time - 3600,
            status: "active",
          },
        ],
      },
    };

    expect(
      applyHtfAlignmentToTradeSetups(
        smartRes,
        [{ htf: "1h", rawAnalysis: htfRanging }],
        true,
        "required"
      )
    ).toHaveLength(0);
    expect(
      applyHtfAlignmentToTradeSetups(
        smartRes,
        [{ htf: "1h", rawAnalysis: htfBearish }],
        true,
        "required"
      )
    ).toHaveLength(0);
    const scoreAllowed = applyHtfAlignmentToTradeSetups(
      smartRes,
      [{ htf: "1h", rawAnalysis: htfRanging }],
      true,
      "score"
    );
    expect(scoreAllowed).toHaveLength(1);
    expect(scoreAllowed[0]?.htfAligned).toBe(false);
  });
});

describe("trade setups Phase 8b fixes & diagnostics", () => {
  it("calibrates strict defaults and consumes swing targets causally", () => {
    expect(DEFAULT_ENGINE_CONFIG.setupExitMode).toBe("singleTp");
    expect(DEFAULT_ENGINE_CONFIG.triggerLookbackBars).toBe(15);
    expect(DEFAULT_ENGINE_CONFIG.setupRequireRejectionBody).toBe(false);
    expect(DEFAULT_ENGINE_CONFIG.setupMinRiskPct).toBe(0.004);

    // Swing high at 140 confirms at bar 1, is traded through on bar 2 (high=142 >= 140),
    // so when setup forms on bar 3 only unconsumed swing 155 remains!
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116), // sweep at bar 1, sw1(140) & sw2(155) confirm at bar 1
      bar(2, 116, 142, 115, 130), // trades through 140 -> 140 consumed causally!
      bar(3, 108, 115, 106, 111), // directional close in OB [105, 110] (<50% body OK when flag false)
      bar(4, 111, 160, 110, 158), // fills at bar 4 open=111 and hits TP1=155
    ];
    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      atr: candles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:cons:1",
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
          id: "swp:cons:1",
          levelId: "lvl:cons:1",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:cons:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 104,
          wickHigh: 111,
          low: 105,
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
          id: "sw:consumed",
          type: "high",
          scope: "internal",
          price: 140,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:fresh",
          type: "high",
          scope: "internal",
          price: 155,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
    };

    const res = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupMinRr: 2,
    });
    expect(res.setups).toHaveLength(1);
    expect(res.setups[0]?.tp1).toBe(155);
    expect(res.setups[0]?.tp2).toBeNull();
    expect(res.setups[0]?.status).toBe("tp1");
    // SL = 105 - 0.1*10 = 104 -> entry = 111, risk = 7 -> realizedR = (155 - 111) / 7
    expect(res.setups[0]?.realizedR).toBeCloseTo((155 - 111) / (111 - 104));
  });

  it("picks targets past intermediate low-R obstacles and compares singleTp vs partialBe", () => {
    // Form entry = 110, SL = 100, risk = 10 -> 1.2R = 122, 1.6R = 126, 2.5R = 135
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116),
      bar(2, 106, 112, 105, 110), // closes 110 in OB [105, 110] -> SL = 105 - 0.1*50? use atr=10, originLow=105 => SL = 104, risk = 6; wait open next = 110
      bar(3, 110, 128, 109, 127), // hits 127 (1.6R+), does not hit 135
      bar(4, 127, 128, 109, 109.5), // drops below entry (BE = 110)
    ];
    // For clean math: OB low=102, atr=10, originLow=102 -> SL = 101, form entry=110 (risk=9), open bar3=110 (risk=9).
    // Intermediate target: 120.8 (1.2R), TP1(partialBe): 124.4 (1.6R >= 1.5), TP2: 132.5 (2.5R >= max(2.2, 2.35))
    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      atr: candles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:tp:1",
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
          id: "swp:tp:1",
          levelId: "lvl:tp:1",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:tp:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 102,
          bodyHigh: 110,
          wickLow: 102,
          wickHigh: 110,
          low: 102,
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
          id: "sw:lowr",
          type: "high",
          scope: "internal",
          price: 120.8, // 1.2R (< 1.5 and < 2.2)
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:mid",
          type: "high",
          scope: "internal",
          price: 124.4, // 1.6R (>= 1.5 for partialBe, < 2.2 for singleTp)
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:far",
          type: "high",
          scope: "internal",
          price: 132.5, // 2.5R (>= max(2.2, 1.6 + 0.75=2.35))
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
    };

    const single = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupMinRr: 2.2,
    });
    expect(single).toHaveLength(1);
    expect(single[0]?.tp1).toBe(132.5);
    expect(single[0]?.tp2).toBeNull();

    const partial = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "partialBe",
      setupMinRr: 2.2,
    });
    expect(partial).toHaveLength(1);
    expect(partial[0]?.tp1).toBe(124.4);
    expect(partial[0]?.tp2).toBe(132.5);
    expect(partial[0]?.status).toBe("tp1");
    expect(partial[0]?.realizedR).toBeCloseTo(0.5 * 1.6);

    // Next-open slippage that pushes singleTp tp1Rr < minRr expires on open
    const slippedCandles = [
      ...candles.slice(0, 3),
      bar(3, 118, 128, 117, 127), // open=118 => newRisk=17, newTp1Rr=(132.5-118)/17=0.85R < 2.2 -> expired!
    ];
    const slippedRes = detectTradeSetupsWithDiagnostics(
      { ...inputs, candles: slippedCandles, atr: slippedCandles.map(() => 10) },
      { setupStrictMode: true, setupExitMode: "singleTp", setupMinRr: 2.2 }
    );
    expect(slippedRes.setups[0]?.status).toBe("expired");
    expect(slippedRes.funnel.expiredOnOpen).toBe(1);
    expect(slippedRes.funnel.filled).toBe(0);
  });

  it("records exact TradeSetupFunnel rejection counts", () => {
    const candles = [
      bar(0, 130, 135, 128, 132), // bar 0: noMajorTrend (majorBreak at bar 1)
      bar(1, 132, 134, 128, 130), // bar 1: close=130 > eq=125 -> notInPdZone
      bar(2, 118, 121, 117, 120), // bar 2: in discount (<125), sweep at bar 1, no touched POI -> noTouchedPoi
      bar(3, 108, 111, 106, 107), // bar 3: touches OB [105, 110], bearish close -> failedRejection
      bar(4, 108, 112, 106, 111), // bar 4: bullish close=111, touches OB, triggerLookbackBars=2 misses bar1 -> noRecentTrigger!
    ];
    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      atr: candles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:fn:1",
          type: "BOS",
          direction: "bullish",
          level: 130,
          pivotTime: at(candles, 0).time,
          breakTime: at(candles, 1).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:fn:1",
          levelId: "lvl:fn:1",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:fn:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 105,
          wickHigh: 110,
          low: 105,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
      ],
    };

    const diag = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      triggerLookbackBars: 2,
    });
    expect(diag.funnel).toEqual({
      totalBars: 5,
      noMajorTrend: 1,
      notInPdZone: 1,
      noRecentTrigger: 1,
      noTouchedPoi: 1,
      failedRejection: 1,
      riskTooSmall: 0,
      riskTooLarge: 0,
      noTargetOrLowRr: 0,
      failedKillZone: 0,
      failedHtf: 0,
      blockedByShock: 0,
      lowScore: 0,
      alreadyInTrade: 0,
      expiredOnOpen: 0,
      filled: 0,
    });
  });
});

describe("trade setups Phase 8c concurrent limit & causal HTF gate", () => {
  it("enforces setupMaxConcurrentTrades = 1 until resolved or tp1, counting alreadyInTrade", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116), // sweep at bar 1
      bar(2, 106, 111, 105, 110), // touches OB1 [105, 110] -> arms setup1 (pending)
      bar(3, 107.5, 110, 104.8, 108.4), // bar 3 open=107.5 fills setup1 (active), closes 108.4 (bullish) touching OB2 [103, 108.5] -> blocked when max=1!
      bar(4, 108, 136, 107, 134), // setup1 hits TP1 (135) & closes (singleTp) -> slot freed!
      bar(5, 102, 105, 101.5, 104), // in discount (<125), touches OB3 [101, 104.5] (newest OB) -> arms setup2 targeting unconsumed 155!
      bar(6, 104, 158, 103, 156), // setup2 fills at 104 & hits TP1 (155)
    ];

    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      atr: candles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:conc:1",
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
          id: "swp:conc:1",
          levelId: "lvl:conc:1",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:conc:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 105,
          wickHigh: 110,
          low: 105,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
        {
          id: "ob:conc:2",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 103,
          bodyHigh: 108.5,
          wickLow: 103,
          wickHigh: 108.5,
          low: 103,
          high: 108.5,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
        {
          id: "ob:conc:3",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 1).time,
          obTime: at(candles, 1).time,
          startTime: at(candles, 1).time,
          bodyLow: 101,
          bodyHigh: 104.5,
          wickLow: 101,
          wickHigh: 104.5,
          low: 101,
          high: 104.5,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 1).time,
          formIndex: 1,
        },
      ],
      internalSwings: [
        {
          id: "sw:conc:tp1",
          type: "high",
          scope: "internal",
          price: 135,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
        {
          id: "sw:conc:tp2",
          type: "high",
          scope: "internal",
          price: 155,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
    };

    const single = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupMinRr: 2,
      setupMaxConcurrentTrades: 1,
    });
    // Bar 2 arms ob:conc:1 (resolved at bar 4); bar 3 is blocked (alreadyInTrade=1); bar 5 arms setup2!
    expect(single.setups).toHaveLength(2);
    expect(single.setups[0]?.poiId).toBe("ob:conc:1");
    expect(single.setups[1]?.poiId).toBe("ob:conc:3");
    expect(single.setups[1]?.formedAt).toBe(at(candles, 5).time);
    expect(single.funnel.alreadyInTrade).toBe(1);

    const double = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupMinRr: 2,
      setupMaxConcurrentTrades: 2,
    });
    expect(double.setups).toHaveLength(3);
    expect(double.funnel.alreadyInTrade).toBe(0);
  });

  it("evaluates causal htfContext in-loop so HTF-rejected candidates never burn POIs or concurrent slots", () => {
    // 1h HTF turns bullish at candles[2].time (raw formedAt + 3600 <= candles[3].time)
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 118, 112, 116), // sweep bar 1
      bar(2, 106, 111, 105, 110), // touches OB [105, 110] while HTF is STILL ranging -> skipped (failedHtf), OB NOT burned!
      bar(3, 107, 111, 105, 110.5), // HTF 1h is NOW closed bullish -> OB [105, 110] arms & gets HTF aligned!
      bar(4, 110.5, 140, 109, 138), // fills at 110.5 & hits TP1 135
    ];

    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      atr: candles.map(() => 10),
      majorBreaks: [
        {
          id: "brk:htf:1",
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
          id: "swp:htf:1",
          levelId: "lvl:htf:1",
          kind: "EQL",
          side: "low",
          level: 112,
          sweepPrice: 111.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:htf:1",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 105,
          wickHigh: 110,
          low: 105,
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
          id: "sw:htf:tp1",
          type: "high",
          scope: "internal",
          price: 135,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          confirmIndex: 1,
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
    };

    const htfAnalysis: AnalysisResult = {
      ...analyze([], DEFAULT_ENGINE_CONFIG),
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "htf:bull:delayed",
            type: "BOS",
            direction: "bullish",
            level: 120,
            pivotTime: at(candles, 0).time - 7200,
            breakTime: at(candles, 3).time - 3600,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            // Visible at formedAt + 3600 === candles[3].time! Not visible on candles[2].time!
            formedAt: at(candles, 3).time - 3600,
            status: "active",
          },
        ],
      },
    };

    const res = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupMinRr: 2,
      setupMaxConcurrentTrades: 1,
      htfContext: {
        overlays: [{ htf: "1h", rawAnalysis: htfAnalysis }],
        enabled: true,
        mode: "required",
      },
    });

    expect(res.funnel.failedHtf).toBe(1);
    expect(res.setups).toHaveLength(1);
    expect(res.setups[0]?.formedAt).toBe(at(candles, 3).time);
    expect(res.setups[0]?.htfAligned).toBe(true);
    expect(res.setups[0]?.reasons).toContain("HTF aligned");
    expect(res.setups[0]?.status).toBe("tp1");
  });

  it("filters selectTradeSetups to active/pending only unless includeHistory is true", () => {
    const baseSetup = {
      direction: "long" as const,
      poiKind: "ob" as const,
      poiId: "ob:sel",
      poiLow: 95,
      poiHigh: 105,
      entry: 100,
      effectiveEntry: 100,
      stopLoss: 90,
      tp1: 120,
      tp2: null,
      risk: 10,
      tp1Rr: 2,
      tp2Rr: null,
      rewardRisk: 2,
      score: 70,
      reasons: ["Valid OB"],
      reasonsLine: "Valid OB",
      strictMode: true,
      htfAligned: false,
      hasSweep: false,
      hasValidPoiBonus: true,
      inPdZone: true,
      inOteZone: false,
      inKillZone: false,
      hasDisplacement: false,
      dcaEnabled: false,
      dcaAdds: [],
      riskTier: "half" as const,
      riskMultiplier: 0.5 as const,
      hasVpConfluence: false,
      hasSrConfluence: false,
      hasAbsorption: false,
      formIndex: 1,
      realizedR: null,
    };

    const setups = [
      { ...baseSetup, id: "s1", formedAt: 1000, status: "stopped" as const, realizedR: -1 },
      { ...baseSetup, id: "s2", formedAt: 2000, status: "tp1" as const, realizedR: 2 },
      { ...baseSetup, id: "s3", formedAt: 3000, status: "pending" as const },
      { ...baseSetup, id: "s4", formedAt: 4000, status: "active" as const },
      { ...baseSetup, id: "s5", formedAt: 5000, status: "pending" as const },
    ];

    expect(selectTradeSetups(setups, 5).map((s) => s.id)).toEqual([
      "s3",
      "s4",
      "s5",
    ]);
    expect(selectTradeSetups(setups, 2, false).map((s) => s.id)).toEqual([
      "s4",
      "s5",
    ]);
    expect(selectTradeSetups(setups, 4, true).map((s) => s.id)).toEqual([
      "s2",
      "s3",
      "s4",
      "s5",
    ]);
  });

  it("blocks entries during Volatility Shock Guard cooldown and increments funnel.blockedByShock", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 117, 108, 109),
      bar(2, 108, 111, 104, 110),
      bar(3, 110, 118, 109, 117),
    ];
    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:shk",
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
          id: "swp:shk",
          levelId: "lvl:shk",
          kind: "EQL",
          side: "low",
          level: 109,
          sweepPrice: 108,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:shk",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 104,
          wickHigh: 111,
          low: 104,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
      ],
      orderFlow: {
        deltas: [],
        absorptions: [],
        shocks: [
          {
            id: "shock:1",
            direction: "whipsaw",
            time: at(candles, 0).time,
            candleIndex: 0,
            rangeAtrMultiple: 4,
            volumeRatio: 3.5,
            cooldownUntilIndex: 3,
            formedAt: at(candles, 0).time,
          },
        ],
      },
    };

    const blocked = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupShockGuard: true,
      setupMinRr: 1,
    });
    expect(blocked.setups).toHaveLength(0);
    expect(blocked.funnel.blockedByShock).toBeGreaterThan(0);

    const allowed = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupShockGuard: false,
      setupMinRr: 1,
      setupMaxRiskAtr: 3,
    });
    expect(allowed.funnel.blockedByShock).toBe(0);
  });

  it("awards causal VP, S/R (ignoring future flip/expiry), and Absorption confluence bonuses without look-ahead", () => {
    const candles = Array.from({ length: 12 }, (_, idx) => {
      if (idx === 10) return bar(idx, 108, 111, 104, 110);
      if (idx === 11) return bar(idx, 110, 145, 109, 144);
      return {
        time: 1_700_000_000 + idx * 900,
        open: 108,
        high: 112,
        low: 105,
        close: 109,
        volume: 500,
      };
    });

    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:hyb",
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
          id: "swp:hyb",
          levelId: "lvl:hyb",
          kind: "EQL",
          side: "low",
          level: 106,
          sweepPrice: 104.5,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 9).time,
          formedAt: at(candles, 9).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:hyb",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 104,
          wickHigh: 111,
          low: 104,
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
          id: "sw:hyb:tp",
          scope: "internal",
          type: "high",
          price: 135,
          pivotTime: at(candles, 1).time,
          pivotIndex: 1,
          formedAt: at(candles, 2).time,
          confirmIndex: 2,
          status: "active",
        },
      ],
      srZones: [
        {
          id: "sr:hyb",
          low: 103,
          high: 111,
          mid: 107,
          formedAt: at(candles, 2).time,
          formIndex: 2,
          startTime: at(candles, 0).time,
          lastPivotTime: at(candles, 2).time,
          lastPivotIndex: 2,
          pivotCount: 2,
          touchCount: 1,
          qualityTouchCount: 1,
          flipCount: 1,
          strength: 6,
          role: "resistance",
          status: "expired",
          expiredAt: at(candles, 11).time,
        },
      ],
      orderFlow: {
        deltas: [],
        absorptions: [
          {
            id: "abs:hyb",
            direction: "bullish",
            time: at(candles, 9).time,
            candleIndex: 9,
            price: 105,
            volumeRatio: 2.2,
            delta: -50,
            formedAt: at(candles, 9).time,
          },
        ],
        shocks: [],
      },
    };

    const res = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupUseHybridConfluence: true,
      setupShockGuard: true,
      setupExitMode: "singleTp",
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
      vpLookbackCandles: 50,
      vpBins: 20,
    });

    expect(res).toHaveLength(1);
    const setup = res[0];
    expect(setup).toBeDefined();
    expect(setup?.hasVpConfluence).toBe(true);
    expect(setup?.hasSrConfluence).toBe(true);
    expect(setup?.hasAbsorption).toBe(true);
    expect(setup?.reasons).toEqual(
      expect.arrayContaining(["VP", "S/R", "ABS"])
    );
  });

  it("handles Pre-Planned Two-Zone Split (0.5x Entry 1 + 0.5x Zone 2 inside fixed SL) and scales net R cleanly", () => {
    const prefixBars = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 117, 108, 109),
      bar(2, 107, 111, 103, 110),
      bar(3, 110, 114, 108, 112),
    ];

    const buildSplitInputs = (candles: Candle[]): TradeSetupEngineInputs => ({
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:tz",
          type: "BOS",
          direction: "bullish",
          level: 135,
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
          id: "swp:tz",
          levelId: "lvl:tz",
          kind: "EQL",
          side: "low",
          level: 104,
          sweepPrice: 103,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:tz",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 101,
          bodyHigh: 110,
          wickLow: 100,
          wickHigh: 110,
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
          id: "sw:tz:tp",
          scope: "internal",
          type: "high",
          price: 132,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
    });

    const cfg = {
      setupStrictMode: true,
      setupTwoZoneSplit: true,
      setupExitMode: "singleTp" as const,
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
    };

    const onlyE1Stopped = detectTradeSetups(
      buildSplitInputs([...prefixBars, bar(4, 112, 113, 98, 99)]),
      cfg
    );
    expect(onlyE1Stopped[0]?.zone2Entry).toBeCloseTo(104.5, 6);
    expect(onlyE1Stopped[0]?.dcaAdds).toHaveLength(0);
    expect(onlyE1Stopped[0]?.status).toBe("stopped");
    expect(onlyE1Stopped[0]?.realizedR).toBeCloseTo(-0.5, 6);

    const bothFilledTp = detectTradeSetups(
      buildSplitInputs([
        ...prefixBars,
        bar(4, 112, 112, 104, 106),
        bar(5, 106, 134, 105, 133),
      ]),
      cfg
    );
    expect(bothFilledTp[0]?.dcaAdds).toHaveLength(1);
    expect(bothFilledTp[0]?.effectiveEntry).toBeCloseTo(107.25, 6);
    expect(bothFilledTp[0]?.status).toBe("tp1");
    expect(bothFilledTp[0]?.realizedR).toBeCloseTo(2.25, 6);

    const bothFilledStop = detectTradeSetups(
      buildSplitInputs([
        ...prefixBars,
        bar(4, 112, 112, 104, 106),
        bar(5, 106, 107, 98, 99),
      ]),
      cfg
    );
    expect(bothFilledStop[0]?.status).toBe("stopped");
    expect(bothFilledStop[0]?.realizedR).toBeCloseTo(-0.75, 6);

    const stopped0 = onlyE1Stopped[0];
    expect(stopped0).toBeDefined();
    if (stopped0) {
      const netOnlyE1 = computeTradeNetR(stopped0, {
        feeRatePerSide: 0.0004,
        slippageRatePerSide: 0.0001,
      });
      const expectedCostHalf = (2 * 0.0005 * 110 * 0.5) / 11;
      expect(netOnlyE1).toBeCloseTo(-0.5 - expectedCostHalf, 6);
    }
  });

  it("keeps structural SL in structureBe mode until close beyond TP1 or aligned internal BOS, then arms BE", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 117, 108, 109),
      bar(2, 107, 111, 103, 110),
      bar(3, 110, 115, 108, 114),
      bar(4, 114, 129, 113, 120),
      bar(5, 120, 122, 109, 112),
      bar(6, 112, 131, 111, 130),
      bar(7, 130, 131, 109, 115),
    ];

    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:sbe",
          type: "BOS",
          direction: "bullish",
          level: 145,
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
          id: "swp:sbe",
          levelId: "lvl:sbe",
          kind: "EQL",
          side: "low",
          level: 104,
          sweepPrice: 103,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:sbe",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 101,
          bodyHigh: 110,
          wickLow: 100,
          wickHigh: 110,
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
          id: "sw:sbe:tp1",
          scope: "internal",
          type: "high",
          price: 128,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
        {
          id: "sw:sbe:tp2",
          scope: "internal",
          type: "high",
          price: 145,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
    };

    const partialRes = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "partialBe",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
    });
    expect(partialRes[0]?.resolvedAt).toBe(at(candles, 5).time);

    const structureRes = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "structureBe",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
    });
    expect(structureRes[0]?.status).toBe("tp1");
    expect(structureRes[0]?.resolvedAt).toBe(at(candles, 7).time);
    expect(structureRes[0]?.realizedR).toBeCloseTo(0.5 * (18 / 11), 6);
  });

  it("assigns and updates dynamic riskTier and riskMultiplier across applyHtfAlignmentToTradeSetups", () => {
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 115, 117, 108, 109),
      bar(2, 108, 111, 103, 110),
      bar(3, 110, 140, 109, 138),
    ];
    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      atr: candles.map(() => 2),
      majorBreaks: [
        {
          id: "brk:tier",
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
          id: "swp:tier",
          levelId: "lvl:tier",
          kind: "EQL",
          side: "low",
          level: 104,
          sweepPrice: 103,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 1).time,
          formedAt: at(candles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:tier",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 108.2,
          bodyHigh: 110.2,
          wickLow: 108.0,
          wickHigh: 110.2,
          low: 108.0,
          high: 110.2,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:tier:tp",
          scope: "internal",
          type: "high",
          price: 135,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
    };

    const baseSetups = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
    });
    expect(baseSetups).toHaveLength(1);
    expect(baseSetups[0]?.riskTier).toBe("half");
    expect(baseSetups[0]?.riskMultiplier).toBe(0.5);

    const htfAnalysis: AnalysisResult = {
      ...analyze([], DEFAULT_ENGINE_CONFIG),
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "htf:bull:tier",
            type: "BOS",
            direction: "bullish",
            level: 120,
            pivotTime: at(candles, 0).time - 7200,
            breakTime: at(candles, 2).time - 3600,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: at(candles, 2).time - 3600,
            status: "active",
          },
        ],
      },
    };

    const aligned = applyHtfAlignmentToTradeSetups(
      baseSetups,
      [{ htf: "1h", rawAnalysis: htfAnalysis }],
      true,
      "score"
    );
    expect(aligned[0]?.htfAligned).toBe(true);
    expect(aligned[0]?.score).toBeGreaterThanOrEqual(75);
    expect(aligned[0]?.riskTier).toBe("full");
    expect(aligned[0]?.riskMultiplier).toBe(1);
  });

  it("filters low-score setups via setupMinScore without occupying the concurrent trade slot", () => {
    // Bar 2: FVG-only setup in discount (no sweep, not in OTE, no KZ): base score = 15 (+20 HTF = 35 < 60) -> rejected by minScore=60
    // Bar 3: Valid OB setup with sweep + Discount + OTE + HTF -> score = 75 >= 60 -> NOT blocked by bar 2, arms & fills on bar 4!
    const candles = [
      bar(0, 120, 122, 118, 120),
      bar(1, 118, 120, 115, 118),
      bar(2, 117.5, 121, 117, 120.5), // touches FVG [117, 121] above OTE (oteHigh=116.6)
      bar(3, 108, 111, 104, 110), // sweep happened on bar 3 -> touches OB [104, 110] in OTE [104.7, 116.6]
      bar(4, 110, 140, 109, 138), // fills at 110 & hits TP1 135
    ];

    const inputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:minsc",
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
      internalBreaks: [
        {
          id: "ichoch:minsc",
          type: "CHoCH",
          direction: "bullish",
          level: 120,
          pivotTime: at(candles, 0).time,
          breakTime: at(candles, 1).time,
          scope: "internal",
          trendBefore: "bearish",
          trendAfter: "bullish",
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:minsc:ob",
          levelId: "lvl:minsc",
          kind: "EQL",
          side: "low",
          level: 105,
          sweepPrice: 104,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 3).time,
          formedAt: at(candles, 3).time,
        },
      ],
      fvgs: [
        {
          id: "fvg:minsc",
          direction: "bullish",
          initialLow: 117,
          initialHigh: 121,
          low: 117,
          high: 121,
          formedAt: at(candles, 1).time,
          formIndex: 1,
          startTime: at(candles, 1).time,
          status: "open",
        },
      ],
      orderBlocks: [
        {
          id: "ob:minsc",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 105,
          bodyHigh: 110,
          wickLow: 104,
          wickHigh: 111,
          low: 104,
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
          id: "sw:minsc:tp",
          scope: "internal",
          type: "high",
          price: 135,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
    };

    const htfAnalysis: AnalysisResult = {
      ...analyze([], DEFAULT_ENGINE_CONFIG),
      structureBreaks: {
        internal: [],
        major: [
          {
            id: "htf:minsc",
            type: "BOS",
            direction: "bullish",
            level: 120,
            pivotTime: at(candles, 0).time - 7200,
            breakTime: at(candles, 0).time - 3600,
            scope: "major",
            trendBefore: "none",
            trendAfter: "bullish",
            formedAt: at(candles, 0).time - 3600,
            status: "active",
          },
        ],
      },
    };

    const diag = detectTradeSetupsWithDiagnostics(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
      setupMaxConcurrentTrades: 1,
      setupMinScore: 60,
      htfContext: {
        overlays: [{ htf: "1h", rawAnalysis: htfAnalysis }],
        enabled: true,
        mode: "required",
      },
    });

    expect(diag.funnel.lowScore).toBe(1);
    expect(diag.funnel.alreadyInTrade).toBe(0);
    expect(diag.setups).toHaveLength(1);
    expect(diag.setups[0]?.poiId).toBe("ob:minsc");
    expect(diag.setups[0]?.score).toBeGreaterThanOrEqual(60);

    // applyHtfAlignmentToTradeSetups also enforces minScore
    const allBase = detectTradeSetups(inputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
      setupMaxConcurrentTrades: 5,
    });
    expect(allBase).toHaveLength(2);
    const filteredAfterHtf = applyHtfAlignmentToTradeSetups(
      allBase,
      [{ htf: "1h", rawAnalysis: htfAnalysis }],
      true,
      "required",
      60
    );
    expect(filteredAfterHtf).toHaveLength(1);
    expect(filteredAfterHtf[0]?.poiId).toBe("ob:minsc");
  });

  it("uses VP magnets only as fallback TP1/TP2 without shortening an existing farther structural TP1", () => {
    const candles = Array.from({ length: 12 }, (_, idx) => {
      if (idx === 10) return bar(idx, 103, 108, 100, 106); // entry=106, SL=99, risk=7 -> 2R=120
      if (idx === 11) return bar(idx, 106, 130, 105, 128);
      if (idx <= 8) {
        // Concentrate heavy volume at [119.5, 121.5] (~2.1R) while swing high sits farther at 128 (3.14R)
        return {
          time: 1_700_000_000 + idx * 900,
          open: 120,
          high: 121.5,
          low: 119.5,
          close: 120.5,
          volume: 800,
        };
      }
      return bar(idx, 102, 122, 100, 108);
    });

    const baseInputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:vp",
          type: "BOS",
          direction: "bullish",
          level: 135,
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
          id: "swp:vp",
          levelId: "lvl:vp",
          kind: "EQL",
          side: "low",
          level: 102,
          sweepPrice: 100,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 9).time,
          formedAt: at(candles, 9).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:vp",
          direction: "bullish",
          scope: "major",
          originTime: at(candles, 0).time,
          obTime: at(candles, 0).time,
          startTime: at(candles, 0).time,
          bodyLow: 101,
          bodyHigh: 106,
          wickLow: 100,
          wickHigh: 107,
          low: 100,
          high: 107,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(candles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:vp:tp1",
          scope: "internal",
          type: "high",
          price: 128,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
    };

    // Structural target 128 MUST win over closer VP POC (~120.5)
    const withStructural = detectTradeSetups(baseInputs, {
      setupStrictMode: true,
      setupExitMode: "singleTp",
      setupUseHybridConfluence: true,
      setupMinRr: 2,
      setupMaxRiskAtr: 3,
      vpLookbackCandles: 50,
      vpBins: 24,
    });
    expect(withStructural).toHaveLength(1);
    expect(withStructural[0]?.tp1).toBe(128);

    // Without any structural target, VP magnet serves cleanly as fallback TP1
    const vpFallbackOnly = detectTradeSetups(
      { ...baseInputs, internalSwings: [] },
      {
        setupStrictMode: true,
        setupExitMode: "singleTp",
        setupUseHybridConfluence: true,
        setupMinRr: 2,
        setupMaxRiskAtr: 3,
        vpLookbackCandles: 50,
        vpBins: 24,
      }
    );
    expect(vpFallbackOnly).toHaveLength(1);
    expect(vpFallbackOnly[0]?.tp1).toBeLessThan(125);
    expect(vpFallbackOnly[0]?.tp1).toBeGreaterThanOrEqual(120);
  });

  it("uses FVG remaining unfilled range as POI bounds and skips >70% mitigated FVGs (F21)", () => {
    // Bullish FVG [90, 100] formed at idx 1.
    // idx 2 mitigates 50% down to 95 (remaining unfilled [90, 95]), with no recent trigger yet.
    // idx 3: sweep occurs.
    // idx 4: wicks to 97 (inside mitigated upper half 95..100, ABOVE remaining [90, 95]) -> must NOT trigger!
    // idx 5: wicks to 93 (into remaining [90, 95]) and closes bullish -> triggers using [90, 95]!
    const candles: Candle[] = [
      bar(0, 88, 90, 87, 90),
      bar(1, 90, 105, 100, 104),
      bar(2, 104, 104, 95, 103), // prior 50% mitigation -> remaining [90, 95]
      bar(3, 103, 103, 98, 102), // sweep occurs here (no touch of [90, 95])
      bar(4, 102, 102, 97, 101), // touches 97 (already mitigated area), outside [90, 95]
      bar(5, 96, 101, 93, 99), // enters remaining [90, 95] -> forms setup with poiLow=90, poiHigh=95
      bar(6, 99, 102, 98, 101), // strict next-open fill at 99
    ];

    const fvgInputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(candles),
      majorBreaks: [
        {
          id: "brk:f21",
          type: "BOS",
          direction: "bullish",
          level: 105,
          pivotTime: at(candles, 0).time,
          breakTime: at(candles, 1).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(candles, 1).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:f21",
          levelId: "lvl:f21",
          kind: "EQL",
          side: "low",
          level: 99,
          sweepPrice: 98,
          levelStartTime: at(candles, 0).time,
          levelFormedAt: at(candles, 0).time,
          time: at(candles, 3).time,
          formedAt: at(candles, 3).time,
        },
      ],
      fvgs: [
        {
          id: "fvg:f21",
          direction: "bullish",
          initialLow: 90,
          initialHigh: 100,
          low: 90,
          high: 93, // Deliberately simulate end-of-history value to prove tradeSetup recomputes causally!
          formedAt: at(candles, 1).time,
          formIndex: 1,
          startTime: at(candles, 1).time,
          status: "partially_mitigated",
          mitigatedAt: at(candles, 2).time,
        },
      ],
      internalSwings: [
        {
          id: "sw:f21:tp1",
          scope: "internal",
          type: "high",
          price: 130,
          pivotTime: at(candles, 0).time,
          pivotIndex: 0,
          formedAt: at(candles, 1).time,
          confirmIndex: 1,
          status: "active",
        },
      ],
    };

    // Legacy midpoint entry should be (90 + 95) / 2 = 92.5 at bar 5 (not idx 4 and not 95)
    const legacyRes = detectTradeSetups(fvgInputs, {
      setupStrictMode: false,
      setupEntryMode: "midpoint",
      setupUseHybridConfluence: false,
      setupMinRr: 1.5,
      setupMinRiskPct: 0.002,
      setupFvgMaxMitigationPct: 0.7,
    });
    expect(legacyRes).toHaveLength(1);
    expect(legacyRes[0]?.formedAt).toBe(at(candles, 5).time);
    expect(legacyRes[0]?.poiLow).toBe(90);
    expect(legacyRes[0]?.poiHigh).toBe(95);
    expect(legacyRes[0]?.entry).toBeCloseTo(92.5);

    // Strict mode: idx 4 at 97 did not trigger; idx 5 triggers with poiHigh=95
    const strictRes = detectTradeSetups(fvgInputs, {
      setupStrictMode: true,
      setupUseHybridConfluence: false,
      setupMinRr: 1.5,
      setupMinRiskPct: 0.002,
      setupFvgMaxMitigationPct: 0.7,
    });
    expect(strictRes).toHaveLength(1);
    expect(strictRes[0]?.formedAt).toBe(at(candles, 5).time);
    expect(strictRes[0]?.poiLow).toBe(90);
    expect(strictRes[0]?.poiHigh).toBe(95);

    // Now test >70% mitigation skip: candle 2 mitigates 80% down to 92 (remaining [90, 92])
    const deepMitigatedCandles = [...candles];
    deepMitigatedCandles[2] = bar(2, 104, 104, 92, 103); // 80% mitigated!
    deepMitigatedCandles[5] = bar(5, 96, 101, 91, 99);
    const deepInputs: TradeSetupEngineInputs = {
      ...fvgInputs,
      candles: deepMitigatedCandles,
    };

    expect(
      detectTradeSetups(deepInputs, {
        setupStrictMode: false,
        setupUseHybridConfluence: false,
        setupMinRr: 1.5,
        setupMinRiskPct: 0.002,
        setupFvgMaxMitigationPct: 0.7,
      })
    ).toHaveLength(0);

    // Raising setting to 0.85 allows the 80%-mitigated FVG POI
    const allowedAt85 = detectTradeSetups(deepInputs, {
      setupStrictMode: false,
      setupUseHybridConfluence: false,
      setupMinRr: 1.5,
      setupMinRiskPct: 0.002,
      setupFvgMaxMitigationPct: 0.85,
    });
    expect(allowedAt85).toHaveLength(1);
    expect(allowedAt85[0]?.poiLow).toBe(90);
    expect(allowedAt85[0]?.poiHigh).toBe(92);
    expect(allowedAt85[0]?.entry).toBeCloseTo(91);
  });

  it("fills gapped-through stops at candle open, supports optional TP trade-through, and excludes open TP1 runners from wins (F7/F8)", () => {
    // Long setup: OB [100, 110] (formed bar 0), sweep bar 1, touch bar 2 -> entry=105, SL=99, risk=6, TP1=117 (2R), TP2=129 (4R)
    const gapCandles = [
      bar(0, 100, 120, 100, 118),
      bar(1, 118, 120, 112, 114),
      bar(2, 114, 115, 102, 105), // setup forms at bar 2 close
      bar(3, 108, 109, 104, 106), // limit fills at 105
      bar(4, 95, 102, 94, 96), // gaps DOWN through SL 99 at open=95 -> fill at 95 (-10 / 6 = -1.6667R)
    ];

    const gapInputs: TradeSetupEngineInputs = {
      ...buildBaseInputs(gapCandles),
      majorBreaks: [
        {
          id: "brk:gap",
          type: "BOS",
          direction: "bullish",
          level: 120,
          pivotTime: at(gapCandles, 0).time,
          breakTime: at(gapCandles, 0).time,
          scope: "major",
          trendBefore: "none",
          trendAfter: "bullish",
          formedAt: at(gapCandles, 0).time,
          status: "active",
        },
      ],
      liquiditySweeps: [
        {
          id: "swp:gap",
          levelId: "lvl:gap",
          kind: "EQL",
          side: "low",
          level: 103,
          sweepPrice: 102,
          levelStartTime: at(gapCandles, 0).time,
          levelFormedAt: at(gapCandles, 0).time,
          time: at(gapCandles, 1).time,
          formedAt: at(gapCandles, 1).time,
        },
      ],
      orderBlocks: [
        {
          id: "ob:gap",
          direction: "bullish",
          scope: "major",
          originTime: at(gapCandles, 0).time,
          obTime: at(gapCandles, 0).time,
          startTime: at(gapCandles, 0).time,
          bodyLow: 100,
          bodyHigh: 110,
          wickLow: 100,
          wickHigh: 110,
          low: 100,
          high: 110,
          quality: "valid",
          status: "active",
          testCount: 0,
          formedAt: at(gapCandles, 0).time,
          formIndex: 0,
        },
      ],
      internalSwings: [
        {
          id: "sw:gap:tp1",
          scope: "internal",
          type: "high",
          price: 125,
          pivotTime: at(gapCandles, 0).time,
          pivotIndex: 0,
          formedAt: at(gapCandles, 0).time,
          confirmIndex: 0,
          status: "active",
        },
        {
          id: "sw:gap:tp2",
          scope: "internal",
          type: "high",
          price: 138,
          pivotTime: at(gapCandles, 0).time,
          pivotIndex: 0,
          formedAt: at(gapCandles, 0).time,
          confirmIndex: 0,
          status: "active",
        },
      ],
    };

    const gapRes = detectTradeSetups(gapInputs, {
      setupStrictMode: false,
      setupExitMode: "singleTp",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
    });
    expect(gapRes).toHaveLength(1);
    expect(gapRes[0]?.status).toBe("stopped");
    expect(gapRes[0]?.realizedR).toBeCloseTo((95 - 105) / 6, 5);

    // Optional TP trade-through pad: ATR=10, tpTradeThroughAtr=0.1 -> pad=1.0, TP1=125 needs high >= 126
    const tpTouchOnlyCandles = [
      gapCandles[0] as Candle,
      gapCandles[1] as Candle,
      gapCandles[2] as Candle,
      gapCandles[3] as Candle, // limit fills at 105
      bar(4, 106, 125.2, 104, 112), // touches 125.2 < 126 -> still active when pad=1.0
      bar(5, 112, 126.1, 111, 120), // trades >= 126 -> hits TP1 when pad=1.0
    ];
    const tpPadInputs: TradeSetupEngineInputs = {
      ...gapInputs,
      candles: tpTouchOnlyCandles,
      atr: tpTouchOnlyCandles.map(() => 10),
    };
    const withoutEnoughPad = detectTradeSetups(
      { ...tpPadInputs, candles: tpTouchOnlyCandles.slice(0, 5) },
      {
        setupStrictMode: false,
        setupExitMode: "singleTp",
        setupUseHybridConfluence: false,
        setupMinRr: 2,
        setupTpTradeThroughAtr: 0.1,
      }
    );
    expect(withoutEnoughPad[0]?.status).toBe("active");

    const withPadHit = detectTradeSetups(tpPadInputs, {
      setupStrictMode: false,
      setupExitMode: "singleTp",
      setupUseHybridConfluence: false,
      setupMinRr: 2,
      setupTpTradeThroughAtr: 0.1,
    });
    expect(withPadHit[0]?.status).toBe("tp1");
    expect(withPadHit[0]?.tp1At).toBe(at(tpTouchOnlyCandles, 5).time);

    // Open TP1 runner (partialBe with unresolved TP2): must NOT count as a closed win in computeTradeSetupStats
    const openRunnerRes = detectTradeSetups(
      {
        ...tpPadInputs,
        candles: [
          tpTouchOnlyCandles[0] as Candle,
          tpTouchOnlyCandles[1] as Candle,
          tpTouchOnlyCandles[2] as Candle,
          tpTouchOnlyCandles[3] as Candle,
          bar(4, 106, 127, 104, 124), // hits TP1=125 (closed 50%), TP2=138 still open -> resolvedAt undefined
        ],
      },
      {
        setupStrictMode: false,
        setupExitMode: "partialBe",
        setupUseHybridConfluence: false,
        setupMinRr: 2,
      }
    );
    expect(openRunnerRes[0]?.status).toBe("tp1");
    expect(openRunnerRes[0]?.resolvedAt).toBeUndefined();
    const runnerStats = computeTradeSetupStats(openRunnerRes);
    expect(runnerStats.resolved).toBe(0);
    expect(runnerStats.wins).toBe(0);
    expect(runnerStats.openRunners).toBe(1);
  });
});
