import { useCallback, useEffect, useState } from "react";
import {
  createBotKey,
  deleteTrackedTrade,
  evaluateTrackedTrades,
  fetchBotKeys,
  fetchTrades,
  revokeBotKey,
  runTradeAction,
  type BotApiKeyMetadata,
} from "../lib/api.js";
import { useChartStore } from "../store/useChartStore.js";
import type { JournalStats, TrackedTrade } from "@trading-app/engine";

interface TradesViewProps {
  readonly onBackToChart: () => void;
  readonly onOpenGuide?: () => void;
}

type TradesTab = "open" | "history";

function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 10) return v.toFixed(3);
  return v.toFixed(4);
}

function fmtR(val: number): string {
  const sign = val >= 0 ? "+" : "";
  return `${sign}${val.toFixed(2)}R`;
}

function statusPillStyle(status: TrackedTrade["status"]): {
  bg: string;
  fg: string;
} {
  if (status === "active") {
    return { bg: "rgba(38, 166, 154, 0.2)", fg: "#26a69a" };
  }
  if (status === "pending") {
    return { bg: "rgba(41, 98, 255, 0.2)", fg: "#70a2ff" };
  }
  if (status === "closed") {
    return { bg: "rgba(149, 152, 161, 0.16)", fg: "#d1d4dc" };
  }
  return { bg: "rgba(247, 166, 0, 0.16)", fg: "#f7a600" };
}

export function TradesView({ onBackToChart, onOpenGuide }: TradesViewProps) {
  const authStatus = useChartStore((s) => s.authStatus);
  const setSymbol = useChartStore((s) => s.setSymbol);
  const setTimeframe = useChartStore((s) => s.setTimeframe);
  const exitInspectMode = useChartStore((s) => s.exitInspectMode);

  const [trades, setTrades] = useState<readonly TrackedTrade[]>([]);
  const [stats, setStats] = useState<JournalStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [evaluating, setEvaluating] = useState(false);
  const [tab, setTab] = useState<TradesTab>("open");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [keysModalOpen, setKeysModalOpen] = useState(false);
  const [botKeys, setBotKeys] = useState<readonly BotApiKeyMetadata[]>([]);
  const [keysLoading, setKeysLoading] = useState(false);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [newKeyName, setNewKeyName] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdPlainKey, setCreatedPlainKey] = useState<string | null>(null);
  const [copiedHint, setCopiedHint] = useState<string | null>(null);

  const loadBotKeys = useCallback(async () => {
    setKeysLoading(true);
    setKeysError(null);
    try {
      const list = await fetchBotKeys();
      setBotKeys(list);
    } catch (err: unknown) {
      setKeysError(
        err instanceof Error ? err.message : "Failed to load bot API keys"
      );
    } finally {
      setKeysLoading(false);
    }
  }, []);

  const handleOpenKeysModal = () => {
    setKeysModalOpen(true);
    setCreatedPlainKey(null);
    setCopiedHint(null);
    if (authStatus.authenticated) {
      void loadBotKeys();
    }
  };

  const handleCreateKey = async () => {
    const trimmed = newKeyName.trim();
    if (!trimmed) {
      setKeysError("Enter a label for the new API key");
      return;
    }
    setCreatingKey(true);
    setKeysError(null);
    setCopiedHint(null);
    try {
      const res = await createBotKey(trimmed);
      setCreatedPlainKey(res.plainKey);
      setNewKeyName("");
      await loadBotKeys();
    } catch (err: unknown) {
      setKeysError(
        err instanceof Error ? err.message : "Failed to generate API key"
      );
    } finally {
      setCreatingKey(false);
    }
  };

  const handleRevokeKey = async (id: string) => {
    setKeysError(null);
    try {
      await revokeBotKey(id);
      await loadBotKeys();
    } catch (err: unknown) {
      setKeysError(
        err instanceof Error ? err.message : "Failed to revoke API key"
      );
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedHint(label);
    } catch {
      setKeysError("Clipboard unavailable — copy the value manually");
    }
  };

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setErrorMsg(null);
    try {
      const data = await fetchTrades(signal);
      setTrades(data.trades);
      setStats(data.stats);
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setErrorMsg(err instanceof Error ? err.message : "Failed to load trades");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => {
      controller.abort();
    };
  }, [refresh]);

  const handleEvaluateNow = async () => {
    setErrorMsg(null);
    setEvaluating(true);
    try {
      const res = await evaluateTrackedTrades();
      setTrades(res.trades);
      setStats(res.stats);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to evaluate tracked trades"
      );
    } finally {
      setEvaluating(false);
    }
  };

  const handleAction = async (
    trade: TrackedTrade,
    action: "cancel" | "move_be" | "skip_zone2" | "close_now"
  ) => {
    setErrorMsg(null);
    let closePrice: number | undefined;
    if (action === "close_now" && trade.status === "active") {
      const raw = window.prompt(
        `Enter manual exit price for ${trade.symbol} (leave default for breakeven/entry):`,
        String(trade.effectiveEntry)
      );
      if (raw === null) return;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setErrorMsg("Close price must be a positive number");
        return;
      }
      closePrice = parsed;
    }

    try {
      await runTradeAction(trade.id, action, closePrice);
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Trade action failed");
    }
  };

  const handleDelete = async (id: string) => {
    setErrorMsg(null);
    try {
      await deleteTrackedTrade(id);
      await refresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to delete trade");
    }
  };

  const handleOpenChart = (trade: TrackedTrade) => {
    exitInspectMode();
    setSymbol(trade.symbol);
    setTimeframe(trade.timeframe);
    onBackToChart();
  };

  const openList = trades.filter(
    (t) => t.status === "active" || t.status === "pending"
  );
  const historyList = trades.filter(
    (t) => t.status !== "active" && t.status !== "pending"
  );
  const shown = tab === "open" ? openList : historyList;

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
            24/7 Server Paper &amp; Trade Monitor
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
            Analysis &amp; tracking only, not financial advice.
          </span>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <button
            type="button"
            onClick={handleOpenKeysModal}
            title="Manage self-service Bot API keys for WhatsApp / Telegram / polling scripts"
            style={{
              background: "#2a2e39",
              color: "#d1d4dc",
              border: "1px solid #363a45",
              borderRadius: "4px",
              padding: "5px 12px",
              fontSize: "12px",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            API Keys
          </button>
          <button
            type="button"
            disabled={evaluating || !authStatus.authenticated}
            onClick={() => {
              void handleEvaluateNow();
            }}
            title={
              authStatus.authenticated
                ? "Evaluate all active & pending trades against latest closed 15m/4h/1D bars"
                : "Sign in as Owner on the top bar to mutate trades"
            }
            style={{
              background: authStatus.authenticated ? "#2962ff" : "#2a2e39",
              color: authStatus.authenticated ? "#ffffff" : "#6b7280",
              border: "none",
              borderRadius: "4px",
              padding: "5px 12px",
              fontSize: "12px",
              fontWeight: 600,
              cursor:
                evaluating || !authStatus.authenticated
                  ? "not-allowed"
                  : "pointer",
            }}
          >
            {evaluating ? "Evaluating…" : "Evaluate Now"}
          </button>
        </div>
      </header>

      {/* Journal Stats Bar */}
      <section
        style={{
          flexShrink: 0,
          margin: "12px 16px 0",
          padding: "10px 14px",
          background: "#1e222d",
          border: "1px solid #2a2e39",
          borderRadius: "6px",
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))",
          gap: "10px",
          fontSize: "12px",
        }}
        aria-label="Trade Journal Statistics"
      >
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Active</div>
          <strong style={{ color: "#26a69a", fontSize: "15px" }}>
            {stats?.active ?? 0}
          </strong>
        </div>
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Pending</div>
          <strong style={{ color: "#70a2ff", fontSize: "15px" }}>
            {stats?.pending ?? 0}
          </strong>
        </div>
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Win Rate</div>
          <strong style={{ fontSize: "15px" }}>
            {stats ? `${(stats.winRate * 100).toFixed(1)}%` : "0.0%"}
          </strong>
        </div>
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Avg R</div>
          <strong
            style={{
              fontSize: "15px",
              color: (stats?.avgR ?? 0) >= 0 ? "#26a69a" : "#ef5350",
            }}
          >
            {stats ? fmtR(stats.avgR) : "+0.00R"}
          </strong>
        </div>
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Profit Factor</div>
          <strong style={{ fontSize: "15px" }}>
            {stats
              ? Number.isFinite(stats.profitFactor)
                ? stats.profitFactor.toFixed(2)
                : stats.winRate > 0
                  ? "n/a, no losses"
                  : "0.00"
              : "0.00"}
          </strong>
        </div>
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Total R</div>
          <strong
            style={{
              fontSize: "15px",
              color: (stats?.totalR ?? 0) >= 0 ? "#26a69a" : "#ef5350",
            }}
          >
            {stats ? fmtR(stats.totalR) : "+0.00R"}
          </strong>
        </div>
        <div>
          <div style={{ fontSize: "11px", color: "#9598a1" }}>Max DD</div>
          <strong style={{ color: "#ef5350", fontSize: "15px" }}>
            {stats ? `${stats.maxDrawdown.toFixed(2)}R` : "0.00R"}
          </strong>
        </div>
        {stats && (
          <div
            style={{
              display: "flex",
              gap: "8px",
              flexWrap: "wrap",
              alignItems: "center",
              marginLeft: "auto",
            }}
          >
            {(["A+", "A", "B"] as const).map((grade) => {
              const g = stats.byGrade[grade];
              const pfLabel =
                g.profitFactor === null
                  ? "n/a"
                  : Number.isFinite(g.profitFactor)
                    ? g.profitFactor.toFixed(2)
                    : "0.00";
              return (
                <div
                  key={grade}
                  style={{
                    fontSize: "11px",
                    padding: "4px 8px",
                    borderRadius: "4px",
                    background: "rgba(42, 46, 57, 0.7)",
                    border: "1px solid #2a2e39",
                  }}
                >
                  <strong>
                    {grade === "B" ? "B (lower confidence)" : `Grade ${grade}`}
                  </strong>
                  : {String(g.count)} | {(g.winRate * 100).toFixed(0)}% |{" "}
                  {fmtR(g.netExpectancy)} | PF {pfLabel}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {errorMsg && (
        <div
          style={{
            flexShrink: 0,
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

      {/* Tabs + Scrollable Trades List */}
      <div
        style={{
          flexShrink: 0,
          display: "flex",
          gap: "8px",
          padding: "12px 16px 0",
        }}
      >
        <button
          type="button"
          onClick={() => {
            setTab("open");
          }}
          style={{
            padding: "5px 12px",
            fontSize: "12px",
            borderRadius: "4px",
            border: `1px solid ${tab === "open" ? "#2962ff" : "#363a45"}`,
            background:
              tab === "open" ? "rgba(41, 98, 255, 0.2)" : "#1e222d",
            color: tab === "open" ? "#ffffff" : "#9598a1",
            cursor: "pointer",
          }}
        >
          Active &amp; Pending ({String(openList.length)})
        </button>
        <button
          type="button"
          onClick={() => {
            setTab("history");
          }}
          style={{
            padding: "5px 12px",
            fontSize: "12px",
            borderRadius: "4px",
            border: `1px solid ${tab === "history" ? "#2962ff" : "#363a45"}`,
            background:
              tab === "history" ? "rgba(41, 98, 255, 0.2)" : "#1e222d",
            color: tab === "history" ? "#ffffff" : "#9598a1",
            cursor: "pointer",
          }}
        >
          History ({String(historyList.length)})
        </button>
      </div>

      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "12px 16px 16px",
          display: "flex",
          flexDirection: "column",
          gap: "10px",
        }}
      >
        {loading && (
          <div style={{ fontSize: "12px", color: "#9598a1" }}>
            Loading tracked trades…
          </div>
        )}

        {!loading && shown.length === 0 && (
          <div
            style={{
              background: "#1e222d",
              border: "1px solid #2a2e39",
              borderRadius: "6px",
              padding: "18px",
              fontSize: "12px",
              color: "#9598a1",
            }}
          >
            {tab === "open"
              ? "No active or pending trades. Click 'Track Paper' in Scanner or 'Track Trade' on a chart Position tool."
              : "No closed, cancelled, or expired trades recorded yet."}
          </div>
        )}

        {shown.map((trade) => {
          const isLong = trade.direction === "long";
          const pill = statusPillStyle(trade.status);
          const isOpen =
            trade.status === "active" || trade.status === "pending";
          return (
            <article
              key={trade.id}
              style={{
                background: "#1e222d",
                border: "1px solid #2a2e39",
                borderRadius: "6px",
                padding: "12px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                fontSize: "12px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  <strong style={{ fontSize: "14px" }}>{trade.symbol}</strong>
                  <span>[{trade.timeframe}]</span>
                  <span
                    style={{
                      fontWeight: 700,
                      color: isLong ? "#26a69a" : "#ef5350",
                    }}
                  >
                    {trade.direction.toUpperCase()}
                  </span>
                  <span
                    style={{
                      padding: "2px 6px",
                      borderRadius: "3px",
                      fontSize: "10px",
                      fontWeight: 700,
                      background: pill.bg,
                      color: pill.fg,
                    }}
                  >
                    {trade.status.toUpperCase()}
                  </span>
                  <span style={{ fontSize: "11px", color: "#9598a1" }}>
                    {trade.source} · {trade.riskMultiplier === 1 ? "Full (1x)" : "Half (0.5x)"}
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <span>
                    Realized:{" "}
                    <strong
                      style={{
                        color:
                          trade.realizedR >= 0 ? "#26a69a" : "#ef5350",
                      }}
                    >
                      {fmtR(trade.realizedR)}
                    </strong>
                  </span>
                  {trade.status === "active" && (
                    <span>
                      Unrealized:{" "}
                      <strong
                        style={{
                          color:
                            trade.unrealizedR >= 0 ? "#26a69a" : "#ef5350",
                        }}
                      >
                        {fmtR(trade.unrealizedR)}
                      </strong>
                    </span>
                  )}
                  <span style={{ color: "#9598a1", fontSize: "11px" }}>
                    Rem: {String(trade.remainingPct)}%
                  </span>
                </div>
              </div>

              <div style={{ fontSize: "11px", color: "#d1d4dc" }}>
                Entry 1: <strong>{fmtPrice(trade.entry1)}</strong>
                {trade.zone2Entry !== null ? (
                  <>
                    {" "}
                    | Zone 2: <strong>{fmtPrice(trade.zone2Entry)}</strong> (
                    {trade.zone2Filled
                      ? "Filled"
                      : trade.zone2Skipped
                        ? "Skipped"
                        : "Waiting"}
                    )
                  </>
                ) : null}{" "}
                | Avg Entry: <strong>{fmtPrice(trade.effectiveEntry)}</strong> |
                SL:{" "}
                <strong style={{ color: "#ef5350" }}>
                  {fmtPrice(trade.currentStopLoss)}
                </strong>{" "}
                | TP1:{" "}
                <strong style={{ color: "#26a69a" }}>
                  {fmtPrice(trade.tp1)}
                </strong>
                {trade.tp1Hit ? " ✓" : ""}
                {trade.tp2 !== null ? (
                  <>
                    {" "}
                    | TP2:{" "}
                    <strong style={{ color: "#26a69a" }}>
                      {fmtPrice(trade.tp2)}
                    </strong>
                    {trade.tp2Hit ? " ✓" : ""}
                  </>
                ) : null}
              </div>

              {trade.closeReason && (
                <div style={{ fontSize: "11px", color: "#9598a1" }}>
                  Close Reason: <strong>{trade.closeReason}</strong>
                </div>
              )}

              {trade.alerts.length > 0 && (
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                  {trade.alerts.map((a, idx) => (
                    <span
                      key={`${a.code}-${String(idx)}`}
                      style={{
                        fontSize: "10px",
                        padding: "2px 6px",
                        borderRadius: "3px",
                        background:
                          a.severity === "danger"
                            ? "rgba(239, 83, 80, 0.16)"
                            : a.severity === "warn"
                              ? "rgba(247, 166, 0, 0.16)"
                              : "rgba(38, 166, 154, 0.14)",
                        color:
                          a.severity === "danger"
                            ? "#ef5350"
                            : a.severity === "warn"
                              ? "#f7a600"
                              : "#26a69a",
                      }}
                      title={a.message}
                    >
                      {a.code}: {a.message}
                    </span>
                  ))}
                </div>
              )}

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  justifyContent: "flex-end",
                  gap: "6px",
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    handleOpenChart(trade);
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
                  Open Chart
                </button>

                {isOpen && authStatus.authenticated && (
                  <>
                    {trade.status === "active" && (
                      <button
                        type="button"
                        onClick={() => {
                          void handleAction(trade, "move_be");
                        }}
                        style={{
                          background: "#2a2e39",
                          color: "#26a69a",
                          border: "1px solid #26a69a",
                          borderRadius: "4px",
                          padding: "4px 8px",
                          fontSize: "11px",
                          cursor: "pointer",
                        }}
                      >
                        Move SL → BE
                      </button>
                    )}

                    {trade.zone2Entry !== null &&
                      !trade.zone2Filled &&
                      !trade.zone2Skipped && (
                        <button
                          type="button"
                          onClick={() => {
                            void handleAction(trade, "skip_zone2");
                          }}
                          style={{
                            background: "#2a2e39",
                            color: "#f7a600",
                            border: "1px solid #f7a600",
                            borderRadius: "4px",
                            padding: "4px 8px",
                            fontSize: "11px",
                            cursor: "pointer",
                          }}
                        >
                          Skip Zone 2
                        </button>
                      )}

                    <button
                      type="button"
                      onClick={() => {
                        void handleAction(
                          trade,
                          trade.status === "pending" ? "cancel" : "close_now"
                        );
                      }}
                      style={{
                        background: "rgba(239, 83, 80, 0.16)",
                        color: "#ef5350",
                        border: "1px solid #ef5350",
                        borderRadius: "4px",
                        padding: "4px 8px",
                        fontSize: "11px",
                        cursor: "pointer",
                      }}
                    >
                      {trade.status === "pending" ? "Cancel" : "Close Now"}
                    </button>
                  </>
                )}

                {authStatus.authenticated && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleDelete(trade.id);
                    }}
                    style={{
                      background: "#2a2e39",
                      color: "#9598a1",
                      border: "1px solid #363a45",
                      borderRadius: "4px",
                      padding: "4px 8px",
                      fontSize: "11px",
                      cursor: "pointer",
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {keysModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Bot API Keys"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            background: "rgba(10, 12, 18, 0.78)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: "680px",
              maxHeight: "88vh",
              overflowY: "auto",
              background: "#1e222d",
              border: "1px solid #363a45",
              borderRadius: "8px",
              padding: "16px",
              display: "flex",
              flexDirection: "column",
              gap: "12px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: "12px",
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>
                  Bot API Keys (`/api/bot/*`)
                </h2>
                <div style={{ fontSize: "11px", color: "#9598a1", marginTop: "2px" }}>
                  Authenticate external WhatsApp/Telegram bots via `x-bot-key` or `Authorization: Bearer`.{" "}
                  <a
                    href="/guide"
                    onClick={(e) => {
                      if (onOpenGuide) {
                        e.preventDefault();
                        setKeysModalOpen(false);
                        onOpenGuide();
                      }
                    }}
                    style={{
                      color: "#70a2ff",
                      textDecoration: "underline",
                      fontWeight: 600,
                      marginLeft: "4px",
                    }}
                  >
                    Open Full Bot API Guide →
                  </a>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setKeysModalOpen(false);
                }}
                style={{
                  background: "#2a2e39",
                  color: "#d1d4dc",
                  border: "1px solid #363a45",
                  borderRadius: "4px",
                  padding: "4px 10px",
                  fontSize: "12px",
                  cursor: "pointer",
                }}
              >
                Close
              </button>
            </div>

            {!authStatus.authenticated ? (
              <div
                style={{
                  padding: "12px",
                  background: "#131722",
                  border: "1px solid #2a2e39",
                  borderRadius: "6px",
                  fontSize: "12px",
                  color: "#f7a600",
                }}
              >
                Sign in as Owner on the Chart top bar to create, view, or revoke bot API keys.
              </div>
            ) : (
              <>
                <div style={{ display: "flex", gap: "8px" }}>
                  <input
                    type="text"
                    value={newKeyName}
                    onChange={(e) => {
                      setNewKeyName(e.target.value);
                    }}
                    placeholder="Key label (e.g. WhatsApp VPS Bot)"
                    style={{
                      flex: 1,
                      background: "#131722",
                      color: "#d1d4dc",
                      border: "1px solid #363a45",
                      borderRadius: "4px",
                      padding: "6px 10px",
                      fontSize: "12px",
                    }}
                  />
                  <button
                    type="button"
                    disabled={creatingKey}
                    onClick={() => {
                      void handleCreateKey();
                    }}
                    style={{
                      background: "#2962ff",
                      color: "#ffffff",
                      border: "none",
                      borderRadius: "4px",
                      padding: "6px 14px",
                      fontSize: "12px",
                      fontWeight: 600,
                      cursor: creatingKey ? "not-allowed" : "pointer",
                    }}
                  >
                    {creatingKey ? "Generating…" : "Generate Key"}
                  </button>
                </div>

                {keysError && (
                  <div
                    style={{
                      padding: "8px 10px",
                      background: "rgba(239, 83, 80, 0.14)",
                      border: "1px solid #ef5350",
                      borderRadius: "4px",
                      fontSize: "12px",
                      color: "#ef5350",
                    }}
                  >
                    {keysError}
                  </div>
                )}

                {createdPlainKey && (
                  <div
                    style={{
                      padding: "12px",
                      background: "rgba(38, 166, 154, 0.1)",
                      border: "1px solid #26a69a",
                      borderRadius: "6px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "8px",
                    }}
                  >
                    <div style={{ fontSize: "12px", fontWeight: 700, color: "#26a69a" }}>
                      Copy this key now — it will never be shown again:
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        background: "#131722",
                        padding: "6px 8px",
                        borderRadius: "4px",
                        border: "1px solid #2a2e39",
                      }}
                    >
                      <code
                        style={{
                          flex: 1,
                          fontSize: "11px",
                          wordBreak: "break-all",
                          color: "#ffffff",
                        }}
                      >
                        {createdPlainKey}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void handleCopyText(createdPlainKey, "Copied API key");
                        }}
                        style={{
                          background: "#2962ff",
                          color: "#ffffff",
                          border: "none",
                          borderRadius: "4px",
                          padding: "4px 8px",
                          fontSize: "11px",
                          cursor: "pointer",
                        }}
                      >
                        Copy Key
                      </button>
                    </div>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "8px",
                        background: "#131722",
                        padding: "6px 8px",
                        borderRadius: "4px",
                        border: "1px solid #2a2e39",
                      }}
                    >
                      <code
                        style={{
                          flex: 1,
                          fontSize: "11px",
                          wordBreak: "break-all",
                          color: "#9598a1",
                        }}
                      >
                        {`curl -s -H "x-bot-key: ${createdPlainKey}" "${window.location.origin}/api/bot/events?afterId=0"`}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          void handleCopyText(
                            `curl -s -H "x-bot-key: ${createdPlainKey}" "${window.location.origin}/api/bot/events?afterId=0"`,
                            "Copied polling command"
                          );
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
                        Copy Poll Curl
                      </button>
                    </div>
                    {copiedHint && (
                      <div style={{ fontSize: "11px", color: "#26a69a" }}>
                        {copiedHint}
                      </div>
                    )}
                  </div>
                )}

                <div
                  style={{
                    border: "1px solid #2a2e39",
                    borderRadius: "6px",
                    overflow: "hidden",
                  }}
                >
                  {keysLoading ? (
                    <div style={{ padding: "12px", fontSize: "12px", color: "#9598a1" }}>
                      Loading bot keys…
                    </div>
                  ) : botKeys.length === 0 ? (
                    <div style={{ padding: "12px", fontSize: "12px", color: "#9598a1" }}>
                      No bot API keys created yet.
                    </div>
                  ) : (
                    botKeys.map((k) => (
                      <div
                        key={k.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: "12px",
                          padding: "8px 12px",
                          borderBottom: "1px solid #2a2e39",
                          background: "#131722",
                        }}
                      >
                        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                          <div style={{ fontSize: "12px", fontWeight: 600 }}>
                            {k.name}{" "}
                            <span style={{ color: "#9598a1", fontWeight: 400 }}>
                              ({k.keyPrefix})
                            </span>
                          </div>
                          <div style={{ fontSize: "11px", color: "#9598a1" }}>
                            Created {new Date(k.createdAt).toLocaleString()}
                            {k.lastUsedAt !== null
                              ? ` · Last used ${new Date(k.lastUsedAt).toLocaleString()}`
                              : " · Never used"}
                          </div>
                        </div>
                        {k.revokedAt !== null ? (
                          <span
                            style={{
                              fontSize: "11px",
                              color: "#ef5350",
                              border: "1px solid #ef5350",
                              borderRadius: "4px",
                              padding: "2px 6px",
                            }}
                          >
                            Revoked
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              void handleRevokeKey(k.id);
                            }}
                            style={{
                              background: "rgba(239, 83, 80, 0.16)",
                              color: "#ef5350",
                              border: "1px solid #ef5350",
                              borderRadius: "4px",
                              padding: "4px 8px",
                              fontSize: "11px",
                              cursor: "pointer",
                            }}
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
