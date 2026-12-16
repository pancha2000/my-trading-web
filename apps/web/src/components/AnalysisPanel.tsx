import { useEffect, useState } from "react";
import {
  DEFAULT_ENGINE_CONFIG,
  STRATEGY_PROFILES,
  STRATEGY_PROFILE_NAMES,
  TIMEFRAMES,
  TIMEFRAME_SECONDS,
  analyze,
  buildScenarioMap,
  computeTradeSetupStats,
  evaluateSetupsMetrics,
  formatAiSnapshot,
  formatProfitFactor,
  getCurrentMarketTrend,
  isInShockCooldown,
  isStrategyProfileName,
  resolveHtfTimeframes,
  selectFvgs,
  selectOrderBlocks,
  selectTopSrZones,
  selectTopTrendlines,
  type HtfMode,
  type ObInvalidateMode,
  type StructureBreakScopeSetting,
  type SwingScope,
  type Timeframe,
  type TradeEntryMode,
  type TradeExitMode,
  type TradeHtfMode,
} from "@trading-app/engine";
import {
  fetchDerivatives,
  type DerivativesSnapshot,
  type PinUpsertInput,
} from "../lib/api.js";
import {
  detectLayerPreset,
  useChartStore,
  type LayerPreset,
} from "../store/useChartStore.js";

type LayerId =
  | "swings"
  | "structure"
  | "bosChoch"
  | "fvg"
  | "ifvg"
  | "ob"
  | "breakers"
  | "liquidity"
  | "inducement"
  | "displacement"
  | "premiumDiscount"
  | "sr"
  | "sessions"
  | "htf"
  | "tradeSetup"
  | "volumeProfile"
  | "orderFlow"
  | "trendlines";

const TREND_LABELS = {
  bullish: "Bullish",
  bearish: "Bearish",
  ranging: "Ranging",
} as const;

export function AnalysisPanel() {
  const symbol = useChartStore((s) => s.symbol);
  const timeframe = useChartStore((s) => s.timeframe);
  const layers = useChartStore((s) => s.layers);
  const strategyProfile = useChartStore((s) => s.strategyProfile);
  const applyStrategyProfile = useChartStore((s) => s.applyStrategyProfile);
  const updateLayers = useChartStore((s) => s.updateLayers);
  const applyPreset = useChartStore((s) => s.applyPreset);
  const analysisResult = useChartStore((s) => s.analysisResult);
  const htfOverlays = useChartStore((s) => s.htfOverlays);
  const showPinned = useChartStore((s) => s.showPinned);
  const setShowPinned = useChartStore((s) => s.setShowPinned);
  const pinnedItems = useChartStore((s) => s.pinnedItems);
  const evaluatedPinnedItems = useChartStore((s) => s.evaluatedPinnedItems);
  const pinError = useChartStore((s) => s.pinError);
  const clearPinError = useChartStore((s) => s.clearPinError);
  const pinItem = useChartStore((s) => s.pinItem);
  const unpinItem = useChartStore((s) => s.unpinItem);
  const clearPins = useChartStore((s) => s.clearPins);
  const activePreset = detectLayerPreset(layers);
  const [derivatives, setDerivatives] = useState<DerivativesSnapshot | null>(
    null
  );
  const [derivativesErr, setDerivativesErr] = useState(false);
  const [aiCopied, setAiCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    const loadDerivatives = async () => {
      try {
        const snap = await fetchDerivatives(symbol, controller.signal);
        if (!cancelled) {
          setDerivatives(snap);
          setDerivativesErr(false);
        }
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          setDerivativesErr(true);
        }
      }
    };

    void loadDerivatives();
    const timer = window.setInterval(() => {
      void loadDerivatives();
    }, 60_000);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [symbol]);

  const [expanded, setExpanded] = useState<Record<LayerId, boolean>>({
    swings: false,
    structure: false,
    bosChoch: false,
    fvg: false,
    ifvg: false,
    ob: false,
    breakers: false,
    liquidity: false,
    inducement: false,
    displacement: false,
    premiumDiscount: false,
    sr: false,
    sessions: false,
    htf: false,
    tradeSetup: false,
    volumeProfile: false,
    orderFlow: false,
    trendlines: false,
  });

  const resolvedHtfs = resolveHtfTimeframes(timeframe, layers.htf);
  const higherTimeframes = TIMEFRAMES.filter(
    (tf) => TIMEFRAME_SECONDS[tf] > TIMEFRAME_SECONDS[timeframe]
  );
  const htfItemCount = htfOverlays.reduce(
    (sum, o) =>
      sum +
      (layers.htf.showOb ? o.orderBlocks.length : 0) +
      (layers.htf.showFvg ? o.fvgs.length : 0) +
      (layers.htf.showLiquidity ? o.liquidityLevels.length : 0) +
      (layers.htf.showIfvg ? o.ifvgs.length : 0) +
      (layers.htf.showBreakers ? o.breakers.length : 0),
    0
  );

  const toggleExpand = (id: LayerId) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const trend = getCurrentMarketTrend(analysisResult);
  const activeSrCount =
    analysisResult?.srZones.filter((z) => z.status === "active").length ?? 0;
  const internalCount = analysisResult?.swings.internal.length ?? 0;
  const majorCount = analysisResult?.swings.major.length ?? 0;
  const internalBreakCount =
    analysisResult?.structureBreaks.internal.length ?? 0;
  const majorBreakCount = analysisResult?.structureBreaks.major.length ?? 0;
  const visibleBreakCount =
    layers.bosChoch.scope === "internal"
      ? internalBreakCount
      : layers.bosChoch.scope === "major"
        ? majorBreakCount
        : internalBreakCount + majorBreakCount;
  const activeFvgCount =
    analysisResult?.fvgs.filter(
      (f) =>
        f.status !== "expired" &&
        (!layers.fvg.hideFilled || f.status !== "filled")
    ).length ?? 0;
  const activeIfvgCount =
    analysisResult?.ifvgs.filter(
      (z) => !layers.ifvg.hideInvalidated || z.status !== "invalidated"
    ).length ?? 0;
  const activeObCount = analysisResult
    ? [
      ...analysisResult.orderBlocks.internal,
      ...analysisResult.orderBlocks.major,
    ].filter(
      (ob) =>
        ob.status !== "invalidated" &&
        (!layers.ob.hideWeak || ob.quality !== "weak")
    ).length
    : 0;
  const activeBreakerCount = analysisResult
    ? [
      ...analysisResult.breakers.internal,
      ...analysisResult.breakers.major,
    ].filter(
      (b) =>
        (!layers.breakers.hideInvalidated || b.status !== "invalidated") &&
        (!layers.breakers.hideWeak || b.quality !== "weak")
    ).length
    : 0;
  const activeLiqCount =
    analysisResult?.liquidity.levels.filter(
      (l) =>
        l.status !== "consumed" &&
        l.status !== "expired" &&
        (layers.liquidity.showPdhPdl ||
          l.kind === "EQH" ||
          l.kind === "EQL")
    ).length ?? 0;
  const sessionsIntraday =
    TIMEFRAME_SECONDS[timeframe] <= TIMEFRAME_SECONDS["4h"];
  const activeSessionLevelCount =
    analysisResult?.sessions.levels.filter((l) => l.status !== "consumed")
      .length ?? 0;
  const displacementCount = analysisResult?.displacements.length ?? 0;
  const activeIdmCount =
    analysisResult?.inducements.filter((i) => i.status === "active").length ??
    0;
  const alignedTradeSetups = analysisResult ? analysisResult.tradeSetups : [];
  const profileDisplayName =
    strategyProfile === "custom"
      ? "Custom"
      : STRATEGY_PROFILES[strategyProfile].label;
  const tradeSetupStats = computeTradeSetupStats(alignedTradeSetups);
  const tradeSetupEval = evaluateSetupsMetrics(alignedTradeSetups, {
    feeRatePerSide: 0,
    slippageRatePerSide: 0,
  }).metrics;

  const latestDelta =
    analysisResult && analysisResult.orderFlow.deltas.length > 0
      ? analysisResult.orderFlow.deltas[
      analysisResult.orderFlow.deltas.length - 1
      ]
      : undefined;
  const shockActive =
    analysisResult && analysisResult.orderFlow.deltas.length > 0
      ? isInShockCooldown(
        analysisResult.orderFlow.shocks,
        analysisResult.orderFlow.deltas.length - 1
      )
      : false;
  const absorptionCount = analysisResult?.orderFlow.absorptions.length ?? 0;
  const shockCount = analysisResult?.orderFlow.shocks.length ?? 0;
  const activeEstLiqCount =
    analysisResult?.estimatedLiquidations.filter((c) => c.status === "active")
      .length ?? 0;
  const activeTrendlineCount =
    analysisResult?.trendlines.filter((t) => t.status === "active").length ?? 0;

  const refPrice =
    analysisResult?.volumeProfile?.poc ??
    analysisResult?.premiumDiscount[analysisResult.premiumDiscount.length - 1]
      ?.equilibrium ??
    analysisResult?.srZones.find((z) => z.status === "active")?.mid ??
    0;
  const lastClosedTime = analysisResult?.lastClosedTime ?? 0;

  const topSrForPin = analysisResult
    ? selectTopSrZones(analysisResult.srZones, refPrice, layers.sr.maxZones)
    : [];
  const topFvgForPin = analysisResult
    ? selectFvgs(
      analysisResult.fvgs,
      refPrice,
      layers.fvg.hideFilled,
      Math.min(layers.fvg.maxItems, 6)
    )
    : [];
  const topObForPin = analysisResult
    ? selectOrderBlocks(
      [...analysisResult.orderBlocks.major, ...analysisResult.orderBlocks.internal],
      refPrice,
      layers.ob.hideWeak,
      Math.min(layers.ob.maxItems, 6)
    )
    : [];
  const topTrendlinesForPin = analysisResult
    ? selectTopTrendlines(
      analysisResult.trendlines,
      lastClosedTime,
      refPrice,
      layers.trendlines.maxLines,
      layers.trendlines.showBroken
    )
    : [];

  const pinnedIdSet = new Set(pinnedItems.map((p) => p.id));
  const brokenPinSet = new Set(
    evaluatedPinnedItems.filter((p) => p.broken).map((p) => p.id)
  );
  const brokenPinIds = [...brokenPinSet];
  const tfTag = timeframe === "1d" ? "1D" : timeframe;

  const renderPinBtn = (input: PinUpsertInput) => {
    const isPinned = pinnedIdSet.has(input.id);
    return (
      <button
        type="button"
        onClick={() => {
          if (isPinned) {
            void unpinItem(input.id);
          } else {
            void pinItem(input);
          }
        }}
        style={{
          fontSize: "10px",
          padding: "1px 6px",
          borderRadius: "3px",
          border: `1px solid ${isPinned ? "#f7a600" : "#363a45"}`,
          background: isPinned ? "rgba(247, 166, 0, 0.16)" : "#131722",
          color: isPinned ? "#f7a600" : "#d1d4dc",
          cursor: "pointer",
        }}
        title={isPinned ? "Unpin from cross-timeframe overlay" : "Lock & pin across lower timeframes"}
      >
        {isPinned ? "📌 Pinned" : "Pin"}
      </button>
    );
  };

  const handleCopyManualSnapshot = async () => {
    if (!analysisResult) return;
    const price = derivatives?.markPrice ?? refPrice;
    const emptyAnalysis = analyze([], DEFAULT_ENGINE_CONFIG);
    const scenarioMap = buildScenarioMap({
      symbol,
      currentPrice: price,
      d1Analysis: timeframe === "1d" ? analysisResult : emptyAnalysis,
      h4Analysis: analysisResult,
    });
    const text = formatAiSnapshot({
      symbol,
      timeframe,
      currentPrice: price,
      dailyBtcBias: null,
      mtfTrends: {
        d1: timeframe === "1d" ? trend : "ranging",
        h4: timeframe === "4h" ? trend : "ranging",
        h1: timeframe === "1h" ? trend : "ranging",
        m15: timeframe === "15m" ? trend : "ranging",
      },
      analysis: analysisResult,
      derivatives: derivatives
        ? {
          fundingRate: derivatives.fundingRate,
          fundingExtreme: derivatives.fundingExtreme,
          openInterest: derivatives.openInterest,
          oiChange24hPct: derivatives.oiChange24hPct,
        }
        : null,
      liveEntries: [],
      scenarioMap,
    });
    try {
      await navigator.clipboard.writeText(text);
      setAiCopied(true);
      window.setTimeout(() => {
        setAiCopied(false);
      }, 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <aside className="tv-analysis-panel" aria-label="Analysis">
      <div className="tv-panel-header">
        <span>Analysis</span>
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            disabled={!analysisResult}
            onClick={() => {
              void handleCopyManualSnapshot();
            }}
            style={{
              fontSize: "10px",
              padding: "2px 6px",
              borderRadius: "3px",
              border: "1px solid #363a45",
              background: aiCopied ? "#26a69a" : "#131722",
              color: aiCopied ? "#ffffff" : "#d1d4dc",
              cursor: analysisResult ? "pointer" : "default",
            }}
            title="Copy structured AI Market Snapshot to clipboard"
          >
            {aiCopied ? "Copied!" : "Copy AI Snapshot"}
          </button>
          <span className={`tv-trend-badge is-${trend}`}>
            {TREND_LABELS[trend]}
          </span>
        </div>
      </div>

      <div className="tv-preset-bar" role="group" aria-label="Layer presets">
        <span className="tv-preset-label">Presets</span>
        <div className="tv-preset-buttons">
          {(
            [
              { id: "clean", label: "Clean", title: "BOS/CHoCH + OB + FVG + BUY/SELL + Trade setup" },
              { id: "full", label: "Full", title: "All analysis layers on" },
              { id: "minimal", label: "Minimal", title: "Market structure only" },
            ] as const satisfies readonly {
              id: LayerPreset;
              label: string;
              title: string;
            }[]
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`tv-preset-btn${activePreset === preset.id ? " is-active" : ""}`}
              title={preset.title}
              aria-pressed={activePreset === preset.id}
              onClick={() => {
                applyPreset(preset.id);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div
        style={{
          padding: "6px 10px",
          borderBottom: "1px solid #2a2e39",
          fontSize: "11px",
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: "4px 8px",
        }}
        aria-label="Derivatives status"
      >
        <div>
          <span style={{ color: "#9598a1" }}>Funding: </span>
          <strong
            style={{
              color: derivatives?.fundingExtreme
                ? "#ef5350"
                : derivatives && derivatives.fundingRate >= 0
                  ? "#26a69a"
                  : "#ef5350",
            }}
          >
            {derivatives
              ? `${(derivatives.fundingRate * 100).toFixed(4)}%`
              : derivativesErr
                ? "Unavailable"
                : "..."}
          </strong>
        </div>
        <div>
          <span style={{ color: "#9598a1" }}>OI: </span>
          <strong>
            {derivatives
              ? `${(derivatives.openInterest / 1000).toFixed(1)}k${derivatives.oiChange24hPct !== null
                ? ` (${derivatives.oiChange24hPct >= 0 ? "+" : ""}${derivatives.oiChange24hPct.toFixed(1)}%)`
                : ""
              }`
              : "..."}
          </strong>
        </div>
        <div>
          <span style={{ color: "#9598a1" }}>Delta: </span>
          <strong
            style={{
              color:
                latestDelta && latestDelta.delta >= 0 ? "#26a69a" : "#ef5350",
            }}
          >
            {latestDelta
              ? `${latestDelta.delta >= 0 ? "+" : ""}${latestDelta.delta.toFixed(1)}`
              : "—"}
          </strong>
        </div>
        <div>
          <span style={{ color: "#9598a1" }}>Shock: </span>
          <strong style={{ color: shockActive ? "#ffb74d" : "#26a69a" }}>
            {shockActive ? "Shock Cooldown" : "Normal"}
          </strong>
        </div>
      </div>

      {/* Pinned (Locked) Items */}
      <div
        style={{
          padding: "6px 10px",
          borderBottom: "1px solid #2a2e39",
          fontSize: "11px",
        }}
        aria-label="Pinned items"
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "6px",
            marginBottom: pinnedItems.length > 0 || pinError ? "6px" : "0",
          }}
        >
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "5px",
              cursor: "pointer",
              fontWeight: 600,
              color: "#d1d4dc",
            }}
          >
            <input
              type="checkbox"
              checked={showPinned}
              onChange={(e) => {
                setShowPinned(e.target.checked);
              }}
            />
            <span>
              📌 Pinned ({String(evaluatedPinnedItems.length)}/{String(pinnedItems.length)})
            </span>
          </label>
          <div style={{ display: "flex", gap: "4px" }}>
            <button
              type="button"
              disabled={brokenPinIds.length === 0}
              onClick={() => {
                void clearPins(symbol, brokenPinIds);
              }}
              style={{
                fontSize: "10px",
                padding: "1px 5px",
                borderRadius: "3px",
                border: "1px solid #363a45",
                background: "#131722",
                color: brokenPinIds.length > 0 ? "#ffb74d" : "#5d606b",
                cursor: brokenPinIds.length > 0 ? "pointer" : "default",
              }}
              title="Remove broken pins for this symbol"
            >
              Clear Broken
            </button>
            <button
              type="button"
              disabled={pinnedItems.length === 0}
              onClick={() => {
                void clearPins(symbol);
              }}
              style={{
                fontSize: "10px",
                padding: "1px 5px",
                borderRadius: "3px",
                border: "1px solid #363a45",
                background: "#131722",
                color: pinnedItems.length > 0 ? "#ef5350" : "#5d606b",
                cursor: pinnedItems.length > 0 ? "pointer" : "default",
              }}
              title="Clear all pins for this symbol"
            >
              Clear All
            </button>
          </div>
        </div>

        {pinError && (
          <div
            style={{
              background: "rgba(239, 83, 80, 0.14)",
              color: "#ef5350",
              padding: "3px 6px",
              borderRadius: "3px",
              marginBottom: "4px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: "10px",
            }}
          >
            <span>{pinError}</span>
            <button
              type="button"
              onClick={clearPinError}
              style={{
                background: "transparent",
                border: "none",
                color: "#ef5350",
                cursor: "pointer",
                fontWeight: 700,
              }}
            >
              ×
            </button>
          </div>
        )}

        {pinnedItems.length > 0 && (
          <div
            style={{
              maxHeight: "120px",
              overflowY: "auto",
              display: "flex",
              flexDirection: "column",
              gap: "3px",
            }}
          >
            {pinnedItems.map((p) => {
              const isBroken = brokenPinSet.has(p.id);
              const badgeTf = p.sourceTf === "1d" ? "1D" : p.sourceTf;
              return (
                <div
                  key={p.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "4px",
                    padding: "2px 4px",
                    borderRadius: "3px",
                    background: "#131722",
                    fontSize: "10px",
                    opacity: isBroken ? 0.65 : 1,
                  }}
                >
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    <strong style={{ color: "#2962ff" }}>[{badgeTf}]</strong>{" "}
                    {p.label}
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                    {isBroken && (
                      <span
                        style={{
                          color: "#ef5350",
                          fontWeight: 600,
                          fontSize: "9px",
                        }}
                      >
                        BROKEN
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        void unpinItem(p.id);
                      }}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "#9598a1",
                        cursor: "pointer",
                        padding: "0 2px",
                      }}
                      title="Unpin"
                    >
                      ×
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="tv-panel-list">
        {/* Swings Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.swings.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    swings: { ...prev.swings, enabled: checked },
                  }));
                }}
              />
              <span>Swings</span>
            </label>
            <span className="tv-layer-count">
              {internalCount}/{majorCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Major swing color"
              value={layers.swings.majorColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  swings: { ...prev.swings, majorColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Swings settings"
              aria-expanded={expanded.swings}
              onClick={() => {
                toggleExpand("swings");
              }}
            >
              {expanded.swings ? "▴" : "▾"}
            </button>
          </div>

          {expanded.swings && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Internal N</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={layers.swings.internalN}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(20, Number(e.target.value) || 3)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      swings: { ...prev.swings, internalN: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Major N</span>
                <input
                  type="number"
                  min={2}
                  max={50}
                  value={layers.swings.majorN}
                  onChange={(e) => {
                    const val = Math.max(
                      2,
                      Math.min(50, Number(e.target.value) || 10)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      swings: { ...prev.swings, majorN: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Internal Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.swings.internalColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      swings: { ...prev.swings, internalColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Market Structure Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.structure.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    structure: { ...prev.structure, enabled: checked },
                  }));
                }}
              />
              <span>Market Structure</span>
            </label>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish structure color"
              value={layers.structure.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  structure: { ...prev.structure, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Structure settings"
              aria-expanded={expanded.structure}
              onClick={() => {
                toggleExpand("structure");
              }}
            >
              {expanded.structure ? "▴" : "▾"}
            </button>
          </div>

          {expanded.structure && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.structure.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      structure: { ...prev.structure, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.structure.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      structure: { ...prev.structure, bearishColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* BOS / CHoCH Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.bosChoch.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    bosChoch: { ...prev.bosChoch, enabled: checked },
                  }));
                }}
              />
              <span>BOS / CHoCH</span>
            </label>
            <span className="tv-layer-count">{visibleBreakCount}</span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish BOS/CHoCH color"
              value={layers.bosChoch.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  bosChoch: { ...prev.bosChoch, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="BOS/CHoCH settings"
              aria-expanded={expanded.bosChoch}
              onClick={() => {
                toggleExpand("bosChoch");
              }}
            >
              {expanded.bosChoch ? "▴" : "▾"}
            </button>
          </div>

          {expanded.bosChoch && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Scope</span>
                <select
                  value={layers.bosChoch.scope}
                  onChange={(e) => {
                    const scope = e.target.value as StructureBreakScopeSetting;
                    updateLayers((prev) => ({
                      ...prev,
                      bosChoch: { ...prev.bosChoch, scope },
                    }));
                  }}
                >
                  <option value="both">Both</option>
                  <option value="major">Major</option>
                  <option value="internal">Internal</option>
                </select>
              </label>
              <label className="tv-setting-field">
                <span>Last N (0=All)</span>
                <input
                  type="number"
                  min={0}
                  max={500}
                  step={10}
                  value={layers.bosChoch.maxEvents}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(0, Math.min(500, Math.round(parsed)))
                      : 50;
                    updateLayers((prev) => ({
                      ...prev,
                      bosChoch: { ...prev.bosChoch, maxEvents: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Show Labels</span>
                <input
                  type="checkbox"
                  checked={layers.bosChoch.showLabels}
                  onChange={(e) => {
                    const showLabels = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      bosChoch: { ...prev.bosChoch, showLabels },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.bosChoch.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      bosChoch: { ...prev.bosChoch, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.bosChoch.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      bosChoch: { ...prev.bosChoch, bearishColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* FVG Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.fvg.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    fvg: { ...prev.fvg, enabled: checked },
                  }));
                }}
              />
              <span>FVG</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeFvgCount, layers.fvg.maxItems)}/{activeFvgCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish FVG color"
              value={layers.fvg.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  fvg: { ...prev.fvg, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="FVG settings"
              aria-expanded={expanded.fvg}
              onClick={() => {
                toggleExpand("fvg");
              }}
            >
              {expanded.fvg ? "▴" : "▾"}
            </button>
          </div>

          {expanded.fvg && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Min Size (ATR)</span>
                <input
                  type="number"
                  min={0}
                  max={3}
                  step={0.05}
                  value={layers.fvg.minAtrMultiple}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(0, Math.min(3, parsed))
                      : 0.1;
                    updateLayers((prev) => ({
                      ...prev,
                      fvg: { ...prev.fvg, minAtrMultiple: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Age (0=never)</span>
                <input
                  type="number"
                  min={0}
                  max={10000}
                  step={50}
                  value={layers.fvg.maxAgeCandles}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(0, Math.min(10000, Math.round(parsed)))
                      : 0;
                    updateLayers((prev) => ({
                      ...prev,
                      fvg: { ...prev.fvg, maxAgeCandles: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Hide Filled</span>
                <input
                  type="checkbox"
                  checked={layers.fvg.hideFilled}
                  onChange={(e) => {
                    const hideFilled = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      fvg: { ...prev.fvg, hideFilled },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Items</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={layers.fvg.maxItems}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(50, Math.round(parsed)))
                      : 10;
                    updateLayers((prev) => ({
                      ...prev,
                      fvg: { ...prev.fvg, maxItems: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.fvg.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      fvg: { ...prev.fvg, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.fvg.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      fvg: { ...prev.fvg, bearishColor: color },
                    }));
                  }}
                />
              </label>

              {topFvgForPin.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "3px", marginTop: "4px" }}>
                  {topFvgForPin.map((f) => (
                    <div
                      key={f.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "10px",
                      }}
                    >
                      <span>
                        {f.direction === "bullish" ? "Bull FVG" : "Bear FVG"}{" "}
                        {f.low.toFixed(1)}-{f.high.toFixed(1)}
                      </span>
                      {renderPinBtn({
                        id: `pin:fvg:${symbol}:${timeframe}:${f.id}`,
                        symbol,
                        sourceTf: timeframe,
                        kind: "fvg",
                        label: `${tfTag} ${f.direction === "bullish" ? "Bull" : "Bear"} FVG`,
                        direction: f.direction,
                        payload: {
                          shape: "band",
                          low: f.low,
                          high: f.high,
                          mid: (f.low + f.high) / 2,
                          startTime: f.startTime,
                          formedAt: f.formedAt,
                        },
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* IFVG Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.ifvg.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    ifvg: { ...prev.ifvg, enabled: checked },
                  }));
                }}
              />
              <span>IFVG</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeIfvgCount, layers.ifvg.maxItems)}/{activeIfvgCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish IFVG color"
              value={layers.ifvg.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  ifvg: { ...prev.ifvg, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="IFVG settings"
              aria-expanded={expanded.ifvg}
              onClick={() => {
                toggleExpand("ifvg");
              }}
            >
              {expanded.ifvg ? "▴" : "▾"}
            </button>
          </div>

          {expanded.ifvg && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Hide Invalidated</span>
                <input
                  type="checkbox"
                  checked={layers.ifvg.hideInvalidated}
                  onChange={(e) => {
                    const hideInvalidated = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      ifvg: { ...prev.ifvg, hideInvalidated },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Items</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={layers.ifvg.maxItems}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(50, Math.round(parsed)))
                      : 10;
                    updateLayers((prev) => ({
                      ...prev,
                      ifvg: { ...prev.ifvg, maxItems: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.ifvg.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      ifvg: { ...prev.ifvg, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.ifvg.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      ifvg: { ...prev.ifvg, bearishColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Order Blocks Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.ob.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    ob: { ...prev.ob, enabled: checked },
                  }));
                }}
              />
              <span>Order Blocks</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeObCount, layers.ob.maxItems)}/{activeObCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish OB color"
              value={layers.ob.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  ob: { ...prev.ob, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Order Blocks settings"
              aria-expanded={expanded.ob}
              onClick={() => {
                toggleExpand("ob");
              }}
            >
              {expanded.ob ? "▴" : "▾"}
            </button>
          </div>

          {expanded.ob && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Zone Range</span>
                <select
                  value={layers.ob.useWick ? "wick" : "body"}
                  onChange={(e) => {
                    const useWick = e.target.value === "wick";
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, useWick },
                    }));
                  }}
                >
                  <option value="body">Body</option>
                  <option value="wick">Wick</option>
                </select>
              </label>
              <label className="tv-setting-field">
                <span>Invalidation</span>
                <select
                  value={layers.ob.invalidateMode}
                  onChange={(e) => {
                    const invalidateMode = e.target.value as ObInvalidateMode;
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, invalidateMode },
                    }));
                  }}
                >
                  <option value="wick">Wick</option>
                  <option value="body">Body</option>
                </select>
              </label>
              <label className="tv-setting-field">
                <span>Require FVG</span>
                <input
                  type="checkbox"
                  checked={layers.ob.requireFvg}
                  onChange={(e) => {
                    const requireFvg = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, requireFvg },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Hide Weak</span>
                <input
                  type="checkbox"
                  checked={layers.ob.hideWeak}
                  onChange={(e) => {
                    const hideWeak = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, hideWeak },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Items</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={layers.ob.maxItems}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(50, Math.round(parsed)))
                      : 10;
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, maxItems: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.ob.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.ob.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      ob: { ...prev.ob, bearishColor: color },
                    }));
                  }}
                />
              </label>

              {topObForPin.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "3px", marginTop: "4px" }}>
                  {topObForPin.map((ob) => (
                    <div
                      key={ob.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "10px",
                      }}
                    >
                      <span>
                        {ob.direction === "bullish" ? "Bull OB" : "Bear OB"}{" "}
                        {ob.low.toFixed(1)}-{ob.high.toFixed(1)}
                      </span>
                      {renderPinBtn({
                        id: `pin:ob:${symbol}:${timeframe}:${ob.id}`,
                        symbol,
                        sourceTf: timeframe,
                        kind: "ob",
                        label: `${tfTag} ${ob.direction === "bullish" ? "Bull" : "Bear"} OB`,
                        direction: ob.direction,
                        payload: {
                          shape: "band",
                          low: ob.low,
                          high: ob.high,
                          mid: (ob.low + ob.high) / 2,
                          startTime: ob.startTime,
                          formedAt: ob.formedAt,
                        },
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Breakers Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.breakers.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    breakers: { ...prev.breakers, enabled: checked },
                  }));
                }}
              />
              <span>Breakers</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeBreakerCount, layers.breakers.maxItems)}/
              {activeBreakerCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish Breaker color"
              value={layers.breakers.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  breakers: { ...prev.breakers, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Breakers settings"
              aria-expanded={expanded.breakers}
              onClick={() => {
                toggleExpand("breakers");
              }}
            >
              {expanded.breakers ? "▴" : "▾"}
            </button>
          </div>

          {expanded.breakers && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Hide Weak</span>
                <input
                  type="checkbox"
                  checked={layers.breakers.hideWeak}
                  onChange={(e) => {
                    const hideWeak = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      breakers: { ...prev.breakers, hideWeak },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Hide Invalidated</span>
                <input
                  type="checkbox"
                  checked={layers.breakers.hideInvalidated}
                  onChange={(e) => {
                    const hideInvalidated = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      breakers: { ...prev.breakers, hideInvalidated },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Items</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={layers.breakers.maxItems}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(50, Math.round(parsed)))
                      : 10;
                    updateLayers((prev) => ({
                      ...prev,
                      breakers: { ...prev.breakers, maxItems: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.breakers.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      breakers: { ...prev.breakers, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.breakers.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      breakers: { ...prev.breakers, bearishColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Liquidity Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.liquidity.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    liquidity: { ...prev.liquidity, enabled: checked },
                  }));
                }}
              />
              <span>Liquidity</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeLiqCount, layers.liquidity.maxItems)}/{activeLiqCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Sweep marker color"
              value={layers.liquidity.sweepColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  liquidity: { ...prev.liquidity, sweepColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Liquidity settings"
              aria-expanded={expanded.liquidity}
              onClick={() => {
                toggleExpand("liquidity");
              }}
            >
              {expanded.liquidity ? "▴" : "▾"}
            </button>
          </div>

          {expanded.liquidity && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Swings</span>
                <select
                  value={layers.liquidity.scope}
                  onChange={(e) => {
                    const scope = e.target.value as SwingScope;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, scope },
                    }));
                  }}
                >
                  <option value="major">Major</option>
                  <option value="internal">Internal</option>
                </select>
              </label>
              <label className="tv-setting-field">
                <span>ATR Tolerance</span>
                <input
                  type="number"
                  min={0.02}
                  max={2}
                  step={0.05}
                  value={layers.liquidity.atrTolerance}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(0.02, Math.min(2, parsed))
                      : 0.1;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, atrTolerance: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Show Sweeps</span>
                <input
                  type="checkbox"
                  checked={layers.liquidity.showSweeps}
                  onChange={(e) => {
                    const showSweeps = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, showSweeps },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>PDH/PDL/PWH/PWL</span>
                <input
                  type="checkbox"
                  checked={layers.liquidity.showPdhPdl}
                  onChange={(e) => {
                    const showPdhPdl = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, showPdhPdl },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Items</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={layers.liquidity.maxItems}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(50, Math.round(parsed)))
                      : 10;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, maxItems: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Last N Sweeps (0=All)</span>
                <input
                  type="number"
                  min={0}
                  max={500}
                  step={5}
                  value={layers.liquidity.maxSweeps}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(0, Math.min(500, Math.round(parsed)))
                      : 20;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, maxSweeps: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>EQH Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.liquidity.eqhColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, eqhColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>EQL Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.liquidity.eqlColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, eqlColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>PDH/PDL Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.liquidity.pdColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      liquidity: { ...prev.liquidity, pdColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Premium / Discount Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.premiumDiscount.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    premiumDiscount: {
                      ...prev.premiumDiscount,
                      enabled: checked,
                    },
                  }));
                }}
              />
              <span>Premium / Discount</span>
            </label>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Premium color"
              value={layers.premiumDiscount.premiumColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  premiumDiscount: {
                    ...prev.premiumDiscount,
                    premiumColor: color,
                  },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Premium/Discount settings"
              aria-expanded={expanded.premiumDiscount}
              onClick={() => {
                toggleExpand("premiumDiscount");
              }}
            >
              {expanded.premiumDiscount ? "▴" : "▾"}
            </button>
          </div>

          {expanded.premiumDiscount && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>OTE (62–79%)</span>
                <input
                  type="checkbox"
                  checked={layers.premiumDiscount.showOte}
                  onChange={(e) => {
                    const showOte = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      premiumDiscount: {
                        ...prev.premiumDiscount,
                        showOte,
                      },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Premium Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.premiumDiscount.premiumColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      premiumDiscount: {
                        ...prev.premiumDiscount,
                        premiumColor: color,
                      },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Discount Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.premiumDiscount.discountColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      premiumDiscount: {
                        ...prev.premiumDiscount,
                        discountColor: color,
                      },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Support & Resistance Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.sr.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    sr: { ...prev.sr, enabled: checked },
                  }));
                }}
              />
              <span>S/R Zones</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeSrCount, layers.sr.maxZones)}/{activeSrCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Support zone color"
              value={layers.sr.supportColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  sr: { ...prev.sr, supportColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="S/R settings"
              aria-expanded={expanded.sr}
              onClick={() => {
                toggleExpand("sr");
              }}
            >
              {expanded.sr ? "▴" : "▾"}
            </button>
          </div>

          {expanded.sr && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Lookback (0=All)</span>
                <input
                  type="number"
                  min={0}
                  max={5000}
                  step={50}
                  value={layers.sr.lookbackCandles}
                  onChange={(e) => {
                    const parsed = Number(e.target.value);
                    const val = Number.isFinite(parsed)
                      ? Math.max(0, Math.min(5000, Math.round(parsed)))
                      : 1500;
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, lookbackCandles: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>ATR Tolerance</span>
                <input
                  type="number"
                  min={0.1}
                  max={3}
                  step={0.05}
                  value={layers.sr.atrTolerance}
                  onChange={(e) => {
                    const val = Math.max(
                      0.1,
                      Math.min(3, Number(e.target.value) || 0.75)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, atrTolerance: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Zones</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={layers.sr.maxZones}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(20, Number(e.target.value) || 4)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, maxZones: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Resistance Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.sr.resistanceColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, resistanceColor: color },
                    }));
                  }}
                />
              </label>

              {topSrForPin.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "3px", marginTop: "4px" }}>
                  {topSrForPin.map((z) => (
                    <div
                      key={z.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "10px",
                      }}
                    >
                      <span>
                        {z.role === "support" ? "BUY" : "SELL"} {z.low.toFixed(1)}-{z.high.toFixed(1)}
                      </span>
                      {renderPinBtn({
                        id: `pin:sr:${symbol}:${timeframe}:${z.id}`,
                        symbol,
                        sourceTf: timeframe,
                        kind: "sr",
                        label: z.role === "support" ? "BUY ZONE" : "SELL ZONE",
                        direction: z.role === "support" ? "bullish" : "bearish",
                        payload: {
                          shape: "band",
                          low: z.low,
                          high: z.high,
                          mid: z.mid,
                          startTime: z.startTime,
                          formedAt: z.formedAt,
                        },
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sessions & Kill Zones Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.sessions.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    sessions: { ...prev.sessions, enabled: checked },
                  }));
                }}
              />
              <span>Sessions</span>
            </label>
            <span
              className="tv-layer-count"
              title={
                sessionsIntraday
                  ? "UTC sessions, DST NY kill zones & H/L levels"
                  : "Hidden on 6h and above timeframes"
              }
            >
              {!layers.sessions.enabled
                ? "off"
                : sessionsIntraday
                  ? activeSessionLevelCount
                  : "≤4h"}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Sessions settings"
              aria-expanded={expanded.sessions}
              onClick={() => {
                toggleExpand("sessions");
              }}
            >
              {expanded.sessions ? "▴" : "▾"}
            </button>
          </div>

          {expanded.sessions && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Asia (00–08 UTC)</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={layers.sessions.showAsia}
                    onChange={(e) => {
                      const showAsia = e.target.checked;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, showAsia },
                      }));
                    }}
                  />
                  <input
                    type="color"
                    className="tv-color-swatch"
                    value={layers.sessions.asiaColor}
                    onChange={(e) => {
                      const asiaColor = e.target.value;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, asiaColor },
                      }));
                    }}
                  />
                </div>
              </label>

              <label className="tv-setting-field">
                <span>London (07–16 UTC)</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={layers.sessions.showLondon}
                    onChange={(e) => {
                      const showLondon = e.target.checked;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, showLondon },
                      }));
                    }}
                  />
                  <input
                    type="color"
                    className="tv-color-swatch"
                    value={layers.sessions.londonColor}
                    onChange={(e) => {
                      const londonColor = e.target.value;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, londonColor },
                      }));
                    }}
                  />
                </div>
              </label>

              <label className="tv-setting-field">
                <span>New York (12–21 UTC)</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={layers.sessions.showNewYork}
                    onChange={(e) => {
                      const showNewYork = e.target.checked;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, showNewYork },
                      }));
                    }}
                  />
                  <input
                    type="color"
                    className="tv-color-swatch"
                    value={layers.sessions.newYorkColor}
                    onChange={(e) => {
                      const newYorkColor = e.target.value;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, newYorkColor },
                      }));
                    }}
                  />
                </div>
              </label>

              <label className="tv-setting-field">
                <span>London KZ (02–05 NY)</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={layers.sessions.showLondonKz}
                    onChange={(e) => {
                      const showLondonKz = e.target.checked;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, showLondonKz },
                      }));
                    }}
                  />
                  <input
                    type="color"
                    className="tv-color-swatch"
                    value={layers.sessions.londonKzColor}
                    onChange={(e) => {
                      const londonKzColor = e.target.value;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, londonKzColor },
                      }));
                    }}
                  />
                </div>
              </label>

              <label className="tv-setting-field">
                <span>NY AM KZ (07–10 NY)</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={layers.sessions.showNyAmKz}
                    onChange={(e) => {
                      const showNyAmKz = e.target.checked;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, showNyAmKz },
                      }));
                    }}
                  />
                  <input
                    type="color"
                    className="tv-color-swatch"
                    value={layers.sessions.nyAmKzColor}
                    onChange={(e) => {
                      const nyAmKzColor = e.target.value;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, nyAmKzColor },
                      }));
                    }}
                  />
                </div>
              </label>

              <label className="tv-setting-field">
                <span>London Close (10–12 NY)</span>
                <div style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={layers.sessions.showLondonCloseKz}
                    onChange={(e) => {
                      const showLondonCloseKz = e.target.checked;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, showLondonCloseKz },
                      }));
                    }}
                  />
                  <input
                    type="color"
                    className="tv-color-swatch"
                    value={layers.sessions.londonCloseKzColor}
                    onChange={(e) => {
                      const londonCloseKzColor = e.target.value;
                      updateLayers((prev) => ({
                        ...prev,
                        sessions: { ...prev.sessions, londonCloseKzColor },
                      }));
                    }}
                  />
                </div>
              </label>

              <label className="tv-setting-field">
                <span>Session High/Low</span>
                <input
                  type="checkbox"
                  checked={layers.sessions.showHighLow}
                  onChange={(e) => {
                    const showHighLow = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      sessions: { ...prev.sessions, showHighLow },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Show sweeps</span>
                <input
                  type="checkbox"
                  checked={layers.sessions.showSweeps}
                  onChange={(e) => {
                    const showSweeps = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      sessions: { ...prev.sessions, showSweeps },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Displacement Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.displacement.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    displacement: { ...prev.displacement, enabled: checked },
                  }));
                }}
              />
              <span>Displacement</span>
            </label>
            <span className="tv-layer-count">
              {layers.displacement.enabled ? displacementCount : "off"}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Displacement settings"
              aria-expanded={expanded.displacement}
              onClick={() => {
                toggleExpand("displacement");
              }}
            >
              {expanded.displacement ? "▴" : "▾"}
            </button>
          </div>

          {expanded.displacement && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Only when it leaves an FVG</span>
                <input
                  type="checkbox"
                  checked={layers.displacement.onlyWithFvg}
                  onChange={(e) => {
                    const onlyWithFvg = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      displacement: { ...prev.displacement, onlyWithFvg },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.displacement.bullishColor}
                  onChange={(e) => {
                    const bullishColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      displacement: { ...prev.displacement, bullishColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.displacement.bearishColor}
                  onChange={(e) => {
                    const bearishColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      displacement: { ...prev.displacement, bearishColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Max items</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={layers.displacement.maxItems}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(200, Number(e.target.value) || 25)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      displacement: { ...prev.displacement, maxItems: val },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Inducement Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.inducement.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    inducement: { ...prev.inducement, enabled: checked },
                  }));
                }}
              />
              <span>Inducement</span>
            </label>
            <span className="tv-layer-count">
              {layers.inducement.enabled ? activeIdmCount : "off"}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Inducement settings"
              aria-expanded={expanded.inducement}
              onClick={() => {
                toggleExpand("inducement");
              }}
            >
              {expanded.inducement ? "▴" : "▾"}
            </button>
          </div>

          {expanded.inducement && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Active IDM Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.inducement.activeColor}
                  onChange={(e) => {
                    const activeColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      inducement: { ...prev.inducement, activeColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Taken IDM Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.inducement.takenColor}
                  onChange={(e) => {
                    const takenColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      inducement: { ...prev.inducement, takenColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Max items</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  value={layers.inducement.maxItems}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(50, Number(e.target.value) || 10)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      inducement: { ...prev.inducement, maxItems: val },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* HTF Overlay Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.htf.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    htf: { ...prev.htf, enabled: checked },
                  }));
                }}
              />
              <span>HTF overlay</span>
            </label>
            <span
              className="tv-layer-count"
              title={
                resolvedHtfs.length > 0
                  ? `Active: ${resolvedHtfs.join(", ")}`
                  : "No higher timeframe"
              }
            >
              {layers.htf.enabled
                ? resolvedHtfs.length > 0
                  ? `${resolvedHtfs.join(",")} (${String(htfItemCount)})`
                  : "none"
                : "off"}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="HTF overlay settings"
              aria-expanded={expanded.htf}
              onClick={() => {
                toggleExpand("htf");
              }}
            >
              {expanded.htf ? "▴" : "▾"}
            </button>
          </div>

          {expanded.htf && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Mode</span>
                <select
                  value={layers.htf.mode}
                  onChange={(e) => {
                    const mode = e.target.value as HtfMode;
                    updateLayers((prev) => ({
                      ...prev,
                      htf: { ...prev.htf, mode },
                    }));
                  }}
                >
                  <option value="auto">
                    Auto ({resolvedHtfs.join(", ") || "none"})
                  </option>
                  <option value="manual">Manual</option>
                </select>
              </label>

              {layers.htf.mode === "manual" && (
                <>
                  <label className="tv-setting-field">
                    <span>HTF 1</span>
                    <select
                      value={
                        layers.htf.htf1 &&
                          higherTimeframes.includes(layers.htf.htf1)
                          ? layers.htf.htf1
                          : ""
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        const next = val ? (val as Timeframe) : null;
                        updateLayers((prev) => ({
                          ...prev,
                          htf: { ...prev.htf, htf1: next },
                        }));
                      }}
                    >
                      <option value="">None</option>
                      {higherTimeframes.map((tf) => (
                        <option key={tf} value={tf}>
                          {tf === "1d" ? "1D" : tf}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="tv-setting-field">
                    <span>HTF 2</span>
                    <select
                      value={
                        layers.htf.htf2 &&
                          higherTimeframes.includes(layers.htf.htf2)
                          ? layers.htf.htf2
                          : ""
                      }
                      onChange={(e) => {
                        const val = e.target.value;
                        const next = val ? (val as Timeframe) : null;
                        updateLayers((prev) => ({
                          ...prev,
                          htf: { ...prev.htf, htf2: next },
                        }));
                      }}
                    >
                      <option value="">None</option>
                      {higherTimeframes.map((tf) => (
                        <option key={tf} value={tf}>
                          {tf === "1d" ? "1D" : tf}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              )}

              <label className="tv-setting-field">
                <span>Order Blocks</span>
                <input
                  type="checkbox"
                  checked={layers.htf.showOb}
                  onChange={(e) => {
                    const showOb = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      htf: { ...prev.htf, showOb },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>FVG</span>
                <input
                  type="checkbox"
                  checked={layers.htf.showFvg}
                  onChange={(e) => {
                    const showFvg = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      htf: { ...prev.htf, showFvg },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Liquidity</span>
                <input
                  type="checkbox"
                  checked={layers.htf.showLiquidity}
                  onChange={(e) => {
                    const showLiquidity = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      htf: { ...prev.htf, showLiquidity },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>IFVG</span>
                <input
                  type="checkbox"
                  checked={layers.htf.showIfvg}
                  onChange={(e) => {
                    const showIfvg = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      htf: { ...prev.htf, showIfvg },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Breakers</span>
                <input
                  type="checkbox"
                  checked={layers.htf.showBreakers}
                  onChange={(e) => {
                    const showBreakers = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      htf: { ...prev.htf, showBreakers },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Trade Setup Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.tradeSetup.enabled}
                onChange={(e) => {
                  const enabled = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    tradeSetup: { ...prev.tradeSetup, enabled },
                  }));
                }}
              />
              <span>Trade setup</span>
            </label>
            <span className="tv-layer-count">
              {layers.tradeSetup.enabled ? tradeSetupStats.total : "off"}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Trade setup settings"
              aria-expanded={expanded.tradeSetup}
              onClick={() => {
                toggleExpand("tradeSetup");
              }}
            >
              {expanded.tradeSetup ? "▴" : "▾"}
            </button>
          </div>

          <div
            style={{
              padding: "2px 10px 6px",
              fontSize: "10px",
              color: "#9598a1",
              lineHeight: 1.4,
            }}
          >
            <div>Analysis only, not financial advice · Profile: <strong>{profileDisplayName}</strong></div>
            <div style={{ color: "#f7a600", fontWeight: 600 }}>
              Experimental — strategy not verified out-of-sample
            </div>
            <div>
              Entry (reference) — fills at next open · Displayed R:R is computed from the reference entry.
            </div>
            <div>
              Expectancy:{" "}
              <strong>
                {tradeSetupEval.totalTrades > 0
                  ? `${tradeSetupEval.expectancy >= 0 ? "+" : ""}${tradeSetupEval.expectancy.toFixed(2)}R`
                  : "—"}
              </strong>
              {" · "}
              PF:{" "}
              <strong>
                {tradeSetupEval.totalTrades > 0
                  ? formatProfitFactor(
                      tradeSetupEval.profitFactor,
                      tradeSetupEval.totalTrades
                    )
                  : "—"}
              </strong>
              {" · "}
              DD: <strong>-{tradeSetupEval.maxDrawdown.toFixed(2)}R</strong>
            </div>
            <div>
              Trades: <strong>{String(tradeSetupEval.totalTrades)}</strong> · Win:{" "}
              <strong>
                {tradeSetupEval.totalTrades > 0
                  ? `${(tradeSetupEval.winRate * 100).toFixed(1)}%`
                  : "—"}
              </strong>
              {" · "}
              Avg W/L:{" "}
              <strong>
                {tradeSetupEval.totalTrades > 0
                  ? `${tradeSetupEval.avgWinR.toFixed(2)}/${tradeSetupEval.avgLossR.toFixed(2)}R`
                  : "—"}
              </strong>
              {tradeSetupEval.openTp1Runners > 0
                ? ` · Open TP1: ${String(tradeSetupEval.openTp1Runners)}`
                : ""}
            </div>
          </div>

          {expanded.tradeSetup && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Profile</span>
                <select
                  value={strategyProfile}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (isStrategyProfileName(val)) {
                      applyStrategyProfile(val);
                    }
                  }}
                >
                  {STRATEGY_PROFILE_NAMES.map((name) => (
                    <option key={name} value={name}>
                      {STRATEGY_PROFILES[name].label}
                    </option>
                  ))}
                  {strategyProfile === "custom" && (
                    <option value="custom">Custom</option>
                  )}
                </select>
              </label>

              <label className="tv-setting-field">
                <span>Strict Mode</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.strictMode}
                  onChange={(e) => {
                    const strictMode = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, strictMode },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Exit Mode</span>
                <select
                  value={layers.tradeSetup.exitMode}
                  onChange={(e) => {
                    const exitMode = e.target.value as TradeExitMode;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, exitMode },
                    }));
                  }}
                >
                  <option value="singleTp">Single TP</option>
                  <option value="partialBe">Partial + BE</option>
                  <option value="structureBe">Structure BE</option>
                </select>
              </label>

              <label className="tv-setting-field">
                <span>HTF Mode</span>
                <select
                  value={layers.tradeSetup.htfMode}
                  onChange={(e) => {
                    const htfMode = e.target.value as TradeHtfMode;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, htfMode },
                    }));
                  }}
                >
                  <option value="required">Required</option>
                  <option value="score">Score (+20)</option>
                </select>
              </label>

              <label className="tv-setting-field">
                <span>Trigger Lookback</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  value={layers.tradeSetup.triggerLookbackBars}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(50, Number(e.target.value) || 15)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, triggerLookbackBars: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Max Risk (ATR)</span>
                <input
                  type="number"
                  min={0.5}
                  max={10}
                  step={0.5}
                  value={layers.tradeSetup.maxRiskAtr}
                  onChange={(e) => {
                    const val = Math.max(
                      0.5,
                      Math.min(10, Number(e.target.value) || 3)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, maxRiskAtr: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Min Risk (%)</span>
                <input
                  type="number"
                  min={0}
                  max={5}
                  step={0.1}
                  value={Number((layers.tradeSetup.minRiskPct * 100).toFixed(2))}
                  onChange={(e) => {
                    const pct = Math.max(
                      0,
                      Math.min(5, Number(e.target.value) || 0)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, minRiskPct: pct / 100 },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Rejection Body ≥ 50%</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.requireRejectionBody}
                  onChange={(e) => {
                    const requireRejectionBody = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: {
                        ...prev.tradeSetup,
                        requireRejectionBody,
                      },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Entry mode</span>
                <select
                  value={layers.tradeSetup.entryMode}
                  onChange={(e) => {
                    const entryMode = e.target.value as TradeEntryMode;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, entryMode },
                    }));
                  }}
                >
                  <option value="midpoint">Midpoint (50%)</option>
                  <option value="nearEdge">Near edge</option>
                </select>
              </label>

              <label className="tv-setting-field">
                <span>Min R:R</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  step={0.5}
                  value={layers.tradeSetup.minRr}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(10, Number(e.target.value) || 2)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, minRr: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>SL buffer (ATR)</span>
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.1}
                  value={layers.tradeSetup.slAtrBuffer}
                  onChange={(e) => {
                    const val = Math.max(
                      0,
                      Math.min(1, Number(e.target.value) || 0)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, slAtrBuffer: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Max FVG Mitigated (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(
                    layers.tradeSetup.fvgMaxMitigationPct * 100
                  )}
                  onChange={(e) => {
                    const pct = Math.max(
                      0,
                      Math.min(100, Number(e.target.value) || 0)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: {
                        ...prev.tradeSetup,
                        fvgMaxMitigationPct: pct / 100,
                      },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>DCA (max 2 × 0.5x)</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.dcaEnabled}
                  onChange={(e) => {
                    const dcaEnabled = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, dcaEnabled },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Show Historical Setups</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.showHistory}
                  onChange={(e) => {
                    const showHistory = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, showHistory },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Max setups</span>
                <input
                  type="number"
                  min={1}
                  max={30}
                  step={1}
                  value={layers.tradeSetup.maxItems}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(30, Number(e.target.value) || 5)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, maxItems: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Min Score</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={layers.tradeSetup.minScore}
                  onChange={(e) => {
                    const raw = Number(e.target.value);
                    const minScore = Number.isFinite(raw)
                      ? Math.max(0, Math.min(100, Math.round(raw)))
                      : 0;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, minScore },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Shock Guard</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.shockGuard}
                  onChange={(e) => {
                    const shockGuard = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, shockGuard },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Hybrid Confluence</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.useHybridConfluence}
                  onChange={(e) => {
                    const useHybridConfluence = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, useHybridConfluence },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Two-Zone Split</span>
                <input
                  type="checkbox"
                  checked={layers.tradeSetup.twoZoneSplit}
                  onChange={(e) => {
                    const twoZoneSplit = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, twoZoneSplit },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Entry Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.tradeSetup.entryColor}
                  onChange={(e) => {
                    const entryColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, entryColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>SL Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.tradeSetup.slColor}
                  onChange={(e) => {
                    const slColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, slColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>TP Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.tradeSetup.tpColor}
                  onChange={(e) => {
                    const tpColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      tradeSetup: { ...prev.tradeSetup, tpColor },
                    }));
                  }}
                />
              </label>

              <div
                style={{
                  fontSize: "10px",
                  color: "#9598a1",
                  paddingTop: "2px",
                }}
              >
                Pending {String(tradeSetupStats.pending)} · Active{" "}
                {String(tradeSetupStats.active)} · TP1{" "}
                {String(tradeSetupStats.tp1)} · TP2{" "}
                {String(tradeSetupStats.tp2)} · SL{" "}
                {String(tradeSetupStats.stopped)} · Exp{" "}
                {String(tradeSetupStats.expired)}
              </div>
            </div>
          )}
        </div>

        {/* Volume Profile Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.volumeProfile.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    volumeProfile: { ...prev.volumeProfile, enabled: checked },
                  }));
                }}
              />
              <span>Volume Profile</span>
            </label>
            <span className="tv-layer-count">
              {analysisResult?.volumeProfile
                ? String(analysisResult.volumeProfile.bins.length)
                : "0"}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Volume Profile settings"
              aria-expanded={expanded.volumeProfile}
              onClick={() => {
                toggleExpand("volumeProfile");
              }}
            >
              {expanded.volumeProfile ? "▴" : "▾"}
            </button>
          </div>

          {expanded.volumeProfile && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Lookback</span>
                <input
                  type="number"
                  min={20}
                  max={2000}
                  step={10}
                  value={layers.volumeProfile.lookbackCandles}
                  onChange={(e) => {
                    const val = Math.max(
                      20,
                      Math.min(2000, Number(e.target.value) || 200)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      volumeProfile: {
                        ...prev.volumeProfile,
                        lookbackCandles: val,
                      },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Bins</span>
                <input
                  type="number"
                  min={12}
                  max={120}
                  step={4}
                  value={layers.volumeProfile.bins}
                  onChange={(e) => {
                    const val = Math.max(
                      12,
                      Math.min(120, Number(e.target.value) || 48)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      volumeProfile: { ...prev.volumeProfile, bins: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Show histogram</span>
                <input
                  type="checkbox"
                  checked={layers.volumeProfile.showHistogram}
                  onChange={(e) => {
                    const showHistogram = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      volumeProfile: {
                        ...prev.volumeProfile,
                        showHistogram,
                      },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Show POC/VA</span>
                <input
                  type="checkbox"
                  checked={layers.volumeProfile.showValueArea}
                  onChange={(e) => {
                    const showValueArea = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      volumeProfile: {
                        ...prev.volumeProfile,
                        showValueArea,
                      },
                    }));
                  }}
                />
              </label>

              {analysisResult?.volumeProfile && (
                <div style={{ display: "flex", flexDirection: "column", gap: "3px", marginTop: "4px" }}>
                  {(
                    [
                      { key: "poc", label: "POC", price: analysisResult.volumeProfile.poc },
                      { key: "vah", label: "VAH", price: analysisResult.volumeProfile.vah },
                      { key: "val", label: "VAL", price: analysisResult.volumeProfile.val },
                    ] as const
                  ).map((lv) => (
                    <div
                      key={lv.key}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "10px",
                      }}
                    >
                      <span>
                        {lv.label} {lv.price.toFixed(1)}
                      </span>
                      {renderPinBtn({
                        id: `pin:vp:${symbol}:${timeframe}:${lv.key}`,
                        symbol,
                        sourceTf: timeframe,
                        kind: "vp",
                        label: `${tfTag} ${lv.label}`,
                        direction: "neutral",
                        payload: {
                          shape: "line",
                          price: lv.price,
                          startTime: analysisResult.volumeProfile?.startTime ?? lastClosedTime,
                          formedAt: analysisResult.volumeProfile?.formedAt ?? lastClosedTime,
                        },
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Trendlines Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.trendlines.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    trendlines: { ...prev.trendlines, enabled: checked },
                  }));
                }}
              />
              <span>Trendlines</span>
            </label>
            <span className="tv-layer-count">{activeTrendlineCount}</span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Trendline support color"
              value={layers.trendlines.supportColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  trendlines: { ...prev.trendlines, supportColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Trendlines settings"
              aria-expanded={expanded.trendlines}
              onClick={() => {
                toggleExpand("trendlines");
              }}
            >
              {expanded.trendlines ? "▴" : "▾"}
            </button>
          </div>

          {expanded.trendlines && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Max lines</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={layers.trendlines.maxLines}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(10, Number(e.target.value) || 3)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      trendlines: { ...prev.trendlines, maxLines: val },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Show broken</span>
                <input
                  type="checkbox"
                  checked={layers.trendlines.showBroken}
                  onChange={(e) => {
                    const showBroken = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      trendlines: { ...prev.trendlines, showBroken },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Support Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.trendlines.supportColor}
                  onChange={(e) => {
                    const supportColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      trendlines: { ...prev.trendlines, supportColor },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Resistance Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.trendlines.resistanceColor}
                  onChange={(e) => {
                    const resistanceColor = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      trendlines: { ...prev.trendlines, resistanceColor },
                    }));
                  }}
                />
              </label>

              {topTrendlinesForPin.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "3px", marginTop: "4px" }}>
                  {topTrendlinesForPin.map((tl) => (
                    <div
                      key={tl.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        fontSize: "10px",
                      }}
                    >
                      <span>
                        {tl.side === "support" ? "TL SUP" : "TL RES"} ({String(tl.touchCount)})
                      </span>
                      {renderPinBtn({
                        id: `pin:tl:${symbol}:${timeframe}:${tl.id}`,
                        symbol,
                        sourceTf: timeframe,
                        kind: "trendline",
                        label: `${tl.side === "support" ? "TL SUP" : "TL RES"} (${String(tl.touchCount)})`,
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
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Order Flow Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.orderFlow.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    orderFlow: { ...prev.orderFlow, enabled: checked },
                  }));
                }}
              />
              <span>Order Flow</span>
            </label>
            <span className="tv-layer-count">
              {absorptionCount}/{shockCount}/{activeEstLiqCount}
            </span>
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Order Flow settings"
              aria-expanded={expanded.orderFlow}
              onClick={() => {
                toggleExpand("orderFlow");
              }}
            >
              {expanded.orderFlow ? "▴" : "▾"}
            </button>
          </div>

          {expanded.orderFlow && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Absorption</span>
                <input
                  type="checkbox"
                  checked={layers.orderFlow.showAbsorption}
                  onChange={(e) => {
                    const showAbsorption = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      orderFlow: { ...prev.orderFlow, showAbsorption },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Shock guard</span>
                <input
                  type="checkbox"
                  checked={layers.orderFlow.showShocks}
                  onChange={(e) => {
                    const showShocks = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      orderFlow: { ...prev.orderFlow, showShocks },
                    }));
                  }}
                />
              </label>

              <label className="tv-setting-field">
                <span>Est. Liq (10-50x)</span>
                <input
                  type="checkbox"
                  checked={layers.orderFlow.showEstLiq}
                  onChange={(e) => {
                    const showEstLiq = e.target.checked;
                    updateLayers((prev) => ({
                      ...prev,
                      orderFlow: { ...prev.orderFlow, showEstLiq },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
