import type {
  BacktestParams,
  BacktestSuiteResult,
  Candle,
  MatrixComparisonRow,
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
  readonly baselineParams?: Partial<BacktestParams>;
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

export interface BacktestMatrixApiRequest {
  readonly symbols?: readonly string[];
  readonly timeframes?: readonly Timeframe[];
  readonly candleLimit?: number;
  readonly preset?: "default" | "phase93" | "phase93b";
}

export interface BacktestMatrixApiResponse {
  readonly feeRatePerSide: number;
  readonly slippageRatePerSide: number;
  readonly rows: readonly MatrixComparisonRow[];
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

export async function runServerBacktestMatrix(
  request: BacktestMatrixApiRequest = {},
  signal?: AbortSignal
): Promise<BacktestMatrixApiResponse> {
  const resp = await fetch("/api/backtest/matrix", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  const body = (await resp.json()) as Partial<BacktestMatrixApiResponse> & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      body.error ?? `Matrix backtest failed (${String(resp.status)})`
    );
  }
  return body as BacktestMatrixApiResponse;
}

export interface DerivativesSnapshot {
  readonly symbol: string;
  readonly markPrice: number;
  readonly indexPrice: number;
  readonly fundingRate: number;
  readonly nextFundingTime: number;
  readonly fundingExtreme: boolean;
  readonly openInterest: number;
  readonly openInterestValue: number | null;
  readonly oiChange1hPct: number | null;
  readonly oiChange24hPct: number | null;
  readonly fetchedAt: number;
}

export async function fetchDerivatives(
  symbol: string,
  signal?: AbortSignal
): Promise<DerivativesSnapshot> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/derivatives?${params.toString()}`, { signal });
  if (!resp.ok) {
    throw new Error(`Failed to fetch derivatives (${String(resp.status)})`);
  }
  return (await resp.json()) as DerivativesSnapshot;
}
