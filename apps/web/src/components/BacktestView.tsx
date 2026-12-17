import { useMemo, useState } from "react";
import {
  STRATEGY_PROFILES,
  STRATEGY_PROFILE_NAMES,
  TIMEFRAMES,
  aggregateMatrixRows,
  computeTradeNetR,
  formatProfitFactor,
  getStrategyProfile,
  isStrategyProfileName,
  type BacktestMetrics,
  type EquityPoint,
  type StrategyProfileName,
  type Timeframe,
  type TradeConfirmEntryMode,
  type TradeEntryMode,
  type TradeExitMode,
  type TradeHtfMode,
} from "@trading-app/engine";
import {
  runServerBacktest,
  runServerBacktestMatrix,
  type BacktestApiResponse,
  type BacktestMatrixApiResponse,
} from "../lib/api.js";
import { useChartStore } from "../store/useChartStore.js";

export interface BacktestViewProps {
  readonly onExitBacktest: () => void;
}

const RR_CHOICES = [1, 1.5, 2, 2.5] as const;
const ENTRY_CHOICES: readonly TradeEntryMode[] = ["midpoint", "nearEdge"];
const SL_BUF_CHOICES = [0.1, 0.2, 0.3] as const;
const HTF_MODE_CHOICES: readonly TradeHtfMode[] = ["score", "required"];
const BOOL_CHOICES = [false, true] as const;

function formatUtcDate(sec: number | null): string {
  if (sec === null) return "—";
  return new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ");
}

function buildPolylinePoints(
  curve: readonly EquityPoint[],
  width: number,
  height: number,
  minY: number,
  maxY: number
): string {
  if (curve.length === 0) return "";
  const padX = 16;
  const padY = 14;
  const plotW = Math.max(10, width - padX * 2);
  const plotH = Math.max(10, height - padY * 2);
  const spanY = Math.max(0.5, maxY - minY);

  const pts: string[] = [];
  const startY = padY + ((maxY - 0) / spanY) * plotH;
  pts.push(`${padX.toFixed(1)},${startY.toFixed(1)}`);

  for (let i = 0; i < curve.length; i++) {
    const pt = curve[i];
    if (!pt) continue;
    const x = padX + ((i + 1) / curve.length) * plotW;
    const y = padY + ((maxY - pt.cumulativeR) / spanY) * plotH;
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(" ");
}

function MetricsCard({
  title,
  metrics,
  accentColor,
}: {
  readonly title: string;
  readonly metrics: BacktestMetrics;
  readonly accentColor: string;
}) {
  return (
    <div
      style={{
        background: "#1e222d",
        border: `1px solid ${accentColor}`,
        borderRadius: "6px",
        padding: "10px 12px",
        fontSize: "12px",
      }}
    >
      <div
        style={{
          fontWeight: 600,
          color: "#f0f3fa",
          marginBottom: "6px",
          display: "flex",
          justifyContent: "space-between",
        }}
      >
        <span>{title}</span>
        <span style={{ color: accentColor }}>
          Exp {metrics.expectancy >= 0 ? "+" : ""}
          {metrics.expectancy.toFixed(2)}R · PF{" "}
          {formatProfitFactor(metrics.profitFactor, metrics.totalTrades)}
        </span>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, minmax(90px, 1fr))",
          gap: "6px 10px",
          color: "#d1d4dc",
        }}
      >
        <div>
          Expectancy:{" "}
          <strong>
            {metrics.expectancy >= 0 ? "+" : ""}
            {metrics.expectancy.toFixed(2)}R
          </strong>
        </div>
        <div>
          Max DD: <strong>-{metrics.maxDrawdown.toFixed(2)}R</strong>
        </div>
        <div>
          Closed: <strong>{String(metrics.totalTrades)}</strong>
        </div>
        <div>
          Win Rate:{" "}
          <strong>{(metrics.winRate * 100).toFixed(1)}%</strong>
        </div>
        <div>
          Avg Win / Loss:{" "}
          <strong>
            +{metrics.avgWinR.toFixed(2)} / {metrics.avgLossR.toFixed(2)}R
          </strong>
        </div>
        <div>
          Top-5 Share:{" "}
          <strong>{(metrics.top5ShareOfProfit * 100).toFixed(1)}%</strong>
        </div>
        <div>
          Lose Streak: <strong>{String(metrics.longestLosingStreak)}</strong>
        </div>
        <div>
          Total R:{" "}
          <strong>
            {metrics.totalR >= 0 ? "+" : ""}
            {metrics.totalR.toFixed(2)}R
          </strong>
        </div>
      </div>
      {(metrics.openTp1Runners > 0 || metrics.active > 0 || metrics.pending > 0) && (
        <div style={{ marginTop: "6px", fontSize: "11px", color: "#9598a1" }}>
          Open (not in closed W/L): TP1 Runners{" "}
          <strong>{String(metrics.openTp1Runners)}</strong> · Active{" "}
          <strong>{String(metrics.active)}</strong> · Pending{" "}
          <strong>{String(metrics.pending)}</strong>
        </div>
      )}
    </div>
  );
}

export function BacktestView({ onExitBacktest }: BacktestViewProps) {
  const storeSymbol = useChartStore((s) => s.symbol);
  const storeTimeframe = useChartStore((s) => s.timeframe);
  const symbols = useChartStore((s) => s.symbols);

  const [symbol, setSymbol] = useState(storeSymbol || "BTCUSDT");
  const [interval, setInterval] = useState<Timeframe>(storeTimeframe);
  const [profile, setProfile] = useState<StrategyProfileName>("quality93b");
  const initialCfg = getStrategyProfile("quality93b").config;
  const [candleLimit, setCandleLimit] = useState(10_000);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  const [minRrValues, setMinRrValues] = useState<number[]>([2]);
  const [entryModes, setEntryModes] = useState<TradeEntryMode[]>([
    initialCfg.setupEntryMode,
  ]);
  const [slAtrBuffers, setSlAtrBuffers] = useState<number[]>([
    initialCfg.setupSlAtrBuffer,
  ]);
  const [htfModes, setHtfModes] = useState<TradeHtfMode[]>([
    initialCfg.setupHtfMode,
  ]);
  const [requireKillZoneOptions, setRequireKillZoneOptions] = useState<
    boolean[]
  >([initialCfg.setupRequireKillZone]);
  const [dcaOptions, setDcaOptions] = useState<boolean[]>([
    initialCfg.setupDcaEnabled,
  ]);
  const [runWalkForward, setRunWalkForward] = useState(true);
  const [strictMode, setStrictMode] = useState(initialCfg.setupStrictMode);
  const [exitMode, setExitMode] = useState<TradeExitMode>(
    initialCfg.setupExitMode
  );
  const [triggerLookbackBars, setTriggerLookbackBars] = useState(
    initialCfg.triggerLookbackBars
  );
  const [maxRiskAtr, setMaxRiskAtr] = useState(initialCfg.setupMaxRiskAtr);
  const [minRiskPct, setMinRiskPct] = useState(initialCfg.setupMinRiskPct);
  const [minScore, setMinScore] = useState(initialCfg.setupMinScore);
  const [requireRejectionBody, setRequireRejectionBody] = useState(
    initialCfg.setupRequireRejectionBody
  );
  const [shockGuard, setShockGuard] = useState(initialCfg.setupShockGuard);
  const [useHybridConfluence, setUseHybridConfluence] = useState(
    initialCfg.setupUseHybridConfluence
  );
  const [twoZoneSplit, setTwoZoneSplit] = useState(
    initialCfg.setupTwoZoneSplit
  );
  const [confirmEntryMode, setConfirmEntryMode] = useState<TradeConfirmEntryMode>(
    initialCfg.setupConfirmEntryMode
  );
  const [minAtrPct, setMinAtrPct] = useState(initialCfg.setupMinAtrPct);
  const [maxBarRangeAtr, setMaxBarRangeAtr] = useState(
    initialCfg.setupMaxBarRangeAtr
  );
  const [trailRunnerOnSwing, setTrailRunnerOnSwing] = useState(
    initialCfg.setupTrailRunnerOnSwing
  );
  const [excludeInternalSwingTargets, setExcludeInternalSwingTargets] =
    useState(initialCfg.setupExcludeInternalSwingTargets);
  const [tpTradeThroughAtr, setTpTradeThroughAtr] = useState(
    initialCfg.setupTpTradeThroughAtr
  );
  const [includeFunding, setIncludeFunding] = useState(false);
  const [stressTest15x, setStressTest15x] = useState(false);
  const [matrixTfFilter, setMatrixTfFilter] = useState<
    "all" | "4h" | "1h" | "15m"
  >("all");

  const handleSelectProfile = (nextProfile: StrategyProfileName) => {
    setProfile(nextProfile);
    const cfg = getStrategyProfile(nextProfile).config;
    setStrictMode(cfg.setupStrictMode);
    setExitMode(cfg.setupExitMode);
    setTriggerLookbackBars(cfg.triggerLookbackBars);
    setMaxRiskAtr(cfg.setupMaxRiskAtr);
    setMinRiskPct(cfg.setupMinRiskPct);
    setMinScore(cfg.setupMinScore);
    setRequireRejectionBody(cfg.setupRequireRejectionBody);
    setShockGuard(cfg.setupShockGuard);
    setUseHybridConfluence(cfg.setupUseHybridConfluence);
    setTwoZoneSplit(cfg.setupTwoZoneSplit);
    setConfirmEntryMode(cfg.setupConfirmEntryMode);
    setMinAtrPct(cfg.setupMinAtrPct);
    setMaxBarRangeAtr(cfg.setupMaxBarRangeAtr);
    setTrailRunnerOnSwing(cfg.setupTrailRunnerOnSwing);
    setExcludeInternalSwingTargets(cfg.setupExcludeInternalSwingTargets);
    setSlAtrBuffers([cfg.setupSlAtrBuffer]);
    setMinRrValues([cfg.setupMinRr]);
    setEntryModes([cfg.setupEntryMode]);
    setHtfModes([cfg.setupHtfMode]);
  };

  const [loading, setLoading] = useState(false);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<BacktestApiResponse | null>(null);
  const [matrixResult, setMatrixResult] =
    useState<BacktestMatrixApiResponse | null>(null);

  const toggleItem = <T,>(
    current: readonly T[],
    item: T,
    setter: (next: T[]) => void
  ) => {
    if (current.includes(item)) {
      if (current.length > 1) {
        setter(current.filter((v) => v !== item));
      }
    } else {
      setter([...current, item]);
    }
  };

  const handleRun = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await runServerBacktest({
        profile,
        symbol,
        interval,
        candleLimit,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        baselineParams: {
          strictMode,
          exitMode,
          triggerLookbackBars,
          htfMode: htfModes.includes("required") ? "required" : "score",
          maxRiskAtr,
          minRiskPct,
          minScore,
          requireRejectionBody,
          shockGuard,
          useHybridConfluence,
          twoZoneSplit,
          confirmEntryMode,
          minAtrPct,
          maxBarRangeAtr,
          trailRunnerOnSwing,
          excludeInternalSwingTargets,
        },
        minRrValues,
        entryModes,
        slAtrBuffers,
        htfModes,
        requireKillZoneOptions,
        dcaOptions,
        runWalkForward,
        includeFunding,
        tpTradeThroughAtr,
        costMultiplier: stressTest15x ? 1.5 : 1,
      });
      setResult(data);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to run backtest"
      );
    } finally {
      setLoading(false);
    }
  };

  const handleRunMatrix = async (
    preset: "default" | "phase93" | "phase93b" = "default"
  ) => {
    setMatrixLoading(true);
    setErrorMsg(null);
    try {
      const data = await runServerBacktestMatrix({
        symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
        timeframes: ["15m", "1h", "4h"],
        candleLimit,
        preset,
        includeFunding,
        costMultiplier: stressTest15x ? 1.5 : 1,
      });
      setMatrixResult(data);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to run matrix backtest"
      );
    } finally {
      setMatrixLoading(false);
    }
  };

  const equityBounds = useMemo(() => {
    if (!result) return { minY: -2, maxY: 5 };
    let minY = 0;
    let maxY = 0;
    for (const pt of result.dcaOff.equityCurve) {
      if (pt.cumulativeR < minY) minY = pt.cumulativeR;
      if (pt.cumulativeR > maxY) maxY = pt.cumulativeR;
    }
    for (const pt of result.dcaOn.equityCurve) {
      if (pt.cumulativeR < minY) minY = pt.cumulativeR;
      if (pt.cumulativeR > maxY) maxY = pt.cumulativeR;
    }
    return {
      minY: Math.min(-1, minY - 0.5),
      maxY: Math.max(1, maxY + 0.5),
    };
  }, [result]);

  const filteredMatrixRows = useMemo(() => {
    if (!matrixResult) return [];
    if (matrixTfFilter === "all") return matrixResult.rows;
    return matrixResult.rows.filter((r) => r.timeframe === matrixTfFilter);
  }, [matrixResult, matrixTfFilter]);

  const matrixAggregates = useMemo(
    () => aggregateMatrixRows(filteredMatrixRows),
    [filteredMatrixRows]
  );

  const symbolList = useMemo(() => {
    if (symbols.length > 0) return symbols.map((s) => s.symbol);
    return ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"];
  }, [symbols]);

  const width = 760;
  const height = 220;

  return (
    <div
      className="tv-shell"
      style={{ overflowY: "auto", height: "100vh", display: "flex", flexDirection: "column" }}
    >
      <header className="tv-topbar">
        <button
          type="button"
          className="tv-scale-btn"
          onClick={onExitBacktest}
        >
          ← Live Chart
        </button>
        <div className="tv-divider" />
        <span className="tv-symbol-name">
          Backtest &amp; Parameter Sweep
        </span>
        <div className="tv-topbar-spacer" />
        <span style={{ fontSize: "11px", color: "#9598a1" }}>
          Analysis only, not financial advice. (0.04% fee + 0.01%/0.03% slippage, 2x stop exit)
        </span>
      </header>

      <div
        style={{
          padding: "14px 18px",
          display: "flex",
          flexDirection: "column",
          gap: "14px",
          flex: 1,
          overflowY: "auto",
          color: "#d1d4dc",
        }}
      >
        {/* Controls & Parameter Sweep Selection */}
        <section
          style={{
            background: "#1e222d",
            border: "1px solid #2a2e39",
            borderRadius: "6px",
            padding: "12px 14px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "12px",
              alignItems: "flex-end",
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px" }}>
              <span>Profile</span>
              <select
                value={profile}
                onChange={(e) => {
                  if (isStrategyProfileName(e.target.value)) {
                    handleSelectProfile(e.target.value);
                  }
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "5px 8px",
                }}
              >
                {STRATEGY_PROFILE_NAMES.map((name) => (
                  <option key={name} value={name}>
                    {STRATEGY_PROFILES[name].label} ({name})
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px" }}>
              <span>Symbol</span>
              <select
                value={symbol}
                onChange={(e) => {
                  setSymbol(e.target.value);
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "5px 8px",
                }}
              >
                {symbolList.map((sym) => (
                  <option key={sym} value={sym}>
                    {sym}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px" }}>
              <span>Timeframe</span>
              <select
                value={interval}
                onChange={(e) => {
                  setInterval(e.target.value as Timeframe);
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "5px 8px",
                }}
              >
                {TIMEFRAMES.map((tf) => (
                  <option key={tf} value={tf}>
                    {tf === "1d" ? "1D" : tf}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px" }}>
              <span>From (optional UTC)</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "4px 8px",
                }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px" }}>
              <span>To (optional UTC)</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "4px 8px",
                }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "11px" }}>
              <span>Target Candles</span>
              <input
                type="number"
                min={500}
                max={25000}
                step={500}
                value={candleLimit}
                onChange={(e) => {
                  setCandleLimit(
                    Math.max(500, Math.min(25000, Number(e.target.value) || 10000))
                  );
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "5px 8px",
                  width: "96px",
                }}
              />
            </label>

            <button
              type="button"
              disabled={loading || matrixLoading}
              onClick={() => {
                void handleRun();
              }}
              style={{
                background: "#2962ff",
                color: "#ffffff",
                border: "none",
                borderRadius: "4px",
                padding: "7px 16px",
                fontWeight: 600,
                cursor: loading ? "wait" : "pointer",
              }}
            >
              {loading ? "Running…" : "Run Backtest"}
            </button>

            <button
              type="button"
              disabled={loading || matrixLoading}
              onClick={() => {
                void handleRunMatrix("default");
              }}
              style={{
                background: "#26a69a",
                color: "#131722",
                border: "none",
                borderRadius: "4px",
                padding: "7px 14px",
                fontWeight: 600,
                cursor: matrixLoading ? "wait" : "pointer",
              }}
              title="Run 70/30 Walk-Forward across BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT on 15m, 1h, 4h"
            >
              {matrixLoading
                ? "Running Matrix…"
                : "Run Multi-Symbol Matrix (BTC/ETH/SOL/BNB)"}
            </button>

            <button
              type="button"
              disabled={loading || matrixLoading}
              onClick={() => {
                void handleRunMatrix("phase93");
              }}
              style={{
                background: "#f7a600",
                color: "#131722",
                border: "none",
                borderRadius: "4px",
                padding: "7px 14px",
                fontWeight: 600,
                cursor: matrixLoading ? "wait" : "pointer",
              }}
              title="Compare 8c Baseline vs 9.3 Hybrid (Single TP, Structure BE, Two-Zone Split) across BTC/ETH/SOL/BNB"
            >
              {matrixLoading ? "Running Matrix…" : "Run Phase 9.3 Matrix"}
            </button>

            <button
              type="button"
              disabled={loading || matrixLoading}
              onClick={() => {
                void handleRunMatrix("phase93b");
              }}
              style={{
                background: "#ab47bc",
                color: "#ffffff",
                border: "none",
                borderRadius: "4px",
                padding: "7px 14px",
                fontWeight: 600,
                cursor: matrixLoading ? "wait" : "pointer",
              }}
              title="Run Phase 9.3b Quality Matrix (HTF Required + Two-Zone Split + Min Score gates)"
            >
              {matrixLoading ? "Running Matrix…" : "Run Phase 9.3b Quality Matrix"}
            </button>
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: "14px",
              fontSize: "12px",
              borderTop: "1px solid #2a2e39",
              paddingTop: "8px",
              alignItems: "center",
            }}
          >
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={strictMode}
                onChange={(e) => {
                  setStrictMode(e.target.checked);
                }}
              />
              <span>Strict Mode (V2)</span>
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <span>Exit Mode</span>
              <select
                value={exitMode}
                onChange={(e) => {
                  setExitMode(e.target.value as TradeExitMode);
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "2px 6px",
                }}
              >
                <option value="singleTp">Single TP</option>
                <option value="partialBe">Partial + BE</option>
                <option value="structureBe">Structure BE</option>
              </select>
            </label>
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={requireRejectionBody}
                onChange={(e) => {
                  setRequireRejectionBody(e.target.checked);
                }}
              />
              <span>Rejection Body ≥ 50%</span>
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <span>Trigger Lookback</span>
              <input
                type="number"
                min={1}
                max={50}
                value={triggerLookbackBars}
                onChange={(e) => {
                  setTriggerLookbackBars(
                    Math.max(1, Math.min(50, Number(e.target.value) || 15))
                  );
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "2px 6px",
                  width: "54px",
                }}
              />
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <span>Max Risk (ATR)</span>
              <input
                type="number"
                min={0.5}
                max={10}
                step={0.5}
                value={maxRiskAtr}
                onChange={(e) => {
                  setMaxRiskAtr(
                    Math.max(0.5, Math.min(10, Number(e.target.value) || 3))
                  );
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "2px 6px",
                  width: "54px",
                }}
              />
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <span>Min Risk (%)</span>
              <input
                type="number"
                min={0}
                max={5}
                step={0.1}
                value={Number((minRiskPct * 100).toFixed(2))}
                onChange={(e) => {
                  const pct = Math.max(0, Math.min(5, Number(e.target.value) || 0));
                  setMinRiskPct(pct / 100);
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "2px 6px",
                  width: "56px",
                }}
              />
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <span>Min Score</span>
              <input
                type="number"
                min={0}
                max={100}
                step={5}
                value={minScore}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  setMinScore(
                    Number.isFinite(raw)
                      ? Math.max(0, Math.min(100, Math.round(raw)))
                      : 0
                  );
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "2px 6px",
                  width: "56px",
                }}
              />
            </label>
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={shockGuard}
                onChange={(e) => {
                  setShockGuard(e.target.checked);
                }}
              />
              <span>Shock Guard</span>
            </label>
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={useHybridConfluence}
                onChange={(e) => {
                  setUseHybridConfluence(e.target.checked);
                }}
              />
              <span>Hybrid Confluence (VP/SR/OF)</span>
            </label>
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={twoZoneSplit}
                onChange={(e) => {
                  setTwoZoneSplit(e.target.checked);
                }}
              />
              <span>Two-Zone Split (0.5R+0.5R)</span>
            </label>
            <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
              <span>TP Trade-Through (ATR)</span>
              <input
                type="number"
                min={0}
                max={0.5}
                step={0.01}
                value={tpTradeThroughAtr}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  setTpTradeThroughAtr(
                    Number.isFinite(raw) ? Math.max(0, Math.min(0.5, raw)) : 0
                  );
                }}
                style={{
                  background: "#131722",
                  color: "#f0f3fa",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "2px 6px",
                  width: "56px",
                }}
              />
            </label>
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={includeFunding}
                onChange={(e) => {
                  setIncludeFunding(e.target.checked);
                }}
              />
              <span>Historical Funding Cost</span>
            </label>
            <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
              <input
                type="checkbox"
                checked={stressTest15x}
                onChange={(e) => {
                  setStressTest15x(e.target.checked);
                }}
              />
              <span>Cost Stress 1.5x</span>
            </label>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))",
              gap: "10px",
              fontSize: "12px",
              borderTop: "1px solid #2a2e39",
              paddingTop: "10px",
            }}
          >
            <div>
              <div style={{ color: "#9598a1", marginBottom: "4px" }}>Min R:R</div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                {RR_CHOICES.map((val) => (
                  <label key={val} style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={minRrValues.includes(val)}
                      onChange={() => {
                        toggleItem(minRrValues, val, setMinRrValues);
                      }}
                    />
                    <span>{String(val)}R</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ color: "#9598a1", marginBottom: "4px" }}>Entry mode</div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                {ENTRY_CHOICES.map((mode) => (
                  <label key={mode} style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={entryModes.includes(mode)}
                      onChange={() => {
                        toggleItem(entryModes, mode, setEntryModes);
                      }}
                    />
                    <span>{mode === "midpoint" ? "Midpoint" : "Near Edge"}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ color: "#9598a1", marginBottom: "4px" }}>SL buffer (ATR)</div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                {SL_BUF_CHOICES.map((buf) => (
                  <label key={buf} style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={slAtrBuffers.includes(buf)}
                      onChange={() => {
                        toggleItem(slAtrBuffers, buf, setSlAtrBuffers);
                      }}
                    />
                    <span>{String(buf)}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ color: "#9598a1", marginBottom: "4px" }}>HTF mode</div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                {HTF_MODE_CHOICES.map((mode) => (
                  <label key={mode} style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={htfModes.includes(mode)}
                      onChange={() => {
                        toggleItem(htfModes, mode, setHtfModes);
                      }}
                    />
                    <span>{mode === "required" ? "Required" : "Score"}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ color: "#9598a1", marginBottom: "4px" }}>Require Kill Zone</div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                {BOOL_CHOICES.map((flag) => (
                  <label key={String(flag)} style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={requireKillZoneOptions.includes(flag)}
                      onChange={() => {
                        toggleItem(
                          requireKillZoneOptions,
                          flag,
                          setRequireKillZoneOptions
                        );
                      }}
                    />
                    <span>{flag ? "True" : "False"}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <div style={{ color: "#9598a1", marginBottom: "4px" }}>Safe DCA &amp; Walk-Forward</div>
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                {BOOL_CHOICES.map((flag) => (
                  <label key={String(flag)} style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                    <input
                      type="checkbox"
                      checked={dcaOptions.includes(flag)}
                      onChange={() => {
                        toggleItem(dcaOptions, flag, setDcaOptions);
                      }}
                    />
                    <span>{flag ? "DCA On" : "DCA Off"}</span>
                  </label>
                ))}
                <label style={{ display: "flex", gap: "4px", alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={runWalkForward}
                    onChange={(e) => {
                      setRunWalkForward(e.target.checked);
                    }}
                  />
                  <span>70/30 Walk-Forward</span>
                </label>
              </div>
            </div>
          </div>
        </section>

        {errorMsg && (
          <div
            style={{
              background: "rgba(239, 83, 80, 0.14)",
              border: "1px solid #ef5350",
              borderRadius: "6px",
              padding: "10px 14px",
              color: "#ef5350",
              fontSize: "12px",
            }}
          >
            {errorMsg}
          </div>
        )}

        {matrixResult && (
          <section
            style={{
              background: "#1e222d",
              border: "1px solid #26a69a",
              borderRadius: "6px",
              padding: "12px 14px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: "12px",
                marginBottom: "8px",
                flexWrap: "wrap",
                gap: "8px",
              }}
            >
              <strong>
                Multi-Symbol Walk-Forward Matrix (Profile:{" "}
                {matrixResult.profile ?? "default"} · 70% Train / 30% Test ·{" "}
                {(matrixResult.feeRatePerSide * 100).toFixed(2)}% fee +{" "}
                {((matrixResult.costMultiplier ?? 1) * 100).toFixed(0)}% cost mult ·{" "}
                {matrixResult.fundingCostEnabled ? "Funding ON" : "Funding OFF"})
              </strong>
              <span style={{ color: "#9598a1" }}>
                {String(filteredMatrixRows.length)} / {String(matrixResult.rows.length)} evaluated rows
              </span>
            </div>
            <div
              style={{
                display: "flex",
                gap: "6px",
                alignItems: "center",
                marginBottom: "10px",
                fontSize: "11px",
              }}
              role="group"
              aria-label="Matrix timeframe filter"
            >
              {(
                [
                  { id: "all", label: "All TFs" },
                  { id: "4h", label: "4h Only" },
                  { id: "1h", label: "1h Only" },
                  { id: "15m", label: "15m Only" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setMatrixTfFilter(opt.id);
                  }}
                  style={{
                    background:
                      matrixTfFilter === opt.id ? "#2962ff" : "#131722",
                    color: matrixTfFilter === opt.id ? "#ffffff" : "#9598a1",
                    border: "1px solid #363a45",
                    borderRadius: "4px",
                    padding: "3px 9px",
                    fontWeight: matrixTfFilter === opt.id ? 600 : 400,
                    cursor: "pointer",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {matrixAggregates.length > 0 && (
              <div style={{ marginBottom: "12px", overflowX: "auto" }}>
                <div style={{ fontSize: "11px", color: "#9598a1", marginBottom: "4px" }}>
                  Aggregate Summary Across All Pairs
                </div>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Variant</th>
                      <th>Pairs</th>
                      <th>Train Trades</th>
                      <th>Train WR</th>
                      <th>Train Avg R</th>
                      <th>Train PF</th>
                      <th>Train Total R</th>
                      <th>Test Trades</th>
                      <th>Test WR</th>
                      <th>Test Avg R</th>
                      <th>Test PF</th>
                      <th>Test Total R</th>
                    </tr>
                  </thead>
                  <tbody>
                    {matrixAggregates.map((agg) => (
                      <tr key={agg.variant}>
                        <td><strong>{agg.variant}</strong></td>
                        <td>{String(agg.pairCount)}</td>
                        <td>{String(agg.trainTrades)}</td>
                        <td>{(agg.trainWinRate * 100).toFixed(1)}%</td>
                        <td>
                          {agg.trainAvgR >= 0 ? "+" : ""}
                          {agg.trainAvgR.toFixed(2)}R
                        </td>
                        <td>{formatProfitFactor(agg.trainProfitFactor, agg.trainTrades)}</td>
                        <td>
                          {agg.trainTotalR >= 0 ? "+" : ""}
                          {agg.trainTotalR.toFixed(2)}R
                        </td>
                        <td>{String(agg.testTrades)}</td>
                        <td>{(agg.testWinRate * 100).toFixed(1)}%</td>
                        <td
                          className={
                            agg.testAvgR > 0 &&
                            (agg.testProfitFactor === null || agg.testProfitFactor > 1)
                              ? "is-bullish"
                              : "is-bearish"
                          }
                        >
                          {agg.testAvgR >= 0 ? "+" : ""}
                          {agg.testAvgR.toFixed(2)}R
                        </td>
                        <td>
                          <strong>
                            {formatProfitFactor(agg.testProfitFactor, agg.testTrades)}
                          </strong>
                        </td>
                        <td>
                          {agg.testTotalR >= 0 ? "+" : ""}
                          {agg.testTotalR.toFixed(2)}R
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div style={{ maxHeight: "420px", overflow: "auto" }}>
              <table className="tv-replay-table">
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>TF</th>
                    <th>Variant</th>
                    <th>Train Trades</th>
                    <th>Train WR</th>
                    <th>Train Avg R</th>
                    <th>Train PF</th>
                    <th>Train Exp</th>
                    <th>Train DD</th>
                    <th>Test Trades</th>
                    <th>Test WR</th>
                    <th>Test Avg R</th>
                    <th>Test PF</th>
                    <th>Test Exp</th>
                    <th>Test DD</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredMatrixRows.map((row, idx) => (
                    <tr key={`${row.symbol}:${row.timeframe}:${row.variant}:${String(idx)}`}>
                      <td><strong>{row.symbol}</strong></td>
                      <td>{row.timeframe}</td>
                      <td>{row.variant}</td>
                      <td>{String(row.train.totalTrades)}</td>
                      <td>{(row.train.winRate * 100).toFixed(1)}%</td>
                      <td>
                        {row.train.avgR >= 0 ? "+" : ""}
                        {row.train.avgR.toFixed(2)}R
                      </td>
                      <td>{formatProfitFactor(row.train.profitFactor, row.train.totalTrades)}</td>
                      <td>
                        {row.train.expectancy >= 0 ? "+" : ""}
                        {row.train.expectancy.toFixed(2)}R
                      </td>
                      <td>-{row.train.maxDrawdown.toFixed(2)}R</td>
                      <td>{String(row.test.totalTrades)}</td>
                      <td>{(row.test.winRate * 100).toFixed(1)}%</td>
                      <td className={row.remainsProfitable ? "is-bullish" : "is-bearish"}>
                        {row.test.avgR >= 0 ? "+" : ""}
                        {row.test.avgR.toFixed(2)}R
                      </td>
                      <td>
                        <strong>
                          {formatProfitFactor(row.test.profitFactor, row.test.totalTrades)}
                        </strong>
                      </td>
                      <td>
                        {row.test.expectancy >= 0 ? "+" : ""}
                        {row.test.expectancy.toFixed(2)}R
                      </td>
                      <td>-{row.test.maxDrawdown.toFixed(2)}R</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {result && (
          <>
            <div style={{ fontSize: "12px", color: "#9598a1" }}>
              {result.symbol} · {result.interval} ·{" "}
              <strong>{String(result.candleCount)}</strong> candles (
              {formatUtcDate(result.startTime)} → {formatUtcDate(result.endTime)} UTC)
              {" · "}Sweep combinations tested: <strong>{String(result.sweep.length)}</strong>
            </div>

            {/* DCA Off vs DCA On Comparison Cards */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
                gap: "12px",
              }}
            >
              <MetricsCard
                title={`Baseline (DCA Off · Profile: ${result.profile})`}
                metrics={result.dcaOff.metrics}
                accentColor="#2962ff"
              />
              <MetricsCard
                title={`Safe DCA On (Profile: ${result.profile})`}
                metrics={result.dcaOn.metrics}
                accentColor="#26a69a"
              />
              {result.stressedMetrics && (
                <MetricsCard
                  title={`Cost Stress 1.5x (Profile: ${result.profile})`}
                  metrics={result.stressedMetrics}
                  accentColor="#f7a600"
                />
              )}
            </div>

            {/* Direction & Per-Month Breakdown */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))",
                gap: "12px",
              }}
            >
              <section
                style={{
                  background: "#1e222d",
                  border: "1px solid #2a2e39",
                  borderRadius: "6px",
                  padding: "10px 14px",
                  fontSize: "12px",
                }}
              >
                <strong style={{ display: "block", marginBottom: "6px" }}>
                  By Direction (Baseline · Profile: {result.profile})
                </strong>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Dir</th>
                      <th>Trades</th>
                      <th>Win %</th>
                      <th>Net Exp</th>
                      <th>PF</th>
                      <th>Total R</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(["long", "short"] as const).map((dir) => {
                      const d = result.dcaOff.metrics.byDirection[dir];
                      return (
                        <tr key={dir}>
                          <td><strong>{dir.toUpperCase()}</strong></td>
                          <td>{String(d.trades)}</td>
                          <td>{(d.winRate * 100).toFixed(1)}%</td>
                          <td>{d.avgR >= 0 ? "+" : ""}{d.avgR.toFixed(2)}R</td>
                          <td>{formatProfitFactor(d.profitFactor, d.trades)}</td>
                          <td>{d.totalR >= 0 ? "+" : ""}{d.totalR.toFixed(2)}R</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <strong style={{ display: "block", margin: "10px 0 6px" }}>
                  By Setup Grade (A+ / A / B)
                </strong>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Grade</th>
                      <th>Count</th>
                      <th>Win %</th>
                      <th>Avg / Net Exp</th>
                      <th>PF</th>
                      <th>Total R</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(["A+", "A", "B"] as const).map((grade) => {
                      const gm = result.dcaOff.metrics.byGrade[grade];
                      return (
                        <tr key={grade}>
                          <td>
                            <strong>
                              {grade === "B" ? "B (lower confidence)" : grade}
                            </strong>
                          </td>
                          <td>{String(gm.count)}</td>
                          <td>{(gm.winRate * 100).toFixed(1)}%</td>
                          <td>{gm.netExpectancy >= 0 ? "+" : ""}{gm.netExpectancy.toFixed(2)}R</td>
                          <td>{formatProfitFactor(gm.profitFactor, gm.count)}</td>
                          <td>{gm.totalR >= 0 ? "+" : ""}{gm.totalR.toFixed(2)}R</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </section>

              <section
                style={{
                  background: "#1e222d",
                  border: "1px solid #2a2e39",
                  borderRadius: "6px",
                  padding: "10px 14px",
                  fontSize: "12px",
                  maxHeight: "220px",
                  overflowY: "auto",
                }}
              >
                <strong style={{ display: "block", marginBottom: "6px" }}>
                  Per-Month Results (Baseline · Profile: {result.profile})
                </strong>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Trades</th>
                      <th>Win %</th>
                      <th>Net Exp</th>
                      <th>PF</th>
                      <th>Max DD</th>
                      <th>Total R</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.dcaOff.metrics.byMonth.map((mRow) => (
                      <tr key={mRow.month}>
                        <td>{mRow.month}</td>
                        <td>{String(mRow.trades)}</td>
                        <td>{(mRow.winRate * 100).toFixed(1)}%</td>
                        <td>{mRow.avgR >= 0 ? "+" : ""}{mRow.avgR.toFixed(2)}R</td>
                        <td>{formatProfitFactor(mRow.profitFactor, mRow.trades)}</td>
                        <td>-{mRow.maxDrawdown.toFixed(2)}R</td>
                        <td>{mRow.totalR >= 0 ? "+" : ""}{mRow.totalR.toFixed(2)}R</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>

            {/* Filter Funnel Diagnostics */}
            <section
              style={{
                background: "#1e222d",
                border: "1px solid #2a2e39",
                borderRadius: "6px",
                padding: "10px 14px",
                fontSize: "12px",
              }}
            >
              <strong style={{ display: "block", marginBottom: "6px" }}>
                Filter Funnel Diagnostics (Baseline)
              </strong>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                  gap: "6px 12px",
                  color: "#d1d4dc",
                }}
              >
                <div>Total Bars: <strong>{String(result.dcaOff.funnel.totalBars)}</strong></div>
                <div>No Major Trend: <strong>{String(result.dcaOff.funnel.noMajorTrend)}</strong></div>
                <div>Not in P/D Zone: <strong>{String(result.dcaOff.funnel.notInPdZone)}</strong></div>
                <div>No Recent Trigger: <strong>{String(result.dcaOff.funnel.noRecentTrigger)}</strong></div>
                <div>No Touched POI: <strong>{String(result.dcaOff.funnel.noTouchedPoi)}</strong></div>
                <div>Failed Rejection: <strong>{String(result.dcaOff.funnel.failedRejection)}</strong></div>
                <div>Risk Too Small: <strong>{String(result.dcaOff.funnel.riskTooSmall)}</strong></div>
                <div>Risk Too Large: <strong>{String(result.dcaOff.funnel.riskTooLarge)}</strong></div>
                <div>No Target / Low R:R: <strong>{String(result.dcaOff.funnel.noTargetOrLowRr)}</strong></div>
                <div>Failed Kill Zone: <strong>{String(result.dcaOff.funnel.failedKillZone)}</strong></div>
                <div>Failed HTF: <strong>{String(result.dcaOff.funnel.failedHtf)}</strong></div>
                <div>Blocked by Shock: <strong>{String(result.dcaOff.funnel.blockedByShock)}</strong></div>
                <div>Low Score: <strong>{String(result.dcaOff.funnel.lowScore)}</strong></div>
                <div>Already in Trade: <strong>{String(result.dcaOff.funnel.alreadyInTrade)}</strong></div>
                <div>Expired on Open: <strong>{String(result.dcaOff.funnel.expiredOnOpen)}</strong></div>
                <div>Filled Trades: <strong className="is-bullish">{String(result.dcaOff.funnel.filled)}</strong></div>
              </div>
            </section>

            {/* Equity Curve Chart */}
            <section
              style={{
                background: "#1e222d",
                border: "1px solid #2a2e39",
                borderRadius: "6px",
                padding: "12px 14px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "12px",
                  marginBottom: "8px",
                }}
              >
                <strong>Cumulative Equity Curve (R Multiple)</strong>
                <span style={{ display: "flex", gap: "12px" }}>
                  <span style={{ color: "#2962ff" }}>━ DCA Off</span>
                  <span style={{ color: "#26a69a" }}>━ Safe DCA On</span>
                </span>
              </div>
              <svg
                viewBox={`0 0 ${String(width)} ${String(height)}`}
                style={{
                  width: "100%",
                  height: "220px",
                  background: "#131722",
                  borderRadius: "4px",
                }}
              >
                {(() => {
                  const padY = 14;
                  const plotH = height - padY * 2;
                  const spanY = Math.max(
                    0.5,
                    equityBounds.maxY - equityBounds.minY
                  );
                  const zeroY =
                    padY + ((equityBounds.maxY - 0) / spanY) * plotH;
                  return (
                    <line
                      x1={16}
                      x2={width - 16}
                      y1={zeroY}
                      y2={zeroY}
                      stroke="#363a45"
                      strokeDasharray="4 4"
                      strokeWidth={1}
                    />
                  );
                })()}
                {result.dcaOff.equityCurve.length > 0 && (
                  <polyline
                    fill="none"
                    stroke="#2962ff"
                    strokeWidth={2}
                    points={buildPolylinePoints(
                      result.dcaOff.equityCurve,
                      width,
                      height,
                      equityBounds.minY,
                      equityBounds.maxY
                    )}
                  />
                )}
                {result.dcaOn.equityCurve.length > 0 && (
                  <polyline
                    fill="none"
                    stroke="#26a69a"
                    strokeWidth={1.75}
                    strokeDasharray="5 3"
                    points={buildPolylinePoints(
                      result.dcaOn.equityCurve,
                      width,
                      height,
                      equityBounds.minY,
                      equityBounds.maxY
                    )}
                  />
                )}
              </svg>
            </section>

            {/* Walk-Forward 70% Train / 30% Test */}
            {result.walkForward && (
              <section
                style={{
                  background: "#1e222d",
                  border: "1px solid #2a2e39",
                  borderRadius: "6px",
                  padding: "12px 14px",
                  fontSize: "12px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: "8px",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <strong>
                    Walk-Forward Validation (Profile: {result.profile} · 70% Train / 30% Out-of-Sample Test)
                  </strong>
                  <span
                    style={{
                      padding: "2px 8px",
                      borderRadius: "4px",
                      fontWeight: 600,
                      background: result.walkForward.remainsProfitable
                        ? "rgba(38, 166, 154, 0.16)"
                        : "rgba(239, 83, 80, 0.16)",
                      color: result.walkForward.remainsProfitable
                        ? "#26a69a"
                        : "#ef5350",
                    }}
                  >
                    {result.walkForward.remainsProfitable
                      ? "Remains Profitable Out-of-Sample"
                      : "Not Profitable Out-of-Sample (Overfit Risk)"}
                  </span>
                </div>
                <div style={{ color: "#9598a1", marginBottom: "8px" }}>
                  Best Train Params: Min R:R{" "}
                  <strong>{String(result.walkForward.bestParams.minRr)}R</strong> ·{" "}
                  <strong>{result.walkForward.bestParams.entryMode}</strong> · SL{" "}
                  <strong>{String(result.walkForward.bestParams.slAtrBuffer)} ATR</strong> · HTF{" "}
                  <strong>{result.walkForward.bestParams.htfMode}</strong> · Req KZ{" "}
                  <strong>{String(result.walkForward.bestParams.requireKillZone)}</strong> · DCA{" "}
                  <strong>{result.walkForward.bestParams.dcaEnabled ? "On" : "Off"}</strong>
                </div>
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
                    gap: "12px",
                  }}
                >
                  <MetricsCard
                    title={`Train (70% · ${String(result.walkForward.trainCandleCount)} bars)`}
                    metrics={result.walkForward.trainMetrics}
                    accentColor="#f7a600"
                  />
                  <MetricsCard
                    title={`Test Out-of-Sample (30% · ${String(result.walkForward.testCandleCount)} bars)`}
                    metrics={result.walkForward.testMetrics}
                    accentColor={
                      result.walkForward.remainsProfitable ? "#26a69a" : "#ef5350"
                    }
                  />
                </div>
              </section>
            )}

            {/* Rolling Walk-Forward Windows */}
            {result.rollingWalkForward && (
              <section
                style={{
                  background: "#1e222d",
                  border: "1px solid #2a2e39",
                  borderRadius: "6px",
                  padding: "12px 14px",
                  fontSize: "12px",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: "8px",
                    flexWrap: "wrap",
                    gap: "8px",
                  }}
                >
                  <strong>
                    Rolling Walk-Forward ({String(result.rollingWalkForward.totalWindows)} Sliding Windows · Profile: {result.profile})
                  </strong>
                  <span>
                    Positive Windows:{" "}
                    <strong>
                      {String(result.rollingWalkForward.positiveWindows)} /{" "}
                      {String(result.rollingWalkForward.totalWindows)} (
                      {(result.rollingWalkForward.positiveWindowPct * 100).toFixed(1)}%)
                    </strong>{" "}
                    · Pooled OOS:{" "}
                    <strong>
                      {result.rollingWalkForward.pooledOosMetrics.expectancy >= 0 ? "+" : ""}
                      {result.rollingWalkForward.pooledOosMetrics.expectancy.toFixed(2)}R
                    </strong>{" "}
                    (PF{" "}
                    {formatProfitFactor(
                      result.rollingWalkForward.pooledOosMetrics.profitFactor,
                      result.rollingWalkForward.pooledOosMetrics.totalTrades
                    )}
                    , {String(result.rollingWalkForward.pooledOosMetrics.totalTrades)} trades)
                  </span>
                </div>
                <div style={{ overflowX: "auto" }}>
                  <table className="tv-replay-table">
                    <thead>
                      <tr>
                        <th>Win</th>
                        <th>Train Trades</th>
                        <th>Train Exp</th>
                        <th>Train PF</th>
                        <th>Test Trades</th>
                        <th>Test WR</th>
                        <th>Test Exp</th>
                        <th>Test PF</th>
                        <th>Test Total R</th>
                        <th>Pass</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.rollingWalkForward.windows.map((w) => (
                        <tr key={w.windowIndex}>
                          <td>#{String(w.windowIndex)}</td>
                          <td>{String(w.trainMetrics.totalTrades)}</td>
                          <td>
                            {w.trainMetrics.expectancy >= 0 ? "+" : ""}
                            {w.trainMetrics.expectancy.toFixed(2)}R
                          </td>
                          <td>
                            {formatProfitFactor(
                              w.trainMetrics.profitFactor,
                              w.trainMetrics.totalTrades
                            )}
                          </td>
                          <td>{String(w.testMetrics.totalTrades)}</td>
                          <td>{(w.testMetrics.winRate * 100).toFixed(1)}%</td>
                          <td className={w.isPositive ? "is-bullish" : "is-bearish"}>
                            {w.testMetrics.expectancy >= 0 ? "+" : ""}
                            {w.testMetrics.expectancy.toFixed(2)}R
                          </td>
                          <td>
                            <strong>
                              {formatProfitFactor(
                                w.testMetrics.profitFactor,
                                w.testMetrics.totalTrades
                              )}
                            </strong>
                          </td>
                          <td>
                            {w.testMetrics.totalR >= 0 ? "+" : ""}
                            {w.testMetrics.totalR.toFixed(2)}R
                          </td>
                          <td className={w.isPositive ? "is-bullish" : "is-bearish"}>
                            {w.isPositive ? "YES" : "NO"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* Parameter Sweep Leaderboard */}
            <section
              style={{
                background: "#1e222d",
                border: "1px solid #2a2e39",
                borderRadius: "6px",
                padding: "12px 14px",
              }}
            >
              <strong style={{ fontSize: "12px", display: "block", marginBottom: "8px" }}>
                Parameter Sweep Results (sorted by Net Expectancy)
              </strong>
              <div style={{ maxHeight: "280px", overflowY: "auto" }}>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Min R:R</th>
                      <th>Entry</th>
                      <th>SL ATR</th>
                      <th>HTF</th>
                      <th>Req KZ</th>
                      <th>DCA</th>
                      <th>Trades</th>
                      <th>Win %</th>
                      <th>Loss %</th>
                      <th>Avg R</th>
                      <th>Expectancy</th>
                      <th>Profit Factor</th>
                      <th>Max DD</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.sweep.slice(0, 50).map((row, idx) => (
                      <tr key={idx}>
                        <td>{String(row.params.minRr)}R</td>
                        <td>{row.params.entryMode}</td>
                        <td>{String(row.params.slAtrBuffer)}</td>
                        <td>{row.params.htfMode}</td>
                        <td>{row.params.requireKillZone ? "yes" : "no"}</td>
                        <td>{row.params.dcaEnabled ? "on" : "off"}</td>
                        <td>{String(row.metrics.totalTrades)}</td>
                        <td>{(row.metrics.winRate * 100).toFixed(1)}%</td>
                        <td>{(row.metrics.lossRate * 100).toFixed(1)}%</td>
                        <td>
                          {row.metrics.avgR >= 0 ? "+" : ""}
                          {row.metrics.avgR.toFixed(2)}R
                        </td>
                        <td>
                          {row.metrics.expectancy >= 0 ? "+" : ""}
                          {row.metrics.expectancy.toFixed(2)}R
                        </td>
                        <td>
                          <strong>
                            {formatProfitFactor(
                              row.metrics.profitFactor,
                              row.metrics.totalTrades
                            )}
                          </strong>
                        </td>
                        <td>-{row.metrics.maxDrawdown.toFixed(2)}R</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Baseline Trades Table */}
            <section
              style={{
                background: "#1e222d",
                border: "1px solid #2a2e39",
                borderRadius: "6px",
                padding: "12px 14px",
              }}
            >
              <strong style={{ fontSize: "12px", display: "block", marginBottom: "8px" }}>
                Baseline Trade History ({String(result.dcaOff.setups.length)} setups)
              </strong>
              <div style={{ maxHeight: "260px", overflowY: "auto" }}>
                <table className="tv-replay-table">
                  <thead>
                    <tr>
                      <th>Side</th>
                      <th>POI</th>
                      <th>Entry</th>
                      <th>SL</th>
                      <th>TP</th>
                      <th>Status</th>
                      <th>Net R Outcome</th>
                      <th>Score</th>
                      <th>Formed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...result.dcaOff.setups].reverse().map((s) => {
                      const netR = computeTradeNetR(s, result.dcaOff.params);
                      return (
                        <tr key={s.id}>
                          <td className={`is-${s.direction === "long" ? "bullish" : "bearish"}`}>
                            {s.direction}
                          </td>
                          <td>{s.poiKind}</td>
                          <td>{s.entry.toFixed(2)}</td>
                          <td>{s.stopLoss.toFixed(2)}</td>
                          <td>{(s.tp2 ?? s.tp1).toFixed(2)}</td>
                          <td>{s.status}</td>
                          <td
                            className={
                              netR !== null
                                ? netR >= 0
                                  ? "is-bullish"
                                  : "is-bearish"
                                : undefined
                            }
                          >
                            {netR !== null
                              ? `${netR >= 0 ? "+" : ""}${netR.toFixed(2)}R`
                              : `${s.rewardRisk.toFixed(2)}R`}
                          </td>
                          <td>{String(s.score)}</td>
                          <td>{formatUtcDate(s.formedAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
