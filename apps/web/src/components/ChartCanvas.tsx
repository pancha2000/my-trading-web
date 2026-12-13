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
  applyHtfAlignmentToTradeSetups,
  evaluatePinnedItems,
  getActivePremiumDiscount,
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
  type BreakerBlock,
  type Candle,
  type EngineConfig,
  type FvgZone,
  type HtfBreakerItem,
  type HtfFvgItem,
  type HtfIfvgItem,
  type HtfLiquidityItem,
  type HtfOrderBlockItem,
  type HtfOverlayOptions,
  type OrderBlock,
  type Timeframe,
  type VolumeProfileResult,
} from "@trading-app/engine";
import { BreakersPrimitive } from "../chart/breakersPrimitive.js";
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
import { fetchKlines } from "../lib/api.js";
import {
  MAX_CANDLES,
  applyLiveKline,
  formatPrice,
  formatVolume,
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
  const workerClientRef = useRef<AnalysisWorkerClient | null>(null);

  const candlesRef = useRef<Candle[]>([]);
  const candleByTimeRef = useRef<Map<number, Candle>>(new Map());
  const htfCacheRef = useRef<Map<string, Candle[]>>(new Map());
  const htfFetchedAtRef = useRef<Map<string, number>>(new Map());
  const lastHtfBucketRef = useRef<Map<string, number>>(new Map());
  const formingTimeRef = useRef<number | null>(null);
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
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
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

    const alignedSetups = analysisResult
      ? applyHtfAlignmentToTradeSetups(
          analysisResult.tradeSetups,
          htfOverlays,
          layers.htf.enabled || layers.tradeSetup.enabled,
          layers.tradeSetup.htfMode,
          layers.tradeSetup.minScore
        )
      : [];
    const visibleSetups =
      layers.tradeSetup.enabled && analysisResult
        ? selectTradeSetups(
            alignedSetups,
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
  }, [symbol, loadPins]);

  useEffect(() => {
    generationRef.current += 1;
    const gen = generationRef.current;
    const controller = new AbortController();

    socketRef.current?.dispose();
    socketRef.current = null;

    candlesRef.current = [];
    candleByTimeRef.current.clear();
    formingTimeRef.current = null;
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
        formingTimeRef.current = newest ? newest.time : null;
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
              setConnectionStatus(status);
            }
          },
          onKline: (parsed) => {
            if (gen !== generationRef.current) return;

            const prevForming = formingTimeRef.current;
            let shouldAnalyze = false;

            if (parsed.isClosed) {
              formingTimeRef.current = null;
              shouldAnalyze = true;
            } else {
              if (prevForming !== null && parsed.candle.time > prevForming) {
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
            void (async () => {
              try {
                const recent = await fetchKlines(symbol, timeframe, 100);
                if (gen !== generationRef.current) return;
                const prevRange = chartRef.current
                  ?.timeScale()
                  .getVisibleLogicalRange();
                const merged = upsertRecentCandles(
                  candlesRef.current,
                  recent,
                  MAX_CANDLES
                );
                const latest = merged[merged.length - 1];
                formingTimeRef.current = latest ? latest.time : null;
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
                  chartRef.current
                    ?.timeScale()
                    .setVisibleLogicalRange(prevRange);
                }
              } catch {
                // Keep live stream running if backfill request fails transiently.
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

      <div ref={containerRef} className="tv-chart-canvas" />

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
