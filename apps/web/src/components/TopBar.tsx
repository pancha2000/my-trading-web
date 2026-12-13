import { useEffect, useMemo, useRef, useState } from "react";
import { TIMEFRAMES, type Timeframe } from "@trading-app/engine";
import { useChartStore } from "../store/useChartStore.js";

function formatTimeframeLabel(tf: Timeframe): string {
  return tf === "1d" ? "1D" : tf;
}

export interface TopBarProps {
  readonly onOpenScanner?: () => void;
  readonly onOpenTrades?: () => void;
  readonly onOpenGuide?: () => void;
  readonly onOpenReplay?: () => void;
  readonly onOpenBacktest?: () => void;
}

export function TopBar({
  onOpenScanner,
  onOpenTrades,
  onOpenGuide,
  onOpenReplay,
  onOpenBacktest,
}: TopBarProps) {
  const symbol = useChartStore((s) => s.symbol);
  const timeframe = useChartStore((s) => s.timeframe);
  const logScale = useChartStore((s) => s.logScale);
  const autoScale = useChartStore((s) => s.autoScale);
  const symbols = useChartStore((s) => s.symbols);
  const symbolsLoading = useChartStore((s) => s.symbolsLoading);
  const setSymbol = useChartStore((s) => s.setSymbol);
  const setTimeframe = useChartStore((s) => s.setTimeframe);
  const toggleLogScale = useChartStore((s) => s.toggleLogScale);
  const toggleAutoScale = useChartStore((s) => s.toggleAutoScale);
  const authStatus = useChartStore((s) => s.authStatus);
  const loginOwner = useChartStore((s) => s.loginOwner);
  const logoutOwner = useChartStore((s) => s.logoutOwner);

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [passwordInput, setPasswordInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filteredSymbols = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q) return symbols.slice(0, 120);
    const startsWith: typeof symbols[number][] = [];
    const includes: typeof symbols[number][] = [];
    for (const item of symbols) {
      if (item.symbol.startsWith(q) || item.baseAsset.startsWith(q)) {
        startsWith.push(item);
      } else if (item.symbol.includes(q)) {
        includes.push(item);
      }
    }
    return [...startsWith, ...includes].slice(0, 120);
  }, [query, symbols]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, dropdownOpen]);

  useEffect(() => {
    if (!dropdownOpen) return;
    inputRef.current?.focus();

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setDropdownOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    return () => {
      window.removeEventListener("mousedown", handleClickOutside);
    };
  }, [dropdownOpen]);

  const selectSymbol = (next: string) => {
    setSymbol(next);
    setDropdownOpen(false);
    setQuery("");
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      setDropdownOpen(false);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) =>
        filteredSymbols.length === 0
          ? 0
          : Math.min(prev + 1, filteredSymbols.length - 1)
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const chosen = filteredSymbols[activeIndex];
      if (chosen) {
        selectSymbol(chosen.symbol);
      }
    }
  };

  return (
    <header className="tv-topbar">
      <div className="tv-symbol-picker" ref={containerRef}>
        <button
          type="button"
          className="tv-symbol-btn"
          onClick={() => {
            setDropdownOpen((open) => !open);
          }}
          title="Search Binance USDT-M Perpetual symbols"
        >
          <span className="tv-symbol-name">{symbol}</span>
          <span className="tv-symbol-badge">PERP</span>
          <span className="tv-caret">▾</span>
        </button>

        {dropdownOpen && (
          <div className="tv-symbol-dropdown" role="listbox">
            <div className="tv-symbol-search-wrap">
              <input
                ref={inputRef}
                type="text"
                className="tv-symbol-search-input"
                placeholder="Search symbol (e.g. BTC, ETH, SOL)..."
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                }}
                onKeyDown={handleKeyDown}
              />
            </div>
            <div className="tv-symbol-list">
              {symbolsLoading && symbols.length === 0 ? (
                <div className="tv-symbol-empty">Loading USDT-M symbols...</div>
              ) : filteredSymbols.length === 0 ? (
                <div className="tv-symbol-empty">No matching USDT perpetuals</div>
              ) : (
                filteredSymbols.map((item, idx) => (
                  <button
                    key={item.symbol}
                    type="button"
                    className={`tv-symbol-option ${
                      idx === activeIndex ? "is-active" : ""
                    } ${item.symbol === symbol ? "is-selected" : ""}`}
                    onClick={() => {
                      selectSymbol(item.symbol);
                    }}
                    onMouseEnter={() => {
                      setActiveIndex(idx);
                    }}
                  >
                    <span className="tv-opt-main">
                      <span className="tv-opt-sym">{item.symbol}</span>
                      <span className="tv-opt-base">{item.baseAsset}/USDT</span>
                    </span>
                    <span className="tv-opt-meta">tick {item.tickSize}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      <div className="tv-divider" />

      <nav className="tv-timeframes" aria-label="Timeframes">
        {TIMEFRAMES.map((tf) => (
          <button
            key={tf}
            type="button"
            className={`tv-tf-btn ${tf === timeframe ? "is-active" : ""}`}
            onClick={() => {
              setTimeframe(tf);
            }}
          >
            {formatTimeframeLabel(tf)}
          </button>
        ))}
      </nav>

      <div className="tv-topbar-spacer" />

      <div className="tv-scale-controls">
        {onOpenScanner && (
          <a
            href="/scanner"
            className="tv-scale-btn tv-replay-link"
            onClick={(e) => {
              e.preventDefault();
              onOpenScanner();
            }}
            title="Open Pro Coin Screener & Daily BTC Bias"
          >
            Scanner
          </a>
        )}
        {onOpenTrades && (
          <a
            href="/trades"
            className="tv-scale-btn tv-replay-link"
            onClick={(e) => {
              e.preventDefault();
              onOpenTrades();
            }}
            title="Open Paper / Trade Monitor & Journal"
          >
            Trades
          </a>
        )}
        {onOpenGuide && (
          <a
            href="/guide"
            className="tv-scale-btn tv-replay-link"
            onClick={(e) => {
              e.preventDefault();
              onOpenGuide();
            }}
            title="Open Bot API & Strategy Documentation Guide"
          >
            Guide
          </a>
        )}
        {onOpenBacktest && (
          <a
            href="/dev/backtest"
            className="tv-scale-btn tv-replay-link"
            onClick={(e) => {
              e.preventDefault();
              onOpenBacktest();
            }}
            title="Open strategy backtest & parameter sweep"
          >
            Backtest
          </a>
        )}
        {onOpenReplay && (
          <a
            href="/dev/replay"
            className="tv-scale-btn tv-replay-link"
            onClick={(e) => {
              e.preventDefault();
              onOpenReplay();
            }}
            title="Open candle-by-candle replay debug view"
          >
            Replay
          </a>
        )}
        <button
          type="button"
          className={`tv-scale-btn ${logScale ? "is-active" : ""}`}
          onClick={toggleLogScale}
          title="Toggle Logarithmic Price Scale"
        >
          Log
        </button>
        <button
          type="button"
          className={`tv-scale-btn ${autoScale ? "is-active" : ""}`}
          onClick={toggleAutoScale}
          title="Toggle Auto Price Scale"
        >
          Auto
        </button>
        {authStatus.authRequired && (
          <button
            type="button"
            className={`tv-scale-btn ${authStatus.authenticated ? "is-active" : ""}`}
            style={
              authStatus.authenticated
                ? { color: "#26a69a", borderColor: "#26a69a" }
                : { color: "#ffb74d", borderColor: "#ffb74d" }
            }
            onClick={() => {
              if (authStatus.authenticated) {
                void logoutOwner();
              } else {
                setAuthError(null);
                setPasswordInput("");
                setAuthModalOpen(true);
              }
            }}
            title={
              authStatus.authenticated
                ? "Owner session unlocked (click to lock / sign out)"
                : "Owner Sign-in (required to pin/unpin levels)"
            }
          >
            {authStatus.authenticated ? "🔓 Owner" : "🔒 Sign in"}
          </button>
        )}
      </div>

      {authModalOpen && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.6)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 1000,
          }}
          role="dialog"
          aria-label="Owner Sign-in"
        >
          <form
            style={{
              background: "#1e222d",
              border: "1px solid #363a45",
              borderRadius: "6px",
              padding: "16px",
              width: "300px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              color: "#d1d4dc",
              fontSize: "12px",
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                setAuthSubmitting(true);
                setAuthError(null);
                const ok = await loginOwner(passwordInput);
                setAuthSubmitting(false);
                if (ok) {
                  setAuthModalOpen(false);
                  setPasswordInput("");
                } else {
                  setAuthError("Invalid owner password");
                }
              })();
            }}
          >
            <strong style={{ fontSize: "13px", color: "#f0f3fa" }}>
              Owner Sign-in
            </strong>
            <span style={{ fontSize: "11px", color: "#9598a1" }}>
              Enter the owner password to lock or modify pinned levels.
            </span>
            <input
              type="password"
              autoFocus
              value={passwordInput}
              onChange={(e) => {
                setPasswordInput(e.target.value);
              }}
              placeholder="Owner password"
              style={{
                background: "#131722",
                color: "#f0f3fa",
                border: "1px solid #363a45",
                borderRadius: "4px",
                padding: "6px 8px",
              }}
            />
            {authError && (
              <div style={{ color: "#ef5350", fontSize: "11px" }}>{authError}</div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
              <button
                type="button"
                className="tv-scale-btn"
                onClick={() => {
                  setAuthModalOpen(false);
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={authSubmitting}
                className="tv-scale-btn is-active"
                style={{ background: "#2962ff", color: "#ffffff", borderColor: "#2962ff" }}
              >
                {authSubmitting ? "Signing in…" : "Unlock"}
              </button>
            </div>
          </form>
        </div>
      )}
    </header>
  );
}
