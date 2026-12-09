import { useEffect, useMemo, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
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
  KILL_ZONE_LABELS,
  SESSION_LABELS,
  TIMEFRAMES,
  analyze,
  applyHtfAlignmentToTradeSetups,
  computeTradeSetupStats,
  filterClosedHtfCandles,
  getActivePremiumDiscount,
  projectHtfAnalysis,
  resolveHtfTimeframes,
  selectBreakers,
  selectFvgs,
  selectIfvgs,
  selectInducements,
  selectLiquidityLevels,
  selectLiquiditySweeps,
  selectOrderBlocks,
  selectStructureBreaks,
  selectTopSrZones,
  selectTradeSetups,
  type AnalysisResult,
  type Candle,
  type HtfBreakerItem,
  type HtfFvgItem,
  type HtfIfvgItem,
  type HtfLiquidityItem,
  type HtfOrderBlockItem,
  type HtfOverlayResult,
  type StructureBreakScopeSetting,
  type Timeframe,
} from "@trading-app/engine";
import { BreakersPrimitive } from "../chart/breakersPrimitive.js";
import { FvgPrimitive } from "../chart/fvgPrimitive.js";
import { IfvgPrimitive } from "../chart/ifvgPrimitive.js";
import { InducementPrimitive } from "../chart/inducementPrimitive.js";
import { LiquidityPrimitive } from "../chart/liquidityPrimitive.js";
import { buildChartMarkers } from "../chart/markers.js";
import { OrderBlocksPrimitive } from "../chart/orderBlocksPrimitive.js";
import { PremiumDiscountPrimitive } from "../chart/premiumDiscountPrimitive.js";
import {
  SessionsPrimitive,
  buildSessionsRenderConfig,
} from "../chart/sessionsPrimitive.js";
import { SrZonesPrimitive } from "../chart/srZonesPrimitive.js";
import { StructureBreaksPrimitive } from "../chart/structureBreaksPrimitive.js";
import { TradeSetupPrimitive } from "../chart/tradeSetupPrimitive.js";
import { fetchKlines } from "../lib/api.js";
import { formatPrice } from "../lib/candles.js";
import { layersToEngineConfig, useChartStore } from "../store/useChartStore.js";

const UP_COLOR = "#26a69a";
const DOWN_COLOR = "#ef5350";

function formatUtcShort(sec: number): string {
  const d = new Date(sec * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

function toChartTime(sec: number): UTCTimestamp {
  return sec as UTCTimestamp;
}

function toCandleDatum(c: Candle): CandlestickData<UTCTimestamp> {
  return {
    time: toChartTime(c.time),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
  };
}

function toVolDatum(c: Candle): HistogramData<UTCTimestamp> {
  return {
    time: toChartTime(c.time),
    value: c.volume,
    color:
      c.close >= c.open
        ? "rgba(38, 166, 154, 0.5)"
        : "rgba(239, 83, 80, 0.5)",
  };
}

export interface ReplayViewProps {
  readonly onExitReplay: () => void;
}

export function ReplayView({ onExitReplay }: ReplayViewProps) {
  const symbol = useChartStore((s) => s.symbol);
  const timeframe = useChartStore((s) => s.timeframe);
  const symbols = useChartStore((s) => s.symbols);
  const layers = useChartStore((s) => s.layers);
  const setTimeframe = useChartStore((s) => s.setTimeframe);

  const symbolMeta = useMemo(
    () => symbols.find((item) => item.symbol === symbol),
    [symbols, symbol]
  );
  const precision = symbolMeta?.precision ?? 2;

  const [allCandles, setAllCandles] = useState<Candle[]>([]);
  const [htfSeries, setHtfSeries] = useState<
    ReadonlyMap<Timeframe, readonly Candle[]>
  >(() => new Map());
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] =
    useState<StructureBreakScopeSetting>("both");
  const [debugTab, setDebugTab] = useState<
    | "breaks"
    | "fvg"
    | "ifvg"
    | "ob"
    | "brk"
    | "liq"
    | "pd"
    | "disp"
    | "idm"
    | "sess"
    | "setups"
    | "htf"
  >("breaks");
  const htfRawCacheRef = useRef<Map<string, AnalysisResult>>(new Map());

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
  const bosPrimitiveRef = useRef<StructureBreaksPrimitive | null>(null);
  const tradeSetupPrimitiveRef = useRef<TradeSetupPrimitive | null>(null);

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
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: {
        borderColor: "#2a2e39",
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.08 },
      },
      timeScale: {
        borderColor: "#2a2e39",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 8,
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
    const bosPrimitive = new StructureBreaksPrimitive();
    const tradeSetupPrimitive = new TradeSetupPrimitive();
    candleSeries.attachPrimitive(sessionsPrimitive);
    candleSeries.attachPrimitive(pdPrimitive);
    candleSeries.attachPrimitive(srPrimitive);
    candleSeries.attachPrimitive(fvgPrimitive);
    candleSeries.attachPrimitive(ifvgPrimitive);
    candleSeries.attachPrimitive(obPrimitive);
    candleSeries.attachPrimitive(breakersPrimitive);
    candleSeries.attachPrimitive(liqPrimitive);
    candleSeries.attachPrimitive(inducementPrimitive);
    candleSeries.attachPrimitive(bosPrimitive);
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
    bosPrimitiveRef.current = bosPrimitive;
    tradeSetupPrimitiveRef.current = tradeSetupPrimitive;
    markersPluginRef.current = markersPlugin;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        chart.resize(Math.floor(width), Math.floor(height));
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      markersPlugin.detach();
      candleSeries.detachPrimitive(sessionsPrimitive);
      candleSeries.detachPrimitive(pdPrimitive);
      candleSeries.detachPrimitive(srPrimitive);
      candleSeries.detachPrimitive(fvgPrimitive);
      candleSeries.detachPrimitive(ifvgPrimitive);
      candleSeries.detachPrimitive(obPrimitive);
      candleSeries.detachPrimitive(breakersPrimitive);
      candleSeries.detachPrimitive(liqPrimitive);
      candleSeries.detachPrimitive(inducementPrimitive);
      candleSeries.detachPrimitive(bosPrimitive);
      candleSeries.detachPrimitive(tradeSetupPrimitive);
      chart.remove();
    };
  }, []);

  const resolvedHtfs = useMemo(
    () => resolveHtfTimeframes(timeframe, layers.htf),
    [timeframe, layers.htf]
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setPlaying(false);
    setErrorMsg(null);
    setHtfSeries(new Map());
    htfRawCacheRef.current.clear();

    void Promise.all([
      fetchKlines(symbol, timeframe, 1500, undefined, controller.signal),
      Promise.all(
        resolvedHtfs.map(async (htf) => {
          const candles = await fetchKlines(
            symbol,
            htf,
            1500,
            undefined,
            controller.signal
          );
          return [htf, candles] as const;
        })
      ),
    ])
      .then(([raw, htfEntries]) => {
        if (controller.signal.aborted) return;
        const closed = raw.length > 1 ? raw.slice(0, -1) : raw;
        setAllCandles(closed);
        setHtfSeries(new Map(htfEntries));
        setStepIndex(Math.min(Math.max(0, closed.length - 1), 120));
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load replay candles"
        );
      });

    return () => {
      controller.abort();
    };
  }, [symbol, timeframe, resolvedHtfs]);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setStepIndex((prev) => {
        if (prev >= allCandles.length - 1) {
          setPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, 120);
    return () => {
      window.clearInterval(id);
    };
  }, [playing, allCandles.length]);

  const visibleCandles = useMemo(
    () => allCandles.slice(0, stepIndex + 1),
    [allCandles, stepIndex]
  );

  const engineConfig = useMemo(() => layersToEngineConfig(layers), [layers]);

  const analysis = useMemo(() => {
    if (visibleCandles.length === 0) return null;
    return analyze(visibleCandles, engineConfig);
  }, [visibleCandles, engineConfig]);

  const htfOverlays: HtfOverlayResult[] = useMemo(() => {
    const lastLtf = visibleCandles[visibleCandles.length - 1];
    if (
      !lastLtf ||
      (!layers.htf.enabled && !layers.tradeSetup.enabled) ||
      resolvedHtfs.length === 0
    ) {
      return [];
    }

    const cfgKey = JSON.stringify(engineConfig);
    const out: HtfOverlayResult[] = [];
    for (const htf of resolvedHtfs) {
      const htfCandles = htfSeries.get(htf);
      if (!htfCandles || htfCandles.length === 0) continue;

      const closedHtf = filterClosedHtfCandles(htfCandles, htf, lastLtf.time);
      if (closedHtf.length === 0) continue;

      const lastClosed = closedHtf[closedHtf.length - 1];
      const cacheKey = `${symbol}:${htf}:${String(closedHtf.length)}:${String(lastClosed?.time ?? 0)}:${cfgKey}`;
      let raw = htfRawCacheRef.current.get(cacheKey);
      if (!raw) {
        raw = analyze(closedHtf, engineConfig);
        htfRawCacheRef.current.set(cacheKey, raw);
      }

      out.push(
        projectHtfAnalysis(htf, raw, closedHtf.length, visibleCandles, {
          hideFilledFvgs: layers.fvg.hideFilled,
          hideWeakObs: layers.ob.hideWeak,
          showPdhPdl: layers.liquidity.showPdhPdl,
          hideInvalidatedIfvgs: layers.ifvg.hideInvalidated,
          hideWeakBreakers: layers.breakers.hideWeak,
          hideInvalidatedBreakers: layers.breakers.hideInvalidated,
          maxPerLayer: 5,
        })
      );
    }
    return out;
  }, [
    symbol,
    visibleCandles,
    htfSeries,
    resolvedHtfs,
    layers.htf.enabled,
    layers.tradeSetup.enabled,
    layers.fvg.hideFilled,
    layers.ob.hideWeak,
    layers.liquidity.showPdhPdl,
    layers.ifvg.hideInvalidated,
    layers.breakers.hideWeak,
    layers.breakers.hideInvalidated,
    engineConfig,
  ]);

  useEffect(() => {
    candleSeriesRef.current?.setData(visibleCandles.map(toCandleDatum));
    volumeSeriesRef.current?.setData(visibleCandles.map(toVolDatum));

    const last = visibleCandles[visibleCandles.length - 1];
    const currentPrice = last?.close ?? 0;

    markersPluginRef.current?.setMarkers(buildChartMarkers(analysis, layers));

    const zones =
      layers.sr.enabled && analysis
        ? selectTopSrZones(analysis.srZones, currentPrice, layers.sr.maxZones)
        : [];
    srPrimitiveRef.current?.setZones({
      zones,
      supportColor: layers.sr.supportColor,
      resistanceColor: layers.sr.resistanceColor,
    });

    const breaks =
      layers.bosChoch.enabled && analysis
        ? selectStructureBreaks(
            analysis.structureBreaks.internal,
            analysis.structureBreaks.major,
            scopeFilter,
            layers.bosChoch.maxEvents
          )
        : [];
    bosPrimitiveRef.current?.setBreaks({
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
        if (layers.htf.showFvg) htfFvgs.push(...overlay.fvgs);
        if (layers.htf.showIfvg) htfIfvgs.push(...overlay.ifvgs);
        if (layers.htf.showOb) htfObs.push(...overlay.orderBlocks);
        if (layers.htf.showBreakers) htfBreakers.push(...overlay.breakers);
        if (layers.htf.showLiquidity) htfLevels.push(...overlay.liquidityLevels);
      }
    }

    const fvgs =
      layers.fvg.enabled && analysis
        ? selectFvgs(
            analysis.fvgs,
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
      layers.ifvg.enabled && analysis
        ? selectIfvgs(
            analysis.ifvgs,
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
      layers.ob.enabled && analysis
        ? selectOrderBlocks(
            [
              ...analysis.orderBlocks.internal,
              ...analysis.orderBlocks.major,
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
      layers.breakers.enabled && analysis
        ? selectBreakers(
            [
              ...analysis.breakers.internal,
              ...analysis.breakers.major,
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
      layers.liquidity.enabled && analysis
        ? selectLiquidityLevels(
            analysis.liquidity.levels,
            currentPrice,
            layers.liquidity.showPdhPdl,
            layers.liquidity.maxItems
          )
        : [];
    const liqSweeps =
      layers.liquidity.enabled &&
      layers.liquidity.showSweeps &&
      analysis
        ? selectLiquiditySweeps(
            analysis.liquidity.sweeps,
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
      layers.inducement.enabled && analysis
        ? selectInducements(analysis.inducements, layers.inducement.maxItems)
        : [];
    inducementPrimitiveRef.current?.setInducements({
      inducements,
      activeColor: layers.inducement.activeColor,
      takenColor: layers.inducement.takenColor,
    });

    const activePd =
      layers.premiumDiscount.enabled && analysis
        ? getActivePremiumDiscount(analysis.premiumDiscount)
        : null;
    pdPrimitiveRef.current?.setRange({
      range: activePd,
      showOte: layers.premiumDiscount.showOte,
      premiumColor: layers.premiumDiscount.premiumColor,
      discountColor: layers.premiumDiscount.discountColor,
    });
    sessionsPrimitiveRef.current?.setSessions(
      buildSessionsRenderConfig(analysis, timeframe, layers.sessions, currentPrice)
    );
    const alignedSetups = analysis
      ? applyHtfAlignmentToTradeSetups(
          analysis.tradeSetups,
          htfOverlays,
          layers.htf.enabled || layers.tradeSetup.enabled,
          layers.tradeSetup.htfMode,
          layers.tradeSetup.minScore
        )
      : [];
    const visibleSetups =
      layers.tradeSetup.enabled && analysis
        ? selectTradeSetups(alignedSetups, layers.tradeSetup.maxItems, true)
        : [];
    tradeSetupPrimitiveRef.current?.setSetups({
      setups: visibleSetups,
      entryColor: layers.tradeSetup.entryColor,
      slColor: layers.tradeSetup.slColor,
      tpColor: layers.tradeSetup.tpColor,
    });
  }, [visibleCandles, analysis, htfOverlays, layers, scopeFilter, timeframe]);

  const debugEvents = useMemo(() => {
    if (!analysis) return [];
    const list = selectStructureBreaks(
      analysis.structureBreaks.internal,
      analysis.structureBreaks.major,
      scopeFilter,
      0
    );
    return [...list].reverse();
  }, [analysis, scopeFilter]);

  const debugFvgs = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.fvgs].reverse();
  }, [analysis]);

  const debugIfvgs = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.ifvgs].reverse();
  }, [analysis]);

  const debugObs = useMemo(() => {
    if (!analysis) return [];
    return [
      ...analysis.orderBlocks.internal,
      ...analysis.orderBlocks.major,
    ].sort((a, b) => b.formedAt - a.formedAt);
  }, [analysis]);

  const debugBreakers = useMemo(() => {
    if (!analysis) return [];
    return [
      ...analysis.breakers.internal,
      ...analysis.breakers.major,
    ].sort((a, b) => b.formedAt - a.formedAt);
  }, [analysis]);

  const debugLiqLevels = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.liquidity.levels].reverse();
  }, [analysis]);

  const debugLiqSweeps = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.liquidity.sweeps].reverse();
  }, [analysis]);

  const debugPdRanges = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.premiumDiscount].reverse();
  }, [analysis]);

  const debugDisplacements = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.displacements].reverse();
  }, [analysis]);

  const debugInducements = useMemo(() => {
    if (!analysis) return [];
    return [...analysis.inducements].reverse();
  }, [analysis]);

  const debugSetups = useMemo(() => {
    if (!analysis) return [];
    const aligned = applyHtfAlignmentToTradeSetups(
      analysis.tradeSetups,
      htfOverlays,
      layers.htf.enabled || layers.tradeSetup.enabled,
      layers.tradeSetup.htfMode,
      layers.tradeSetup.minScore
    );
    return [...aligned].reverse();
  }, [
    analysis,
    htfOverlays,
    layers.htf.enabled,
    layers.tradeSetup.enabled,
    layers.tradeSetup.htfMode,
    layers.tradeSetup.minScore,
  ]);

  const setupStats = useMemo(
    () => computeTradeSetupStats(debugSetups),
    [debugSetups]
  );

  const debugSessionEvents = useMemo(() => {
    if (!analysis) return [];
    interface SessionDebugRow {
      readonly id: string;
      readonly event: string;
      readonly category: "sweep" | "level" | "session" | "killzone";
      readonly detail: string;
      readonly status: string;
      readonly time: number;
    }
    const rows: SessionDebugRow[] = [];
    for (const sw of analysis.sessions.sweeps) {
      rows.push({
        id: sw.id,
        event: `${SESSION_LABELS[sw.sessionKind]} ${sw.side} swept`,
        category: "sweep",
        detail: formatPrice(sw.price, precision),
        status: "swept",
        time: sw.formedAt,
      });
    }
    for (const lvl of analysis.sessions.levels) {
      rows.push({
        id: lvl.id,
        event: `${SESSION_LABELS[lvl.sessionKind]} ${lvl.side === "high" ? "High" : "Low"}`,
        category: "level",
        detail: formatPrice(lvl.price, precision),
        status: lvl.status,
        time: lvl.formedAt,
      });
    }
    for (const band of analysis.sessions.bands) {
      rows.push({
        id: band.id,
        event: `${SESSION_LABELS[band.kind]} Session`,
        category: "session",
        detail: `${formatPrice(band.low, precision)} – ${formatPrice(band.high, precision)}`,
        status: band.closed ? "closed" : "open",
        time: band.formedAt,
      });
    }
    for (const kz of analysis.sessions.killZones) {
      rows.push({
        id: kz.id,
        event: KILL_ZONE_LABELS[kz.kind],
        category: "killzone",
        detail: formatUtcShort(kz.endTime),
        status: kz.closed ? "closed" : "open",
        time: kz.formedAt,
      });
    }
    rows.sort((a, b) => b.time - a.time);
    return rows;
  }, [analysis, precision]);

  const debugHtfItems = useMemo(() => {
    interface HtfDebugRow {
      readonly id: string;
      readonly htf: Timeframe;
      readonly layer: string;
      readonly polarity: "bullish" | "bearish" | "neutral";
      readonly rangeText: string;
      readonly status: string;
      readonly formedAt: number;
      readonly visibleFromTime: number;
    }
    const rows: HtfDebugRow[] = [];
    for (const overlay of htfOverlays) {
      if (layers.htf.showOb) {
        for (const ob of overlay.orderBlocks) {
          rows.push({
            id: `${overlay.htf}:${ob.id}`,
            htf: overlay.htf,
            layer: ob.scope === "internal" ? "iOB" : "OB",
            polarity: ob.direction,
            rangeText: `${formatPrice(ob.low, precision)} – ${formatPrice(ob.high, precision)}`,
            status: ob.status,
            formedAt: ob.formedAt,
            visibleFromTime: ob.visibleFromTime,
          });
        }
      }
      if (layers.htf.showFvg) {
        for (const f of overlay.fvgs) {
          rows.push({
            id: `${overlay.htf}:${f.id}`,
            htf: overlay.htf,
            layer: "FVG",
            polarity: f.direction,
            rangeText: `${formatPrice(f.low, precision)} – ${formatPrice(f.high, precision)}`,
            status: f.status,
            formedAt: f.formedAt,
            visibleFromTime: f.visibleFromTime,
          });
        }
      }
      if (layers.htf.showIfvg) {
        for (const z of overlay.ifvgs) {
          rows.push({
            id: `${overlay.htf}:${z.id}`,
            htf: overlay.htf,
            layer: "IFVG",
            polarity: z.direction,
            rangeText: `${formatPrice(z.low, precision)} – ${formatPrice(z.high, precision)}`,
            status: z.status,
            formedAt: z.formedAt,
            visibleFromTime: z.visibleFromTime,
          });
        }
      }
      if (layers.htf.showBreakers) {
        for (const b of overlay.breakers) {
          rows.push({
            id: `${overlay.htf}:${b.id}`,
            htf: overlay.htf,
            layer: b.scope === "internal" ? "iBreaker" : "Breaker",
            polarity: b.direction,
            rangeText: `${formatPrice(b.low, precision)} – ${formatPrice(b.high, precision)}`,
            status: b.status,
            formedAt: b.formedAt,
            visibleFromTime: b.visibleFromTime,
          });
        }
      }
      if (layers.htf.showLiquidity) {
        for (const lvl of overlay.liquidityLevels) {
          rows.push({
            id: `${overlay.htf}:${lvl.id}`,
            htf: overlay.htf,
            layer: lvl.kind,
            polarity: lvl.side === "high" ? "bearish" : "bullish",
            rangeText: formatPrice(lvl.price, precision),
            status: lvl.status,
            formedAt: lvl.formedAt,
            visibleFromTime: lvl.visibleFromTime,
          });
        }
      }
    }
    rows.sort((a, b) => b.visibleFromTime - a.visibleFromTime);
    return rows;
  }, [htfOverlays, layers.htf, precision]);

  const internalTrend =
    analysis?.structureBreaks.internal[
      analysis.structureBreaks.internal.length - 1
    ]?.trendAfter ?? "none";
  const majorTrend =
    analysis?.structureBreaks.major[
      analysis.structureBreaks.major.length - 1
    ]?.trendAfter ?? "none";
  const currentCandle = visibleCandles[visibleCandles.length - 1];

  return (
    <div className="tv-shell">
      <header className="tv-topbar">
        <button
          type="button"
          className="tv-scale-btn"
          onClick={onExitReplay}
        >
          ← Live Chart
        </button>

        <div className="tv-divider" />

        <span className="tv-symbol-name">
          {symbol} Replay
        </span>

        <div className="tv-divider" />

        <nav className="tv-timeframes" aria-label="Replay timeframes">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              className={`tv-tf-btn ${tf === timeframe ? "is-active" : ""}`}
              onClick={() => {
                setTimeframe(tf);
              }}
            >
              {tf === "1d" ? "1D" : tf}
            </button>
          ))}
        </nav>

        <div className="tv-topbar-spacer" />

        <div className="tv-replay-controls">
          <button
            type="button"
            className="tv-scale-btn"
            onClick={() => {
              setPlaying(false);
              setStepIndex(Math.min(49, Math.max(0, allCandles.length - 1)));
            }}
          >
            Reset
          </button>
          <button
            type="button"
            className="tv-scale-btn"
            onClick={() => {
              setPlaying(false);
              setStepIndex((i) => Math.max(0, i - 1));
            }}
          >
            -1
          </button>
          <button
            type="button"
            className={`tv-scale-btn ${playing ? "is-active" : ""}`}
            onClick={() => {
              setPlaying((p) => !p);
            }}
          >
            {playing ? "Pause" : "Play"}
          </button>
          <button
            type="button"
            className="tv-scale-btn"
            onClick={() => {
              setPlaying(false);
              setStepIndex((i) =>
                Math.min(Math.max(0, allCandles.length - 1), i + 1)
              );
            }}
          >
            +1
          </button>
          <button
            type="button"
            className="tv-scale-btn"
            onClick={() => {
              setPlaying(false);
              setStepIndex(Math.max(0, allCandles.length - 1));
            }}
          >
            End
          </button>
          <input
            type="range"
            className="tv-replay-slider"
            min={0}
            max={Math.max(0, allCandles.length - 1)}
            value={stepIndex}
            onChange={(e) => {
              setPlaying(false);
              setStepIndex(Number(e.target.value) || 0);
            }}
          />
          <span className="tv-replay-counter">
            {allCandles.length > 0 ? stepIndex + 1 : 0}/{allCandles.length}
          </span>
        </div>
      </header>

      <main className="tv-replay-workspace">
        <div className="tv-chart-area">
          <div ref={containerRef} className="tv-chart-canvas" />
          {loading && (
            <div className="tv-chart-overlay">
              <span>Loading replay history…</span>
            </div>
          )}
          {errorMsg && (
            <div className="tv-chart-overlay is-error">
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <aside className="tv-replay-debug" aria-label="Replay Debug Log">
          <div className="tv-panel-header">
            <div className="tv-replay-tabs">
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "breaks" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("breaks");
                }}
              >
                BOS/CHoCH ({debugEvents.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "fvg" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("fvg");
                }}
              >
                FVG ({debugFvgs.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "ifvg" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("ifvg");
                }}
              >
                IFVG ({debugIfvgs.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "ob" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("ob");
                }}
              >
                OB ({debugObs.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "brk" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("brk");
                }}
              >
                Brk ({debugBreakers.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "liq" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("liq");
                }}
              >
                Liq ({debugLiqLevels.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "pd" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("pd");
                }}
              >
                P/D ({debugPdRanges.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "disp" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("disp");
                }}
              >
                Disp ({debugDisplacements.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "idm" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("idm");
                }}
              >
                IDM ({debugInducements.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "sess" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("sess");
                }}
              >
                Sess ({debugSessionEvents.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "setups" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("setups");
                }}
              >
                Setups ({debugSetups.length})
              </button>
              <button
                type="button"
                className={`tv-scale-btn ${debugTab === "htf" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("htf");
                }}
              >
                HTF ({debugHtfItems.length})
              </button>
            </div>
            {debugTab === "breaks" && (
              <select
                className="tv-replay-scope-select"
                value={scopeFilter}
                onChange={(e) => {
                  setScopeFilter(e.target.value as StructureBreakScopeSetting);
                }}
              >
                <option value="both">Both</option>
                <option value="major">Major</option>
                <option value="internal">Internal</option>
              </select>
            )}
          </div>

          <div className="tv-replay-trends">
            <span>
              Major:{" "}
              <strong className={`is-${majorTrend}`}>{majorTrend}</strong>
            </span>
            <span>
              Internal:{" "}
              <strong className={`is-${internalTrend}`}>{internalTrend}</strong>
            </span>
          </div>

          <div className="tv-replay-table-wrap">
            {debugTab === "breaks" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Scope</th>
                    <th>Event</th>
                    <th>Level</th>
                    <th>Pivot</th>
                    <th>Break</th>
                    <th>Trend</th>
                  </tr>
                </thead>
                <tbody>
                  {debugEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td>{ev.scope === "internal" ? "int" : "maj"}</td>
                      <td className={`is-${ev.direction}`}>
                        {ev.scope === "internal" ? `i${ev.type}` : ev.type}
                      </td>
                      <td>{formatPrice(ev.level, precision)}</td>
                      <td>{formatUtcShort(ev.pivotTime)}</td>
                      <td>{formatUtcShort(ev.breakTime)}</td>
                      <td>
                        {ev.trendBefore} → {ev.trendAfter}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "fvg" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Dir</th>
                    <th>Zone</th>
                    <th>Status</th>
                    <th>Formed</th>
                  </tr>
                </thead>
                <tbody>
                  {debugFvgs.map((f) => (
                    <tr key={f.id}>
                      <td className={`is-${f.direction}`}>
                        {f.direction === "bullish" ? "bull" : "bear"}
                      </td>
                      <td>
                        {formatPrice(f.low, precision)} –{" "}
                        {formatPrice(f.high, precision)}
                      </td>
                      <td>{f.status}</td>
                      <td>{formatUtcShort(f.formedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "ob" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Scope</th>
                    <th>Dir</th>
                    <th>Qual</th>
                    <th>Status</th>
                    <th>Origin</th>
                    <th>OB</th>
                  </tr>
                </thead>
                <tbody>
                  {debugObs.map((ob) => (
                    <tr key={ob.id}>
                      <td>{ob.scope === "internal" ? "int" : "maj"}</td>
                      <td className={`is-${ob.direction}`}>
                        {ob.direction === "bullish" ? "bull" : "bear"}
                      </td>
                      <td>{ob.quality}</td>
                      <td>
                        {ob.status === "tested"
                          ? `tested (${String(ob.testCount)})`
                          : ob.status}
                      </td>
                      <td>{formatUtcShort(ob.originTime)}</td>
                      <td>{formatUtcShort(ob.obTime)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "liq" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Kind</th>
                    <th>Level</th>
                    <th>Status</th>
                    <th>Formed</th>
                    <th>Swept</th>
                  </tr>
                </thead>
                <tbody>
                  {debugLiqLevels.map((lvl) => (
                    <tr key={lvl.id}>
                      <td className={lvl.side === "high" ? "is-bearish" : "is-bullish"}>
                        {lvl.kind}
                      </td>
                      <td>{formatPrice(lvl.price, precision)}</td>
                      <td>{lvl.status}</td>
                      <td>{formatUtcShort(lvl.formedAt)}</td>
                      <td>
                        {lvl.sweptAt !== undefined
                          ? formatUtcShort(lvl.sweptAt)
                          : "—"}
                      </td>
                    </tr>
                  ))}
                  {debugLiqSweeps.map((sw) => (
                    <tr key={sw.id}>
                      <td className={sw.side === "high" ? "is-bearish" : "is-bullish"}>
                        {sw.kind} sweep
                      </td>
                      <td>{formatPrice(sw.level, precision)}</td>
                      <td>swept</td>
                      <td>{formatUtcShort(sw.levelFormedAt)}</td>
                      <td>{formatUtcShort(sw.time)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "ifvg" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Dir</th>
                    <th>Zone</th>
                    <th>Status</th>
                    <th>Source FVG</th>
                    <th>Formed</th>
                  </tr>
                </thead>
                <tbody>
                  {debugIfvgs.map((z) => (
                    <tr key={z.id}>
                      <td className={`is-${z.direction}`}>
                        {z.direction === "bullish" ? "bull" : "bear"}
                      </td>
                      <td>
                        {formatPrice(z.low, precision)} –{" "}
                        {formatPrice(z.high, precision)}
                      </td>
                      <td>
                        {z.status === "tested"
                          ? `tested (${String(z.testCount)})`
                          : z.status}
                      </td>
                      <td title={z.sourceFvgId}>{z.sourceFvgId.slice(-10)}</td>
                      <td>{formatUtcShort(z.formedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "brk" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Scope</th>
                    <th>Dir</th>
                    <th>Qual</th>
                    <th>Status</th>
                    <th>Source OB</th>
                    <th>Formed</th>
                  </tr>
                </thead>
                <tbody>
                  {debugBreakers.map((b) => (
                    <tr key={b.id}>
                      <td>{b.scope === "internal" ? "int" : "maj"}</td>
                      <td className={`is-${b.direction}`}>
                        {b.direction === "bullish" ? "bull" : "bear"}
                      </td>
                      <td>{b.quality}</td>
                      <td>
                        {b.status === "tested"
                          ? `tested (${String(b.testCount)})`
                          : b.status}
                      </td>
                      <td title={b.sourceObId}>{b.sourceObId.slice(-10)}</td>
                      <td>{formatUtcShort(b.formedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "pd" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>High</th>
                    <th>EQ (50%)</th>
                    <th>Low</th>
                    <th>Leg</th>
                    <th>Formed</th>
                  </tr>
                </thead>
                <tbody>
                  {debugPdRanges.map((pd) => (
                    <tr key={pd.id}>
                      <td>{pd.status}</td>
                      <td className="is-bearish">
                        {formatPrice(pd.high, precision)}
                      </td>
                      <td>{formatPrice(pd.equilibrium, precision)}</td>
                      <td className="is-bullish">
                        {formatPrice(pd.low, precision)}
                      </td>
                      <td>{pd.legDirection}</td>
                      <td>{formatUtcShort(pd.formedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "sess" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Event</th>
                    <th>Kind</th>
                    <th>Price / Range</th>
                    <th>Status</th>
                    <th>Formed</th>
                  </tr>
                </thead>
                <tbody>
                  {debugSessionEvents.map((ev) => (
                    <tr key={ev.id}>
                      <td>{ev.event}</td>
                      <td>{ev.category}</td>
                      <td>{ev.detail}</td>
                      <td>{ev.status}</td>
                      <td>{formatUtcShort(ev.time)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "disp" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Dir</th>
                    <th>Body / ATR</th>
                    <th>Body %</th>
                    <th>FVG</th>
                    <th>Candle</th>
                    <th>Formed</th>
                  </tr>
                </thead>
                <tbody>
                  {debugDisplacements.map((d) => (
                    <tr key={d.id}>
                      <td className={`is-${d.direction}`}>
                        {d.direction === "bullish" ? "bull" : "bear"}
                      </td>
                      <td>{d.atrMultiple.toFixed(2)}x</td>
                      <td>{String(Math.round(d.bodyRatio * 100))}%</td>
                      <td>{d.fvgId ? "yes" : "no"}</td>
                      <td>{formatUtcShort(d.candleTime)}</td>
                      <td>{formatUtcShort(d.formedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "idm" ? (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Side</th>
                    <th>Break</th>
                    <th>Price</th>
                    <th>Status</th>
                    <th>Formed</th>
                    <th>Taken</th>
                  </tr>
                </thead>
                <tbody>
                  {debugInducements.map((idm) => (
                    <tr key={idm.id}>
                      <td className={`is-${idm.direction}`}>{idm.side}</td>
                      <td>{idm.breakType}</td>
                      <td>{formatPrice(idm.price, precision)}</td>
                      <td>{idm.status}</td>
                      <td>{formatUtcShort(idm.formedAt)}</td>
                      <td>
                        {idm.takenAt !== undefined
                          ? formatUtcShort(idm.takenAt)
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : debugTab === "setups" ? (
              <div>
                <div
                  style={{
                    fontSize: "11px",
                    padding: "6px 8px",
                    borderBottom: "1px solid #2a2e39",
                    color: "#9598a1",
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "8px",
                    flexWrap: "wrap",
                  }}
                >
                  <span>Analysis only, not financial advice.</span>
                  <span>
                    Win:{" "}
                    {setupStats.resolved > 0
                      ? `${(setupStats.winRate * 100).toFixed(1)}% (${String(setupStats.wins)}/${String(setupStats.resolved)})`
                      : "—"}
                    {" · "}
                    Avg R:{" "}
                    {setupStats.resolved > 0
                      ? `${setupStats.averageR >= 0 ? "+" : ""}${setupStats.averageR.toFixed(2)}R`
                      : "—"}
                  </span>
                </div>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Side</th>
                      <th>Score / Reasons</th>
                      <th>Entry / SL / TP</th>
                      <th>R:R</th>
                      <th>Status</th>
                      <th>Formed → End</th>
                    </tr>
                  </thead>
                  <tbody>
                    {debugSetups.map((s) => (
                      <tr key={s.id}>
                        <td className={`is-${s.direction === "long" ? "bullish" : "bearish"}`}>
                          {s.direction} ({s.poiKind})
                        </td>
                        <td title={s.reasonsLine}>
                          <strong>{String(s.score)}</strong> · {s.reasonsLine}
                        </td>
                        <td>
                          {formatPrice(s.entry, precision)} /{" "}
                          {formatPrice(s.stopLoss, precision)} /{" "}
                          {formatPrice(s.tp2 ?? s.tp1, precision)}
                        </td>
                        <td>
                          {s.status === "stopped"
                            ? "-1R"
                            : (s.status === "tp1" || s.status === "tp2") &&
                                s.realizedR !== null
                              ? `${s.realizedR >= 0 ? "+" : ""}${s.realizedR.toFixed(1)}R`
                              : `${s.rewardRisk.toFixed(1)}R`}
                        </td>
                        <td>{s.status}</td>
                        <td>
                          {formatUtcShort(s.formedAt)} →{" "}
                          {s.resolvedAt !== undefined
                            ? formatUtcShort(s.resolvedAt)
                            : s.filledAt !== undefined
                              ? `fill ${formatUtcShort(s.filledAt)}`
                              : "open"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>TF</th>
                    <th>Type</th>
                    <th>Level / Zone</th>
                    <th>Status</th>
                    <th>Formed</th>
                    <th>Visible</th>
                  </tr>
                </thead>
                <tbody>
                  {debugHtfItems.map((item) => (
                    <tr key={item.id}>
                      <td>{item.htf === "1d" ? "1D" : item.htf}</td>
                      <td
                        className={
                          item.polarity !== "neutral"
                            ? `is-${item.polarity}`
                            : undefined
                        }
                      >
                        {item.layer}
                      </td>
                      <td>{item.rangeText}</td>
                      <td>{item.status}</td>
                      <td>{formatUtcShort(item.formedAt)}</td>
                      <td>{formatUtcShort(item.visibleFromTime)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </aside>
      </main>

      <footer className="tv-statusbar">
        <div className="tv-status-left">
          <span className="tv-status-text">Dev Replay</span>
          <span>
            {currentCandle
              ? `Candle: ${formatUtcShort(currentCandle.time)} UTC`
              : "No candles"}
          </span>
        </div>
        <div className="tv-status-right">
          <span>
            {symbol} · {timeframe === "1d" ? "1D" : timeframe}
          </span>
        </div>
      </footer>
    </div>
  );
}
