import {
  TIMEFRAME_SECONDS,
  isTimeframe,
  type Candle,
  type Timeframe,
} from "@trading-app/engine";

/**
 * Returns true when a candle has not reached its close boundary yet as of `nowMs`.
 * Uses Binance's `closeTime` (ms) when present; otherwise falls back to `time + step`.
 */
export function isCandleStillForming(
  candle: Candle,
  timeframe: Timeframe,
  nowMs = Date.now()
): boolean {
  if (candle.closeTime !== undefined && Number.isFinite(candle.closeTime)) {
    return candle.closeTime >= nowMs;
  }
  const stepSec = TIMEFRAME_SECONDS[timeframe];
  return (candle.time + stepSec) * 1000 > nowMs;
}

export const MAX_CANDLES = 10_000;

export interface ParsedWsKline {
  readonly symbol: string;
  readonly interval: Timeframe;
  readonly candle: Candle;
  readonly isClosed: boolean;
}

/**
 * Prepends older historical candles before existing candles, deduplicating by
 * timestamp and capping memory at maxCandles (dropping oldest if needed).
 */
export function prependOlderCandles(
  existing: readonly Candle[],
  older: readonly Candle[],
  maxCandles = MAX_CANDLES
): { candles: Candle[]; addedCount: number } {
  if (older.length === 0) {
    return { candles: [...existing], addedCount: 0 };
  }

  const byTime = new Map<number, Candle>();
  for (const c of older) {
    byTime.set(c.time, c);
  }
  for (const c of existing) {
    byTime.set(c.time, c);
  }

  const merged = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  const capped =
    merged.length > maxCandles
      ? merged.slice(merged.length - maxCandles)
      : merged;
  const addedCount = Math.max(0, capped.length - existing.length);
  return { candles: capped, addedCount };
}

/**
 * Merges newly fetched recent candles (e.g., after WebSocket reconnect) into
 * existing candles, preferring the fresh REST values on matching timestamps.
 */
export function upsertRecentCandles(
  existing: readonly Candle[],
  recent: readonly Candle[],
  maxCandles = MAX_CANDLES
): Candle[] {
  if (recent.length === 0) return [...existing];

  const byTime = new Map<number, Candle>();
  for (const c of existing) {
    byTime.set(c.time, c);
  }
  for (const c of recent) {
    byTime.set(c.time, c);
  }

  const merged = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  return merged.length > maxCandles
    ? merged.slice(merged.length - maxCandles)
    : merged;
}

/**
 * Merges recent REST backfill candles after WebSocket reconnect while protecting
 * newer live WebSocket bars updated during the async fetch, and reports how many
 * bars were dropped from the left due to `maxCandles`.
 */
export function mergeReconnectedCandles(
  existing: readonly Candle[],
  recent: readonly Candle[],
  protectedLiveTimes: ReadonlySet<number>,
  maxCandles = MAX_CANDLES
): { readonly candles: Candle[]; readonly droppedLeftCount: number } {
  if (recent.length === 0) {
    return { candles: [...existing], droppedLeftCount: 0 };
  }

  const byTime = new Map<number, Candle>();
  for (const c of existing) {
    byTime.set(c.time, c);
  }
  for (const c of recent) {
    if (protectedLiveTimes.has(c.time)) {
      const liveCandle = byTime.get(c.time);
      if (liveCandle) {
        if (liveCandle.closeTime === undefined && c.closeTime !== undefined) {
          byTime.set(c.time, { ...liveCandle, closeTime: c.closeTime });
        }
        continue;
      }
    }
    byTime.set(c.time, c);
  }

  const merged = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  const capped =
    merged.length > maxCandles
      ? merged.slice(merged.length - maxCandles)
      : merged;
  const firstKeptTime = capped[0]?.time ?? Number.POSITIVE_INFINITY;
  let droppedLeftCount = 0;
  for (const c of existing) {
    if (c.time < firstKeptTime) {
      droppedLeftCount += 1;
    } else {
      break;
    }
  }
  return { candles: capped, droppedLeftCount };
}

/**
 * Applies a single live WebSocket kline update to the candle array in O(1)
 * amortized time for the common trailing-candle update/append case.
 */
export function applyLiveKline(
  existing: readonly Candle[],
  kline: Candle,
  maxCandles = MAX_CANDLES
): Candle[] {
  const len = existing.length;
  if (len === 0) {
    return [kline];
  }

  const last = existing[len - 1];
  if (last && kline.time === last.time) {
    const next = existing.slice();
    next[len - 1] = kline;
    return next;
  }

  if (last && kline.time > last.time) {
    const next = [...existing, kline];
    return next.length > maxCandles
      ? next.slice(next.length - maxCandles)
      : next;
  }

  return upsertRecentCandles(existing, [kline], maxCandles);
}

interface RawBinanceKlineFields {
  t?: unknown;
  T?: unknown;
  i?: unknown;
  o?: unknown;
  h?: unknown;
  l?: unknown;
  c?: unknown;
  v?: unknown;
  V?: unknown;
  x?: unknown;
}

interface RawBinanceWsPayload {
  e?: unknown;
  s?: unknown;
  k?: unknown;
}

export function parseWsKlineMessage(rawJson: string): ParsedWsKline | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const payload = parsed as RawBinanceWsPayload;
  if (payload.e !== "kline" || typeof payload.k !== "object" || payload.k === null) {
    return null;
  }

  const k = payload.k as RawBinanceKlineFields;
  const symbol = typeof payload.s === "string" ? payload.s : "";
  const interval = typeof k.i === "string" ? k.i : "";
  if (!symbol || !isTimeframe(interval)) return null;

  const openTimeMs = Number(k.t);
  const closeTimeMs = k.T !== undefined ? Number(k.T) : NaN;
  const open = Number(k.o);
  const high = Number(k.h);
  const low = Number(k.l);
  const close = Number(k.c);
  const volume = Number(k.v);

  if (
    !Number.isFinite(openTimeMs) ||
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close) ||
    !Number.isFinite(volume)
  ) {
    return null;
  }

  const takerBuyVolume = k.V !== undefined ? Number(k.V) : NaN;

  return {
    symbol,
    interval,
    candle: {
      time: Math.floor(openTimeMs / 1000),
      open,
      high,
      low,
      close,
      volume,
      ...(Number.isFinite(closeTimeMs) && closeTimeMs > openTimeMs
        ? { closeTime: closeTimeMs }
        : {}),
      ...(Number.isFinite(takerBuyVolume) && takerBuyVolume >= 0
        ? { takerBuyVolume }
        : {}),
    },
    isClosed: k.x === true,
  };
}

export function formatPrice(value: number, precision: number): string {
  if (!Number.isFinite(value)) return "—";
  const safePrecision = Math.max(0, Math.min(8, precision));
  return value.toFixed(safePrecision);
}

export function formatVolume(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(2)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return value.toFixed(2);
}

export function formatUtcClock(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss} UTC`;
}
