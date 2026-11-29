import { create } from "zustand";
import { isTimeframe, type Timeframe } from "@trading-app/engine";
import type { ConnectionStatus, SymbolInfo } from "../types.js";

const STORAGE_KEY = "trading-app:settings:v1";

interface PersistedSettings {
  symbol: string;
  timeframe: Timeframe;
  logScale: boolean;
  autoScale: boolean;
}

const DEFAULT_SETTINGS: PersistedSettings = {
  symbol: "BTCUSDT",
  timeframe: "15m",
  logScale: false,
  autoScale: true,
};

function loadPersistedSettings(): PersistedSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PersistedSettings>;
    return {
      symbol:
        typeof parsed.symbol === "string" && parsed.symbol.length > 0
          ? parsed.symbol.toUpperCase()
          : DEFAULT_SETTINGS.symbol,
      timeframe:
        typeof parsed.timeframe === "string" && isTimeframe(parsed.timeframe)
          ? parsed.timeframe
          : DEFAULT_SETTINGS.timeframe,
      logScale:
        typeof parsed.logScale === "boolean"
          ? parsed.logScale
          : DEFAULT_SETTINGS.logScale,
      autoScale:
        typeof parsed.autoScale === "boolean"
          ? parsed.autoScale
          : DEFAULT_SETTINGS.autoScale,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function savePersistedSettings(settings: PersistedSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

interface ChartState extends PersistedSettings {
  symbols: readonly SymbolInfo[];
  symbolsLoading: boolean;
  symbolsError: string | null;
  connectionStatus: ConnectionStatus;
  serverTimeOffsetMs: number;
  setSymbol: (symbol: string) => void;
  setTimeframe: (timeframe: Timeframe) => void;
  toggleLogScale: () => void;
  toggleAutoScale: () => void;
  setSymbols: (symbols: readonly SymbolInfo[]) => void;
  setSymbolsLoading: (loading: boolean) => void;
  setSymbolsError: (error: string | null) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setServerTimeOffsetMs: (offsetMs: number) => void;
}

const initial = loadPersistedSettings();

export const useChartStore = create<ChartState>((set, get) => ({
  ...initial,
  symbols: [],
  symbolsLoading: true,
  symbolsError: null,
  connectionStatus: "connecting",
  serverTimeOffsetMs: 0,

  setSymbol: (symbol) => {
    const nextSymbol = symbol.toUpperCase();
    set({ symbol: nextSymbol });
    const { timeframe, logScale, autoScale } = get();
    savePersistedSettings({ symbol: nextSymbol, timeframe, logScale, autoScale });
  },

  setTimeframe: (timeframe) => {
    set({ timeframe });
    const { symbol, logScale, autoScale } = get();
    savePersistedSettings({ symbol, timeframe, logScale, autoScale });
  },

  toggleLogScale: () => {
    const next = !get().logScale;
    set({ logScale: next });
    const { symbol, timeframe, autoScale } = get();
    savePersistedSettings({ symbol, timeframe, logScale: next, autoScale });
  },

  toggleAutoScale: () => {
    const next = !get().autoScale;
    set({ autoScale: next });
    const { symbol, timeframe, logScale } = get();
    savePersistedSettings({ symbol, timeframe, logScale, autoScale: next });
  },

  setSymbols: (symbols) => {
    set({ symbols });
  },
  setSymbolsLoading: (symbolsLoading) => {
    set({ symbolsLoading });
  },
  setSymbolsError: (symbolsError) => {
    set({ symbolsError });
  },
  setConnectionStatus: (connectionStatus) => {
    set({ connectionStatus });
  },
  setServerTimeOffsetMs: (serverTimeOffsetMs) => {
    set({ serverTimeOffsetMs });
  },
}));
