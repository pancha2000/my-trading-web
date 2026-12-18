import {
  TIMEFRAME_SECONDS,
  type Candle,
  type HistoricalFundingRate,
  type Timeframe,
} from "@trading-app/engine";
import type { SymbolInfo } from "./types.js";

export const BINANCE_FAPI_BASE = "https://fapi.binance.com";
export const EXCHANGE_INFO_TTL_MS = 60 * 60 * 1000;
export const HISTORICAL_KLINES_TTL_MS = 24 * 60 * 60 * 1000;
export const DERIVATIVES_TTL_MS = 60 * 1000;

interface RawFilter {
  filterType?: unknown;
  tickSize?: unknown;
}

interface RawSymbol {
  symbol?: unknown;
  baseAsset?: unknown;
  quoteAsset?: unknown;
  contractType?: unknown;
  status?: unknown;
  pricePrecision?: unknown;
  filters?: unknown;
}

export function precisionFromTickSize(tickSize: string, fallback = 2): number {
  const trimmed = tickSize.trim();
  const dotIndex = trimmed.indexOf(".");
  if (dotIndex === -1) return 0;
  const frac = trimmed.slice(dotIndex + 1).replace(/0+$/, "");
  if (frac.length === 0) return 0;
  if (/^\d+$/.test(frac)) return frac.length;
  return fallback;
}

export function parseExchangeInfo(raw: unknown): SymbolInfo[] {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid exchangeInfo payload");
  }
  const symbolsRaw = (raw as { symbols?: unknown }).symbols;
  if (!Array.isArray(symbolsRaw)) {
    throw new Error("Missing symbols array in exchangeInfo payload");
  }

  const out: SymbolInfo[] = [];
  for (const item of symbolsRaw) {
    if (typeof item !== "object" || item === null) continue;
    const s = item as RawSymbol;
    if (
      s.contractType !== "PERPETUAL" ||
      s.quoteAsset !== "USDT" ||
      s.status !== "TRADING" ||
      typeof s.symbol !== "string" ||
      typeof s.baseAsset !== "string"
    ) {
      continue;
    }

    let tickSize = "0.01";
    if (Array.isArray(s.filters)) {
      for (const f of s.filters) {
        if (typeof f !== "object" || f === null) continue;
        const rf = f as RawFilter;
        if (rf.filterType === "PRICE_FILTER" && typeof rf.tickSize === "string") {
          tickSize = rf.tickSize;
          break;
        }
      }
    }

    const fallbackPrecision =
      typeof s.pricePrecision === "number" && Number.isInteger(s.pricePrecision)
        ? s.pricePrecision
        : 2;
    const precision = precisionFromTickSize(tickSize, fallbackPrecision);

    out.push({
      symbol: s.symbol,
      baseAsset: s.baseAsset,
      quoteAsset: s.quoteAsset,
      tickSize,
      precision,
    });
  }

  out.sort((a, b) => a.symbol.localeCompare(b.symbol));
  return out;
}

export function parseKlines(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid klines payload");
  }

  const candles: Candle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openTimeMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);

    if (
      !Number.isFinite(openTimeMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume)
    ) {
      continue;
    }

    const closeTimeMs = row.length >= 7 ? Number(row[6]) : NaN;

    candles.push({
      time: Math.floor(openTimeMs / 1000),
      open,
      high,
      low,
      close,
      volume,
      ...(Number.isFinite(closeTimeMs) && closeTimeMs > openTimeMs
        ? { closeTime: closeTimeMs }
        : {}),
      ...(row.length >= 10 && Number.isFinite(Number(row[9])) && Number(row[9]) >= 0
        ? { takerBuyVolume: Number(row[9]) }
        : {}),
    });
  }

  candles.sort((a, b) => a.time - b.time);
  return candles;
}

const EXTENDED_SECONDS: Record<Timeframe | "1w" | "1M", number> = {
  ...TIMEFRAME_SECONDS,
  "1w": 604_800,
  "1M": 2_592_000,
};

export function computeKlineCacheTtlMs(
  interval: Timeframe | "1w" | "1M",
  endTimeMs: number | undefined,
  nowMs: number
): number {
  const intervalMs = EXTENDED_SECONDS[interval] * 1000;
  if (endTimeMs !== undefined && nowMs - endTimeMs > intervalMs * 2) {
    return HISTORICAL_KLINES_TTL_MS;
  }
  return Math.min(10_000, Math.max(2_000, Math.floor(intervalMs / 12)));
}

export interface ParsedPremiumIndex {
  readonly markPrice: number;
  readonly indexPrice: number;
  readonly fundingRate: number;
  readonly nextFundingTime: number;
}

export function parsePremiumIndex(raw: unknown): ParsedPremiumIndex {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid premiumIndex payload");
  }
  const r = raw as Record<string, unknown>;
  const markPrice = Number(r["markPrice"]);
  const indexPrice = Number(r["indexPrice"]);
  const fundingRate = Number(r["lastFundingRate"]);
  const nextFundingTime = Number(r["nextFundingTime"]);
  if (
    !Number.isFinite(markPrice) ||
    !Number.isFinite(indexPrice) ||
    !Number.isFinite(fundingRate)
  ) {
    throw new Error("Missing numeric fields in premiumIndex payload");
  }
  return {
    markPrice,
    indexPrice,
    fundingRate,
    nextFundingTime: Number.isFinite(nextFundingTime) ? nextFundingTime : 0,
  };
}

export function parseOpenInterest(raw: unknown): number {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Invalid openInterest payload");
  }
  const oi = Number((raw as Record<string, unknown>)["openInterest"]);
  if (!Number.isFinite(oi) || oi < 0) {
    throw new Error("Missing numeric openInterest in payload");
  }
  return oi;
}

export interface OpenInterestHistPoint {
  readonly timestamp: number;
  readonly sumOpenInterest: number;
  readonly sumOpenInterestValue: number;
}

export function parseOpenInterestHist(raw: unknown): OpenInterestHistPoint[] {
  if (!Array.isArray(raw)) return [];
  const points: OpenInterestHistPoint[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const timestamp = Number(r["timestamp"]);
    const sumOpenInterest = Number(r["sumOpenInterest"]);
    const sumOpenInterestValue = Number(r["sumOpenInterestValue"]);
    if (
      !Number.isFinite(timestamp) ||
      !Number.isFinite(sumOpenInterest) ||
      sumOpenInterest < 0
    ) {
      continue;
    }
    points.push({
      timestamp,
      sumOpenInterest,
      sumOpenInterestValue: Number.isFinite(sumOpenInterestValue)
        ? sumOpenInterestValue
        : 0,
    });
  }
  points.sort((a, b) => a.timestamp - b.timestamp);
  return points;
}

export function parseFundingRates(raw: unknown): HistoricalFundingRate[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid fundingRate payload");
  }
  const out: HistoricalFundingRate[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const fundingTimeMs = Number(r["fundingTime"]);
    const fundingRate = Number(r["fundingRate"]);
    if (!Number.isFinite(fundingTimeMs) || !Number.isFinite(fundingRate)) {
      continue;
    }
    out.push({
      fundingTime: Math.floor(fundingTimeMs / 1000),
      fundingRate,
    });
  }
  out.sort((a, b) => a.fundingTime - b.fundingTime);
  return out;
}

export interface Ticker24hRow {
  readonly symbol: string;
  readonly lastPrice: number;
  readonly priceChangePercent: number;
  readonly highPrice: number;
  readonly lowPrice: number;
  readonly quoteVolume: number;
}

export function parseTickers24h(raw: unknown): Ticker24hRow[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid ticker/24hr payload");
  }
  const out: Ticker24hRow[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const symbol = typeof r["symbol"] === "string" ? r["symbol"].trim() : "";
    const lastPrice = Number(r["lastPrice"]);
    const priceChangePercent = Number(r["priceChangePercent"]);
    const highPrice = Number(r["highPrice"]);
    const lowPrice = Number(r["lowPrice"]);
    const quoteVolume = Number(r["quoteVolume"]);
    if (
      !symbol ||
      !Number.isFinite(lastPrice) ||
      !Number.isFinite(priceChangePercent) ||
      !Number.isFinite(highPrice) ||
      !Number.isFinite(lowPrice) ||
      !Number.isFinite(quoteVolume)
    ) {
      continue;
    }
    out.push({
      symbol,
      lastPrice,
      priceChangePercent,
      highPrice,
      lowPrice,
      quoteVolume,
    });
  }
  return out;
}

export interface PremiumIndexRow {
  readonly symbol: string;
  readonly markPrice: number;
  readonly fundingRate: number;
  readonly nextFundingTime: number;
}

export function parsePremiumIndexAll(raw: unknown): PremiumIndexRow[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid bulk premiumIndex payload");
  }
  const out: PremiumIndexRow[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const symbol = typeof r["symbol"] === "string" ? r["symbol"].trim() : "";
    const markPrice = Number(r["markPrice"]);
    const fundingRate = Number(r["lastFundingRate"]);
    const nextFundingTime = Number(r["nextFundingTime"]);
    if (!symbol || !Number.isFinite(markPrice) || !Number.isFinite(fundingRate)) {
      continue;
    }
    out.push({
      symbol,
      markPrice,
      fundingRate,
      nextFundingTime: Number.isFinite(nextFundingTime) ? nextFundingTime : 0,
    });
  }
  return out;
}

export interface BookTickerRow {
  readonly symbol: string;
  readonly bidPrice: number;
  readonly askPrice: number;
}

export function parseBookTickers(raw: unknown): BookTickerRow[] {
  if (!Array.isArray(raw)) {
    throw new Error("Invalid bookTicker payload");
  }
  const out: BookTickerRow[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const symbol = typeof r["symbol"] === "string" ? r["symbol"].trim() : "";
    const bidPrice = Number(r["bidPrice"]);
    const askPrice = Number(r["askPrice"]);
    if (
      !symbol ||
      !Number.isFinite(bidPrice) ||
      !Number.isFinite(askPrice) ||
      bidPrice <= 0 ||
      askPrice <= 0
    ) {
      continue;
    }
    out.push({ symbol, bidPrice, askPrice });
  }
  return out;
}

export interface LongShortRatioPoint {
  readonly time: number; // unix seconds
  readonly longShortRatio: number;
  readonly longAccount: number;
  readonly shortAccount: number;
}

export function parseLongShortRatio(raw: unknown): LongShortRatioPoint[] {
  if (!Array.isArray(raw)) return [];
  const points: LongShortRatioPoint[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const tsMs = Number(r["timestamp"]);
    const longShortRatio = Number(r["longShortRatio"]);
    const longAccount = Number(r["longAccount"] ?? r["longPosition"]);
    const shortAccount = Number(r["shortAccount"] ?? r["shortPosition"]);
    if (
      !Number.isFinite(tsMs) ||
      !Number.isFinite(longShortRatio) ||
      longShortRatio < 0
    ) {
      continue;
    }
    points.push({
      time: Math.floor(tsMs / 1000),
      longShortRatio,
      longAccount: Number.isFinite(longAccount) ? longAccount : 0,
      shortAccount: Number.isFinite(shortAccount) ? shortAccount : 0,
    });
  }
  points.sort((a, b) => a.time - b.time);
  return points;
}
