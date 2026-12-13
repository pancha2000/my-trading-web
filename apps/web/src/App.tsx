import { useEffect, useState } from "react";
import { fetchServerTime, fetchSymbols } from "./lib/api.js";
import { useChartStore } from "./store/useChartStore.js";
import { TopBar } from "./components/TopBar.js";
import { LeftRail } from "./components/LeftRail.js";
import { ChartCanvas } from "./components/ChartCanvas.js";
import { AnalysisPanel } from "./components/AnalysisPanel.js";
import { StatusBar } from "./components/StatusBar.js";
import { ReplayView } from "./components/ReplayView.js";
import { BacktestView } from "./components/BacktestView.js";
import { ScannerView } from "./components/ScannerView.js";
import { TradesView } from "./components/TradesView.js";
import { GuideView } from "./components/GuideView.js";

const SYMBOLS_REFRESH_MS = 60 * 60 * 1000;
const TIME_SYNC_MS = 60 * 1000;

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  const setSymbols = useChartStore((s) => s.setSymbols);
  const setSymbolsLoading = useChartStore((s) => s.setSymbolsLoading);
  const setSymbolsError = useChartStore((s) => s.setSymbolsError);
  const setServerTimeOffsetMs = useChartStore((s) => s.setServerTimeOffsetMs);
  const loadAuthStatus = useChartStore((s) => s.loadAuthStatus);

  useEffect(() => {
    const onPopState = () => {
      setPathname(window.location.pathname);
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  const navigate = (nextPath: string) => {
    if (window.location.pathname !== nextPath) {
      window.history.pushState(null, "", nextPath);
    }
    setPathname(nextPath);
  };

  useEffect(() => {
    let disposed = false;

    const loadSymbols = async () => {
      try {
        setSymbolsLoading(true);
        const list = await fetchSymbols();
        if (!disposed) {
          setSymbols(list);
          setSymbolsError(null);
        }
      } catch (err) {
        if (!disposed) {
          setSymbolsError(
            err instanceof Error ? err.message : "Failed to load symbols"
          );
        }
      } finally {
        if (!disposed) {
          setSymbolsLoading(false);
        }
      }
    };

    const syncServerTime = async () => {
      try {
        const before = Date.now();
        const serverMs = await fetchServerTime();
        const after = Date.now();
        const midpoint = Math.floor((before + after) / 2);
        if (!disposed) {
          setServerTimeOffsetMs(serverMs - midpoint);
        }
      } catch {
        // Keep previous offset if /api/time fails transiently.
      }
    };

    void loadSymbols();
    void syncServerTime();
    void loadAuthStatus();

    const symbolTimer = window.setInterval(() => {
      void loadSymbols();
    }, SYMBOLS_REFRESH_MS);

    const timeTimer = window.setInterval(() => {
      void syncServerTime();
    }, TIME_SYNC_MS);

    return () => {
      disposed = true;
      window.clearInterval(symbolTimer);
      window.clearInterval(timeTimer);
    };
  }, [
    setSymbols,
    setSymbolsLoading,
    setSymbolsError,
    setServerTimeOffsetMs,
    loadAuthStatus,
  ]);

  if (pathname === "/dev/replay") {
    return (
      <ReplayView
        onExitReplay={() => {
          navigate("/");
        }}
      />
    );
  }

  if (pathname === "/dev/backtest") {
    return (
      <BacktestView
        onExitBacktest={() => {
          navigate("/");
        }}
      />
    );
  }

  if (pathname === "/scanner") {
    return (
      <ScannerView
        onBackToChart={() => {
          navigate("/");
        }}
      />
    );
  }

  if (pathname === "/trades") {
    return (
      <TradesView
        onBackToChart={() => {
          navigate("/");
        }}
        onOpenGuide={() => {
          navigate("/guide");
        }}
      />
    );
  }

  if (pathname === "/guide") {
    return (
      <GuideView
        onBackToChart={() => {
          navigate("/");
        }}
        onOpenTrades={() => {
          navigate("/trades");
        }}
      />
    );
  }

  return (
    <div className="tv-shell">
      <TopBar
        onOpenScanner={() => {
          navigate("/scanner");
        }}
        onOpenTrades={() => {
          navigate("/trades");
        }}
        onOpenGuide={() => {
          navigate("/guide");
        }}
        onOpenReplay={() => {
          navigate("/dev/replay");
        }}
        onOpenBacktest={() => {
          navigate("/dev/backtest");
        }}
      />
      <main className="tv-workspace">
        <LeftRail />
        <ChartCanvas />
        <AnalysisPanel />
      </main>
      <StatusBar />
    </div>
  );
}
