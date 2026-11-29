import type { Candle, Timeframe } from "@trading-app/engine";
import type { SymbolInfo } from "../types.js";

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
