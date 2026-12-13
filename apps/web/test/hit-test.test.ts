import { describe, expect, it } from "vitest";
import {
  distanceToSegment,
  hitTestChartPoint,
  type HitTestCoordMapper,
} from "../src/chart/hitTest.js";
import type {
  EvaluatedPinnedItem,
  ManualDrawing,
  SrZone,
  Trendline,
} from "@trading-app/engine";

const mapper: HitTestCoordMapper = {
  timeToX: (timeSec) => (timeSec - 1000) / 10, // 10s per px
  priceToY: (price) => 500 - price, // 1 unit per px
  mediaWidth: 1000,
};

describe("chart pointer hitTest", () => {
  it("computes point-to-segment distance and prioritizes selected handles over drawing bodies and auto overlays", () => {
    expect(distanceToSegment(5, 5, 0, 0, 10, 0)).toBeCloseTo(5, 4);
    expect(distanceToSegment(15, 0, 0, 0, 10, 0)).toBeCloseTo(5, 4);

    const boxDrawing: ManualDrawing = {
      id: "draw:box:1",
      symbol: "BTCUSDT",
      sourceTf: "1h",
      kind: "box",
      color: "#2962ff",
      label: "Demand Box",
      locked: false,
      visibility: "all",
      payload: {
        kind: "box",
        p1: { time: 2000, price: 200 }, // x=100, y=300
        p2: { time: 4000, price: 100 }, // x=300, y=400
      },
      createdAt: 1000,
      updatedAt: 1000,
    };

    const pinnedLine: EvaluatedPinnedItem = {
      id: "pin:sr:1",
      symbol: "BTCUSDT",
      sourceTf: "4h",
      kind: "sr",
      label: "4h BUY ZONE",
      direction: "bullish",
      payload: {
        shape: "band",
        low: 195,
        high: 205,
        mid: 200,
        startTime: 1500,
        formedAt: 1600,
      },
      createdAt: 1600,
      updatedAt: 1600,
      broken: false,
      tested: false,
    };

    const autoSr: SrZone = {
      id: "sr:auto:1",
      low: 295,
      high: 305,
      mid: 300,
      formedAt: 1500,
      formIndex: 5,
      startTime: 1500,
      lastPivotTime: 1500,
      lastPivotIndex: 5,
      pivotCount: 2,
      touchCount: 1,
      qualityTouchCount: 1,
      flipCount: 0,
      strength: 4,
      role: "resistance",
      status: "active",
    };

    const autoTl: Trendline = {
      id: "tl:auto:1",
      side: "support",
      startTime: 1000, // x=0
      startPrice: 100, // y=400
      startIndex: 0,
      anchorTime: 3000, // x=200
      anchorPrice: 150, // y=350
      anchorIndex: 20,
      slopePerSec: 0.025,
      slopePerBar: 2.5,
      touchCount: 3,
      touchTimes: [1000, 3000],
      formedAt: 3000,
      formIndex: 20,
      status: "active",
    };

    // 1. Handle hit beats box/pin when pointer is within 8px of box p1 (x=100, y=300)
    const handleHit = hitTestChartPoint({
      x: 104,
      y: 303,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [boxDrawing],
      selectedDrawingId: "draw:box:1",
      pinnedItems: [pinnedLine],
      autoSrZones: [autoSr],
      autoTrendlines: [autoTl],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(handleHit?.kind).toBe("handle");
    if (handleHit?.kind === "handle") {
      expect(handleHit.handle).toBe("p1");
    }

    // 2. Box edge hit (not near handle): x=200, y=302 (near top edge y=300)
    const drawingHit = hitTestChartPoint({
      x: 200,
      y: 302,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [boxDrawing],
      selectedDrawingId: null,
      pinnedItems: [pinnedLine],
      autoSrZones: [autoSr],
      autoTrendlines: [autoTl],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(drawingHit?.kind).toBe("drawing");

    // 3. Pinned item hit (outside box, inside pin y=295..305): x=500, y=300
    const pinHit = hitTestChartPoint({
      x: 500,
      y: 300,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [],
      selectedDrawingId: null,
      pinnedItems: [pinnedLine],
      autoSrZones: [autoSr],
      autoTrendlines: [autoTl],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(pinHit?.kind).toBe("pin");

    // 4. Auto S/R hit: autoSr is price 295..305 -> y=195..205
    const srAutoHit = hitTestChartPoint({
      x: 500,
      y: 200,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [],
      selectedDrawingId: null,
      pinnedItems: [],
      autoSrZones: [autoSr],
      autoTrendlines: [],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(srAutoHit?.kind).toBe("auto");
    if (srAutoHit?.kind === "auto") {
      expect(srAutoHit.pinInput.kind).toBe("sr");
      expect(srAutoHit.pinInput.payload.shape).toBe("band");
    }

    // 5. Auto Trendline hit: midpoint (x=100, y=375)
    const tlAutoHit = hitTestChartPoint({
      x: 100,
      y: 377,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [],
      selectedDrawingId: null,
      pinnedItems: [],
      autoSrZones: [],
      autoTrendlines: [autoTl],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(tlAutoHit?.kind).toBe("auto");
    if (tlAutoHit?.kind === "auto") {
      expect(tlAutoHit.pinInput.kind).toBe("trendline");
      expect(tlAutoHit.pinInput.payload.shape).toBe("trendline");
    }
  });

  it("detects hray and fib body hits and handle hits", () => {
    const hray: ManualDrawing = {
      id: "draw:hray:1",
      symbol: "BTCUSDT",
      sourceTf: "1h",
      kind: "hray",
      color: "#2962ff",
      label: "Support Ray",
      locked: false,
      visibility: "all",
      payload: { kind: "hray", p1: { time: 2000, price: 250 } }, // x1=100, y1=250
      createdAt: 1000,
      updatedAt: 1000,
    };

    const fib: ManualDrawing = {
      id: "draw:fib:1",
      symbol: "BTCUSDT",
      sourceTf: "4h",
      kind: "fib",
      color: "#f7a600",
      label: "Fib OTE",
      locked: false,
      visibility: "all",
      payload: {
        kind: "fib",
        p1: { time: 1500, price: 100 }, // x=50, y=400
        p2: { time: 3500, price: 200 }, // x=250, y=300
      },
      createdAt: 1000,
      updatedAt: 1000,
    };

    // Before hray p1 (x=50 < 100): no hit
    expect(
      hitTestChartPoint({
        x: 50,
        y: 250,
        symbol: "BTCUSDT",
        timeframe: "1h",
        mapper,
        drawings: [hray],
        selectedDrawingId: null,
        pinnedItems: [],
        autoSrZones: [],
        autoTrendlines: [],
        autoObs: [],
        autoFvgs: [],
        autoVp: null,
      })
    ).toBeNull();

    // Along hray extending right (x=450, y=253): body hit
    const hrayHit = hitTestChartPoint({
      x: 450,
      y: 253,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [hray],
      selectedDrawingId: null,
      pinnedItems: [],
      autoSrZones: [],
      autoTrendlines: [],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(hrayHit?.kind).toBe("drawing");

    // Selected hray p1 handle hit (x=102, y=252)
    const hrayHandle = hitTestChartPoint({
      x: 102,
      y: 252,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [hray],
      selectedDrawingId: "draw:hray:1",
      pinnedItems: [],
      autoSrZones: [],
      autoTrendlines: [],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(hrayHandle?.kind).toBe("handle");
    if (hrayHandle?.kind === "handle") expect(hrayHandle.handle).toBe("p1");

    // Fib handle hit at p2 (x=252, y=298)
    const fibHandle = hitTestChartPoint({
      x: 252,
      y: 298,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [fib],
      selectedDrawingId: "draw:fib:1",
      pinnedItems: [],
      autoSrZones: [],
      autoTrendlines: [],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(fibHandle?.kind).toBe("handle");
    if (fibHandle?.kind === "handle") expect(fibHandle.handle).toBe("p2");

    // Fib body hit (inside box x=150, y=350)
    const fibBody = hitTestChartPoint({
      x: 150,
      y: 350,
      symbol: "BTCUSDT",
      timeframe: "1h",
      mapper,
      drawings: [fib],
      selectedDrawingId: null,
      pinnedItems: [],
      autoSrZones: [],
      autoTrendlines: [],
      autoObs: [],
      autoFvgs: [],
      autoVp: null,
    });
    expect(fibBody?.kind).toBe("drawing");
  });
});
