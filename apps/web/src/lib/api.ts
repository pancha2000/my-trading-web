import type {
  BacktestSuiteResult,
  Candle,
  Timeframe,
  TradeEntryMode,
} from "@trading-app/engine";
import type { SymbolInfo } from "../types.js";

export interface BacktestApiRequest {
  readonly symbol: string;
  readonly interval: Timeframe;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly candleLimit?: number;
  readonly minRrValues?: readonly number[];
  readonly entryModes?: readonly TradeEntryMode[];
  readonly slAtrBuffers?: readonly number[];
  readonly requireHtfOptions?: readonly boolean[];
  readonly requireKillZoneOptions?: readonly boolean[];
  readonly dcaOptions?: readonly boolean[];
  readonly runWalkForward?: boolean;
}

export interface BacktestApiResponse extends BacktestSuiteResult {
  readonly symbol: string;
  readonly interval: Timeframe;
}

export async function fetchSymbols(signal?: AbortSignal): Promise<SymbolInfo[]> {
  const resp = await fetch("/api/symbols", { signal });
  if (!resp.ok) {
    throw new Error(`Failed to load symbols (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { symbols?: SymbolInfo[] };
  return Array.isArray(data.symbols) ? data.symbols : [];
}

export async function fetchKlines(
  symbol: string,
  interval: Timeframe,
  limit = 1500,
  endTimeMs?: number,
  signal?: AbortSignal
): Promise<Candle[]> {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(limit),
  });
  if (endTimeMs !== undefined) {
    params.set("endTime", String(endTimeMs));
  }
  const resp = await fetch(`/api/klines?${params.toString()}`, { signal });
  if (!resp.ok) {
    throw new Error(`Failed to load klines (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { candles?: Candle[] };
  return Array.isArray(data.candles) ? data.candles : [];
}

export async function fetchServerTime(signal?: AbortSignal): Promise<number> {
  const resp = await fetch("/api/time", { signal });
  if (!resp.ok) {
    throw new Error(`Failed to load server time (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { serverTime?: number };
  return typeof data.serverTime === "number" ? data.serverTime : Date.now();
}

export async function runServerBacktest(
  request: BacktestApiRequest,
  signal?: AbortSignal
): Promise<BacktestApiResponse> {
  const resp = await fetch("/api/backtest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  const body = (await resp.json()) as Partial<BacktestApiResponse> & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(body.error ?? `Backtest failed (${String(resp.status)})`);
  }
  return body as BacktestApiResponse;
}
