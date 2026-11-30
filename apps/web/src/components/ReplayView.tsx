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
  TIMEFRAMES,
  analyze,
  getActivePremiumDiscount,
  selectFvgs,
  selectLiquidityLevels,
  selectLiquiditySweeps,
  selectOrderBlocks,
  selectStructureBreaks,
  selectTopSrZones,
  type Candle,
  type StructureBreakScopeSetting,
} from "@trading-app/engine";
import { FvgPrimitive } from "../chart/fvgPrimitive.js";
import { LiquidityPrimitive } from "../chart/liquidityPrimitive.js";
import { buildChartMarkers } from "../chart/markers.js";
import { OrderBlocksPrimitive } from "../chart/orderBlocksPrimitive.js";
import { PremiumDiscountPrimitive } from "../chart/premiumDiscountPrimitive.js";
import { SrZonesPrimitive } from "../chart/srZonesPrimitive.js";
import { StructureBreaksPrimitive } from "../chart/structureBreaksPrimitive.js";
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
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] =
    useState<StructureBreakScopeSetting>("both");
  const [debugTab, setDebugTab] = useState<
    "breaks" | "fvg" | "ob" | "liq" | "pd"
  >("breaks");

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const srPrimitiveRef = useRef<SrZonesPrimitive | null>(null);
  const fvgPrimitiveRef = useRef<FvgPrimitive | null>(null);
  const obPrimitiveRef = useRef<OrderBlocksPrimitive | null>(null);
  const liqPrimitiveRef = useRef<LiquidityPrimitive | null>(null);
  const pdPrimitiveRef = useRef<PremiumDiscountPrimitive | null>(null);
  const bosPrimitiveRef = useRef<StructureBreaksPrimitive | null>(null);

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
    const obPrimitive = new OrderBlocksPrimitive();
    const liqPrimitive = new LiquidityPrimitive();
    const pdPrimitive = new PremiumDiscountPrimitive();
    const bosPrimitive = new StructureBreaksPrimitive();
    candleSeries.attachPrimitive(pdPrimitive);
    candleSeries.attachPrimitive(srPrimitive);
    candleSeries.attachPrimitive(fvgPrimitive);
    candleSeries.attachPrimitive(obPrimitive);
    candleSeries.attachPrimitive(liqPrimitive);
    candleSeries.attachPrimitive(bosPrimitive);
    const markersPlugin = createSeriesMarkers(candleSeries, []);

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    srPrimitiveRef.current = srPrimitive;
    fvgPrimitiveRef.current = fvgPrimitive;
    obPrimitiveRef.current = obPrimitive;
    liqPrimitiveRef.current = liqPrimitive;
    pdPrimitiveRef.current = pdPrimitive;
    bosPrimitiveRef.current = bosPrimitive;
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
      candleSeries.detachPrimitive(pdPrimitive);
      candleSeries.detachPrimitive(srPrimitive);
      candleSeries.detachPrimitive(fvgPrimitive);
      candleSeries.detachPrimitive(obPrimitive);
      candleSeries.detachPrimitive(liqPrimitive);
      candleSeries.detachPrimitive(bosPrimitive);
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setPlaying(false);
    setErrorMsg(null);

    void fetchKlines(symbol, timeframe, 1500, undefined, controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) return;
        const closed = raw.length > 1 ? raw.slice(0, -1) : raw;
        setAllCandles(closed);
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
  }, [symbol, timeframe]);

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
      bullishColor: layers.fvg.bullishColor,
      bearishColor: layers.fvg.bearishColor,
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
      bullishColor: layers.ob.bullishColor,
      bearishColor: layers.ob.bearishColor,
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
      sweeps: liqSweeps,
      eqhColor: layers.liquidity.eqhColor,
      eqlColor: layers.liquidity.eqlColor,
      pdColor: layers.liquidity.pdColor,
      sweepColor: layers.liquidity.sweepColor,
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
  }, [visibleCandles, analysis, layers, scopeFilter]);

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

  const debugObs = useMemo(() => {
    if (!analysis) return [];
    return [
      ...analysis.orderBlocks.internal,
      ...analysis.orderBlocks.major,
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
                className={`tv-scale-btn ${debugTab === "ob" ? "is-active" : ""}`}
                onClick={() => {
                  setDebugTab("ob");
                }}
              >
                OB ({debugObs.length})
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
            ) : (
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
