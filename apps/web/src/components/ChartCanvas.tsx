import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SeriesMarker } from "lightweight-charts";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  PriceScaleMode,
  createChart,
  createSeriesMarkers,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  TIMEFRAME_SECONDS,
  computePositionMetrics,
  evaluatePinnedItems,
  getActivePremiumDiscount,
  isDrawingVisibleOnTimeframe,
  resolveHtfTimeframes,
  selectBreakers,
  selectEstimatedLiquidations,
  selectFvgs,
  selectIfvgs,
  selectInducements,
  selectLiquidityLevels,
  selectLiquiditySweeps,
  selectOrderBlocks,
  selectStructureBreaks,
  selectTopSrZones,
  selectTopTrendlines,
  selectTradeSetups,
  translateDrawingPayload,
  type BreakerBlock,
  type Candle,
  type DrawingPoint,
  type EngineConfig,
  type FvgZone,
  type HtfBreakerItem,
  type HtfFvgItem,
  type HtfIfvgItem,
  type HtfLiquidityItem,
  type HtfOrderBlockItem,
  type HtfOverlayOptions,
  type ManualDrawing,
  type OrderBlock,
  type SrZone,
  type Timeframe,
  type Trendline,
  type VolumeProfileResult,
} from "@trading-app/engine";
import { BreakersPrimitive } from "../chart/breakersPrimitive.js";
import {
  hitTestChartPoint,
  type ChartHitResult,
  type DrawingHandleKey,
} from "../chart/hitTest.js";
import { ManualDrawingsPrimitive } from "../chart/manualDrawingsPrimitive.js";
import { FvgPrimitive } from "../chart/fvgPrimitive.js";
import { IfvgPrimitive } from "../chart/ifvgPrimitive.js";
import { InducementPrimitive } from "../chart/inducementPrimitive.js";
import { LiquidityPrimitive } from "../chart/liquidityPrimitive.js";
import { buildChartMarkers } from "../chart/markers.js";
import {
  computeScaledPriceRange,
  DEFAULT_RIGHT_OFFSET_BARS,
  isAwayFromLatestPosition,
} from "../chart/navigation.js";
import { OrderBlocksPrimitive } from "../chart/orderBlocksPrimitive.js";
import { OrderFlowPrimitive } from "../chart/orderFlowPrimitive.js";
import { PinnedItemsPrimitive } from "../chart/pinnedItemsPrimitive.js";
import { PremiumDiscountPrimitive } from "../chart/premiumDiscountPrimitive.js";
import {
  SessionsPrimitive,
  buildSessionsRenderConfig,
} from "../chart/sessionsPrimitive.js";
import { SrZonesPrimitive } from "../chart/srZonesPrimitive.js";
import { StructureBreaksPrimitive } from "../chart/structureBreaksPrimitive.js";
import { TradeSetupPrimitive } from "../chart/tradeSetupPrimitive.js";
import { TrendlinesPrimitive } from "../chart/trendlinesPrimitive.js";
import { VolumeProfilePrimitive } from "../chart/volumeProfilePrimitive.js";
import { AnalysisWorkerClient } from "../lib/analysisClient.js";
import type { HtfSeriesPayload } from "../workers/analysis.worker.js";
import {
  fetchKlines,
  createTrackedTrade,
  type DrawingUpsertInput,
} from "../lib/api.js";
import {
  MAX_CANDLES,
  applyLiveKline,
  formatPrice,
  formatVolume,
  isCandleStillForming,
  mergeReconnectedCandles,
  prependOlderCandles,
  upsertRecentCandles,
} from "../lib/candles.js";
import { BinanceKlineSocket } from "../lib/wsClient.js";
import {
  layersToEngineConfig,
  useChartStore,
  type InspectLayerToggles,
} from "../store/useChartStore.js";
import type { OhlcvReadout } from "../types.js";

const UP_COLOR = "#26a69a";
const DOWN_COLOR = "#ef5350";
const VOL_UP_COLOR = "rgba(38, 166, 154, 0.5)";
const VOL_DOWN_COLOR = "rgba(239, 83, 80, 0.5)";
const DRAWING_SWATCHES = [
  "#2962ff",
  "#26a69a",
  "#ef5350",
  "#f7a600",
  "#ab47bc",
  "#ffffff",
] as const;

type SelectedOverlayHit =
  | Extract<ChartHitResult, { readonly kind: "pin" }>
  | Extract<ChartHitResult, { readonly kind: "auto" }>;

function toDrawingUpsertInput(d: ManualDrawing): DrawingUpsertInput {
  return {
    id: d.id,
    symbol: d.symbol,
    sourceTf: d.sourceTf,
    kind: d.kind,
    color: d.color,
    label: d.label,
    locked: d.locked,
    visibility: d.visibility,
    payload: d.payload,
  };
}

function makeDrawingId(kind: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `draw:${kind}:${String(Date.now())}:${rand}`;
}

export function snapPointToCandleWick(
  point: DrawingPoint,
  candles: readonly Candle[],
  priceToY: (price: number) => number | null,
  enabled: boolean,
  barStepSec = 0
): DrawingPoint {
  if (!enabled || candles.length === 0) return point;

  // Binary search closest candle by timestamp
  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const cMid = candles[mid];
    if (!cMid) break;
    if (cMid.time < point.time) lo = mid + 1;
    else hi = mid;
  }

  let best = candles[lo];
  if (lo > 0) {
    const prev = candles[lo - 1];
    if (
      prev &&
      best &&
      Math.abs(prev.time - point.time) < Math.abs(best.time - point.time)
    ) {
      best = prev;
    }
  }
  if (!best) return point;
  if (barStepSec > 0 && Math.abs(best.time - point.time) > barStepSec * 2) {
    return point;
  }

  const yCursor = priceToY(point.price);
  const wicks = [best.high, best.low];
  const allOhlc = [best.high, best.low, best.open, best.close];

  let bestPrice = point.price;
  let bestDist = Infinity;

  if (yCursor !== null) {
    for (const wp of wicks) {
      const yWick = priceToY(wp);
      if (yWick !== null) {
        const d = Math.abs(yCursor - yWick);
        if (d <= 14 && d < bestDist) {
          bestDist = d;
          bestPrice = wp;
        }
      }
    }
    if (!Number.isFinite(bestDist)) {
      for (const op of allOhlc) {
        const yO = priceToY(op);
        if (yO !== null) {
          const d = Math.abs(yCursor - yO);
          if (d < bestDist) {
            bestDist = d;
            bestPrice = op;
          }
        }
      }
    }
  } else {
    for (const op of allOhlc) {
      const d = Math.abs(point.price - op);
      if (d < bestDist) {
        bestDist = d;
        bestPrice = op;
      }
    }
  }

  return { time: best.time, price: bestPrice };
}

function toChartTime(sec: number): UTCTimestamp {
  return sec as UTCTimestamp;
}

function toCandlestickDatum(c: Candle): CandlestickData<UTCTimestamp> {
  return {
    time: toChartTime(c.time),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
  };
}

function toVolumeDatum(c: Candle): HistogramData<UTCTimestamp> {
  return {
    time: toChartTime(c.time),
    value: c.volume,
    color: c.close >= c.open ? VOL_UP_COLOR : VOL_DOWN_COLOR,
  };
}

export function ChartCanvas() {
  const symbol = useChartStore((s) => s.symbol);
  const timeframe = useChartStore((s) => s.timeframe);
  const logScale = useChartStore((s) => s.logScale);
  const autoScale = useChartStore((s) => s.autoScale);
  const symbols = useChartStore((s) => s.symbols);
  const layers = useChartStore((s) => s.layers);
  const analysisResult = useChartStore((s) => s.analysisResult);
  const htfOverlays = useChartStore((s) => s.htfOverlays);
  const showPinned = useChartStore((s) => s.showPinned);
  const pinnedItems = useChartStore((s) => s.pinnedItems);
  const loadPins = useChartStore((s) => s.loadPins);
  const setEvaluatedPinnedItems = useChartStore(
    (s) => s.setEvaluatedPinnedItems
  );
  const setConnectionStatus = useChartStore((s) => s.setConnectionStatus);
  const setAnalysisResult = useChartStore((s) => s.setAnalysisResult);
  const setHtfOverlays = useChartStore((s) => s.setHtfOverlays);
  const setAutoScale = useChartStore((s) => s.setAutoScale);
  const chartMode = useChartStore((s) => s.chartMode);
  const inspectState = useChartStore((s) => s.inspectState);
  const toggleInspectLayer = useChartStore((s) => s.toggleInspectLayer);
  const exitInspectMode = useChartStore((s) => s.exitInspectMode);
  const pinItem = useChartStore((s) => s.pinItem);
  const unpinItem = useChartStore((s) => s.unpinItem);
  const evaluatedPinnedItems = useChartStore((s) => s.evaluatedPinnedItems);
  const activeTool = useChartStore((s) => s.activeTool);
  const setActiveTool = useChartStore((s) => s.setActiveTool);
  const manualDrawings = useChartStore((s) => s.manualDrawings);
  const selectedDrawingId = useChartStore((s) => s.selectedDrawingId);
  const setSelectedDrawingId = useChartStore((s) => s.setSelectedDrawingId);
  const drawingError = useChartStore((s) => s.drawingError);
  const clearDrawingError = useChartStore((s) => s.clearDrawingError);
  const loadDrawings = useChartStore((s) => s.loadDrawings);
  const createDrawing = useChartStore((s) => s.createDrawing);
  const updateDrawing = useChartStore((s) => s.updateDrawing);
  const removeDrawing = useChartStore((s) => s.removeDrawing);
  const magnetEnabled = useChartStore((s) => s.magnetEnabled);
  const toggleMagnet = useChartStore((s) => s.toggleMagnet);

  const isInspectActive =
    chartMode === "inspect" &&
    inspectState !== null &&
    inspectState.symbol === symbol &&
    inspectState.timeframe === timeframe;
  const activeInspect = isInspectActive ? inspectState : null;

  const symbolMeta = useMemo(
    () => symbols.find((item) => item.symbol === symbol),
    [symbols, symbol]
  );
  const precision = symbolMeta?.precision ?? 2;
  const minMove = useMemo(() => {
    if (!symbolMeta) return 0.01;
    const parsed = Number(symbolMeta.tickSize);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 10 ** -precision;
  }, [symbolMeta, precision]);

  const engineConfig: EngineConfig = useMemo(
    () => layersToEngineConfig(layers),
    [layers]
  );
  const resolvedHtfs = useMemo(
    () =>
      resolveHtfTimeframes(timeframe, {
        ...layers.htf,
        enabled: layers.htf.enabled || layers.tradeSetup.enabled,
      }),
    [timeframe, layers.htf, layers.tradeSetup.enabled]
  );
  const htfOverlayOptions: HtfOverlayOptions = useMemo(
    () => ({
      hideFilledFvgs: layers.fvg.hideFilled,
      hideWeakObs: layers.ob.hideWeak,
      showPdhPdl: layers.liquidity.showPdhPdl,
      hideInvalidatedIfvgs: layers.ifvg.hideInvalidated,
      hideWeakBreakers: layers.breakers.hideWeak,
      hideInvalidatedBreakers: layers.breakers.hideInvalidated,
      maxPerLayer: 5,
    }),
    [
      layers.fvg.hideFilled,
      layers.ob.hideWeak,
      layers.liquidity.showPdhPdl,
      layers.ifvg.hideInvalidated,
      layers.breakers.hideWeak,
      layers.breakers.hideInvalidated,
    ]
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const srPrimitiveRef = useRef<SrZonesPrimitive | null>(null);
  const fvgPrimitiveRef = useRef<FvgPrimitive | null>(null);
  const ifvgPrimitiveRef = useRef<IfvgPrimitive | null>(null);
  const obPrimitiveRef = useRef<OrderBlocksPrimitive | null>(null);
  const breakersPrimitiveRef = useRef<BreakersPrimitive | null>(null);
  const liqPrimitiveRef = useRef<LiquidityPrimitive | null>(null);
  const inducementPrimitiveRef = useRef<InducementPrimitive | null>(null);
  const pdPrimitiveRef = useRef<PremiumDiscountPrimitive | null>(null);
  const sessionsPrimitiveRef = useRef<SessionsPrimitive | null>(null);
  const bosChochPrimitiveRef = useRef<StructureBreaksPrimitive | null>(null);
  const tradeSetupPrimitiveRef = useRef<TradeSetupPrimitive | null>(null);
  const volumeProfilePrimitiveRef = useRef<VolumeProfilePrimitive | null>(null);
  const orderFlowPrimitiveRef = useRef<OrderFlowPrimitive | null>(null);
  const trendlinesPrimitiveRef = useRef<TrendlinesPrimitive | null>(null);
  const pinnedItemsPrimitiveRef = useRef<PinnedItemsPrimitive | null>(null);
  const manualDrawingsPrimitiveRef = useRef<ManualDrawingsPrimitive | null>(
    null
  );
  const workerClientRef = useRef<AnalysisWorkerClient | null>(null);
  const draftDrawingRef = useRef<ManualDrawing | null>(null);
  const measureRef = useRef<{
    p1: DrawingPoint;
    p2: DrawingPoint;
    locked: boolean;
  } | null>(null);
  const dragStateRef = useRef<
    | {
        readonly kind: "handle";
        readonly handle: DrawingHandleKey;
        latestDrawing: ManualDrawing;
      }
    | {
        readonly kind: "move";
        readonly originDrawing: ManualDrawing;
        readonly startTimeSec: number;
        readonly startPrice: number;
        readonly startX: number;
        readonly startY: number;
        moved: boolean;
        latestDrawing: ManualDrawing;
      }
    | null
  >(null);
  const pointerDownPosRef = useRef<{ readonly x: number; readonly y: number } | null>(
    null
  );
  const visibleAutoRef = useRef<{
    srZones: readonly SrZone[];
    trendlines: readonly Trendline[];
    obs: readonly OrderBlock[];
    fvgs: readonly FvgZone[];
    vp: VolumeProfileResult | null;
  }>({
    srZones: [],
    trendlines: [],
    obs: [],
    fvgs: [],
    vp: null,
  });

  const candlesRef = useRef<Candle[]>([]);
  const candleByTimeRef = useRef<Map<number, Candle>>(new Map());
  const htfCacheRef = useRef<Map<string, Candle[]>>(new Map());
  const htfFetchedAtRef = useRef<Map<string, number>>(new Map());
  const lastHtfBucketRef = useRef<Map<string, number>>(new Map());
  const formingTimeRef = useRef<number | null>(null);
  const reconnectingBackfillRef = useRef<boolean>(false);
  const liveWsProtectedTimesRef = useRef<Set<number>>(new Set());
  const isHoveringRef = useRef(false);
  const isPagingRef = useRef(false);
  const hasMoreHistoryRef = useRef(true);
  const generationRef = useRef(0);
  const socketRef = useRef<BinanceKlineSocket | null>(null);
  const engineConfigRef = useRef<EngineConfig>(engineConfig);
  engineConfigRef.current = engineConfig;
  const resolvedHtfsRef = useRef<readonly Timeframe[]>(resolvedHtfs);
  resolvedHtfsRef.current = resolvedHtfs;
  const htfEnabledRef = useRef(layers.htf.enabled || layers.tradeSetup.enabled);
  htfEnabledRef.current = layers.htf.enabled || layers.tradeSetup.enabled;
  const htfOverlayOptsRef = useRef<HtfOverlayOptions>(htfOverlayOptions);
  htfOverlayOptsRef.current = htfOverlayOptions;
  const logScaleRef = useRef(logScale);
  logScaleRef.current = logScale;
  const autoScaleRef = useRef(autoScale);
  autoScaleRef.current = autoScale;
  const setAutoScaleRef = useRef(setAutoScale);
  setAutoScaleRef.current = setAutoScale;
  const lastAnalyzedClosedRef = useRef<{
    count: number;
    lastTime: number | null;
  }>({ count: 0, lastTime: null });

  const [loading, setLoading] = useState(true);
  const [pagingOlder, setPagingOlder] = useState(false);
  const [isAwayFromLatest, setIsAwayFromLatest] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [readout, setReadout] = useState<OhlcvReadout | null>(null);
  const [selectedHit, setSelectedHit] = useState<SelectedOverlayHit | null>(
    null
  );
  const [labelDraft, setLabelDraft] = useState("");
  const [trackedDrawId, setTrackedDrawId] = useState<string | null>(null);

  const activeContextRef = useRef({ symbol, timeframe });
  activeContextRef.current = { symbol, timeframe };

  const getClosedCandles = useCallback((): Candle[] => {
    const all = candlesRef.current;
    if (all.length === 0) return [];
    const formingTime = formingTimeRef.current;
    if (formingTime === null) return all;
    const last = all[all.length - 1];
    if (last && last.time === formingTime) {
      return all.slice(0, -1);
    }
    return all;
  }, []);

  const triggerAnalysis = useCallback(
    (mode: "reset" | "append" | "reconfig" = "reset") => {
      const closed = getClosedCandles();
      if (closed.length === 0) {
        lastAnalyzedClosedRef.current = { count: 0, lastTime: null };
        setAnalysisResult(null);
        return;
      }

      if (mode === "reconfig") {
        if (lastAnalyzedClosedRef.current.count === closed.length) {
          workerClientRef.current?.reconfig(engineConfigRef.current, closed);
          return;
        }
      }

      const lastClosed = closed[closed.length - 1];
      const prevClosed = closed[closed.length - 2];
      if (
        mode === "append" &&
        lastClosed &&
        closed.length === lastAnalyzedClosedRef.current.count + 1 &&
        prevClosed?.time === lastAnalyzedClosedRef.current.lastTime
      ) {
        lastAnalyzedClosedRef.current = {
          count: closed.length,
          lastTime: lastClosed.time,
        };
        workerClientRef.current?.append(
          lastClosed,
          engineConfigRef.current,
          closed
        );
        return;
      }

      lastAnalyzedClosedRef.current = {
        count: closed.length,
        lastTime: lastClosed ? lastClosed.time : null,
      };
      workerClientRef.current?.reset(closed, engineConfigRef.current);
    },
    [getClosedCandles, setAnalysisResult]
  );

  const triggerHtfAnalysis = useCallback(() => {
    const ltfCandles = candlesRef.current;
    const activeHtfs = resolvedHtfsRef.current;
    if (
      !htfEnabledRef.current ||
      activeHtfs.length === 0 ||
      ltfCandles.length === 0
    ) {
      setHtfOverlays([]);
      if (ltfCandles.length > 0) {
        workerClientRef.current?.analyzeHtf(
          [],
          ltfCandles,
          engineConfigRef.current,
          htfOverlayOptsRef.current
        );
      }
      return;
    }

    const { symbol: curSymbol } = activeContextRef.current;
    const series: HtfSeriesPayload[] = [];
    for (const htf of activeHtfs) {
      const cached = htfCacheRef.current.get(`${curSymbol}:${htf}`);
      if (cached && cached.length > 0) {
        series.push({ htf, candles: cached });
      }
    }

    if (series.length === 0) return;

    workerClientRef.current?.analyzeHtf(
      series,
      ltfCandles,
      engineConfigRef.current,
      htfOverlayOptsRef.current
    );
  }, [setHtfOverlays]);

  const syncLookupMap = useCallback((candles: readonly Candle[]) => {
    const map = new Map<number, Candle>();
    for (const c of candles) {
      map.set(c.time, c);
    }
    candleByTimeRef.current = map;
  }, []);

  const applyAllCandlesToChart = useCallback(
    (candles: readonly Candle[]) => {
      candlesRef.current = [...candles];
      syncLookupMap(candles);
      candleSeriesRef.current?.setData(candles.map(toCandlestickDatum));
      volumeSeriesRef.current?.setData(candles.map(toVolumeDatum));
      if (!isHoveringRef.current) {
        const latest = candles[candles.length - 1];
        setReadout(
          latest
            ? {
                ...latest,
                isForming:
                  formingTimeRef.current !== null &&
                  latest.time === formingTimeRef.current,
              }
            : null
        );
      }
    },
    [syncLookupMap]
  );

  useEffect(() => {
    const workerClient = new AnalysisWorkerClient(
      (result) => {
        setAnalysisResult(result);
      },
      (overlays) => {
        setHtfOverlays(overlays);
      }
    );
    workerClientRef.current = workerClient;

    return () => {
      workerClient.dispose();
      workerClientRef.current = null;
    };
  }, [setAnalysisResult, setHtfOverlays]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: "#131722" },
        textColor: "#d1d4dc",
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif",
      },
      grid: {
        vertLines: { color: "#2a2e39" },
        horzLines: { color: "#2a2e39" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "#758696",
          labelBackgroundColor: "#2a2e39",
        },
        horzLine: {
          color: "#758696",
          labelBackgroundColor: "#2a2e39",
        },
      },
      rightPriceScale: {
        borderColor: "#2a2e39",
        autoScale: autoScaleRef.current,
        scaleMargins: {
          top: 0.14,
          bottom: 0.08,
        },
      },
      timeScale: {
        borderColor: "#2a2e39",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: DEFAULT_RIGHT_OFFSET_BARS,
        fixRightEdge: false,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: true,
      },
      handleScale: {
        mouseWheel: true,
        pinch: true,
        axisPressedMouseMove: {
          time: true,
          price: true,
        },
        axisDoubleClickReset: {
          time: true,
          price: true,
        },
      },
      width: el.clientWidth,
      height: el.clientHeight,
    });

    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: UP_COLOR,
        downColor: DOWN_COLOR,
        borderVisible: false,
        wickUpColor: UP_COLOR,
        wickDownColor: DOWN_COLOR,
        priceLineVisible: true,
        lastValueVisible: true,
      },
      0
    );

    const volumeSeries = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: "volume" },
        priceScaleId: "",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1
    );

    const panes = chart.panes();
    panes[0]?.setStretchFactor(0.8);
    panes[1]?.setStretchFactor(0.2);

    const srPrimitive = new SrZonesPrimitive();
    const fvgPrimitive = new FvgPrimitive();
    const ifvgPrimitive = new IfvgPrimitive();
    const obPrimitive = new OrderBlocksPrimitive();
    const breakersPrimitive = new BreakersPrimitive();
    const liqPrimitive = new LiquidityPrimitive();
    const inducementPrimitive = new InducementPrimitive();
    const pdPrimitive = new PremiumDiscountPrimitive();
    const sessionsPrimitive = new SessionsPrimitive();
    const bosChochPrimitive = new StructureBreaksPrimitive();
    const tradeSetupPrimitive = new TradeSetupPrimitive();
    const volumeProfilePrimitive = new VolumeProfilePrimitive();
    const orderFlowPrimitive = new OrderFlowPrimitive();
    const trendlinesPrimitive = new TrendlinesPrimitive();
    const pinnedItemsPrimitive = new PinnedItemsPrimitive();
    const manualDrawingsPrimitive = new ManualDrawingsPrimitive();
    candleSeries.attachPrimitive(volumeProfilePrimitive);
    candleSeries.attachPrimitive(sessionsPrimitive);
    candleSeries.attachPrimitive(pdPrimitive);
    candleSeries.attachPrimitive(srPrimitive);
    candleSeries.attachPrimitive(fvgPrimitive);
    candleSeries.attachPrimitive(ifvgPrimitive);
    candleSeries.attachPrimitive(obPrimitive);
    candleSeries.attachPrimitive(breakersPrimitive);
    candleSeries.attachPrimitive(liqPrimitive);
    candleSeries.attachPrimitive(inducementPrimitive);
    candleSeries.attachPrimitive(bosChochPrimitive);
    candleSeries.attachPrimitive(orderFlowPrimitive);
    candleSeries.attachPrimitive(trendlinesPrimitive);
    candleSeries.attachPrimitive(pinnedItemsPrimitive);
    candleSeries.attachPrimitive(tradeSetupPrimitive);
    candleSeries.attachPrimitive(manualDrawingsPrimitive);
    const markersPlugin = createSeriesMarkers(candleSeries, []);

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    srPrimitiveRef.current = srPrimitive;
    fvgPrimitiveRef.current = fvgPrimitive;
    ifvgPrimitiveRef.current = ifvgPrimitive;
    obPrimitiveRef.current = obPrimitive;
    breakersPrimitiveRef.current = breakersPrimitive;
    liqPrimitiveRef.current = liqPrimitive;
    inducementPrimitiveRef.current = inducementPrimitive;
    pdPrimitiveRef.current = pdPrimitive;
    sessionsPrimitiveRef.current = sessionsPrimitive;
    bosChochPrimitiveRef.current = bosChochPrimitive;
    tradeSetupPrimitiveRef.current = tradeSetupPrimitive;
    volumeProfilePrimitiveRef.current = volumeProfilePrimitive;
    orderFlowPrimitiveRef.current = orderFlowPrimitive;
    trendlinesPrimitiveRef.current = trendlinesPrimitive;
    pinnedItemsPrimitiveRef.current = pinnedItemsPrimitive;
    manualDrawingsPrimitiveRef.current = manualDrawingsPrimitive;
    markersPluginRef.current = markersPlugin;

    const resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        chart.resize(Math.floor(width), Math.floor(height));
      }
    });
    resizeObserver.observe(el);

    chart.subscribeCrosshairMove((param) => {
      if (!param.time || typeof param.time !== "number") {
        isHoveringRef.current = false;
        const latest = candlesRef.current[candlesRef.current.length - 1];
        setReadout(
          latest
            ? {
                ...latest,
                isForming:
                  formingTimeRef.current !== null &&
                  latest.time === formingTimeRef.current,
              }
            : null
        );
        return;
      }
      const match = candleByTimeRef.current.get(param.time);
      if (match) {
        isHoveringRef.current = true;
        setReadout({
          ...match,
          isForming:
            formingTimeRef.current !== null &&
            match.time === formingTimeRef.current,
        });
      }
    });

    const loadOlderHistory = async () => {
      if (
        isPagingRef.current ||
        !hasMoreHistoryRef.current ||
        candlesRef.current.length === 0 ||
        candlesRef.current.length >= MAX_CANDLES
      ) {
        return;
      }

      const earliest = candlesRef.current[0];
      if (!earliest) return;

      const gen = generationRef.current;
      const { symbol: reqSymbol, timeframe: reqTimeframe } =
        activeContextRef.current;

      isPagingRef.current = true;
      setPagingOlder(true);

      try {
        const older = await fetchKlines(
          reqSymbol,
          reqTimeframe,
          1500,
          earliest.time * 1000 - 1
        );
        if (gen !== generationRef.current) return;

        if (older.length < 1500) {
          hasMoreHistoryRef.current = false;
        }

        const { candles: merged, addedCount } = prependOlderCandles(
          candlesRef.current,
          older,
          MAX_CANDLES
        );
        if (addedCount > 0) {
          const prevRange = chart.timeScale().getVisibleLogicalRange();
          applyAllCandlesToChart(merged);
          triggerAnalysis("reset");
          triggerHtfAnalysis();
          if (prevRange) {
            chart.timeScale().setVisibleLogicalRange({
              from: prevRange.from + addedCount,
              to: prevRange.to + addedCount,
            });
          }
        }
        if (merged.length >= MAX_CANDLES) {
          hasMoreHistoryRef.current = false;
        }
        if (!hasMoreHistoryRef.current) {
          chart.timeScale().applyOptions({ fixLeftEdge: true });
        }
      } catch {
        // Leave existing candles intact if left-scroll paging fails transiently.
      } finally {
        if (gen === generationRef.current) {
          isPagingRef.current = false;
          setPagingOlder(false);
        }
      }
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range === null) return;

      const totalBars = candlesRef.current.length;
      if (totalBars > 0) {
        const scrollPos = chart.timeScale().scrollPosition();
        setIsAwayFromLatest(
          isAwayFromLatestPosition(scrollPos, range.to - range.from)
        );
      } else {
        setIsAwayFromLatest(false);
      }

      if (range.from < 20) {
        void loadOlderHistory();
      }
    });

    const syncAutoScaleFromChart = () => {
      const actualAuto = chart.priceScale("right").options().autoScale;
      if (actualAuto !== autoScaleRef.current) {
        setAutoScaleRef.current(actualAuto);
      }
    };

    const handlePointerUp = () => {
      syncAutoScaleFromChart();
    };

    const handleDblClick = () => {
      window.requestAnimationFrame(() => {
        syncAutoScaleFromChart();
      });
    };

    const handleWheelCapture = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.shiftKey) return;
      const delta =
        Math.abs(event.deltaY) >= Math.abs(event.deltaX)
          ? event.deltaY
          : event.deltaX;
      if (delta === 0) return;

      event.preventDefault();
      event.stopPropagation();

      const rightScale = chart.priceScale("right");
      const visibleRange = rightScale.getVisibleRange();
      if (!visibleRange) return;

      const scaled = computeScaledPriceRange(
        visibleRange,
        delta,
        logScaleRef.current
      );
      if (!scaled) return;

      rightScale.setVisibleRange(scaled);
      setAutoScaleRef.current(false);
    };

    window.addEventListener("pointerup", handlePointerUp);
    el.addEventListener("dblclick", handleDblClick);
    el.addEventListener("wheel", handleWheelCapture, {
      capture: true,
      passive: false,
    });

    return () => {
      window.removeEventListener("pointerup", handlePointerUp);
      el.removeEventListener("dblclick", handleDblClick);
      el.removeEventListener("wheel", handleWheelCapture, { capture: true });
      resizeObserver.disconnect();
      socketRef.current?.dispose();
      socketRef.current = null;
      markersPlugin.detach();
      candleSeries.detachPrimitive(volumeProfilePrimitive);
      candleSeries.detachPrimitive(sessionsPrimitive);
      candleSeries.detachPrimitive(pdPrimitive);
      candleSeries.detachPrimitive(srPrimitive);
      candleSeries.detachPrimitive(fvgPrimitive);
      candleSeries.detachPrimitive(ifvgPrimitive);
      candleSeries.detachPrimitive(obPrimitive);
      candleSeries.detachPrimitive(breakersPrimitive);
      candleSeries.detachPrimitive(liqPrimitive);
      candleSeries.detachPrimitive(inducementPrimitive);
      candleSeries.detachPrimitive(bosChochPrimitive);
      candleSeries.detachPrimitive(orderFlowPrimitive);
      candleSeries.detachPrimitive(trendlinesPrimitive);
      candleSeries.detachPrimitive(pinnedItemsPrimitive);
      candleSeries.detachPrimitive(tradeSetupPrimitive);
      candleSeries.detachPrimitive(manualDrawingsPrimitive);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      manualDrawingsPrimitiveRef.current = null;
      srPrimitiveRef.current = null;
      fvgPrimitiveRef.current = null;
      ifvgPrimitiveRef.current = null;
      obPrimitiveRef.current = null;
      breakersPrimitiveRef.current = null;
      liqPrimitiveRef.current = null;
      inducementPrimitiveRef.current = null;
      pdPrimitiveRef.current = null;
      sessionsPrimitiveRef.current = null;
      bosChochPrimitiveRef.current = null;
      tradeSetupPrimitiveRef.current = null;
      volumeProfilePrimitiveRef.current = null;
      orderFlowPrimitiveRef.current = null;
      trendlinesPrimitiveRef.current = null;
      pinnedItemsPrimitiveRef.current = null;
      markersPluginRef.current = null;
    };
  }, [applyAllCandlesToChart, triggerAnalysis, triggerHtfAnalysis]);

  useEffect(() => {
    chartRef.current?.priceScale("right").applyOptions({
      mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      autoScale,
    });
  }, [logScale, autoScale]);

  useEffect(() => {
    candleSeriesRef.current?.applyOptions({
      priceFormat: {
        type: "price",
        precision,
        minMove,
      },
    });
  }, [precision, minMove]);

  // Re-run analysis when engine config parameters change
  useEffect(() => {
    triggerAnalysis("reconfig");
    triggerHtfAnalysis();
  }, [
    engineConfig.internalSwingN,
    engineConfig.majorSwingN,
    engineConfig.srLookbackCandles,
    engineConfig.srAtrTolerance,
    engineConfig.fvgMinAtrMultiple,
    engineConfig.fvgMaxAgeCandles,
    engineConfig.obUseWick,
    engineConfig.obRequireFvg,
    engineConfig.obInvalidateMode,
    engineConfig.liquidityScope,
    engineConfig.liquidityAtrTolerance,
    engineConfig.displacementOnlyWithFvg,
    engineConfig.setupStrictMode,
    engineConfig.setupExitMode,
    engineConfig.triggerLookbackBars,
    engineConfig.setupHtfMode,
    engineConfig.setupEntryMode,
    engineConfig.setupMinRr,
    engineConfig.setupSlAtrBuffer,
    engineConfig.setupMaxRiskAtr,
    engineConfig.setupMinRiskPct,
    engineConfig.setupMinScore,
    engineConfig.setupRequireRejectionBody,
    engineConfig.setupDcaEnabled,
    engineConfig.setupShockGuard,
    engineConfig.setupUseHybridConfluence,
    engineConfig.setupTwoZoneSplit,
    engineConfig.vpLookbackCandles,
    engineConfig.vpBins,
    engineConfig.shockAtrMultiple,
    engineConfig.shockVolMultiple,
    engineConfig.shockCooldownBars,
    htfOverlayOptions.hideFilledFvgs,
    htfOverlayOptions.hideWeakObs,
    htfOverlayOptions.showPdhPdl,
    htfOverlayOptions.hideInvalidatedIfvgs,
    htfOverlayOptions.hideWeakBreakers,
    htfOverlayOptions.hideInvalidatedBreakers,
    triggerAnalysis,
    triggerHtfAnalysis,
  ]);

  // Fetch 1,500 HTF candles in background when HTF overlay OR Trade setups need HTF context
  useEffect(() => {
    if (
      (!layers.htf.enabled && !layers.tradeSetup.enabled) ||
      resolvedHtfs.length === 0
    ) {
      setHtfOverlays([]);
      return;
    }

    const controller = new AbortController();
    const gen = generationRef.current;

    const loadHtf = async () => {
      try {
        await Promise.all(
          resolvedHtfs.map(async (htf) => {
            const cacheKey = `${symbol}:${htf}`;
            const fetchedAt = htfFetchedAtRef.current.get(cacheKey);
            if (
              htfCacheRef.current.has(cacheKey) &&
              fetchedAt !== undefined &&
              Date.now() - fetchedAt < 15_000
            ) {
              return;
            }
            const fetched = await fetchKlines(
              symbol,
              htf,
              1500,
              undefined,
              controller.signal
            );
            if (controller.signal.aborted || gen !== generationRef.current) {
              return;
            }
            htfCacheRef.current.set(cacheKey, fetched);
            htfFetchedAtRef.current.set(cacheKey, Date.now());
            const newest = fetched[fetched.length - 1];
            if (newest) {
              lastHtfBucketRef.current.set(
                cacheKey,
                Math.floor(newest.time / TIMEFRAME_SECONDS[htf])
              );
            }
          })
        );
        if (!controller.signal.aborted && gen === generationRef.current) {
          triggerHtfAnalysis();
        }
      } catch {
        // Ignore transient HTF fetch failures; keep existing overlays cleanly.
      }
    };

    void loadHtf();

    return () => {
      controller.abort();
    };
  }, [
    symbol,
    timeframe,
    layers.htf.enabled,
    layers.tradeSetup.enabled,
    resolvedHtfs,
    setHtfOverlays,
    triggerHtfAnalysis,
  ]);

  // Sync visual layers (markers + S/R primitives) whenever result or layer settings change
  useEffect(() => {
    const lastCandle = candlesRef.current[candlesRef.current.length - 1];
    const currentPrice = lastCandle?.close ?? 0;

    if (activeInspect) {
      const { entry, toggles } = activeInspect;
      const art = entry.inspectArtifacts;
      const isLong = entry.setup.direction === "long";

      const inspectMarkers: SeriesMarker<Time>[] = [];
      if (toggles.trigger) {
        if (art.sweepTime !== undefined) {
          inspectMarkers.push({
            time: toChartTime(art.sweepTime),
            position: isLong ? "belowBar" : "aboveBar",
            color: "#f7a600",
            shape: isLong ? "arrowUp" : "arrowDown",
            text: "Sweep",
            size: 1,
          });
        }
        if (art.chochTime !== undefined) {
          inspectMarkers.push({
            time: toChartTime(art.chochTime),
            position: isLong ? "belowBar" : "aboveBar",
            color: "#26c6da",
            shape: isLong ? "arrowUp" : "arrowDown",
            text: "CHoCH",
            size: 1,
          });
        }
        inspectMarkers.sort((a, b) => Number(a.time) - Number(b.time));
      }
      markersPluginRef.current?.setMarkers(inspectMarkers);

      srPrimitiveRef.current?.setZones({
        zones: toggles.srZone && art.srZone ? [art.srZone] : [],
        supportColor: layers.sr.supportColor,
        resistanceColor: layers.sr.resistanceColor,
      });

      bosChochPrimitiveRef.current?.setBreaks({
        breaks: [],
        showLabels: false,
        bullishColor: layers.bosChoch.bullishColor,
        bearishColor: layers.bosChoch.bearishColor,
      });

      const poiFvg: FvgZone[] =
        toggles.poi && art.poi && art.poi.kind === "fvg"
          ? [
              {
                id: `inspect:${entry.id}:fvg`,
                direction: art.poi.direction,
                initialLow: art.poi.low,
                initialHigh: art.poi.high,
                low: art.poi.low,
                high: art.poi.high,
                formedAt: art.poi.formedAt,
                formIndex: 0,
                startTime: art.poi.startTime,
                status: "open",
              },
            ]
          : [];
      fvgPrimitiveRef.current?.setFvgs({
        fvgs: poiFvg,
        htfFvgs: [],
        bullishColor: layers.fvg.bullishColor,
        bearishColor: layers.fvg.bearishColor,
      });

      ifvgPrimitiveRef.current?.setIfvgs({
        ifvgs: [],
        htfIfvgs: [],
        bullishColor: layers.ifvg.bullishColor,
        bearishColor: layers.ifvg.bearishColor,
      });

      const poiOb: OrderBlock[] =
        toggles.poi && art.poi && art.poi.kind === "ob"
          ? [
              {
                id: `inspect:${entry.id}:ob`,
                direction: art.poi.direction,
                scope: "major",
                quality: "valid",
                originTime: art.poi.startTime,
                obTime: art.poi.startTime,
                low: art.poi.low,
                high: art.poi.high,
                bodyLow: art.poi.low,
                bodyHigh: art.poi.high,
                wickLow: art.poi.low,
                wickHigh: art.poi.high,
                startTime: art.poi.startTime,
                formedAt: art.poi.formedAt,
                formIndex: 0,
                testCount: 0,
                status: "active",
              },
            ]
          : [];
      obPrimitiveRef.current?.setOrderBlocks({
        orderBlocks: poiOb,
        htfOrderBlocks: [],
        bullishColor: layers.ob.bullishColor,
        bearishColor: layers.ob.bearishColor,
      });

      const poiBreaker: BreakerBlock[] =
        toggles.poi && art.poi && art.poi.kind === "breaker"
          ? [
              {
                id: `inspect:${entry.id}:brk`,
                direction: art.poi.direction,
                scope: "major",
                quality: "confirmed",
                sourceObId: entry.setup.poiId,
                originTime: art.poi.startTime,
                obTime: art.poi.startTime,
                low: art.poi.low,
                high: art.poi.high,
                bodyLow: art.poi.low,
                bodyHigh: art.poi.high,
                wickLow: art.poi.low,
                wickHigh: art.poi.high,
                startTime: art.poi.startTime,
                formedAt: art.poi.formedAt,
                formIndex: 0,
                testCount: 0,
                status: "active",
              },
            ]
          : [];
      breakersPrimitiveRef.current?.setBreakers({
        breakers: poiBreaker,
        htfBreakers: [],
        bullishColor: layers.breakers.bullishColor,
        bearishColor: layers.breakers.bearishColor,
      });

      liqPrimitiveRef.current?.setLevels({
        levels: [],
        htfLevels: [],
        sweeps: [],
        eqhColor: layers.liquidity.eqhColor,
        eqlColor: layers.liquidity.eqlColor,
        pdColor: layers.liquidity.pdColor,
        sweepColor: layers.liquidity.sweepColor,
      });
      inducementPrimitiveRef.current?.setInducements({
        inducements: [],
        activeColor: layers.inducement.activeColor,
        takenColor: layers.inducement.takenColor,
      });
      pdPrimitiveRef.current?.setRange({
        range: null,
        showOte: false,
        premiumColor: layers.premiumDiscount.premiumColor,
        discountColor: layers.premiumDiscount.discountColor,
      });
      sessionsPrimitiveRef.current?.setSessions(
        buildSessionsRenderConfig(null, timeframe, layers.sessions, currentPrice)
      );
      tradeSetupPrimitiveRef.current?.setSetups({
        setups: toggles.setupBox ? [entry.setup] : [],
        entryColor: layers.tradeSetup.entryColor,
        slColor: layers.tradeSetup.slColor,
        tpColor: layers.tradeSetup.tpColor,
      });

      const inspectVp: VolumeProfileResult | null =
        toggles.vp && art.vp
          ? {
              startTime: 0,
              endTime: art.vp.formedAt,
              formedAt: art.vp.formedAt,
              lookbackUsed: 200,
              totalVolume: 1,
              poc: art.vp.poc,
              vah: art.vp.vah,
              val: art.vp.val,
              lvns: [],
              bins: [],
            }
          : null;
      volumeProfilePrimitiveRef.current?.setProfile({
        profile: inspectVp,
        enabled: Boolean(inspectVp),
        showHistogram: false,
        showValueArea: true,
      });

      orderFlowPrimitiveRef.current?.setOrderFlow({
        absorptions: [],
        shocks: [],
        estimatedLiquidations: [],
        enabled: false,
        showAbsorption: false,
        showShocks: false,
        showEstLiq: false,
      });

      trendlinesPrimitiveRef.current?.setTrendlines({
        lines: toggles.trendline && art.trendline ? [art.trendline] : [],
        supportColor: layers.trendlines.supportColor,
        resistanceColor: layers.trendlines.resistanceColor,
      });

      const closedCandles = getClosedCandles();
      const evaluatedPins = evaluatePinnedItems(
        pinnedItems,
        timeframe,
        closedCandles,
        analysisResult ? analysisResult.atr : []
      );
      pinnedItemsPrimitiveRef.current?.setPinnedItems(evaluatedPins, showPinned);
      setEvaluatedPinnedItems(evaluatedPins);
      return;
    }

    const markers = buildChartMarkers(analysisResult, layers);
    markersPluginRef.current?.setMarkers(markers);

    const zones =
      layers.sr.enabled && analysisResult
        ? selectTopSrZones(
            analysisResult.srZones,
            currentPrice,
            layers.sr.maxZones
          )
        : [];

    srPrimitiveRef.current?.setZones({
      zones,
      supportColor: layers.sr.supportColor,
      resistanceColor: layers.sr.resistanceColor,
    });

    const breaks =
      layers.bosChoch.enabled && analysisResult
        ? selectStructureBreaks(
            analysisResult.structureBreaks.internal,
            analysisResult.structureBreaks.major,
            layers.bosChoch.scope,
            layers.bosChoch.maxEvents
          )
        : [];

    bosChochPrimitiveRef.current?.setBreaks({
      breaks,
      showLabels: layers.bosChoch.showLabels,
      bullishColor: layers.bosChoch.bullishColor,
      bearishColor: layers.bosChoch.bearishColor,
    });

    const htfFvgs: HtfFvgItem[] = [];
    const htfIfvgs: HtfIfvgItem[] = [];
    const htfObs: HtfOrderBlockItem[] = [];
    const htfBreakers: HtfBreakerItem[] = [];
    const htfLevels: HtfLiquidityItem[] = [];

    if (layers.htf.enabled) {
      for (const overlay of htfOverlays) {
        if (layers.htf.showFvg) {
          htfFvgs.push(...overlay.fvgs);
        }
        if (layers.htf.showIfvg) {
          htfIfvgs.push(...overlay.ifvgs);
        }
        if (layers.htf.showOb) {
          htfObs.push(...overlay.orderBlocks);
        }
        if (layers.htf.showBreakers) {
          htfBreakers.push(...overlay.breakers);
        }
        if (layers.htf.showLiquidity) {
          htfLevels.push(...overlay.liquidityLevels);
        }
      }
    }

    const fvgs =
      layers.fvg.enabled && analysisResult
        ? selectFvgs(
            analysisResult.fvgs,
            currentPrice,
            layers.fvg.hideFilled,
            layers.fvg.maxItems
          )
        : [];

    fvgPrimitiveRef.current?.setFvgs({
      fvgs,
      htfFvgs,
      bullishColor: layers.fvg.bullishColor,
      bearishColor: layers.fvg.bearishColor,
    });

    const ifvgs =
      layers.ifvg.enabled && analysisResult
        ? selectIfvgs(
            analysisResult.ifvgs,
            currentPrice,
            layers.ifvg.hideInvalidated,
            layers.ifvg.maxItems
          )
        : [];

    ifvgPrimitiveRef.current?.setIfvgs({
      ifvgs,
      htfIfvgs,
      bullishColor: layers.ifvg.bullishColor,
      bearishColor: layers.ifvg.bearishColor,
    });

    const obs =
      layers.ob.enabled && analysisResult
        ? selectOrderBlocks(
            [
              ...analysisResult.orderBlocks.internal,
              ...analysisResult.orderBlocks.major,
            ],
            currentPrice,
            layers.ob.hideWeak,
            layers.ob.maxItems
          )
        : [];

    obPrimitiveRef.current?.setOrderBlocks({
      orderBlocks: obs,
      htfOrderBlocks: htfObs,
      bullishColor: layers.ob.bullishColor,
      bearishColor: layers.ob.bearishColor,
    });

    const breakers =
      layers.breakers.enabled && analysisResult
        ? selectBreakers(
            [
              ...analysisResult.breakers.internal,
              ...analysisResult.breakers.major,
            ],
            currentPrice,
            layers.breakers.hideWeak,
            layers.breakers.hideInvalidated,
            layers.breakers.maxItems
          )
        : [];

    breakersPrimitiveRef.current?.setBreakers({
      breakers,
      htfBreakers,
      bullishColor: layers.breakers.bullishColor,
      bearishColor: layers.breakers.bearishColor,
    });

    const liqLevels =
      layers.liquidity.enabled && analysisResult
        ? selectLiquidityLevels(
            analysisResult.liquidity.levels,
            currentPrice,
            layers.liquidity.showPdhPdl,
            layers.liquidity.maxItems
          )
        : [];

    const liqSweeps =
      layers.liquidity.enabled &&
      layers.liquidity.showSweeps &&
      analysisResult
        ? selectLiquiditySweeps(
            analysisResult.liquidity.sweeps,
            layers.liquidity.showPdhPdl,
            layers.liquidity.maxSweeps
          )
        : [];

    liqPrimitiveRef.current?.setLevels({
      levels: liqLevels,
      htfLevels,
      sweeps: liqSweeps,
      eqhColor: layers.liquidity.eqhColor,
      eqlColor: layers.liquidity.eqlColor,
      pdColor: layers.liquidity.pdColor,
      sweepColor: layers.liquidity.sweepColor,
    });

    const inducements =
      layers.inducement.enabled && analysisResult
        ? selectInducements(
            analysisResult.inducements,
            layers.inducement.maxItems
          )
        : [];
    inducementPrimitiveRef.current?.setInducements({
      inducements,
      activeColor: layers.inducement.activeColor,
      takenColor: layers.inducement.takenColor,
    });

    const activePd =
      layers.premiumDiscount.enabled && analysisResult
        ? getActivePremiumDiscount(analysisResult.premiumDiscount)
        : null;

    pdPrimitiveRef.current?.setRange({
      range: activePd,
      showOte: layers.premiumDiscount.showOte,
      premiumColor: layers.premiumDiscount.premiumColor,
      discountColor: layers.premiumDiscount.discountColor,
    });

    sessionsPrimitiveRef.current?.setSessions(
      buildSessionsRenderConfig(
        analysisResult,
        timeframe,
        layers.sessions,
        currentPrice
      )
    );

    const visibleSetups =
      layers.tradeSetup.enabled && analysisResult
        ? selectTradeSetups(
            analysisResult.tradeSetups,
            layers.tradeSetup.maxItems,
            layers.tradeSetup.showHistory
          )
        : [];
    tradeSetupPrimitiveRef.current?.setSetups({
      setups: visibleSetups,
      entryColor: layers.tradeSetup.entryColor,
      slColor: layers.tradeSetup.slColor,
      tpColor: layers.tradeSetup.tpColor,
    });

    volumeProfilePrimitiveRef.current?.setProfile({
      profile: analysisResult ? analysisResult.volumeProfile : null,
      enabled: layers.volumeProfile.enabled,
      showHistogram: layers.volumeProfile.showHistogram,
      showValueArea: layers.volumeProfile.showValueArea,
    });

    const visibleLiqs =
      layers.orderFlow.enabled &&
      layers.orderFlow.showEstLiq &&
      analysisResult
        ? selectEstimatedLiquidations(
            analysisResult.estimatedLiquidations,
            currentPrice,
            6
          )
        : [];
    orderFlowPrimitiveRef.current?.setOrderFlow({
      absorptions: analysisResult ? analysisResult.orderFlow.absorptions : [],
      shocks: analysisResult ? analysisResult.orderFlow.shocks : [],
      estimatedLiquidations: visibleLiqs,
      enabled: layers.orderFlow.enabled,
      showAbsorption: layers.orderFlow.showAbsorption,
      showShocks: layers.orderFlow.showShocks,
      showEstLiq: layers.orderFlow.showEstLiq,
    });

    const lastClosedTime =
      analysisResult?.lastClosedTime ?? lastCandle?.time ?? 0;
    const visibleTrendlines =
      layers.trendlines.enabled && analysisResult
        ? selectTopTrendlines(
            analysisResult.trendlines,
            lastClosedTime,
            currentPrice,
            layers.trendlines.maxLines,
            layers.trendlines.showBroken
          )
        : [];
    trendlinesPrimitiveRef.current?.setTrendlines({
      lines: visibleTrendlines,
      supportColor: layers.trendlines.supportColor,
      resistanceColor: layers.trendlines.resistanceColor,
    });

    visibleAutoRef.current = {
      srZones: zones,
      trendlines: visibleTrendlines,
      obs,
      fvgs,
      vp:
        layers.volumeProfile.enabled && analysisResult
          ? analysisResult.volumeProfile
          : null,
    };

    const closedCandles = getClosedCandles();
    const evaluatedPins = evaluatePinnedItems(
      pinnedItems,
      timeframe,
      closedCandles,
      analysisResult ? analysisResult.atr : []
    );
    pinnedItemsPrimitiveRef.current?.setPinnedItems(evaluatedPins, showPinned);
    setEvaluatedPinnedItems(evaluatedPins);
  }, [
    analysisResult,
    htfOverlays,
    layers,
    timeframe,
    pinnedItems,
    showPinned,
    getClosedCandles,
    setEvaluatedPinnedItems,
    activeInspect,
  ]);

  useEffect(() => {
    void loadPins(symbol);
    void loadDrawings(symbol);
    draftDrawingRef.current = null;
    measureRef.current = null;
    dragStateRef.current = null;
    setSelectedHit(null);
  }, [symbol, loadPins, loadDrawings]);

  const syncManualDrawingsPrimitive = useCallback(() => {
    const visible = manualDrawings
      .filter((d) => isDrawingVisibleOnTimeframe(d, timeframe))
      .map((d) =>
        dragStateRef.current && dragStateRef.current.latestDrawing.id === d.id
          ? dragStateRef.current.latestDrawing
          : d
      );
    const totalBars = candlesRef.current.length;
    const lastBar = candlesRef.current[totalBars - 1];
    const barStepSec = TIMEFRAME_SECONDS[timeframe];
    manualDrawingsPrimitiveRef.current?.setState({
      drawings: visible,
      draft: draftDrawingRef.current,
      selectedId: selectedDrawingId,
      measureOverlay: measureRef.current
        ? {
            p1: measureRef.current.p1,
            p2: measureRef.current.p2,
            barStepSec,
          }
        : null,
      timeframe,
      lastCandleTime: lastBar?.time ?? 0,
      lastLogicalIndex: totalBars > 0 ? totalBars - 1 : null,
    });
  }, [manualDrawings, selectedDrawingId, timeframe]);

  useEffect(() => {
    syncManualDrawingsPrimitive();
  }, [syncManualDrawingsPrimitive, analysisResult]);

  const selectedDrawing = useMemo(
    () =>
      selectedDrawingId
        ? (manualDrawings.find(
            (d) =>
              d.id === selectedDrawingId &&
              isDrawingVisibleOnTimeframe(d, timeframe)
          ) ?? null)
        : null,
    [manualDrawings, selectedDrawingId, timeframe]
  );

  useEffect(() => {
    setLabelDraft(selectedDrawing?.label ?? "");
  }, [selectedDrawing?.id, selectedDrawing?.label]);

  const screenToChartPoint = useCallback(
    (x: number, y: number): DrawingPoint | null => {
      const chart = chartRef.current;
      const series = candleSeriesRef.current;
      if (!chart || !series) return null;
      const priceRaw = series.coordinateToPrice(y);
      if (priceRaw === null) return null;
      const price = Number(priceRaw);
      if (!Number.isFinite(price) || price <= 0) return null;

      const timeScale = chart.timeScale();
      const exactTime = timeScale.coordinateToTime(x);
      if (typeof exactTime === "number" && Number.isFinite(exactTime)) {
        return { time: exactTime, price };
      }
      const logical = timeScale.coordinateToLogical(x);
      const total = candlesRef.current.length;
      const lastBar = candlesRef.current[total - 1];
      if (logical !== null && lastBar) {
        const barSec = TIMEFRAME_SECONDS[timeframe];
        const time =
          lastBar.time + Math.round(Number(logical) - (total - 1)) * barSec;
        return { time, price };
      }
      return null;
    },
    [timeframe]
  );

  const snapChartPoint = useCallback(
    (pt: DrawingPoint): DrawingPoint =>
      snapPointToCandleWick(
        pt,
        candlesRef.current,
        (pr) => candleSeriesRef.current?.priceToCoordinate(pr) ?? null,
        magnetEnabled,
        TIMEFRAME_SECONDS[timeframe]
      ),
    [magnetEnabled, timeframe]
  );

  const applyHandleDragPoint = useCallback(
    (
      drawing: ManualDrawing,
      handle: DrawingHandleKey,
      rawPt: DrawingPoint
    ): ManualDrawing => {
      const barSec = TIMEFRAME_SECONDS[timeframe];
      const pt = snapChartPoint(rawPt);
      const p = drawing.payload;
      if (p.kind === "hline") {
        return {
          ...drawing,
          payload: { kind: "hline", price: pt.price },
        };
      }
      if (p.kind === "hray") {
        return {
          ...drawing,
          payload: { kind: "hray", p1: pt },
        };
      }
      if (p.kind === "trendline" || p.kind === "box" || p.kind === "fib") {
        return {
          ...drawing,
          payload: handle === "p1" ? { ...p, p1: pt } : { ...p, p2: pt },
        };
      }

      if (handle === "sl") {
        const stopLoss =
          p.kind === "long_position"
            ? Math.min(pt.price, p.entry * 0.9995)
            : Math.max(pt.price, p.entry * 1.0005);
        return { ...drawing, payload: { ...p, stopLoss } };
      }
      if (handle === "tp") {
        const takeProfit =
          p.kind === "long_position"
            ? Math.max(pt.price, p.entry * 1.0005)
            : Math.min(pt.price, p.entry * 0.9995);
        return { ...drawing, payload: { ...p, takeProfit } };
      }
      if (handle === "p2") {
        return {
          ...drawing,
          payload: {
            ...p,
            endTime: Math.max(p.startTime + barSec * 2, pt.time),
          },
        };
      }
      // handle === "entry"
      const clampedEntry =
        p.kind === "long_position"
          ? Math.min(p.takeProfit * 0.9995, Math.max(p.stopLoss * 1.0005, pt.price))
          : Math.max(p.takeProfit * 1.0005, Math.min(p.stopLoss * 0.9995, pt.price));
      return {
        ...drawing,
        payload: {
          ...p,
          startTime: Math.min(pt.time, p.endTime - barSec * 2),
          entry: clampedEntry,
        },
      };
    },
    [timeframe, snapChartPoint]
  );

  // Escape, Delete/Backspace, and M (Magnet) keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      const isEditingInput =
        tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

      if (e.key === "Escape") {
        if (draftDrawingRef.current || measureRef.current) {
          draftDrawingRef.current = null;
          measureRef.current = null;
          syncManualDrawingsPrimitive();
        }
        if (activeTool !== "pointer") {
          setActiveTool("pointer");
        } else {
          setSelectedDrawingId(null);
          setSelectedHit(null);
        }
        return;
      }

      if (
        !isEditingInput &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        (e.key === "m" || e.key === "M")
      ) {
        e.preventDefault();
        toggleMagnet();
        return;
      }

      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !isEditingInput &&
        selectedDrawing &&
        !selectedDrawing.locked
      ) {
        e.preventDefault();
        void removeDrawing(selectedDrawing.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    activeTool,
    selectedDrawing,
    setActiveTool,
    setSelectedDrawingId,
    removeDrawing,
    toggleMagnet,
    syncManualDrawingsPrimitive,
  ]);

  // Global pointermove / pointerup during active handle or whole-body drag
  useEffect(() => {
    const onWindowPointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      const el = containerRef.current;
      if (!drag || !el) return;
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const rawPt = screenToChartPoint(x, y);
      if (!rawPt) return;

      if (drag.kind === "handle") {
        drag.latestDrawing = applyHandleDragPoint(
          drag.latestDrawing,
          drag.handle,
          rawPt
        );
        syncManualDrawingsPrimitive();
      } else {
        if (!drag.moved && Math.hypot(x - drag.startX, y - drag.startY) > 3) {
          drag.moved = true;
        }
        if (drag.moved) {
          const deltaTimeSec = rawPt.time - drag.startTimeSec;
          const deltaPrice = rawPt.price - drag.startPrice;
          drag.latestDrawing = {
            ...drag.originDrawing,
            payload: translateDrawingPayload(
              drag.originDrawing.payload,
              deltaTimeSec,
              deltaPrice
            ),
          };
          syncManualDrawingsPrimitive();
        }
      }
    };

    const onWindowPointerUp = () => {
      const drag = dragStateRef.current;
      if (!drag) return;
      dragStateRef.current = null;
      chartRef.current?.applyOptions({ handleScroll: true, handleScale: true });
      if (drag.kind === "handle" || drag.moved) {
        const finalDrawing = drag.latestDrawing;
        void updateDrawing(finalDrawing.id, toDrawingUpsertInput(finalDrawing));
      }
    };

    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
    };
  }, [
    screenToChartPoint,
    applyHandleDragPoint,
    syncManualDrawingsPrimitive,
    updateDrawing,
  ]);

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (activeTool !== "pointer") {
      const rawPt = screenToChartPoint(x, y);
      if (!rawPt) return;
      const pt = snapChartPoint(rawPt);

      if (activeTool === "measure") {
        const cur = measureRef.current;
        if (!cur || cur.locked) {
          measureRef.current = { p1: pt, p2: pt, locked: false };
          syncManualDrawingsPrimitive();
        } else {
          measureRef.current = { p1: cur.p1, p2: pt, locked: true };
          syncManualDrawingsPrimitive();
          setActiveTool("pointer");
        }
        return;
      }

      if (activeTool === "hline") {
        const id = makeDrawingId("hline");
        const input: DrawingUpsertInput = {
          id,
          symbol,
          sourceTf: timeframe,
          kind: "hline",
          color: "#2962ff",
          label: "",
          locked: false,
          visibility: "all",
          payload: { kind: "hline", price: pt.price },
        };
        void createDrawing(input).then((saved) => {
          if (saved) setSelectedDrawingId(saved.id);
        });
        setActiveTool("pointer");
        setSelectedHit(null);
        return;
      }

      if (activeTool === "hray") {
        const id = makeDrawingId("hray");
        const input: DrawingUpsertInput = {
          id,
          symbol,
          sourceTf: timeframe,
          kind: "hray",
          color: "#2962ff",
          label: "",
          locked: false,
          visibility: "all",
          payload: { kind: "hray", p1: pt },
        };
        void createDrawing(input).then((saved) => {
          if (saved) setSelectedDrawingId(saved.id);
        });
        setActiveTool("pointer");
        setSelectedHit(null);
        return;
      }

      if (
        activeTool === "long_position" ||
        activeTool === "short_position"
      ) {
        const atrArr = analysisResult?.atr ?? [];
        const latestAtr = atrArr[atrArr.length - 1];
        const fallbackDist = pt.price * 0.01;
        const slDist =
          latestAtr !== undefined && latestAtr > 0
            ? Math.max(latestAtr * 1.5, pt.price * 0.002)
            : fallbackDist;
        const isLong = activeTool === "long_position";
        const stopLoss = isLong ? pt.price - slDist : pt.price + slDist;
        const takeProfit = isLong
          ? pt.price + slDist * 2
          : pt.price - slDist * 2;
        const barSec = TIMEFRAME_SECONDS[timeframe];
        const id = makeDrawingId(activeTool);
        const input: DrawingUpsertInput = {
          id,
          symbol,
          sourceTf: timeframe,
          kind: activeTool,
          color: isLong ? "#26a69a" : "#ef5350",
          label: "",
          locked: false,
          visibility: "downward",
          payload: {
            kind: activeTool,
            startTime: pt.time,
            endTime: pt.time + barSec * 20,
            entry: pt.price,
            stopLoss,
            takeProfit,
          },
        };
        void createDrawing(input).then((saved) => {
          if (saved) setSelectedDrawingId(saved.id);
        });
        setActiveTool("pointer");
        setSelectedHit(null);
        return;
      }

      // 2-click tools: trendline, box, fib
      if (!draftDrawingRef.current) {
        const id = makeDrawingId(activeTool);
        draftDrawingRef.current = {
          id,
          symbol,
          sourceTf: timeframe,
          kind: activeTool,
          color: activeTool === "fib" ? "#f7a600" : "#2962ff",
          label: "",
          locked: false,
          visibility: "all",
          payload:
            activeTool === "trendline"
              ? { kind: "trendline", p1: pt, p2: pt, extendRight: false }
              : activeTool === "fib"
                ? { kind: "fib", p1: pt, p2: pt }
                : { kind: "box", p1: pt, p2: pt },
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        setSelectedDrawingId(null);
        setSelectedHit(null);
        syncManualDrawingsPrimitive();
      } else {
        const draft = draftDrawingRef.current;
        const p = draft.payload;
        if (p.kind === "trendline" || p.kind === "box" || p.kind === "fib") {
          const finalPayload = { ...p, p2: pt };
          const finished: DrawingUpsertInput = {
            ...toDrawingUpsertInput(draft),
            payload: finalPayload,
          };
          draftDrawingRef.current = null;
          syncManualDrawingsPrimitive();
          void createDrawing(finished).then((saved) => {
            if (saved) setSelectedDrawingId(saved.id);
          });
          setActiveTool("pointer");
        }
      }
      return;
    }

    // Clear pinned measure ruler on next pointer click
    if (measureRef.current?.locked) {
      measureRef.current = null;
      syncManualDrawingsPrimitive();
    }

    // Pointer mode: check handle hit first, then drawing body (whole-body move)
    const mapper = manualDrawingsPrimitiveRef.current?.createMapper();
    if (mapper) {
      const hit = hitTestChartPoint({
        x,
        y,
        symbol,
        timeframe,
        mapper,
        drawings: manualDrawings,
        selectedDrawingId,
        pinnedItems: showPinned ? evaluatedPinnedItems : [],
        autoSrZones: activeInspect ? [] : visibleAutoRef.current.srZones,
        autoTrendlines: activeInspect ? [] : visibleAutoRef.current.trendlines,
        autoObs: activeInspect ? [] : visibleAutoRef.current.obs,
        autoFvgs: activeInspect ? [] : visibleAutoRef.current.fvgs,
        autoVp: activeInspect ? null : visibleAutoRef.current.vp,
      });
      if (hit?.kind === "handle") {
        e.preventDefault();
        chartRef.current?.applyOptions({
          handleScroll: false,
          handleScale: false,
        });
        dragStateRef.current = {
          kind: "handle",
          handle: hit.handle,
          latestDrawing: hit.drawing,
        };
        return;
      }
      if (hit?.kind === "drawing") {
        setSelectedDrawingId(hit.drawing.id);
        setSelectedHit(null);
        if (!hit.drawing.locked) {
          const startPt = screenToChartPoint(x, y);
          if (startPt) {
            e.preventDefault();
            chartRef.current?.applyOptions({
              handleScroll: false,
              handleScale: false,
            });
            dragStateRef.current = {
              kind: "move",
              originDrawing: hit.drawing,
              startTimeSec: startPt.time,
              startPrice: startPt.price,
              startX: x,
              startY: y,
              moved: false,
              latestDrawing: hit.drawing,
            };
          }
        }
        return;
      }
    }

    pointerDownPosRef.current = { x, y };
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (measureRef.current && !measureRef.current.locked) {
      const rawPt = screenToChartPoint(x, y);
      if (rawPt) {
        measureRef.current = {
          ...measureRef.current,
          p2: snapChartPoint(rawPt),
        };
        syncManualDrawingsPrimitive();
      }
      return;
    }

    const draft = draftDrawingRef.current;
    if (!draft) return;
    const rawPt = screenToChartPoint(x, y);
    if (!rawPt) return;
    const pt = snapChartPoint(rawPt);
    const p = draft.payload;
    if (p.kind === "trendline" || p.kind === "box" || p.kind === "fib") {
      draftDrawingRef.current = {
        ...draft,
        payload: { ...p, p2: pt },
      };
      syncManualDrawingsPrimitive();
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activeTool !== "pointer" || dragStateRef.current) return;
    const downPos = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (!downPos) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (Math.hypot(x - downPos.x, y - downPos.y) > 5) return;

    const mapper = manualDrawingsPrimitiveRef.current?.createMapper();
    if (!mapper) return;

    const hit = hitTestChartPoint({
      x,
      y,
      symbol,
      timeframe,
      mapper,
      drawings: manualDrawings,
      selectedDrawingId,
      pinnedItems: showPinned ? evaluatedPinnedItems : [],
      autoSrZones: activeInspect ? [] : visibleAutoRef.current.srZones,
      autoTrendlines: activeInspect ? [] : visibleAutoRef.current.trendlines,
      autoObs: activeInspect ? [] : visibleAutoRef.current.obs,
      autoFvgs: activeInspect ? [] : visibleAutoRef.current.fvgs,
      autoVp: activeInspect ? null : visibleAutoRef.current.vp,
    });

    if (!hit) {
      setSelectedDrawingId(null);
      setSelectedHit(null);
      return;
    }

    if (hit.kind === "handle" || hit.kind === "drawing") {
      setSelectedDrawingId(hit.drawing.id);
      setSelectedHit(null);
      return;
    }

    setSelectedDrawingId(null);
    setSelectedHit(hit);
  };

  useEffect(() => {
    generationRef.current += 1;
    const gen = generationRef.current;
    const controller = new AbortController();

    socketRef.current?.dispose();
    socketRef.current = null;

    candlesRef.current = [];
    candleByTimeRef.current.clear();
    formingTimeRef.current = null;
    reconnectingBackfillRef.current = false;
    liveWsProtectedTimesRef.current.clear();
    lastAnalyzedClosedRef.current = { count: 0, lastTime: null };
    isHoveringRef.current = false;
    isPagingRef.current = false;
    hasMoreHistoryRef.current = true;
    chartRef.current?.timeScale().applyOptions({ fixLeftEdge: false });
    candleSeriesRef.current?.setData([]);
    volumeSeriesRef.current?.setData([]);
    markersPluginRef.current?.setMarkers([]);
    srPrimitiveRef.current?.setZones({
      zones: [],
      supportColor: layers.sr.supportColor,
      resistanceColor: layers.sr.resistanceColor,
    });
    fvgPrimitiveRef.current?.setFvgs({
      fvgs: [],
      bullishColor: layers.fvg.bullishColor,
      bearishColor: layers.fvg.bearishColor,
    });
    ifvgPrimitiveRef.current?.setIfvgs({
      ifvgs: [],
      bullishColor: layers.ifvg.bullishColor,
      bearishColor: layers.ifvg.bearishColor,
    });
    obPrimitiveRef.current?.setOrderBlocks({
      orderBlocks: [],
      bullishColor: layers.ob.bullishColor,
      bearishColor: layers.ob.bearishColor,
    });
    breakersPrimitiveRef.current?.setBreakers({
      breakers: [],
      bullishColor: layers.breakers.bullishColor,
      bearishColor: layers.breakers.bearishColor,
    });
    liqPrimitiveRef.current?.setLevels({
      levels: [],
      sweeps: [],
      eqhColor: layers.liquidity.eqhColor,
      eqlColor: layers.liquidity.eqlColor,
      pdColor: layers.liquidity.pdColor,
      sweepColor: layers.liquidity.sweepColor,
    });
    pdPrimitiveRef.current?.setRange({
      range: null,
      showOte: layers.premiumDiscount.showOte,
      premiumColor: layers.premiumDiscount.premiumColor,
      discountColor: layers.premiumDiscount.discountColor,
    });
    bosChochPrimitiveRef.current?.setBreaks({
      breaks: [],
      showLabels: layers.bosChoch.showLabels,
      bullishColor: layers.bosChoch.bullishColor,
      bearishColor: layers.bosChoch.bearishColor,
    });
    volumeProfilePrimitiveRef.current?.setProfile({
      profile: null,
      enabled: false,
      showHistogram: layers.volumeProfile.showHistogram,
      showValueArea: layers.volumeProfile.showValueArea,
    });
    orderFlowPrimitiveRef.current?.setOrderFlow({
      absorptions: [],
      shocks: [],
      estimatedLiquidations: [],
      enabled: false,
      showAbsorption: layers.orderFlow.showAbsorption,
      showShocks: layers.orderFlow.showShocks,
      showEstLiq: layers.orderFlow.showEstLiq,
    });
    trendlinesPrimitiveRef.current?.setTrendlines({
      lines: [],
      supportColor: layers.trendlines.supportColor,
      resistanceColor: layers.trendlines.resistanceColor,
    });
    pinnedItemsPrimitiveRef.current?.setPinnedItems([], showPinned);
    setAnalysisResult(null);
    setHtfOverlays([]);
    setReadout(null);
    setErrorMsg(null);
    setLoading(true);
    setPagingOlder(false);
    setIsAwayFromLatest(false);
    setConnectionStatus("connecting");

    const loadInitialAndConnect = async () => {
      try {
        const initial = await fetchKlines(
          symbol,
          timeframe,
          1500,
          undefined,
          controller.signal
        );
        if (gen !== generationRef.current) return;

        const newest = initial[initial.length - 1];
        formingTimeRef.current =
          newest && isCandleStillForming(newest, timeframe) ? newest.time : null;
        hasMoreHistoryRef.current =
          initial.length >= 1500 && initial.length < MAX_CANDLES;
        chartRef.current
          ?.timeScale()
          .applyOptions({ fixLeftEdge: !hasMoreHistoryRef.current });
        applyAllCandlesToChart(initial);
        chartRef.current?.timeScale().fitContent();
        setIsAwayFromLatest(false);
        setLoading(false);
        triggerAnalysis("reset");
        triggerHtfAnalysis();

        const ws = new BinanceKlineSocket(symbol, timeframe, {
          onStatus: (status) => {
            if (gen === generationRef.current) {
              if (status === "reconnecting" || status === "stale") {
                reconnectingBackfillRef.current = true;
              }
              setConnectionStatus(status);
            }
          },
          onKline: (parsed) => {
            if (gen !== generationRef.current) return;

            if (reconnectingBackfillRef.current) {
              liveWsProtectedTimesRef.current.add(parsed.candle.time);
            }

            const prevForming = formingTimeRef.current;
            let shouldAnalyze = false;

            if (parsed.isClosed) {
              formingTimeRef.current = null;
              shouldAnalyze = !reconnectingBackfillRef.current;
            } else {
              if (
                !reconnectingBackfillRef.current &&
                prevForming !== null &&
                parsed.candle.time > prevForming
              ) {
                shouldAnalyze = true;
              }
              formingTimeRef.current = parsed.candle.time;
            }

            const next = applyLiveKline(
              candlesRef.current,
              parsed.candle,
              MAX_CANDLES
            );
            candlesRef.current = next;
            candleByTimeRef.current.set(parsed.candle.time, parsed.candle);

            candleSeriesRef.current?.update(toCandlestickDatum(parsed.candle));
            volumeSeriesRef.current?.update(toVolumeDatum(parsed.candle));

            if (!isHoveringRef.current) {
              setReadout({
                ...parsed.candle,
                isForming: !parsed.isClosed,
              });
            }

            if (shouldAnalyze) {
              triggerAnalysis("append");
              triggerHtfAnalysis();
            }

            if (htfEnabledRef.current && resolvedHtfsRef.current.length > 0) {
              for (const htf of resolvedHtfsRef.current) {
                const bucket = Math.floor(
                  parsed.candle.time / TIMEFRAME_SECONDS[htf]
                );
                const cacheKey = `${symbol}:${htf}`;
                const prevBucket = lastHtfBucketRef.current.get(cacheKey);
                if (prevBucket !== undefined && bucket > prevBucket) {
                  lastHtfBucketRef.current.set(cacheKey, bucket);
                  void fetchKlines(symbol, htf, 20)
                    .then((recentHtf) => {
                      if (gen !== generationRef.current) return;
                      const prevHtf = htfCacheRef.current.get(cacheKey) ?? [];
                      const mergedHtf = upsertRecentCandles(
                        prevHtf,
                        recentHtf,
                        1500
                      );
                      htfCacheRef.current.set(cacheKey, mergedHtf);
                      triggerHtfAnalysis();
                    })
                    .catch(() => {
                      // Ignore transient HTF boundary refresh error.
                    });
                }
              }
            }
          },
          onReconnected: () => {
            if (gen !== generationRef.current) return;
            reconnectingBackfillRef.current = true;
            liveWsProtectedTimesRef.current.clear();
            void (async () => {
              try {
                const recent = await fetchKlines(symbol, timeframe, 100);
                if (gen !== generationRef.current) return;
                const prevRange = chartRef.current
                  ?.timeScale()
                  .getVisibleLogicalRange();
                const { candles: merged, droppedLeftCount } =
                  mergeReconnectedCandles(
                    candlesRef.current,
                    recent,
                    liveWsProtectedTimesRef.current,
                    MAX_CANDLES
                  );
                const latest = merged[merged.length - 1];
                formingTimeRef.current =
                  latest && isCandleStillForming(latest, timeframe)
                    ? latest.time
                    : null;
                reconnectingBackfillRef.current = false;
                liveWsProtectedTimesRef.current.clear();
                applyAllCandlesToChart(merged);
                triggerAnalysis("reset");

                if (
                  htfEnabledRef.current &&
                  resolvedHtfsRef.current.length > 0
                ) {
                  await Promise.all(
                    resolvedHtfsRef.current.map(async (htf) => {
                      const cacheKey = `${symbol}:${htf}`;
                      const recentHtf = await fetchKlines(symbol, htf, 20);
                      if (gen !== generationRef.current) return;
                      const prevHtf = htfCacheRef.current.get(cacheKey) ?? [];
                      htfCacheRef.current.set(
                        cacheKey,
                        upsertRecentCandles(prevHtf, recentHtf, 1500)
                      );
                    })
                  );
                }
                if (gen === generationRef.current) {
                  triggerHtfAnalysis();
                }
                if (prevRange) {
                  chartRef.current?.timeScale().setVisibleLogicalRange({
                    from: Math.max(0, prevRange.from - droppedLeftCount),
                    to: Math.max(0, prevRange.to - droppedLeftCount),
                  });
                }
              } catch {
                reconnectingBackfillRef.current = false;
                liveWsProtectedTimesRef.current.clear();
                if (gen === generationRef.current) {
                  triggerAnalysis("reset");
                }
              }
            })();
          },
        });
        socketRef.current = ws;
      } catch (err) {
        if (controller.signal.aborted || gen !== generationRef.current) return;
        setLoading(false);
        setConnectionStatus("error");
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load market data"
        );
      }
    };

    void loadInitialAndConnect();

    return () => {
      controller.abort();
      socketRef.current?.dispose();
      socketRef.current = null;
    };
    // Color refs inside initial clear only depend on current store state; symbol/timeframe triggers reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, timeframe, setConnectionStatus, setAnalysisResult, applyAllCandlesToChart, triggerAnalysis]);

  const changePct =
    readout && readout.open > 0
      ? ((readout.close - readout.open) / readout.open) * 100
      : null;
  const isUp = readout ? readout.close >= readout.open : true;

  return (
    <div className="tv-chart-area">
      <div className="tv-ohlc-legend">
        <span className="tv-legend-title">
          {symbol} · {timeframe === "1d" ? "1D" : timeframe}
        </span>
        {readout && (
          <div className="tv-legend-values">
            <span>
              O{" "}
              <strong className={isUp ? "is-up" : "is-down"}>
                {formatPrice(readout.open, precision)}
              </strong>
            </span>
            <span>
              H{" "}
              <strong className={isUp ? "is-up" : "is-down"}>
                {formatPrice(readout.high, precision)}
              </strong>
            </span>
            <span>
              L{" "}
              <strong className={isUp ? "is-up" : "is-down"}>
                {formatPrice(readout.low, precision)}
              </strong>
            </span>
            <span>
              C{" "}
              <strong className={isUp ? "is-up" : "is-down"}>
                {formatPrice(readout.close, precision)}
              </strong>
            </span>
            {changePct !== null && (
              <span className={isUp ? "is-up" : "is-down"}>
                ({changePct >= 0 ? "+" : ""}
                {changePct.toFixed(2)}%)
              </span>
            )}
            <span>
              Vol <strong>{formatVolume(readout.volume)}</strong>
            </span>
          </div>
        )}
        {pagingOlder && (
          <span className="tv-legend-badge">Loading history…</span>
        )}
      </div>

      <div
        ref={containerRef}
        className="tv-chart-canvas"
        style={{ cursor: activeTool !== "pointer" ? "crosshair" : "default" }}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
      />

      {drawingError && (
        <div
          style={{
            position: "absolute",
            top: 86,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 26,
            background: "rgba(239, 83, 80, 0.92)",
            color: "#ffffff",
            padding: "4px 10px",
            borderRadius: "4px",
            fontSize: "11px",
            display: "flex",
            alignItems: "center",
            gap: "8px",
          }}
        >
          <span>{drawingError}</span>
          <button
            type="button"
            onClick={() => {
              clearDrawingError();
            }}
            style={{
              background: "transparent",
              border: "none",
              color: "#ffffff",
              cursor: "pointer",
              fontWeight: 700,
            }}
          >
            ✕
          </button>
        </div>
      )}

      {(selectedDrawing || selectedHit) && (
        <div
          style={{
            position: "absolute",
            top: 44,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 25,
            background: "rgba(19, 23, 34, 0.96)",
            border: "1px solid #363a45",
            borderRadius: "6px",
            padding: "6px 10px",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "8px",
            fontSize: "11px",
            color: "#d1d4dc",
            boxShadow: "0 6px 20px rgba(0,0,0,0.45)",
            maxWidth: "90%",
          }}
          role="region"
          aria-label="Chart Selection Toolbar"
        >
          {selectedDrawing && (() => {
            const posMetrics =
              selectedDrawing.payload.kind === "long_position" ||
              selectedDrawing.payload.kind === "short_position"
                ? computePositionMetrics(
                    selectedDrawing.payload.kind,
                    selectedDrawing.payload.entry,
                    selectedDrawing.payload.stopLoss,
                    selectedDrawing.payload.takeProfit
                  )
                : null;
            const tfLabel =
              selectedDrawing.sourceTf === "1d" ? "1D" : selectedDrawing.sourceTf;
            return (
              <>
                {posMetrics && posMetrics.valid && (
                  <>
                    <span style={{ fontWeight: 700, color: "#ffffff" }}>
                      {selectedDrawing.kind === "long_position" ? "LONG" : "SHORT"}{" "}
                      · {posMetrics.rr.toFixed(2)}R ({posMetrics.riskPct.toFixed(2)}
                      % / {posMetrics.rewardPct.toFixed(2)}%)
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const p = selectedDrawing.payload;
                        if (
                          p.kind !== "long_position" &&
                          p.kind !== "short_position"
                        ) {
                          return;
                        }
                        void createTrackedTrade({
                          id: `trade:manual:${selectedDrawing.id}`,
                          symbol: selectedDrawing.symbol,
                          timeframe: selectedDrawing.sourceTf,
                          source: "manual_position",
                          mode: "paper",
                          direction:
                            p.kind === "long_position" ? "long" : "short",
                          status: "pending",
                          entry1: p.entry,
                          initialStopLoss: p.stopLoss,
                          tp1: p.takeProfit,
                          riskMultiplier: 1,
                          notes: selectedDrawing.label,
                        }).then(() => {
                          setTrackedDrawId(selectedDrawing.id);
                        });
                      }}
                      style={{
                        background:
                          trackedDrawId === selectedDrawing.id
                            ? "#26a69a"
                            : "rgba(38, 166, 154, 0.2)",
                        color:
                          trackedDrawId === selectedDrawing.id
                            ? "#ffffff"
                            : "#26a69a",
                        border: "1px solid #26a69a",
                        borderRadius: "3px",
                        padding: "2px 6px",
                        fontSize: "11px",
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      {trackedDrawId === selectedDrawing.id
                        ? "Tracked ✓"
                        : "Track Trade"}
                    </button>
                  </>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                  {DRAWING_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      title={`Color ${swatch}`}
                      aria-label={`Color ${swatch}`}
                      onClick={() => {
                        void updateDrawing(selectedDrawing.id, {
                          ...toDrawingUpsertInput(selectedDrawing),
                          color: swatch,
                        });
                      }}
                      style={{
                        width: "14px",
                        height: "14px",
                        borderRadius: "50%",
                        background: swatch,
                        border:
                          selectedDrawing.color.toLowerCase() === swatch
                            ? "2px solid #ffffff"
                            : "1px solid #4b5563",
                        cursor: "pointer",
                        padding: 0,
                      }}
                    />
                  ))}
                </div>

                <input
                  type="text"
                  value={labelDraft}
                  placeholder="Label…"
                  aria-label="Drawing label"
                  onChange={(e) => {
                    setLabelDraft(e.target.value);
                  }}
                  onBlur={() => {
                    const clean = labelDraft.trim();
                    if (clean !== selectedDrawing.label) {
                      void updateDrawing(selectedDrawing.id, {
                        ...toDrawingUpsertInput(selectedDrawing),
                        label: clean,
                      });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.currentTarget.blur();
                    }
                  }}
                  style={{
                    width: "105px",
                    background: "#131722",
                    color: "#d1d4dc",
                    border: "1px solid #363a45",
                    borderRadius: "3px",
                    padding: "2px 6px",
                    fontSize: "11px",
                  }}
                />

                <button
                  type="button"
                  onClick={() => {
                    void updateDrawing(selectedDrawing.id, {
                      ...toDrawingUpsertInput(selectedDrawing),
                      visibility:
                        selectedDrawing.visibility === "all"
                          ? "downward"
                          : "all",
                    });
                  }}
                  style={{
                    background: "#2a2e39",
                    color: "#d1d4dc",
                    border: "1px solid #363a45",
                    borderRadius: "3px",
                    padding: "2px 6px",
                    fontSize: "11px",
                    cursor: "pointer",
                  }}
                  title="Toggle timeframe visibility (All TFs vs Source TF and lower)"
                >
                  {selectedDrawing.visibility === "all"
                    ? "All TFs"
                    : `≤${tfLabel}`}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    void updateDrawing(selectedDrawing.id, {
                      ...toDrawingUpsertInput(selectedDrawing),
                      locked: !selectedDrawing.locked,
                    });
                  }}
                  style={{
                    background: selectedDrawing.locked
                      ? "rgba(247, 166, 0, 0.2)"
                      : "#2a2e39",
                    color: selectedDrawing.locked ? "#f7a600" : "#d1d4dc",
                    border: "1px solid #363a45",
                    borderRadius: "3px",
                    padding: "2px 6px",
                    fontSize: "11px",
                    cursor: "pointer",
                  }}
                >
                  {selectedDrawing.locked ? "Unlock" : "Lock"}
                </button>

                <button
                  type="button"
                  disabled={selectedDrawing.locked}
                  onClick={() => {
                    void removeDrawing(selectedDrawing.id);
                  }}
                  style={{
                    background: "#2a2e39",
                    color: selectedDrawing.locked ? "#6b7280" : "#ef5350",
                    border: "1px solid #363a45",
                    borderRadius: "3px",
                    padding: "2px 6px",
                    fontSize: "11px",
                    cursor: selectedDrawing.locked ? "not-allowed" : "pointer",
                  }}
                >
                  Delete
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedDrawingId(null);
                  }}
                  style={{
                    background: "transparent",
                    color: "#9598a1",
                    border: "none",
                    cursor: "pointer",
                    fontSize: "12px",
                  }}
                >
                  ✕
                </button>
              </>
            );
          })()}

          {!selectedDrawing && selectedHit && (() => {
            if (selectedHit.kind === "pin") {
              return (
                <>
                  <span style={{ fontWeight: 700, color: "#f7a600" }}>
                    📌 {selectedHit.pin.label}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void unpinItem(selectedHit.pin.id).then(() => {
                        setSelectedHit(null);
                      });
                    }}
                    style={{
                      background: "rgba(239, 83, 80, 0.16)",
                      color: "#ef5350",
                      border: "1px solid #ef5350",
                      borderRadius: "3px",
                      padding: "2px 8px",
                      fontSize: "11px",
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    Unpin
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedHit(null);
                    }}
                    style={{
                      background: "transparent",
                      color: "#9598a1",
                      border: "none",
                      cursor: "pointer",
                      fontSize: "12px",
                    }}
                  >
                    ✕
                  </button>
                </>
              );
            }

            const alreadyPinned = pinnedItems.some(
              (p) => p.id === selectedHit.pinInput.id
            );
            return (
              <>
                <span style={{ fontWeight: 700, color: "#ffffff" }}>
                  {selectedHit.label}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (alreadyPinned) {
                      void unpinItem(selectedHit.pinInput.id);
                    } else {
                      void pinItem(selectedHit.pinInput);
                    }
                  }}
                  style={{
                    background: alreadyPinned
                      ? "rgba(239, 83, 80, 0.16)"
                      : "rgba(247, 166, 0, 0.18)",
                    color: alreadyPinned ? "#ef5350" : "#f7a600",
                    border: `1px solid ${alreadyPinned ? "#ef5350" : "#f7a600"}`,
                    borderRadius: "3px",
                    padding: "2px 8px",
                    fontSize: "11px",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {alreadyPinned ? "Unpin" : "Pin 📌"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHit(null);
                  }}
                  style={{
                    background: "transparent",
                    color: "#9598a1",
                    border: "none",
                    cursor: "pointer",
                    fontSize: "12px",
                  }}
                >
                  ✕
                </button>
              </>
            );
          })()}
        </div>
      )}

      {activeInspect && (() => {
        const currentInspect = activeInspect;
        return (
        <div
          style={{
            position: "absolute",
            top: 44,
            right: 76,
            zIndex: 20,
            background: "rgba(19, 23, 34, 0.94)",
            border: "1px solid #2962ff",
            borderRadius: "6px",
            padding: "8px 10px",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "8px 10px",
            fontSize: "11px",
            color: "#d1d4dc",
            maxWidth: "760px",
            boxShadow: "0 6px 20px rgba(0,0,0,0.45)",
          }}
          role="region"
          aria-label="Auto Inspect Bar"
        >
          <span style={{ fontWeight: 700, color: "#70a2ff" }}>
            {currentInspect.entry.category === "Watch Plan"
              ? "WATCH PLAN · "
              : "AUTO INSPECT · "}
            {currentInspect.symbol} {currentInspect.timeframe} ·{" "}
            {currentInspect.entry.setup.direction.toUpperCase()} (
            {currentInspect.entry.setup.score})
          </span>
          {(
            [
              { key: "srZone", label: "S/R" },
              { key: "trendline", label: "Trendline" },
              { key: "vp", label: "VP" },
              { key: "poi", label: "POI" },
              { key: "trigger", label: "Trigger" },
              { key: "setupBox", label: "Setup" },
            ] as const satisfies readonly {
              key: keyof InspectLayerToggles;
              label: string;
            }[]
          ).map((item) => (
            <label
              key={item.key}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={currentInspect.toggles[item.key]}
                onChange={() => {
                  toggleInspectLayer(item.key);
                }}
              />
              <span>{item.label}</span>
            </label>
          ))}

          {currentInspect.entry.inspectArtifacts.srZone && (
            <button
              type="button"
              className="tv-btn-sm"
              style={{
                fontSize: "10px",
                padding: "2px 6px",
                borderRadius: "3px",
                border: "1px solid #f7a600",
                background: "rgba(247, 166, 0, 0.14)",
                color: "#f7a600",
                cursor: "pointer",
              }}
              onClick={() => {
                const z = currentInspect.entry.inspectArtifacts.srZone;
                if (!z) return;
                void pinItem({
                  id: `pin:${currentInspect.symbol}:${currentInspect.timeframe}:sr:${z.id}`,
                  symbol: currentInspect.symbol,
                  sourceTf: currentInspect.timeframe,
                  kind: "sr",
                  label: `${currentInspect.timeframe} ${z.role === "support" ? "BUY ZONE" : "SELL ZONE"}`,
                  direction: z.role === "support" ? "bullish" : "bearish",
                  payload: {
                    shape: "band",
                    low: z.low,
                    high: z.high,
                    mid: z.mid,
                    startTime: z.startTime,
                    formedAt: z.formedAt,
                  },
                });
              }}
            >
              Pin S/R 📌
            </button>
          )}

          {currentInspect.entry.inspectArtifacts.trendline && (
            <button
              type="button"
              className="tv-btn-sm"
              style={{
                fontSize: "10px",
                padding: "2px 6px",
                borderRadius: "3px",
                border: "1px solid #f7a600",
                background: "rgba(247, 166, 0, 0.14)",
                color: "#f7a600",
                cursor: "pointer",
              }}
              onClick={() => {
                const tl = currentInspect.entry.inspectArtifacts.trendline;
                if (!tl) return;
                void pinItem({
                  id: `pin:${currentInspect.symbol}:${currentInspect.timeframe}:tl:${tl.id}`,
                  symbol: currentInspect.symbol,
                  sourceTf: currentInspect.timeframe,
                  kind: "trendline",
                  label: `${currentInspect.timeframe} ${tl.side === "support" ? "Support TL" : "Resistance TL"}`,
                  direction: tl.side === "support" ? "bullish" : "bearish",
                  payload: {
                    shape: "trendline",
                    side: tl.side,
                    startTime: tl.startTime,
                    startPrice: tl.startPrice,
                    anchorTime: tl.anchorTime,
                    anchorPrice: tl.anchorPrice,
                    slopePerSec: tl.slopePerSec,
                    formedAt: tl.formedAt,
                  },
                });
              }}
            >
              Pin TL 📌
            </button>
          )}

          {currentInspect.entry.inspectArtifacts.poi && (
            <button
              type="button"
              className="tv-btn-sm"
              style={{
                fontSize: "10px",
                padding: "2px 6px",
                borderRadius: "3px",
                border: "1px solid #f7a600",
                background: "rgba(247, 166, 0, 0.14)",
                color: "#f7a600",
                cursor: "pointer",
              }}
              onClick={() => {
                const p = currentInspect.entry.inspectArtifacts.poi;
                if (!p) return;
                void pinItem({
                  id: `pin:${currentInspect.symbol}:${currentInspect.timeframe}:${p.kind}:${currentInspect.entry.setup.poiId}`,
                  symbol: currentInspect.symbol,
                  sourceTf: currentInspect.timeframe,
                  kind: p.kind === "fvg" ? "fvg" : "ob",
                  label: `${currentInspect.timeframe} ${p.label}`,
                  direction: p.direction,
                  payload: {
                    shape: "band",
                    low: p.low,
                    high: p.high,
                    mid: (p.low + p.high) / 2,
                    startTime: p.startTime,
                    formedAt: p.formedAt,
                  },
                });
              }}
            >
              Pin POI 📌
            </button>
          )}

          <button
            type="button"
            style={{
              fontSize: "11px",
              padding: "3px 8px",
              borderRadius: "4px",
              border: "1px solid #434651",
              background: "#2a2e39",
              color: "#ffffff",
              cursor: "pointer",
              fontWeight: 600,
            }}
            onClick={() => {
              exitInspectMode();
            }}
          >
            Exit Inspect → Manual
          </button>
        </div>
        );
      })()}

      {!loading && isAwayFromLatest && (
        <button
          type="button"
          className="tv-go-latest-btn"
          title="Jump to latest candle"
          onClick={() => {
            chartRef.current?.timeScale().scrollToRealTime();
            setIsAwayFromLatest(false);
          }}
        >
          Go to latest &raquo;
        </button>
      )}

      {loading && (
        <div className="tv-chart-overlay">
          <span>
            Loading {symbol} {timeframe === "1d" ? "1D" : timeframe}…
          </span>
        </div>
      )}

      {errorMsg && (
        <div className="tv-chart-overlay is-error">
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );
}
