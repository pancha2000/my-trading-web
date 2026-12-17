import { useCallback, useEffect, useState } from "react";
import {
  createTrackedTrade,
  fetchDailyBtcBias,
  fetchScanner,
  fetchScannerCoinDetail,
  fetchScannerWatchlist,
  refreshDailyBtcBias,
  updateScannerWatchlist,
  type DailyBtcBiasResponse,
  type ScannerBucket,
  type ScannerCoinDetailResponse,
  type ScreenerCoinRow,
  type ScreenerResponse,
} from "../lib/api.js";
import { useChartStore } from "../store/useChartStore.js";
import {
  STRATEGY_PROFILES,
  STRATEGY_PROFILE_NAMES,
  classifySetupGrade,
  isSetupInvalidatedOrCompleted,
  isStrategyProfileName,
  watchPlanToInspectEntry,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
  type SetupGrade,
  type StrategyProfileName,
} from "@trading-app/engine";

interface ScannerViewProps {
  readonly onBackToChart: () => void;
}

type DetailTab = "entries" | "scenarios" | "snapshot";

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 10) return v.toFixed(3);
  return v.toFixed(4);
}

function fmtUsd(v: number): string {
  if (v >= 1_000_000_000) return `$${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  return `$${Math.round(v).toLocaleString()}`;
}

function biasBadgeColor(bias: string): { bg: string; fg: string; border: string } {
  if (bias === "BUY") {
    return {
      bg: "rgba(38, 166, 154, 0.18)",
      fg: "#26a69a",
      border: "#26a69a",
    };
  }
  if (bias === "SELL") {
    return {
      bg: "rgba(239, 83, 80, 0.18)",
      fg: "#ef5350",
      border: "#ef5350",
    };
  }
  return {
    bg: "rgba(247, 166, 0, 0.18)",
    fg: "#f7a600",
    border: "#f7a600",
  };
}

function gradeBadgeStyle(grade: SetupGrade): {
  label: string;
  bg: string;
  fg: string;
} {
  if (grade === "A+") {
    return {
      label: "Grade A+",
      bg: "rgba(38, 166, 154, 0.2)",
      fg: "#26a69a",
    };
  }
  if (grade === "A") {
    return {
      label: "Grade A",
      bg: "rgba(41, 98, 255, 0.18)",
      fg: "#70a2ff",
    };
  }
  return {
    label: "Grade B (lower confidence)",
    bg: "rgba(247, 166, 0, 0.18)",
    fg: "#f7a600",
  };
}

function chaseBadgeStyle(entry: MtfLiveEntry): {
  label: string;
  bg: string;
  fg: string;
} {
  if (entry.chaseStatus === "fresh") {
    return {
      label: "FRESH PENDING",
      bg: "rgba(41, 98, 255, 0.2)",
      fg: "#70a2ff",
    };
  }
  if (entry.chaseStatus === "running_late") {
    return {
      label: `LATE TO CHASE (+${String(Math.round(entry.progressToTp1Pct))}% to TP1)`,
      bg: "rgba(247, 166, 0, 0.22)",
      fg: "#f7a600",
    };
  }
  if (entry.chaseStatus === "in_drawdown") {
    return {
      label: `IN DRAWDOWN (${String(entry.progressToTp1Pct)}%)`,
      bg: "rgba(239, 83, 80, 0.18)",
      fg: "#ef5350",
    };
  }
  return {
    label: `ACTIVE · NEAR ENTRY (+${String(Math.round(entry.progressToTp1Pct))}%)`,
    bg: "rgba(38, 166, 154, 0.2)",
    fg: "#26a69a",
  };
}

function bucketBadgeStyle(bucket: ScannerBucket): {
  background: string;
  color: string;
  border: string;
} {
  if (bucket === "watchlist") {
    return {
      background: "rgba(247, 166, 0, 0.16)",
      color: "#f7a600",
      border: "1px solid rgba(247, 166, 0, 0.4)",
    };
  }
  if (bucket === "mover") {
    return {
      background: "rgba(171, 71, 188, 0.16)",
      color: "#ce93d8",
      border: "1px solid rgba(171, 71, 188, 0.4)",
    };
  }
  return {
    background: "rgba(41, 98, 255, 0.14)",
    color: "#82b1ff",
    border: "1px solid rgba(41, 98, 255, 0.35)",
  };
}

export function ScannerView({ onBackToChart }: ScannerViewProps) {
  const setSymbol = useChartStore((s) => s.setSymbol);
  const exitInspectMode = useChartStore((s) => s.exitInspectMode);
  const enterInspectMode = useChartStore((s) => s.enterInspectMode);
  const authStatus = useChartStore((s) => s.authStatus);

  const [minVolume, setMinVolume] = useState(20_000_000);
  const [limit, setLimit] = useState(55);
  const [cryptoOnly, setCryptoOnly] = useState(true);
  const [profile, setProfile] = useState<StrategyProfileName>("quality93b");
  const [watchlist, setWatchlist] = useState<readonly string[]>([]);
  const [watchlistInput, setWatchlistInput] = useState("");
  const [watchlistBusy, setWatchlistBusy] = useState(false);
  const [biasData, setBiasData] = useState<DailyBtcBiasResponse | null>(null);
  const [biasLoading, setBiasLoading] = useState(true);
  const [screenerData, setScreenerData] = useState<ScreenerResponse | null>(null);
  const [screenerLoading, setScreenerLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedSymbol, setSelectedSymbol] = useState<string>("BTCUSDT");
  const [detailData, setDetailData] = useState<ScannerCoinDetailResponse | null>(
    null
  );
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailErr, setDetailErr] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("entries");
  const [copiedSnapshot, setCopiedSnapshot] = useState(false);
  const [trackedIds, setTrackedIds] = useState<ReadonlySet<string>>(new Set());

  const loadBiasAndScreener = useCallback(
    async (forceRefresh = false) => {
      setErrorMsg(null);
      if (!biasData || forceRefresh) setBiasLoading(true);
      setScreenerLoading(true);
      try {
        const [biasRes, scanRes, wlRes] = await Promise.all([
          fetchDailyBtcBias(),
          fetchScanner({ profile, minVolume, limit, cryptoOnly, forceRefresh }),
          fetchScannerWatchlist().catch(() => null),
        ]);
        setBiasData(biasRes);
        setScreenerData(scanRes);
        if (wlRes) setWatchlist(wlRes);
        else if (scanRes.watchlist) setWatchlist(scanRes.watchlist);
        if (scanRes.coins.length > 0) {
          const exists = scanRes.coins.some((c) => c.symbol === selectedSymbol);
          if (!exists && scanRes.coins[0]) {
            setSelectedSymbol(scanRes.coins[0].symbol);
          }
        }
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load market scanner"
        );
      } finally {
        setBiasLoading(false);
        setScreenerLoading(false);
      }
    },
    [profile, minVolume, limit, cryptoOnly, biasData, selectedSymbol]
  );

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setBiasLoading(true);
    setScreenerLoading(true);
    setErrorMsg(null);

    Promise.all([
      fetchDailyBtcBias(controller.signal),
      fetchScanner({ profile, minVolume, limit, cryptoOnly }, controller.signal),
      fetchScannerWatchlist(controller.signal).catch(() => null),
    ])
      .then(([biasRes, scanRes, wlRes]) => {
        if (!active) return;
        setBiasData(biasRes);
        setScreenerData(scanRes);
        if (wlRes) setWatchlist(wlRes);
        else if (scanRes.watchlist) setWatchlist(scanRes.watchlist);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to load market scanner"
        );
      })
      .finally(() => {
        if (!active) return;
        setBiasLoading(false);
        setScreenerLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [profile, minVolume, limit, cryptoOnly]);

  useEffect(() => {
    if (!selectedSymbol) return;
    let active = true;
    const controller = new AbortController();
    setDetailLoading(true);
    setDetailErr(null);

    fetchScannerCoinDetail(selectedSymbol, false, controller.signal, profile)
      .then((res) => {
        if (!active) return;
        setDetailData(res);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setDetailErr(
          err instanceof Error ? err.message : "Failed to load coin detail"
        );
      })
      .finally(() => {
        if (!active) return;
        setDetailLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [selectedSymbol, profile]);

  const handleRefreshBias = async () => {
    setErrorMsg(null);
    setBiasLoading(true);
    try {
      const updated = await refreshDailyBtcBias();
      setBiasData(updated);
      const scanRes = await fetchScanner({
        profile,
        minVolume,
        limit,
        cryptoOnly,
        forceRefresh: true,
      });
      setScreenerData(scanRes);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to refresh BTC bias"
      );
    } finally {
      setBiasLoading(false);
    }
  };

  const handleCopySnapshot = async () => {
    if (!detailData?.aiSnapshot) return;
    try {
      await navigator.clipboard.writeText(detailData.aiSnapshot);
      setCopiedSnapshot(true);
      window.setTimeout(() => {
        setCopiedSnapshot(false);
      }, 2000);
    } catch {
      setErrorMsg("Clipboard permission denied");
    }
  };

  const handleInspectEntry = (entry: MtfLiveEntry) => {
    if (!detailData) return;
    enterInspectMode(detailData.symbol, entry.sourceTf, entry);
    onBackToChart();
  };

  const handleInspectWatchPlan = (plan: PreEntryWatchPlan) => {
    if (!detailData) return;
    enterInspectMode(
      detailData.symbol,
      plan.sourceTf,
      watchPlanToInspectEntry(plan)
    );
    onBackToChart();
  };

  const handleOpenManualChart = (sym: string) => {
    exitInspectMode();
    setSymbol(sym);
    onBackToChart();
  };

  const handleTrackLiveEntry = async (entry: MtfLiveEntry) => {
    if (!detailData) return;
    setErrorMsg(null);
    const s = entry.setup;
    try {
      await createTrackedTrade({
        id: `trade:live:${detailData.symbol}:${entry.id}`,
        symbol: detailData.symbol,
        timeframe: entry.sourceTf,
        source: "scanner_live",
        mode: "paper",
        direction: s.direction,
        status: s.status === "active" ? "active" : "pending",
        entry1: s.effectiveEntry,
        zone2Entry: s.zone2Entry ?? null,
        initialStopLoss: s.stopLoss,
        tp1: s.tp1,
        tp2: s.tp2,
        riskMultiplier: entry.riskMultiplier,
        grade: entry.grade ?? classifySetupGrade(s),
        notes: `${entry.category} | ${s.reasonsLine}`,
        currentPrice: detailData.lastPrice,
        ...(s.status === "active"
          ? { filledAt: (s.filledAt ?? s.formedAt) * 1000 }
          : {}),
      });
      setTrackedIds((prev) => new Set(prev).add(entry.id));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to track trade");
    }
  };

  const handleTrackWatchPlan = async (plan: PreEntryWatchPlan) => {
    if (!detailData) return;
    setErrorMsg(null);
    try {
      await createTrackedTrade({
        id: `trade:watch:${detailData.symbol}:${plan.id}`,
        symbol: detailData.symbol,
        timeframe: plan.sourceTf,
        source: "scanner_watch",
        mode: "paper",
        direction: plan.direction,
        status: "pending",
        entry1: plan.entry1,
        zone2Entry: plan.zone2Entry,
        initialStopLoss: plan.stopLoss,
        tp1: plan.tp1,
        tp2: plan.tp2,
        riskMultiplier: plan.riskMultiplier,
        ...(plan.grade ? { grade: plan.grade } : {}),
        notes: `${plan.zoneLabel} | ${plan.reasons.join(" · ")}`,
      });
      setTrackedIds((prev) => new Set(prev).add(plan.id));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to track watch plan"
      );
    }
  };

  const todayBias = biasData?.today ?? screenerData?.dailyBtcBias ?? null;
  const biasColors = biasBadgeColor(todayBias?.bias ?? "RANGING");
  const btcWarning =
    screenerData?.btcIntradayWarning ?? detailData?.btcIntradayWarning ?? null;
  const visibleLiveEntries = detailData
    ? detailData.liveEntries.filter(
        (entry) =>
          !isSetupInvalidatedOrCompleted(entry.setup, {
            currentPrice: detailData.lastPrice,
          })
      )
    : [];
  const totalEntriesCount =
    visibleLiveEntries.length + (detailData?.watchPlans.length ?? 0);

  return (
    <div
      style={{
        height: "100vh",
        overflow: "hidden",
        background: "#131722",
        color: "#d1d4dc",
        display: "flex",
        flexDirection: "column",
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif",
      }}
    >
      <header
        style={{
          flexShrink: 0,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "10px 16px",
          background: "#1e222d",
          borderBottom: "1px solid #2a2e39",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <button
            type="button"
            onClick={onBackToChart}
            style={{
              background: "#2a2e39",
              color: "#ffffff",
              border: "1px solid #363a45",
              borderRadius: "4px",
              padding: "5px 10px",
              fontSize: "12px",
              cursor: "pointer",
            }}
          >
            ← Chart
          </button>
          <h1 style={{ margin: 0, fontSize: "16px", fontWeight: 700 }}>
            Pro Coin Screener &amp; Daily BTC Bias
          </h1>
          <span
            style={{
              fontSize: "11px",
              color: "#9598a1",
              border: "1px solid #363a45",
              borderRadius: "4px",
              padding: "2px 6px",
            }}
          >
            Analysis only, not financial advice.
          </span>
          <span
            style={{
              fontSize: "11px",
              color: "#f7a600",
              background: "rgba(247, 166, 0, 0.12)",
              border: "1px solid rgba(247, 166, 0, 0.35)",
              borderRadius: "4px",
              padding: "2px 6px",
              fontWeight: 600,
            }}
          >
            Experimental — strategy not verified out-of-sample
          </span>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              fontSize: "12px",
              color: "#d1d4dc",
            }}
          >
            <span style={{ color: "#9598a1" }}>Profile</span>
            <select
              value={profile}
              onChange={(e) => {
                if (isStrategyProfileName(e.target.value)) {
                  setProfile(e.target.value);
                }
              }}
              style={{
                background: "#131722",
                color: "#d1d4dc",
                border: "1px solid #363a45",
                borderRadius: "4px",
                padding: "3px 6px",
                fontSize: "12px",
              }}
            >
              {STRATEGY_PROFILE_NAMES.map((name) => (
                <option key={name} value={name}>
                  {STRATEGY_PROFILES[name].label}
                </option>
              ))}
            </select>
          </label>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              fontSize: "12px",
              color: "#d1d4dc",
              cursor: "pointer",
            }}
            title="Exclude Binance TradFi equities, ETFs, commodities, and FX perps"
          >
            <input
              type="checkbox"
              checked={cryptoOnly}
              onChange={(e) => {
                setCryptoOnly(e.target.checked);
              }}
            />
            <span>Crypto Only</span>
          </label>
          <label style={{ fontSize: "12px", color: "#9598a1" }}>
            Min 24h Vol:{" "}
            <select
              value={minVolume}
              onChange={(e) => {
                setMinVolume(Number(e.target.value));
              }}
              style={{
                background: "#131722",
                color: "#d1d4dc",
                border: "1px solid #363a45",
                borderRadius: "4px",
                padding: "3px 6px",
                fontSize: "12px",
              }}
            >
              <option value={10_000_000}>$10M+</option>
              <option value={20_000_000}>$20M+</option>
              <option value={50_000_000}>$50M+</option>
              <option value={100_000_000}>$100M+</option>
              <option value={250_000_000}>$250M+</option>
            </select>
          </label>
          <label style={{ fontSize: "12px", color: "#9598a1" }}>
            Max Coins:{" "}
            <select
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
              }}
              style={{
                background: "#131722",
                color: "#d1d4dc",
                border: "1px solid #363a45",
                borderRadius: "4px",
                padding: "3px 6px",
                fontSize: "12px",
              }}
            >
              <option value={18}>18</option>
              <option value={25}>25</option>
              <option value={40}>40</option>
              <option value={55}>55</option>
            </select>
          </label>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const raw = watchlistInput.trim().toUpperCase();
              if (!raw || watchlistBusy) return;
              const sym = raw.endsWith("USDT") ? raw : `${raw}USDT`;
              const next = watchlist.includes(sym) ? watchlist : [...watchlist, sym];
              setWatchlistBusy(true);
              setErrorMsg(null);
              void updateScannerWatchlist(next)
                .then((updated) => {
                  setWatchlist(updated);
                  setWatchlistInput("");
                  return loadBiasAndScreener(false);
                })
                .catch((err: unknown) => {
                  setErrorMsg(
                    err instanceof Error ? err.message : "Failed to update watchlist"
                  );
                })
                .finally(() => {
                  setWatchlistBusy(false);
                });
            }}
            style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
          >
            <input
              type="text"
              value={watchlistInput}
              onChange={(e) => {
                setWatchlistInput(e.target.value);
              }}
              placeholder="Pin coin (e.g. SUI)"
              style={{
                width: "120px",
                background: "#131722",
                color: "#f0f3fa",
                border: "1px solid #363a45",
                borderRadius: "4px",
                padding: "3px 6px",
                fontSize: "12px",
              }}
            />
            <button
              type="submit"
              disabled={watchlistBusy || !watchlistInput.trim()}
              style={{
                background: "#2a2e39",
                color: "#f0f3fa",
                border: "1px solid #363a45",
                borderRadius: "4px",
                padding: "3px 8px",
                fontSize: "12px",
                cursor: "pointer",
              }}
            >
              + Pin
            </button>
          </form>
          <button
            type="button"
            onClick={() => {
              void loadBiasAndScreener(true);
            }}
            disabled={screenerLoading}
            style={{
              background: "#2962ff",
              color: "#ffffff",
              border: "none",
              borderRadius: "4px",
              padding: "5px 12px",
              fontSize: "12px",
              fontWeight: 600,
              cursor: screenerLoading ? "wait" : "pointer",
            }}
          >
            {screenerLoading ? "Scanning…" : "Rescan Market"}
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          style={{
            margin: "10px 16px 0",
            padding: "8px 12px",
            background: "rgba(239, 83, 80, 0.14)",
            border: "1px solid #ef5350",
            borderRadius: "4px",
            fontSize: "12px",
            color: "#ef9a9a",
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* Daily BTC Bias Card */}
      <section
        style={{
          flexShrink: 0,
          margin: "12px 16px 0",
          padding: "12px 14px",
          background: "#1e222d",
          border: `1px solid ${biasColors.border}`,
          borderRadius: "6px",
          display: "flex",
          flexDirection: "column",
          gap: "8px",
        }}
        aria-label="Daily BTC Macro Bias"
      >
        {biasLoading && !todayBias ? (
          <span style={{ fontSize: "12px", color: "#9598a1" }}>
            Computing Daily BTC Bias…
          </span>
        ) : todayBias ? (
          <>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
              }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "12px" }}>
                <div
                  style={{
                    background: biasColors.bg,
                    color: biasColors.fg,
                    border: `1px solid ${biasColors.border}`,
                    borderRadius: "4px",
                    padding: "4px 10px",
                    fontSize: "13px",
                    fontWeight: 700,
                  }}
                >
                  BTC BIAS: {todayBias.bias}
                </div>
                <div style={{ fontSize: "12px" }}>
                  <strong>Day:</strong> {todayBias.dayKey} UTC ·{" "}
                  <strong>BTC:</strong> {fmtPrice(todayBias.btcPrice)} ·{" "}
                  <strong>1D:</strong> {todayBias.d1Trend} ·{" "}
                  <strong>4h:</strong> {todayBias.h4Trend}
                </div>
                <div style={{ fontSize: "11px", color: "#9598a1" }}>
                  PWH {fmtPrice(todayBias.prevWeekHigh)} / PWL{" "}
                  {fmtPrice(todayBias.prevWeekLow)} | PMH{" "}
                  {fmtPrice(todayBias.prevMonthHigh)} / PML{" "}
                  {fmtPrice(todayBias.prevMonthLow)}
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
                {biasData && biasData.history.length > 0 && (
                  <div style={{ display: "flex", gap: "4px", fontSize: "10px" }}>
                    {biasData.history.slice(0, 7).map((h) => (
                      <span
                        key={h.dayKey}
                        style={{
                          padding: "2px 5px",
                          borderRadius: "3px",
                          border: "1px solid #363a45",
                          color:
                            h.bias === "BUY"
                              ? "#26a69a"
                              : h.bias === "SELL"
                                ? "#ef5350"
                                : "#f7a600",
                        }}
                        title={h.reasons.join("\n")}
                      >
                        {h.dayKey.slice(5)}: {h.bias}
                      </span>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  disabled={biasLoading || !authStatus.authenticated}
                  onClick={() => {
                    void handleRefreshBias();
                  }}
                  title={
                    authStatus.authenticated
                      ? "Force recompute Daily BTC Bias (owner only)"
                      : "Sign in as Owner to force refresh"
                  }
                  style={{
                    background: "#2a2e39",
                    color: authStatus.authenticated ? "#d1d4dc" : "#6b7280",
                    border: "1px solid #363a45",
                    borderRadius: "4px",
                    padding: "4px 9px",
                    fontSize: "11px",
                    cursor: authStatus.authenticated ? "pointer" : "not-allowed",
                  }}
                >
                  Refresh Bias
                </button>
              </div>
            </div>

            {btcWarning?.active && btcWarning.message && (
              <div
                role="alert"
                style={{
                  background: "rgba(247, 166, 0, 0.16)",
                  border: "1px solid #f7a600",
                  borderRadius: "4px",
                  padding: "6px 10px",
                  fontSize: "12px",
                  color: "#ffd580",
                  fontWeight: 600,
                }}
              >
                ⚠ Intraday Caution: {btcWarning.message}
              </div>
            )}
          </>
        ) : null}
      </section>

      {/* Main Split: Screener Table + Coin Detail */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
          display: "grid",
          gridTemplateColumns: "minmax(500px, 1.35fr) minmax(380px, 1fr)",
          gap: "12px",
          padding: "12px 16px 16px",
          alignItems: "stretch",
        }}
      >
        {/* Left: Screener Table */}
        <section
          style={{
            background: "#1e222d",
            border: "1px solid #2a2e39",
            borderRadius: "6px",
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
            minHeight: 0,
          }}
        >
          <div
            style={{
              flexShrink: 0,
              padding: "10px 12px",
              borderBottom: "1px solid #2a2e39",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              fontSize: "12px",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "8px",
                flexWrap: "wrap",
              }}
            >
              <strong>
                3-Bucket Smart Universe (Profile:{" "}
                {STRATEGY_PROFILES[screenerData?.profile ?? profile].label})
              </strong>
              <span style={{ color: "#9598a1" }}>
                {screenerData
                  ? `${String(screenerData.scannedCount)} scanned / ${String(screenerData.universeSize)} qualified${
                      screenerData.bucketCounts
                        ? ` · Vol ${String(screenerData.bucketCounts.volume)} · Mov ${String(screenerData.bucketCounts.mover)} · Watch ${String(screenerData.bucketCounts.watchlist)}`
                        : ""
                    }`
                  : "Loading…"}
              </span>
            </div>
            {watchlist.length > 0 && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: "6px",
                  fontSize: "11px",
                }}
              >
                <span style={{ color: "#9598a1" }}>Pinned:</span>
                {watchlist.map((sym) => (
                  <span
                    key={sym}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      padding: "1px 6px",
                      borderRadius: "4px",
                      background: "rgba(247, 166, 0, 0.14)",
                      border: "1px solid rgba(247, 166, 0, 0.35)",
                      color: "#f7a600",
                    }}
                  >
                    <span>{sym}</span>
                    <button
                      type="button"
                      disabled={watchlistBusy}
                      onClick={() => {
                        setWatchlistBusy(true);
                        setErrorMsg(null);
                        const next = watchlist.filter((s) => s !== sym);
                        void updateScannerWatchlist(next)
                          .then((updated) => {
                            setWatchlist(updated);
                            return loadBiasAndScreener(false);
                          })
                          .catch((err: unknown) => {
                            setErrorMsg(
                              err instanceof Error
                                ? err.message
                                : "Failed to update watchlist"
                            );
                          })
                          .finally(() => {
                            setWatchlistBusy(false);
                          });
                      }}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "#f7a600",
                        cursor: "pointer",
                        padding: 0,
                        fontSize: "11px",
                        lineHeight: 1,
                      }}
                      title={`Unpin ${sym}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              overflowX: "auto",
            }}
          >
            <table
              style={{
                width: "100%",
                borderCollapse: "collapse",
                fontSize: "12px",
                textAlign: "left",
              }}
            >
              <thead
                style={{
                  position: "sticky",
                  top: 0,
                  zIndex: 2,
                  background: "#1e222d",
                }}
              >
                <tr
                  style={{
                    borderBottom: "1px solid #2a2e39",
                    color: "#9598a1",
                    fontSize: "11px",
                  }}
                >
                  <th style={{ padding: "8px 10px" }}>Symbol</th>
                  <th style={{ padding: "8px 8px" }}>Price</th>
                  <th style={{ padding: "8px 8px" }}>24h %</th>
                  <th style={{ padding: "8px 8px" }}>RS/BTC</th>
                  <th style={{ padding: "8px 8px" }}>24h Vol</th>
                  <th style={{ padding: "8px 8px" }}>Funding</th>
                  <th style={{ padding: "8px 8px" }}>1D / 4h</th>
                  <th style={{ padding: "8px 8px" }}>Score</th>
                  <th style={{ padding: "8px 10px" }}>Live / Watch</th>
                </tr>
              </thead>
              <tbody>
                {screenerData?.coins.map((coin: ScreenerCoinRow) => {
                  const isSel = coin.symbol === selectedSymbol;
                  return (
                    <tr
                      key={coin.symbol}
                      onClick={() => {
                        setSelectedSymbol(coin.symbol);
                      }}
                      style={{
                        borderBottom: "1px solid #232733",
                        background: isSel
                          ? "rgba(41, 98, 255, 0.16)"
                          : "transparent",
                        cursor: "pointer",
                      }}
                    >
                      <td style={{ padding: "8px 10px", fontWeight: 700 }}>
                        <div style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                          <span>{coin.symbol}</span>
                          <span
                            title={`Buckets: ${coin.buckets.join(", ")}`}
                            style={{
                              fontSize: "10px",
                              fontWeight: 600,
                              padding: "1px 4px",
                              borderRadius: "3px",
                              textTransform: "uppercase",
                              ...bucketBadgeStyle(coin.bucket),
                            }}
                          >
                            {coin.bucket === "volume"
                              ? "VOL"
                              : coin.bucket === "mover"
                                ? "MOVER"
                                : "WATCH"}
                          </span>
                        </div>
                      </td>
                      <td style={{ padding: "8px 8px" }}>
                        {fmtPrice(coin.lastPrice)}
                      </td>
                      <td
                        style={{
                          padding: "8px 8px",
                          color:
                            coin.priceChangePercent >= 0
                              ? "#26a69a"
                              : "#ef5350",
                        }}
                      >
                        {coin.priceChangePercent >= 0 ? "+" : ""}
                        {coin.priceChangePercent.toFixed(2)}%
                      </td>
                      <td
                        style={{
                          padding: "8px 8px",
                          color: coin.rsVsBtc >= 0 ? "#26a69a" : "#ef5350",
                        }}
                      >
                        {coin.rsVsBtc >= 0 ? "+" : ""}
                        {coin.rsVsBtc.toFixed(2)}%
                      </td>
                      <td style={{ padding: "8px 8px", color: "#9598a1" }}>
                        {fmtUsd(coin.quoteVolume)}
                      </td>
                      <td
                        style={{
                          padding: "8px 8px",
                          color: coin.fundingExtreme ? "#ef5350" : "#d1d4dc",
                        }}
                      >
                        {(coin.fundingRate * 100).toFixed(3)}%
                      </td>
                      <td style={{ padding: "8px 8px", fontSize: "11px" }}>
                        {coin.d1Trend}/{coin.h4Trend}
                      </td>
                      <td style={{ padding: "8px 8px", fontWeight: 700 }}>
                        {coin.screenerScore}
                      </td>
                      <td style={{ padding: "8px 10px" }}>
                        {coin.hasLiveSetup && coin.bestSetupDirection ? (
                          <span
                            style={{
                              padding: "2px 6px",
                              borderRadius: "3px",
                              fontSize: "10px",
                              fontWeight: 700,
                              background:
                                coin.bestSetupDirection === "long"
                                  ? "rgba(38, 166, 154, 0.2)"
                                  : "rgba(239, 83, 80, 0.2)",
                              color:
                                coin.bestSetupDirection === "long"
                                  ? "#26a69a"
                                  : "#ef5350",
                            }}
                          >
                            {coin.bestSetupDirection.toUpperCase()} ·{" "}
                            {coin.bestSetupScore ?? ""}
                          </span>
                        ) : coin.watchPlanCount > 0 && coin.nearestWatchDirection ? (
                          <span
                            style={{
                              padding: "2px 6px",
                              borderRadius: "3px",
                              fontSize: "10px",
                              fontWeight: 700,
                              background: "rgba(247, 166, 0, 0.16)",
                              color: "#f7a600",
                            }}
                          >
                            WATCH {coin.nearestWatchDirection.toUpperCase()} ·{" "}
                            {coin.nearestWatchDistancePct !== null
                              ? `${coin.nearestWatchDistancePct.toFixed(1)}%`
                              : ""}
                          </span>
                        ) : (
                          <span style={{ color: "#6b7280", fontSize: "11px" }}>
                            —
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!screenerLoading && (screenerData?.coins.length ?? 0) === 0 && (
                  <tr>
                    <td
                      colSpan={9}
                      style={{
                        padding: "16px",
                        textAlign: "center",
                        color: "#9598a1",
                      }}
                    >
                      No pairs matched current screener thresholds.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right: Deep Coin Detail Panel */}
        <section
          style={{
            background: "#1e222d",
            border: "1px solid #2a2e39",
            borderRadius: "6px",
            padding: "12px",
            display: "flex",
            flexDirection: "column",
            gap: "10px",
            minHeight: 0,
            maxHeight: "100%",
            overflowY: "auto",
          }}
        >
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              borderBottom: "1px solid #2a2e39",
              paddingBottom: "8px",
            }}
          >
            <div>
              <h2 style={{ margin: 0, fontSize: "15px" }}>
                {selectedSymbol}{" "}
                {detailData && (
                  <span
                    style={{ fontWeight: 400, color: "#9598a1", fontSize: "13px" }}
                  >
                    @ {fmtPrice(detailData.lastPrice)}
                  </span>
                )}
              </h2>
              {detailData && (
                <div style={{ fontSize: "11px", color: "#9598a1", marginTop: "3px" }}>
                  1D: <strong>{detailData.mtfTrends.d1}</strong> | 4h:{" "}
                  <strong>{detailData.mtfTrends.h4}</strong> | 1h:{" "}
                  <strong>{detailData.mtfTrends.h1}</strong> | 15m:{" "}
                  <strong>{detailData.mtfTrends.m15}</strong>
                </div>
              )}
            </div>

            <div style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                onClick={() => {
                  handleOpenManualChart(selectedSymbol);
                }}
                style={{
                  background: "#2a2e39",
                  color: "#d1d4dc",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "4px 8px",
                  fontSize: "11px",
                  cursor: "pointer",
                }}
              >
                Open Manual Chart
              </button>
              <button
                type="button"
                disabled={!detailData}
                onClick={() => {
                  void handleCopySnapshot();
                }}
                style={{
                  background: copiedSnapshot ? "#26a69a" : "#2962ff",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "4px",
                  padding: "4px 9px",
                  fontSize: "11px",
                  fontWeight: 600,
                  cursor: detailData ? "pointer" : "default",
                }}
              >
                {copiedSnapshot ? "Copied!" : "Copy AI Snapshot"}
              </button>
            </div>
          </div>

          <div style={{ display: "flex", gap: "6px" }}>
            {(
              [
                {
                  id: "entries",
                  label: `Entries & Watch (${String(totalEntriesCount)})`,
                },
                { id: "scenarios", label: "If-Then Scenario Map" },
                { id: "snapshot", label: "AI Snapshot" },
              ] as const satisfies readonly { id: DetailTab; label: string }[]
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setDetailTab(t.id);
                }}
                style={{
                  padding: "5px 10px",
                  fontSize: "11px",
                  borderRadius: "4px",
                  border: `1px solid ${detailTab === t.id ? "#2962ff" : "#363a45"}`,
                  background:
                    detailTab === t.id ? "rgba(41, 98, 255, 0.2)" : "#131722",
                  color: detailTab === t.id ? "#ffffff" : "#9598a1",
                  cursor: "pointer",
                }}
              >
                {t.label}
              </button>
            ))}
          </div>

          {detailLoading && (
            <div style={{ fontSize: "12px", color: "#9598a1", padding: "12px 0" }}>
              Loading multi-timeframe analysis for {selectedSymbol}…
            </div>
          )}
          {detailErr && (
            <div style={{ fontSize: "12px", color: "#ef5350" }}>{detailErr}</div>
          )}

          {!detailLoading && detailData && detailTab === "entries" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              {/* Section 1: Confirmed Live Entries */}
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div
                  style={{
                    fontSize: "11px",
                    fontWeight: 700,
                    color: "#9598a1",
                    display: "flex",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: "6px",
                  }}
                >
                  <span>
                    CONFIRMED LIVE ENTRIES ({String(visibleLiveEntries.length)} · Profile:{" "}
                    {STRATEGY_PROFILES[detailData.profile ?? profile].label})
                  </span>
                  <span
                    style={{
                      fontSize: "10px",
                      color: "#f7a600",
                      background: "rgba(247, 166, 0, 0.12)",
                      border: "1px solid rgba(247, 166, 0, 0.35)",
                      borderRadius: "3px",
                      padding: "1px 5px",
                      fontWeight: 600,
                    }}
                  >
                    Experimental — strategy not verified out-of-sample
                  </span>
                </div>
                {visibleLiveEntries.length === 0 ? (
                  <div
                    style={{
                      fontSize: "12px",
                      color: "#9598a1",
                      padding: "10px",
                      background: "#131722",
                      borderRadius: "4px",
                      border: "1px solid #2a2e39",
                    }}
                  >
                    No active/pending confirmed Swing (4h/1h) or MTF Scalp (15m)
                    triggers right now.
                  </div>
                ) : (
                  visibleLiveEntries.map((entry) => {
                    const s = entry.setup;
                    const isLong = s.direction === "long";
                    const chase = chaseBadgeStyle(entry);
                    return (
                      <div
                        key={entry.id}
                        style={{
                          background: "#131722",
                          border: "1px solid #2a2e39",
                          borderRadius: "5px",
                          padding: "10px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "6px",
                          fontSize: "12px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: "6px",
                          }}
                        >
                          <div>
                            <span
                              style={{
                                fontWeight: 700,
                                color: isLong ? "#26a69a" : "#ef5350",
                              }}
                            >
                              {s.direction.toUpperCase()}
                            </span>{" "}
                            · <strong>{entry.category}</strong> [{entry.sourceTf}]
                          </div>
                          <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                            <span
                              style={{
                                fontSize: "10px",
                                padding: "2px 6px",
                                borderRadius: "3px",
                                background: chase.bg,
                                color: chase.fg,
                                fontWeight: 700,
                              }}
                            >
                              {chase.label}
                            </span>
                            <span
                              style={{
                                fontSize: "10px",
                                padding: "2px 6px",
                                borderRadius: "3px",
                                background:
                                  entry.riskTier === "full"
                                    ? "rgba(38, 166, 154, 0.16)"
                                    : "rgba(247, 166, 0, 0.16)",
                                color:
                                  entry.riskTier === "full" ? "#26a69a" : "#f7a600",
                                fontWeight: 600,
                              }}
                            >
                              {entry.riskTier === "full"
                                ? "Full (1x)"
                                : "Half (0.5x)"}{" "}
                              · {s.score}
                            </span>
                            {(() => {
                              const g = entry.grade ?? classifySetupGrade(s);
                              const gs = gradeBadgeStyle(g);
                              return (
                                <span
                                  style={{
                                    fontSize: "10px",
                                    padding: "2px 6px",
                                    borderRadius: "3px",
                                    background: gs.bg,
                                    color: gs.fg,
                                    fontWeight: 700,
                                  }}
                                >
                                  {gs.label}
                                </span>
                              );
                            })()}
                          </div>
                        </div>

                        <div style={{ fontSize: "11px", color: "#d1d4dc" }}>
                          Entry (reference) — fills at next open:{" "}
                          <strong>{fmtPrice(s.effectiveEntry)}</strong> | SL:{" "}
                          <strong style={{ color: "#ef5350" }}>
                            {fmtPrice(s.stopLoss)}
                          </strong>{" "}
                          | TP1:{" "}
                          <strong style={{ color: "#26a69a" }}>
                            {fmtPrice(s.tp1)}
                          </strong>{" "}
                          ({s.rewardRisk.toFixed(2)}R)
                        </div>
                        <div style={{ fontSize: "10px", color: "#9598a1" }}>
                          Displayed R:R is computed from the reference entry.
                        </div>

                        <div style={{ fontSize: "11px", color: "#9598a1" }}>
                          {s.reasonsLine}
                        </div>

                        {entry.warnings.length > 0 && (
                          <div
                            style={{
                              fontSize: "11px",
                              color: "#f7a600",
                              background: "rgba(247, 166, 0, 0.1)",
                              padding: "4px 6px",
                              borderRadius: "3px",
                            }}
                          >
                            {entry.warnings.join(" | ")}
                          </div>
                        )}

                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: "6px",
                            fontSize: "10px",
                            color: "#9598a1",
                          }}
                        >
                          {entry.inspectArtifacts.confirmations.map((c) => (
                            <span
                              key={c.id}
                              style={{
                                color: c.passed ? "#26a69a" : "#6b7280",
                              }}
                            >
                              {c.passed ? "✓" : "○"} {c.label}
                            </span>
                          ))}
                        </div>

                        <div
                          style={{
                            display: "flex",
                            justifyContent: "flex-end",
                            gap: "6px",
                          }}
                        >
                          <button
                            type="button"
                            disabled={entry.chaseStatus === "running_late"}
                            title={
                              entry.chaseStatus === "running_late"
                                ? "Already moved >=35% toward TP1 — late to chase retroactively"
                                : undefined
                            }
                            onClick={() => {
                              void handleTrackLiveEntry(entry);
                            }}
                            style={{
                              background: trackedIds.has(entry.id)
                                ? "#26a69a"
                                : entry.chaseStatus === "running_late"
                                  ? "rgba(149, 152, 161, 0.12)"
                                  : "rgba(38, 166, 154, 0.16)",
                              color: trackedIds.has(entry.id)
                                ? "#ffffff"
                                : entry.chaseStatus === "running_late"
                                  ? "#9598a1"
                                  : "#26a69a",
                              border:
                                entry.chaseStatus === "running_late"
                                  ? "1px solid #363a45"
                                  : "1px solid #26a69a",
                              borderRadius: "4px",
                              padding: "4px 10px",
                              fontSize: "11px",
                              fontWeight: 600,
                              cursor:
                                entry.chaseStatus === "running_late"
                                  ? "not-allowed"
                                  : "pointer",
                            }}
                          >
                            {trackedIds.has(entry.id)
                              ? "Tracked ✓"
                              : "Track Paper"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              handleInspectEntry(entry);
                            }}
                            style={{
                              background: "#2962ff",
                              color: "#ffffff",
                              border: "none",
                              borderRadius: "4px",
                              padding: "4px 10px",
                              fontSize: "11px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            Inspect on Chart
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Section 2: Pre-Entry Watch Plans (Upcoming Limits 1-3) */}
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, color: "#9598a1" }}>
                  PRE-ENTRY WATCH PLANS (UPCOMING LIMITS 1–3) (
                  {String(detailData.watchPlans.length)})
                </div>
                {detailData.watchPlans.length === 0 ? (
                  <div
                    style={{
                      fontSize: "12px",
                      color: "#9598a1",
                      padding: "10px",
                      background: "#131722",
                      borderRadius: "4px",
                      border: "1px solid #2a2e39",
                    }}
                  >
                    No untouched high-R:R limit zones within 0.25%–12% right now.
                  </div>
                ) : (
                  detailData.watchPlans.map((plan) => {
                    const isLong = plan.direction === "long";
                    const isApproaching = plan.status === "approaching";
                    return (
                      <div
                        key={plan.id}
                        style={{
                          background: "#131722",
                          border: `1px solid ${isApproaching ? "#f7a600" : "#2a2e39"}`,
                          borderRadius: "5px",
                          padding: "10px",
                          display: "flex",
                          flexDirection: "column",
                          gap: "6px",
                          fontSize: "12px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: "6px",
                          }}
                        >
                          <div>
                            <span
                              style={{
                                fontWeight: 700,
                                color: isLong ? "#26a69a" : "#ef5350",
                              }}
                            >
                              {plan.direction.toUpperCase()}
                            </span>{" "}
                            · <strong>{plan.zoneLabel}</strong>
                          </div>
                          <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
                            <span
                              style={{
                                fontSize: "10px",
                                padding: "2px 6px",
                                borderRadius: "3px",
                                background: isApproaching
                                  ? "rgba(247, 166, 0, 0.2)"
                                  : "rgba(149, 152, 161, 0.16)",
                                color: isApproaching ? "#f7a600" : "#9598a1",
                                fontWeight: 700,
                              }}
                            >
                              {isApproaching ? "APPROACHING" : "WATCHING"} ·{" "}
                              {plan.distancePct.toFixed(2)}% away
                            </span>
                            <span
                              style={{
                                fontSize: "10px",
                                padding: "2px 6px",
                                borderRadius: "3px",
                                background:
                                  plan.riskTier === "full"
                                    ? "rgba(38, 166, 154, 0.16)"
                                    : "rgba(247, 166, 0, 0.16)",
                                color:
                                  plan.riskTier === "full" ? "#26a69a" : "#f7a600",
                                fontWeight: 600,
                              }}
                            >
                              {plan.riskTier === "full"
                                ? "Full (1x)"
                                : "Half (0.5x)"}{" "}
                              · {plan.score}
                            </span>
                            {(() => {
                              const g =
                                plan.grade ??
                                classifySetupGrade({
                                  score: plan.score,
                                  htfAligned:
                                    plan.inspectArtifacts.confirmations.find(
                                      (c) => c.id === "htf"
                                    )?.passed ?? false,
                                  family: "poi_rejection",
                                });
                              const gs = gradeBadgeStyle(g);
                              return (
                                <span
                                  style={{
                                    fontSize: "10px",
                                    padding: "2px 6px",
                                    borderRadius: "3px",
                                    background: gs.bg,
                                    color: gs.fg,
                                    fontWeight: 700,
                                  }}
                                >
                                  {gs.label}
                                </span>
                              );
                            })()}
                          </div>
                        </div>

                        <div style={{ fontSize: "11px", color: "#d1d4dc" }}>
                          Entry 1 (0.5R): <strong>{fmtPrice(plan.entry1)}</strong> |
                          Zone 2 DCA (0.5R):{" "}
                          <strong>{fmtPrice(plan.zone2Entry)}</strong> | Fixed Hard SL:{" "}
                          <strong style={{ color: "#ef5350" }}>
                            {fmtPrice(plan.stopLoss)}
                          </strong>
                        </div>
                        <div style={{ fontSize: "11px", color: "#d1d4dc" }}>
                          TP1:{" "}
                          <strong style={{ color: "#26a69a" }}>
                            {fmtPrice(plan.tp1)}
                          </strong>
                          {plan.tp2 !== null ? (
                            <>
                              {" "}
                              | TP2:{" "}
                              <strong style={{ color: "#26a69a" }}>
                                {fmtPrice(plan.tp2)}
                              </strong>
                            </>
                          ) : null}{" "}
                          ({plan.rewardRisk.toFixed(2)}R)
                        </div>

                        {plan.warnings.length > 0 && (
                          <div
                            style={{
                              fontSize: "11px",
                              color: "#f7a600",
                              background: "rgba(247, 166, 0, 0.1)",
                              padding: "4px 6px",
                              borderRadius: "3px",
                            }}
                          >
                            {plan.warnings.join(" | ")}
                          </div>
                        )}

                        <details style={{ fontSize: "11px", color: "#9598a1" }}>
                          <summary style={{ cursor: "pointer" }}>
                            Auto-Cancel Rules ({String(plan.cancelRules.length)})
                          </summary>
                          <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
                            {plan.cancelRules.map((r, i) => (
                              <li key={i}>{r}</li>
                            ))}
                          </ul>
                        </details>

                        <div
                          style={{
                            display: "flex",
                            justifyContent: "flex-end",
                            gap: "6px",
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              void handleTrackWatchPlan(plan);
                            }}
                            style={{
                              background: trackedIds.has(plan.id)
                                ? "#26a69a"
                                : "rgba(38, 166, 154, 0.16)",
                              color: trackedIds.has(plan.id)
                                ? "#ffffff"
                                : "#26a69a",
                              border: "1px solid #26a69a",
                              borderRadius: "4px",
                              padding: "4px 10px",
                              fontSize: "11px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            {trackedIds.has(plan.id)
                              ? "Tracked ✓"
                              : "Track Paper"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              handleInspectWatchPlan(plan);
                            }}
                            style={{
                              background: "#2962ff",
                              color: "#ffffff",
                              border: "none",
                              borderRadius: "4px",
                              padding: "4px 10px",
                              fontSize: "11px",
                              fontWeight: 600,
                              cursor: "pointer",
                            }}
                          >
                            Inspect on Chart
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {!detailLoading && detailData && detailTab === "scenarios" && (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
              {detailData.scenarioMap.bullishScenario && (
                <div
                  style={{
                    background: "rgba(38, 166, 154, 0.08)",
                    border: "1px solid #26a69a",
                    borderRadius: "5px",
                    padding: "8px 10px",
                  }}
                >
                  <strong style={{ color: "#26a69a" }}>IF Bullish Pullback:</strong>{" "}
                  {detailData.scenarioMap.bullishScenario.condition} at{" "}
                  <strong>{detailData.scenarioMap.bullishScenario.zoneLabel}</strong> (
                  {fmtPrice(detailData.scenarioMap.bullishScenario.zoneLow)} -{" "}
                  {fmtPrice(detailData.scenarioMap.bullishScenario.zoneHigh)}) → Target{" "}
                  <strong>{detailData.scenarioMap.bullishScenario.targetLabel}</strong> (
                  {fmtPrice(detailData.scenarioMap.bullishScenario.targetPrice)}) | Inv{" "}
                  {fmtPrice(detailData.scenarioMap.bullishScenario.invalidation)}
                </div>
              )}

              {detailData.scenarioMap.bearishScenario && (
                <div
                  style={{
                    background: "rgba(239, 83, 80, 0.08)",
                    border: "1px solid #ef5350",
                    borderRadius: "5px",
                    padding: "8px 10px",
                  }}
                >
                  <strong style={{ color: "#ef5350" }}>IF Bearish Retest:</strong>{" "}
                  {detailData.scenarioMap.bearishScenario.condition} at{" "}
                  <strong>{detailData.scenarioMap.bearishScenario.zoneLabel}</strong> (
                  {fmtPrice(detailData.scenarioMap.bearishScenario.zoneLow)} -{" "}
                  {fmtPrice(detailData.scenarioMap.bearishScenario.zoneHigh)}) → Target{" "}
                  <strong>{detailData.scenarioMap.bearishScenario.targetLabel}</strong> (
                  {fmtPrice(detailData.scenarioMap.bearishScenario.targetPrice)}) | Inv{" "}
                  {fmtPrice(detailData.scenarioMap.bearishScenario.invalidation)}
                </div>
              )}

              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "8px",
                }}
              >
                <div
                  style={{
                    background: "#131722",
                    border: "1px solid #2a2e39",
                    borderRadius: "4px",
                    padding: "8px",
                  }}
                >
                  <div style={{ fontWeight: 700, color: "#26a69a", marginBottom: "4px" }}>
                    Upside Magnets
                  </div>
                  {detailData.scenarioMap.upsideMagnets.map((m, idx) => (
                    <div key={`${m.label}-${String(idx)}`} style={{ fontSize: "11px" }}>
                      {m.label}: {fmtPrice(m.price)} (+{m.distancePct.toFixed(2)}%)
                    </div>
                  ))}
                </div>
                <div
                  style={{
                    background: "#131722",
                    border: "1px solid #2a2e39",
                    borderRadius: "4px",
                    padding: "8px",
                  }}
                >
                  <div style={{ fontWeight: 700, color: "#ef5350", marginBottom: "4px" }}>
                    Downside Magnets
                  </div>
                  {detailData.scenarioMap.downsideMagnets.map((m, idx) => (
                    <div key={`${m.label}-${String(idx)}`} style={{ fontSize: "11px" }}>
                      {m.label}: {fmtPrice(m.price)} ({m.distancePct.toFixed(2)}%)
                    </div>
                  ))}
                </div>
              </div>

              {detailData.scenarioMap.invalidationLevel !== null && (
                <div style={{ fontSize: "11px", color: "#9598a1" }}>
                  Macro 1D Structural Invalidation:{" "}
                  <strong>{fmtPrice(detailData.scenarioMap.invalidationLevel)}</strong>
                </div>
              )}
            </div>
          )}

          {!detailLoading && detailData && detailTab === "snapshot" && (
            <pre
              style={{
                margin: 0,
                padding: "10px",
                background: "#131722",
                border: "1px solid #2a2e39",
                borderRadius: "4px",
                fontSize: "11px",
                whiteSpace: "pre-wrap",
                color: "#d1d4dc",
                maxHeight: "420px",
                overflowY: "auto",
              }}
            >
              {detailData.aiSnapshot}
            </pre>
          )}
        </section>
      </div>
    </div>
  );
}
