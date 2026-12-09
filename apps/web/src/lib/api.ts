import type {
  BacktestParams,
  BacktestSuiteResult,
  Candle,
  MatrixComparisonRow,
  PinnedDirection,
  PinnedItem,
  PinnedItemKind,
  PinnedItemPayload,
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

export interface AuthStatusResponse {
  readonly authRequired: boolean;
  readonly authenticated: boolean;
}

export async function fetchAuthStatus(
  signal?: AbortSignal
): Promise<AuthStatusResponse> {
  const resp = await fetch("/api/auth/status", {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch auth status (${String(resp.status)})`);
  }
  return (await resp.json()) as AuthStatusResponse;
}

export async function loginOwner(password: string): Promise<boolean> {
  const resp = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ password }),
  });
  if (!resp.ok) {
    return false;
  }
  const data = (await resp.json()) as { authenticated?: boolean };
  return data.authenticated === true;
}

export async function logoutOwner(): Promise<AuthStatusResponse> {
  const resp = await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
  });
  if (!resp.ok) {
    throw new Error(`Logout failed (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { authenticated?: boolean };
  return {
    authRequired: data.authenticated === false,
    authenticated: data.authenticated === true,
  };
}

export interface PinUpsertInput {
  readonly id: string;
  readonly symbol: string;
  readonly sourceTf: Timeframe;
  readonly kind: PinnedItemKind;
  readonly label: string;
  readonly direction: PinnedDirection;
  readonly payload: PinnedItemPayload;
}

export async function fetchPins(
  symbol: string,
  signal?: AbortSignal
): Promise<PinnedItem[]> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/pins?${params.toString()}`, {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch pins (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { pins?: PinnedItem[] };
  return Array.isArray(data.pins) ? data.pins : [];
}

export async function upsertPin(input: PinUpsertInput): Promise<PinnedItem> {
  const resp = await fetch("/api/pins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = (await resp.json()) as { pin?: PinnedItem; error?: string };
  if (!resp.ok || !data.pin) {
    throw new Error(data.error ?? `Failed to save pin (${String(resp.status)})`);
  }
  return data.pin;
}

export async function deletePinById(id: string): Promise<void> {
  const resp = await fetch(`/api/pins/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!resp.ok && resp.status !== 404) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      data.error ?? `Failed to delete pin (${String(resp.status)})`
    );
  }
}

export async function deletePinsBySymbol(
  symbol: string,
  ids?: readonly string[]
): Promise<number> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/pins?${params.toString()}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(ids ? { ids } : {}),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    deletedCount?: number;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      data.error ?? `Failed to clear pins (${String(resp.status)})`
    );
  }
  return data.deletedCount ?? 0;
}
