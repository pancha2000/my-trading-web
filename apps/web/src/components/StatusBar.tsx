import { useEffect, useState } from "react";
import { formatUtcClock } from "../lib/candles.js";
import { useChartStore } from "../store/useChartStore.js";

const STATUS_LABELS = {
  connecting: "Connecting",
  live: "Live",
  stale: "Stale / Reconnecting",
  reconnecting: "Reconnecting",
  error: "Error",
} as const;

export function StatusBar() {
  const connectionStatus = useChartStore((s) => s.connectionStatus);
  const serverTimeOffsetMs = useChartStore((s) => s.serverTimeOffsetMs);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, []);

  return (
    <footer className="tv-statusbar">
      <div className="tv-status-left">
        <span className={`tv-status-dot is-${connectionStatus}`} />
        <span className="tv-status-text">{STATUS_LABELS[connectionStatus]}</span>
        <span className="tv-status-exchange">Binance USDT-M Futures</span>
      </div>
      <div className="tv-status-right">
        <span className="tv-clock">
          {formatUtcClock(nowMs + serverTimeOffsetMs)}
        </span>
      </div>
    </footer>
  );
}
