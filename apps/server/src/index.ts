import "./runtime.js";
import express, { type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import compression from "compression";
import rateLimit from "express-rate-limit";
import {
  DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE,
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_HTF_MAPPING,
  DEFAULT_MATRIX_VARIANTS,
  DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
  PHASE_93_MATRIX_VARIANTS,
  PHASE_93B_MATRIX_VARIANTS,
  TIMEFRAME_SECONDS,
  classifySetupGrade,
  classifySymbol,
  computeJournalStats,
  evaluateSetupsMetrics,
  formatTradeSignalMessage,
  formatTradeUpdateMessage,
  getDefaultSlippageForSymbol,
  isLiveSetupStale,
  isSetupInvalidatedOrCompleted,
  isStrategyProfileName,
  isTimeframe,
  migrateLegacyTradeHtfMode,
  type BacktestParams,
  type BacktestSuiteOptions,
  type BacktestSuiteResult,
  type Candle,
  type HistoricalFundingRate,
  type HistoricalOpenInterestPoint,
  type MatrixComparisonRow,
  type StrategyProfileName,
  type Timeframe,
  type TradeEntryMode,
  type TradeHtfMode,
} from "@trading-app/engine";
import {
  BINANCE_FAPI_BASE,
  DERIVATIVES_TTL_MS,
  EXCHANGE_INFO_TTL_MS,
  HISTORICAL_KLINES_TTL_MS,
  computeKlineCacheTtlMs,
  parseExchangeInfo,
  parseFundingRates,
  parseKlines,
  parseLongShortRatio,
  parseOpenInterest,
  parseOpenInterestHist,
  parsePremiumIndex,
  type LongShortRatioPoint,
} from "./binance.js";
import { TtlCache } from "./cache.js";
import { createBotAuth, createOwnerAuth } from "./auth.js";
import { createBotEventService } from "./botEvents.js";
import { BotKeyValidationError, createBotKeysStore } from "./botKeys.js";
import {
  getOrComputeDailyBtcBias,
  startDailyBtcBiasScheduler,
  type ExtendedTimeframe,
} from "./dailyBias.js";
import { createAppDatabase } from "./db.js";
import {
  createDerivativesStore,
  type DerivativesMetricKey,
} from "./derivativesStore.js";
import { DrawingValidationError, createDrawingsStore } from "./drawings.js";
import { createPinsStore } from "./pins.js";
import { PinValidationError } from "./pins.js";
import {
  createScreenerService,
  runAutoScanAlertCycle,
  startScannerPrewarmScheduler,
  type AlertCycleLog,
  type ScanCycleLog,
} from "./screener.js";
import { createWatchlistStore } from "./watchlist.js";
import {
  TradeValidationError,
  createTradeMonitorService,
  createTradesStore,
  startTradeMonitorScheduler,
} from "./trades.js";
import { assertSupportedNodeVersion } from "./runtime.js";
import type { CpuWorkerTask } from "./cpuWorker.js";
import { createCpuWorkerPool } from "./workerPool.js";
import type { DerivativesSnapshot, SymbolInfo } from "./types.js";

export { assertSupportedNodeVersion };

export type FetchLike = (
  url: string,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export interface ServerOptions {
  readonly fetcher?: FetchLike;
  readonly now?: () => number;
  readonly allowedOrigins?: readonly string[];
  readonly disableRateLimit?: boolean;
  readonly dbPath?: string;
  readonly ownerPassword?: string;
  readonly authSecret?: string;
  readonly nodeEnv?: string;
  readonly enableScheduler?: boolean;
  readonly enableDebugIp?: boolean;
  readonly logClientIp?: boolean;
  readonly botApiKey?: string;
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
  readonly maxDailySignals?: number;
  readonly workerPoolSize?: number;
  readonly workerQueueMax?: number;
  readonly workerTimeoutMs?: number;
  readonly maxBacktestCandles?: number;
  readonly backtestRateLimit?: number;
  readonly scannerRefreshRateLimit?: number;
  readonly testBacktestBurnMs?: number;
  readonly scannerWatchlist?: string;
  readonly onScanLog?: (log: ScanCycleLog) => void;
  readonly onAlertLog?: (log: AlertCycleLog) => void;
}

interface SymbolsPayload {
  readonly symbols: SymbolInfo[];
  readonly updatedAt: number;
}

interface TimeOffsetState {
  offsetMs: number;
  fetchedAtMs: number;
}

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const DEFAULT_DEV_ORIGINS = [
  "http://127.0.0.1:5173",
  "http://localhost:5173",
];

function resolveAllowedOrigins(explicit?: readonly string[]): Set<string> {
  if (explicit) return new Set(explicit);
  const envOrigins = process.env["CORS_ORIGIN"];
  if (envOrigins && envOrigins.trim().length > 0) {
    return new Set(
      envOrigins
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    );
  }
  return new Set(DEFAULT_DEV_ORIGINS);
}

export function createApp(options: ServerOptions = {}) {
  const fetcher: FetchLike =
    options.fetcher ?? ((url: string) => fetch(url));
  const now = options.now ?? (() => Date.now());
  const allowedOrigins = resolveAllowedOrigins(options.allowedOrigins);
  const hasPlaceholderOrigin = [...allowedOrigins].some((origin) =>
    origin.toLowerCase().includes("example.com")
  );
  if (hasPlaceholderOrigin) {
    console.warn(
      "[SECURITY WARNING] CORS_ORIGIN still contains placeholder 'example.com'. Set your real apex and www origins (e.g. https://yourdomain.com,https://www.yourdomain.com)."
    );
  }

  const symbolsCache = new TtlCache<SymbolsPayload>({ maxEntries: 2, now });
  const klinesCache = new TtlCache<Candle[]>({ maxEntries: 500, now });
  const fundingCache = new TtlCache<HistoricalFundingRate[]>({
    maxEntries: 250,
    now,
  });
  const derivativesCache = new TtlCache<DerivativesSnapshot>({
    maxEntries: 100,
    now,
  });
  const derivativesSeriesCache = new TtlCache<{
    readonly points: readonly unknown[];
    readonly fetchedAt: number;
  }>({ maxEntries: 250, now });
  const inFlightSymbols = new Map<string, Promise<SymbolsPayload>>();
  const inFlightKlines = new Map<string, Promise<Candle[]>>();
  const inFlightDerivatives = new Map<string, Promise<DerivativesSnapshot>>();
  let timeOffset: TimeOffsetState | null = null;

  const db = createAppDatabase(options.dbPath);
  const derivativesStore = createDerivativesStore(db);
  const pinsStore = createPinsStore(db);
  const drawingsStore = createDrawingsStore(db);
  const tradesStore = createTradesStore(db);
  const botKeysStore = createBotKeysStore(db);
  const envMaxCandles = Number(process.env["BACKTEST_MAX_CANDLES"] ?? "");
  const maxBacktestCandles = Math.max(
    200,
    Math.min(
      50_000,
      Math.floor(
        options.maxBacktestCandles !== undefined &&
          Number.isFinite(options.maxBacktestCandles)
          ? options.maxBacktestCandles
          : Number.isFinite(envMaxCandles) && envMaxCandles > 0
            ? envMaxCandles
            : 20_000
      )
    )
  );
  const cpuPool = createCpuWorkerPool({
    poolSize: options.workerPoolSize,
    maxBacktestQueue: options.workerQueueMax,
    timeoutMs: options.workerTimeoutMs,
  });
  const ownerAuth = createOwnerAuth({
    ownerPassword: options.ownerPassword,
    authSecret: options.authSecret,
    nodeEnv: options.nodeEnv,
    db,
    now,
  });
  const botAuth = createBotAuth({
    botApiKey: options.botApiKey,
    botKeysStore,
    ownerAuth,
    nodeEnv: options.nodeEnv,
    now,
  });
  const botEvents = createBotEventService(db, {
    webhookUrl: options.webhookUrl,
    webhookSecret: options.webhookSecret,
    maxDailySignals: options.maxDailySignals,
    fetcher,
    now,
  });
  const watchlistStore = createWatchlistStore(db, options.scannerWatchlist);

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(compression());
  app.use(express.json({ limit: "256kb" }));

  const logClientIp =
    options.logClientIp ?? process.env["LOG_CLIENT_IP"] === "true";
  if (logClientIp) {
    app.use((req: Request, _res: Response, next: NextFunction) => {
      console.log(
        `[CLIENT IP] ${req.method} ${req.path} req.ip=${req.ip ?? "unknown"}`
      );
      next();
    });
  }

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (!origin) {
      next();
      return;
    }
    if (!allowedOrigins.has(origin)) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PUT, DELETE, OPTIONS"
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Bot-Key"
    );
    res.setHeader("Access-Control-Allow-Credentials", "true");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  if (!options.disableRateLimit) {
    app.use(
      rateLimit({
        windowMs: 60_000,
        limit: 120,
        standardHeaders: "draft-7",
        legacyHeaders: false,
      })
    );
  }

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, serverTime: now() });
  });

  app.get("/api/time", async (_req, res) => {
    try {
      const currentNow = now();
      if (!timeOffset || currentNow - timeOffset.fetchedAtMs > 30_000) {
        const resp = await fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/time`);
        if (resp.ok) {
          const body = (await resp.json()) as { serverTime?: unknown };
          if (typeof body.serverTime === "number" && Number.isFinite(body.serverTime)) {
            timeOffset = {
              offsetMs: body.serverTime - currentNow,
              fetchedAtMs: currentNow,
            };
          }
        }
      }
      const synced = currentNow + (timeOffset?.offsetMs ?? 0);
      res.json({ serverTime: synced });
    } catch {
      res.json({ serverTime: now() });
    }
  });

  const fetchExchangeSymbolsPayload = async (): Promise<SymbolsPayload> => {
    const cacheKey = "exchangeInfo";
    const cached = symbolsCache.get(cacheKey);
    if (cached) return cached;

    let pending = inFlightSymbols.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const resp = await fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/exchangeInfo`);
        if (!resp.ok) {
          const err = new Error(`Upstream exchangeInfo failed: ${String(resp.status)}`);
          (err as Error & { statusCode?: number }).statusCode =
            resp.status === 429 || resp.status === 418 ? 429 : 502;
          throw err;
        }
        const raw = await resp.json();
        const symbols = parseExchangeInfo(raw);
        const payload: SymbolsPayload = {
          symbols,
          updatedAt: now(),
        };
        symbolsCache.set(cacheKey, payload, EXCHANGE_INFO_TTL_MS);
        return payload;
      })().finally(() => {
        inFlightSymbols.delete(cacheKey);
      });
      inFlightSymbols.set(cacheKey, pending);
    }

    return pending;
  };

  app.get("/api/symbols", async (_req, res) => {
    try {
      const payload = await fetchExchangeSymbolsPayload();
      res.json(payload);
    } catch (err) {
      const statusCode =
        err instanceof Error && "statusCode" in err && typeof err.statusCode === "number"
          ? err.statusCode
          : 502;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : "Failed to load symbols",
      });
    }
  });

  app.get("/api/klines", async (req, res) => {
    const rawSymbol = typeof req.query["symbol"] === "string" ? req.query["symbol"].toUpperCase() : "";
    const rawInterval = typeof req.query["interval"] === "string" ? req.query["interval"] : "";
    const rawLimit = typeof req.query["limit"] === "string" ? req.query["limit"] : "1500";
    const rawEndTime = typeof req.query["endTime"] === "string" ? req.query["endTime"] : undefined;

    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    if (!isTimeframe(rawInterval)) {
      res.status(400).json({ error: "Invalid interval" });
      return;
    }

    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 1500) {
      res.status(400).json({ error: "Invalid limit (must be 1..1500)" });
      return;
    }

    let endTimeMs: number | undefined;
    if (rawEndTime !== undefined) {
      const parsed = Number(rawEndTime);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: "Invalid endTime" });
        return;
      }
      endTimeMs = parsed;
    }

    const cacheKey = `${rawSymbol}:${rawInterval}:${String(limit)}:${endTimeMs !== undefined ? String(endTimeMs) : "latest"}`;
    const cached = klinesCache.get(cacheKey);
    if (cached) {
      res.json({ symbol: rawSymbol, interval: rawInterval, candles: cached });
      return;
    }

    try {
      let pending = inFlightKlines.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          const params = new URLSearchParams({
            symbol: rawSymbol,
            interval: rawInterval,
            limit: String(limit),
          });
          if (endTimeMs !== undefined) {
            params.set("endTime", String(endTimeMs));
          }

          const resp = await fetcher(
            `${BINANCE_FAPI_BASE}/fapi/v1/klines?${params.toString()}`
          );
          if (!resp.ok) {
            const err = new Error(`Upstream klines failed: ${String(resp.status)}`);
            (err as Error & { statusCode?: number }).statusCode =
              resp.status === 429 || resp.status === 418 ? 429 : 502;
            throw err;
          }
          const raw = await resp.json();
          const candles = parseKlines(raw);
          const ttlMs = computeKlineCacheTtlMs(rawInterval, endTimeMs, now());
          klinesCache.set(cacheKey, candles, ttlMs);
          return candles;
        })().finally(() => {
          inFlightKlines.delete(cacheKey);
        });
        inFlightKlines.set(cacheKey, pending);
      }

      const candles = await pending;
      res.json({ symbol: rawSymbol, interval: rawInterval, candles });
    } catch (err) {
      const statusCode =
        err instanceof Error && "statusCode" in err && typeof err.statusCode === "number"
          ? err.statusCode
          : 502;
      res.status(statusCode).json({
        error: err instanceof Error ? err.message : "Failed to load klines",
      });
    }
  });

  async function fetchCachedKlinesBatch(
    symbol: string,
    interval: ExtendedTimeframe,
    limit: number,
    endTimeMs?: number,
    forceRefresh = false
  ): Promise<Candle[]> {
    const cacheKey = `${symbol}:${interval}:${String(limit)}:${endTimeMs !== undefined ? String(endTimeMs) : "latest"}`;
    if (!forceRefresh) {
      const cached = klinesCache.get(cacheKey);
      if (cached) return cached;
    }

    let pending = inFlightKlines.get(cacheKey);
    if (!pending || forceRefresh) {
      pending = (async () => {
        const params = new URLSearchParams({
          symbol,
          interval,
          limit: String(limit),
        });
        if (endTimeMs !== undefined) {
          params.set("endTime", String(endTimeMs));
        }
        const resp = await fetcher(
          `${BINANCE_FAPI_BASE}/fapi/v1/klines?${params.toString()}`
        );
        if (!resp.ok) {
          const err = new Error(
            `Upstream klines failed: ${String(resp.status)}`
          );
          (err as Error & { statusCode?: number }).statusCode =
            resp.status === 429 || resp.status === 418 ? 429 : 502;
          throw err;
        }
        const raw = await resp.json();
        const candles = parseKlines(raw);
        const ttlMs = computeKlineCacheTtlMs(interval, endTimeMs, now());
        klinesCache.set(cacheKey, candles, ttlMs);
        return candles;
      })().finally(() => {
        inFlightKlines.delete(cacheKey);
      });
      inFlightKlines.set(cacheKey, pending);
    }
    return pending;
  }

  async function fetchPaginatedFundingRates(
    symbol: string,
    startTimeMs: number,
    endTimeMs: number
  ): Promise<HistoricalFundingRate[]> {
    const startSec = Math.floor(startTimeMs / 1000);
    const endSec = Math.floor(endTimeMs / 1000);
    const cacheKey = `funding:${symbol}:${String(Math.floor(startSec / 28_800))}:${String(Math.floor(endSec / 28_800))}`;
    const cached = fundingCache.get(cacheKey);
    if (cached) return cached;

    const byTime = new Map<number, HistoricalFundingRate>();
    let cursorStartMs = Math.max(0, Math.floor(startTimeMs));
    const safeEndMs = Math.floor(endTimeMs);

    for (let page = 0; page < 10; page++) {
      const params = new URLSearchParams({
        symbol,
        startTime: String(cursorStartMs),
        endTime: String(safeEndMs),
        limit: "1000",
      });
      const resp = await fetcher(
        `${BINANCE_FAPI_BASE}/fapi/v1/fundingRate?${params.toString()}`
      );
      if (!resp.ok) {
        break;
      }
      const raw = await resp.json();
      const batch = parseFundingRates(raw);
      if (batch.length === 0) break;

      let latestMs = 0;
      for (const f of batch) {
        if (f.fundingTime * 1000 > safeEndMs) continue;
        byTime.set(f.fundingTime, f);
        if (f.fundingTime * 1000 > latestMs) {
          latestMs = f.fundingTime * 1000;
        }
      }
      if (batch.length < 1000 || latestMs <= cursorStartMs) break;
      cursorStartMs = latestMs + 1;
    }

    const sorted = [...byTime.values()].sort(
      (a, b) => a.fundingTime - b.fundingTime
    );
    derivativesStore.upsertFundingRates(symbol, sorted, now());
    fundingCache.set(cacheKey, sorted, HISTORICAL_KLINES_TTL_MS);
    return sorted;
  }

  async function fetchPaginatedKlines(
    symbol: string,
    interval: Timeframe,
    targetCount: number,
    startTimeMs?: number,
    endTimeMs?: number
  ): Promise<Candle[]> {
    const maxPages = 20;
    const byTime = new Map<number, Candle>();
    let cursorEndMs = endTimeMs;

    for (let page = 0; page < maxPages; page++) {
      const batch = await fetchCachedKlinesBatch(
        symbol,
        interval,
        1500,
        cursorEndMs
      );
      if (batch.length === 0) break;

      for (const c of batch) {
        const ms = c.time * 1000;
        if (startTimeMs !== undefined && ms < startTimeMs) continue;
        if (endTimeMs !== undefined && ms > endTimeMs) continue;
        byTime.set(c.time, c);
      }

      const earliest = batch[0];
      if (!earliest) break;
      const earliestMs = earliest.time * 1000;
      if (startTimeMs !== undefined && earliestMs <= startTimeMs) break;
      if (startTimeMs === undefined && byTime.size >= targetCount) break;
      if (batch.length < 1500) break;

      cursorEndMs = earliestMs - 1;
    }

    const sorted = [...byTime.values()].sort((a, b) => a.time - b.time);
    // Exclude still-forming candle at the latest open
    const nowSec = Math.floor(now() / 1000);
    const stepSec = TIMEFRAME_SECONDS[interval];
    const closedOnly = sorted.filter((c) => c.time + stepSec <= nowSec);
    if (startTimeMs === undefined && closedOnly.length > targetCount) {
      return closedOnly.slice(closedOnly.length - targetCount);
    }
    return closedOnly;
  }

  const passThroughLimiter = (
    _req: Request,
    _res: Response,
    next: NextFunction
  ) => {
    next();
  };

  const backtestLimiter = options.disableRateLimit
    ? passThroughLimiter
    : rateLimit({
        windowMs: 60 * 60 * 1000,
        limit: options.backtestRateLimit ?? 5,
        standardHeaders: "draft-7",
        legacyHeaders: false,
        message: {
          error: "Too many backtest requests from this IP (max 5 per hour).",
        },
      });

  const scannerRefreshLimiter = options.disableRateLimit
    ? passThroughLimiter
    : rateLimit({
        windowMs: 60 * 60 * 1000,
        limit: options.scannerRefreshRateLimit ?? 6,
        skip: (req) => req.query["forceRefresh"] !== "true",
        standardHeaders: "draft-7",
        legacyHeaders: false,
        message: {
          error:
            "Too many scanner force-refresh requests from this IP (max 6 per hour).",
        },
      });

  const requireOwnerOnForceRefresh = (
    req: Request,
    res: Response,
    next: NextFunction
  ) => {
    if (req.query["forceRefresh"] === "true") {
      ownerAuth.requireOwnerAuth(req, res, next);
      return;
    }
    next();
  };

  app.post(
    "/api/backtest",
    ownerAuth.requireOwnerAuth,
    backtestLimiter,
    async (req, res) => {
      const body = (typeof req.body === "object" && req.body !== null
        ? req.body
        : {}) as Record<string, unknown>;

      const rawSymbol =
        typeof body["symbol"] === "string"
          ? body["symbol"].trim().toUpperCase()
          : "BTCUSDT";
      const rawInterval =
        typeof body["interval"] === "string" ? body["interval"].trim() : "15m";

      if (!SYMBOL_RE.test(rawSymbol)) {
        res.status(400).json({ error: "Invalid symbol" });
        return;
      }
      if (!isTimeframe(rawInterval)) {
        res.status(400).json({ error: "Invalid interval" });
        return;
      }

      const parseOptionalMs = (val: unknown): number | undefined => {
        if (typeof val === "number" && Number.isFinite(val) && val > 0) {
          return Math.floor(val);
        }
        if (typeof val === "string" && val.trim().length > 0) {
          const parsed = Date.parse(val);
          if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
        return undefined;
      };

      const startTimeMs = parseOptionalMs(body["startDate"]);
      const endTimeMs = parseOptionalMs(body["endDate"]);
      if (
        startTimeMs !== undefined &&
        endTimeMs !== undefined &&
        startTimeMs >= endTimeMs
      ) {
        res.status(400).json({ error: "startDate must be earlier than endDate" });
        return;
      }

      const rawLimit =
        typeof body["candleLimit"] === "number" &&
        Number.isFinite(body["candleLimit"])
          ? Math.floor(body["candleLimit"])
          : 10_000;
      const candleLimit = Math.max(200, Math.min(maxBacktestCandles, rawLimit));

      const parseNumberList = (val: unknown): number[] | undefined => {
        if (!Array.isArray(val)) return undefined;
        const out = val.filter(
          (n): n is number => typeof n === "number" && Number.isFinite(n)
        );
        return out.length > 0 ? out : undefined;
      };
      const parseBoolList = (val: unknown): boolean[] | undefined => {
        if (!Array.isArray(val)) return undefined;
        const out = val.filter((b): b is boolean => typeof b === "boolean");
        return out.length > 0 ? out : undefined;
      };
      const parseEntryModes = (val: unknown): TradeEntryMode[] | undefined => {
        if (!Array.isArray(val)) return undefined;
        const out = val.filter(
          (m): m is TradeEntryMode => m === "midpoint" || m === "nearEdge"
        );
        return out.length > 0 ? out : undefined;
      };
      const parseHtfModes = (
        modesVal: unknown,
        legacyBoolVal: unknown
      ): TradeHtfMode[] | undefined => {
        if (Array.isArray(modesVal)) {
          const out = modesVal.filter(
            (m): m is TradeHtfMode => m === "required" || m === "score"
          );
          if (out.length > 0) return out;
        }
        if (Array.isArray(legacyBoolVal)) {
          const out = legacyBoolVal
            .filter((b): b is boolean => typeof b === "boolean")
            .map((b): TradeHtfMode => (b ? "required" : "score"));
          if (out.length > 0) return out;
        }
        return undefined;
      };
      const profileName: StrategyProfileName = isStrategyProfileName(
        body["profile"]
      )
        ? body["profile"]
        : "quality93b";

      try {
        const result = await cpuPool.runBacktestExclusive(async (deadlineMs) => {
          const candles = await fetchPaginatedKlines(
            rawSymbol,
            rawInterval,
            candleLimit,
            startTimeMs,
            endTimeMs
          );

          if (candles.length < 50) {
            const err = new Error(
              `Insufficient historical candles returned (${String(candles.length)})`
            ) as Error & { statusCode?: number };
            err.statusCode = 400;
            throw err;
          }

          const htfList = DEFAULT_HTF_MAPPING[rawInterval];
          const htfSeries = [];
          const firstCandleMs = (candles[0]?.time ?? 0) * 1000;
          const lastCandleMs = (candles[candles.length - 1]?.time ?? 0) * 1000;
          for (const htf of htfList) {
            const warmupMs = TIMEFRAME_SECONDS[htf] * 100 * 1000;
            const htfCandles = await fetchPaginatedKlines(
              rawSymbol,
              htf,
              5000,
              Math.max(0, firstCandleMs - warmupMs),
              lastCandleMs + TIMEFRAME_SECONDS[rawInterval] * 1000
            );
            htfSeries.push({ htf, candles: htfCandles });
          }

          const rawBase =
            typeof body["baselineParams"] === "object" &&
            body["baselineParams"] !== null
              ? (body["baselineParams"] as Record<string, unknown>)
              : undefined;
          const parsedBaseline: Partial<BacktestParams> | undefined = rawBase
            ? {
                ...(typeof rawBase["strictMode"] === "boolean"
                  ? { strictMode: rawBase["strictMode"] }
                  : {}),
                ...(rawBase["exitMode"] === "singleTp" ||
                rawBase["exitMode"] === "partialBe" ||
                rawBase["exitMode"] === "structureBe"
                  ? { exitMode: rawBase["exitMode"] }
                  : {}),
                ...(typeof rawBase["triggerLookbackBars"] === "number"
                  ? { triggerLookbackBars: rawBase["triggerLookbackBars"] }
                  : {}),
                ...(rawBase["htfMode"] !== undefined ||
                rawBase["requireHtf"] !== undefined ||
                rawBase["setupRequireHtf"] !== undefined
                  ? {
                      htfMode: migrateLegacyTradeHtfMode(
                        {
                          htfMode: rawBase["htfMode"],
                          requireHtf: rawBase["requireHtf"],
                          setupRequireHtf: rawBase["setupRequireHtf"],
                        },
                        "required"
                      ),
                    }
                  : {}),
                ...(typeof rawBase["maxRiskAtr"] === "number"
                  ? { maxRiskAtr: rawBase["maxRiskAtr"] }
                  : {}),
                ...(typeof rawBase["minRiskPct"] === "number"
                  ? { minRiskPct: rawBase["minRiskPct"] }
                  : {}),
                ...(typeof rawBase["minScore"] === "number"
                  ? { minScore: rawBase["minScore"] }
                  : {}),
                ...(typeof rawBase["requireRejectionBody"] === "boolean"
                  ? { requireRejectionBody: rawBase["requireRejectionBody"] }
                  : {}),
                ...(typeof rawBase["shockGuard"] === "boolean"
                  ? { shockGuard: rawBase["shockGuard"] }
                  : {}),
                ...(typeof rawBase["useHybridConfluence"] === "boolean"
                  ? { useHybridConfluence: rawBase["useHybridConfluence"] }
                  : {}),
                ...(typeof rawBase["twoZoneSplit"] === "boolean"
                  ? { twoZoneSplit: rawBase["twoZoneSplit"] }
                  : {}),
                ...(rawBase["confirmEntryMode"] === "none" ||
                rawBase["confirmEntryMode"] === "engulfing" ||
                rawBase["confirmEntryMode"] === "micro_bos"
                  ? { confirmEntryMode: rawBase["confirmEntryMode"] }
                  : {}),
                ...(typeof rawBase["minNetRr"] === "number"
                  ? { minNetRr: rawBase["minNetRr"] }
                  : {}),
                ...(rawBase["triggerScope"] === "all" ||
                rawBase["triggerScope"] === "external"
                  ? { triggerScope: rawBase["triggerScope"] }
                  : {}),
                ...(typeof rawBase["minAtrPct"] === "number"
                  ? { minAtrPct: rawBase["minAtrPct"] }
                  : {}),
                ...(typeof rawBase["maxAtrPct"] === "number"
                  ? { maxAtrPct: rawBase["maxAtrPct"] }
                  : {}),
                ...(typeof rawBase["maxBarRangeAtr"] === "number"
                  ? { maxBarRangeAtr: rawBase["maxBarRangeAtr"] }
                  : {}),
                ...(typeof rawBase["trailRunnerOnSwing"] === "boolean"
                  ? { trailRunnerOnSwing: rawBase["trailRunnerOnSwing"] }
                  : {}),
                ...(typeof rawBase["excludeInternalSwingTargets"] === "boolean"
                  ? {
                      excludeInternalSwingTargets:
                        rawBase["excludeInternalSwingTargets"],
                    }
                  : {}),
                ...(typeof rawBase["htfEmaPeriod"] === "number"
                  ? { htfEmaPeriod: rawBase["htfEmaPeriod"] }
                  : {}),
                ...(typeof rawBase["poiMaxAgeBars"] === "number"
                  ? { poiMaxAgeBars: rawBase["poiMaxAgeBars"] }
                  : {}),
                ...(typeof rawBase["fvgPoiMinAtr"] === "number"
                  ? { fvgPoiMinAtr: rawBase["fvgPoiMinAtr"] }
                  : {}),
                ...(typeof rawBase["maxConsecutiveLosses"] === "number"
                  ? { maxConsecutiveLosses: rawBase["maxConsecutiveLosses"] }
                  : {}),
                ...(typeof rawBase["lossCooldownBars"] === "number"
                  ? { lossCooldownBars: rawBase["lossCooldownBars"] }
                  : {}),
                ...(typeof rawBase["dailyLossLimitR"] === "number"
                  ? { dailyLossLimitR: rawBase["dailyLossLimitR"] }
                  : {}),
                ...(typeof rawBase["feeRatePerSide"] === "number"
                  ? { feeRatePerSide: rawBase["feeRatePerSide"] }
                  : {}),
                ...(typeof rawBase["slippageRatePerSide"] === "number"
                  ? { slippageRatePerSide: rawBase["slippageRatePerSide"] }
                  : {}),
                ...(typeof rawBase["stopSlippageMultiplier"] === "number"
                  ? { stopSlippageMultiplier: rawBase["stopSlippageMultiplier"] }
                  : {}),
                ...(typeof rawBase["tpTradeThroughAtr"] === "number"
                  ? { tpTradeThroughAtr: rawBase["tpTradeThroughAtr"] }
                  : {}),
                ...(typeof rawBase["tpTradeThroughTick"] === "number"
                  ? { tpTradeThroughTick: rawBase["tpTradeThroughTick"] }
                  : {}),
                ...(typeof rawBase["costMultiplier"] === "number"
                  ? { costMultiplier: rawBase["costMultiplier"] }
                  : {}),
                ...(typeof rawBase["fundingCostEnabled"] === "boolean"
                  ? { fundingCostEnabled: rawBase["fundingCostEnabled"] }
                  : {}),
              }
            : undefined;

          const includeFunding =
            body["includeFunding"] === true ||
            parsedBaseline?.fundingCostEnabled === true;
          const tpTradeThroughAtr =
            typeof body["tpTradeThroughAtr"] === "number" &&
            Number.isFinite(body["tpTradeThroughAtr"])
              ? Math.max(0, Math.min(0.5, body["tpTradeThroughAtr"]))
              : parsedBaseline?.tpTradeThroughAtr;
          const tpTradeThroughTick =
            typeof body["tpTradeThroughTick"] === "number" &&
            Number.isFinite(body["tpTradeThroughTick"])
              ? Math.max(0, body["tpTradeThroughTick"])
              : parsedBaseline?.tpTradeThroughTick;
          const costMultiplier =
            typeof body["costMultiplier"] === "number" &&
            Number.isFinite(body["costMultiplier"])
              ? Math.max(0, Math.min(5, body["costMultiplier"]))
              : (parsedBaseline?.costMultiplier ?? 1);

          const fundingRates = includeFunding
            ? await fetchPaginatedFundingRates(
                rawSymbol,
                firstCandleMs,
                lastCandleMs + TIMEFRAME_SECONDS[rawInterval] * 1000
              )
            : [];

          const suiteOpts: BacktestSuiteOptions = {
            symbol: rawSymbol,
            profile: profileName,
            htfSeries,
            baselineParams: {
              ...parsedBaseline,
              symbol: rawSymbol,
              slippageRatePerSide:
                parsedBaseline?.slippageRatePerSide ??
                getDefaultSlippageForSymbol(rawSymbol),
              stopSlippageMultiplier:
                parsedBaseline?.stopSlippageMultiplier ??
                DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
              ...(tpTradeThroughAtr !== undefined ? { tpTradeThroughAtr } : {}),
              ...(tpTradeThroughTick !== undefined
                ? { tpTradeThroughTick }
                : {}),
              costMultiplier,
              fundingCostEnabled: includeFunding,
            },
            fundingRates,
            minRrValues: parseNumberList(body["minRrValues"]),
            entryModes: parseEntryModes(body["entryModes"]),
            slAtrBuffers: parseNumberList(body["slAtrBuffers"]),
            htfModes: parseHtfModes(
              body["htfModes"],
              body["requireHtfOptions"]
            ),
            requireKillZoneOptions: parseBoolList(body["requireKillZoneOptions"]),
            dcaOptions: parseBoolList(body["dcaOptions"]),
            runWalkForward: body["runWalkForward"] !== false,
            ...(typeof body["rollingWindows"] === "number"
              ? { rollingWindows: body["rollingWindows"] }
              : {}),
            ...(typeof body["minTrainTrades"] === "number"
              ? { minTrainTrades: body["minTrainTrades"] }
              : {}),
            ...(typeof body["minTestTrades"] === "number"
              ? { minTestTrades: body["minTestTrades"] }
              : {}),
          };

          const remainingMs = Math.max(1, deadlineMs - Date.now());
          const suiteResult = await cpuPool.runTask<BacktestSuiteResult>(
            {
              type: "backtestSuite",
              candles,
              suiteOpts,
              ...(options.testBacktestBurnMs !== undefined
                ? { testBurnMs: options.testBacktestBurnMs }
                : {}),
            },
            remainingMs
          );
          const stressedMetrics = evaluateSetupsMetrics(
            suiteResult.dcaOff.setups,
            {
              symbol: rawSymbol,
              feeRatePerSide: suiteResult.dcaOff.params.feeRatePerSide,
              slippageRatePerSide: suiteResult.dcaOff.params.slippageRatePerSide,
              stopSlippageMultiplier:
                suiteResult.dcaOff.params.stopSlippageMultiplier,
              costMultiplier: 1.5,
              fundingCostEnabled: includeFunding,
              fundingRates,
            }
          ).metrics;

          return {
            ...suiteResult,
            stressedMetrics,
            costModel: {
              symbolClass: classifySymbol(rawSymbol),
              feeRatePerSide:
                suiteResult.dcaOff.params.feeRatePerSide ??
                DEFAULT_FEE_RATE_PER_SIDE,
              entrySlippageRate:
                suiteResult.dcaOff.params.slippageRatePerSide ??
                getDefaultSlippageForSymbol(rawSymbol),
              stopSlippageMultiplier:
                suiteResult.dcaOff.params.stopSlippageMultiplier ??
                DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
              costMultiplier,
              fundingCostEnabled: includeFunding,
              fundingRateCount: fundingRates.length,
            },
          };
        });

        res.json({
          symbol: rawSymbol,
          interval: rawInterval,
          ...result,
        });
      } catch (err) {
        const statusCode =
          err instanceof Error &&
          "statusCode" in err &&
          typeof err.statusCode === "number"
            ? err.statusCode
            : 502;
        res.status(statusCode).json({
          error: err instanceof Error ? err.message : "Backtest execution failed",
        });
      }
    }
  );

  app.post(
    "/api/backtest/matrix",
    ownerAuth.requireOwnerAuth,
    backtestLimiter,
    async (req, res) => {
      const body = (typeof req.body === "object" && req.body !== null
        ? req.body
        : {}) as Record<string, unknown>;

      const defaultSymbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"];
      const defaultTimeframes: Timeframe[] = ["15m", "1h", "4h"];

      const symbols = Array.isArray(body["symbols"])
        ? body["symbols"]
            .filter((s): s is string => typeof s === "string")
            .map((s) => s.trim().toUpperCase())
            .filter((s) => SYMBOL_RE.test(s))
        : defaultSymbols;
      const timeframes = Array.isArray(body["timeframes"])
        ? body["timeframes"].filter(
            (tf): tf is Timeframe => typeof tf === "string" && isTimeframe(tf)
          )
        : defaultTimeframes;

      if (symbols.length === 0 || timeframes.length === 0) {
        res.status(400).json({ error: "Invalid symbols or timeframes list" });
        return;
      }

      const rawLimit =
        typeof body["candleLimit"] === "number" &&
        Number.isFinite(body["candleLimit"])
          ? Math.floor(body["candleLimit"])
          : 10_000;
      const candleLimit = Math.max(200, Math.min(maxBacktestCandles, rawLimit));
      const variants =
        body["preset"] === "phase93b"
          ? PHASE_93B_MATRIX_VARIANTS
          : body["preset"] === "phase93"
            ? PHASE_93_MATRIX_VARIANTS
            : DEFAULT_MATRIX_VARIANTS;
      const matrixProfile: StrategyProfileName = isStrategyProfileName(
        body["profile"]
      )
        ? body["profile"]
        : body["preset"] === "phase93b"
          ? "quality93b"
          : "default";

      const includeFunding = body["includeFunding"] === true;
      const matrixCostMultiplier =
        typeof body["costMultiplier"] === "number" &&
        Number.isFinite(body["costMultiplier"])
          ? Math.max(0, Math.min(5, body["costMultiplier"]))
          : 1;

      try {
        const rows = await cpuPool.runBacktestExclusive(async (deadlineMs) => {
          const collected: MatrixComparisonRow[] = [];
          for (const sym of symbols) {
            const htfCache = new Map<Timeframe, Candle[]>();
            let symFundingRates: HistoricalFundingRate[] | undefined;
            for (const tf of timeframes) {
              const candles = await fetchPaginatedKlines(sym, tf, candleLimit);
              if (candles.length < 40) continue;

              const firstCandleMs = (candles[0]?.time ?? 0) * 1000;
              const lastCandleMs =
                (candles[candles.length - 1]?.time ?? 0) * 1000;
              if (includeFunding && symFundingRates === undefined) {
                symFundingRates = await fetchPaginatedFundingRates(
                  sym,
                  firstCandleMs,
                  lastCandleMs + TIMEFRAME_SECONDS[tf] * 1000
                );
              }
              const htfSeries = [];
              for (const htf of DEFAULT_HTF_MAPPING[tf]) {
                const warmupMs = TIMEFRAME_SECONDS[htf] * 100 * 1000;
                const requiredStartMs = Math.max(0, firstCandleMs - warmupMs);
                const requiredEndMs =
                  lastCandleMs + TIMEFRAME_SECONDS[tf] * 1000;
                const toleranceMs = TIMEFRAME_SECONDS[htf] * 2000;
                const cachedHtf = htfCache.get(htf);
                const firstHtfMs =
                  (cachedHtf?.[0]?.time ?? Number.POSITIVE_INFINITY) * 1000;
                const lastHtfMs =
                  (cachedHtf?.[cachedHtf.length - 1]?.time ??
                    Number.NEGATIVE_INFINITY) * 1000;
                const coversRange =
                  cachedHtf !== undefined &&
                  cachedHtf.length > 0 &&
                  firstHtfMs <= requiredStartMs + toleranceMs &&
                  lastHtfMs >= lastCandleMs - toleranceMs;

                let htfCandles = coversRange ? cachedHtf : undefined;
                if (!htfCandles) {
                  htfCandles = await fetchPaginatedKlines(
                    sym,
                    htf,
                    5000,
                    requiredStartMs,
                    requiredEndMs
                  );
                  htfCache.set(htf, htfCandles);
                }
                htfSeries.push({ htf, candles: htfCandles });
              }

              const remainingMs = Math.max(1, deadlineMs - Date.now());
              const matrixRows = await cpuPool.runTask<MatrixComparisonRow[]>(
                {
                  type: "matrixEval",
                  symbol: sym,
                  timeframe: tf,
                  candles,
                  htfSeries,
                  variants,
                  matrixOptions: {
                    costMultiplier: matrixCostMultiplier,
                    fundingCostEnabled: includeFunding,
                    ...(symFundingRates !== undefined
                      ? { fundingRates: symFundingRates }
                      : {}),
                  },
                  ...(options.testBacktestBurnMs !== undefined
                    ? { testBurnMs: options.testBacktestBurnMs }
                    : {}),
                },
                remainingMs
              );
              collected.push(...matrixRows);
            }
          }
          return collected;
        });

        res.json({
          profile: matrixProfile,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
          altSlippageRatePerSide: DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE,
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: matrixCostMultiplier,
          fundingCostEnabled: includeFunding,
          rows,
        });
      } catch (err) {
        const statusCode =
          err instanceof Error &&
          "statusCode" in err &&
          typeof err.statusCode === "number"
            ? err.statusCode
            : 502;
        res.status(statusCode).json({
          error:
            err instanceof Error
              ? err.message
              : "Matrix backtest execution failed",
        });
      }
    }
  );

  async function getDerivativesSnapshot(
    rawSymbol: string
  ): Promise<DerivativesSnapshot> {
    const cached = derivativesCache.get(rawSymbol);
    if (cached) return cached;

    let pending = inFlightDerivatives.get(rawSymbol);
    if (!pending) {
      pending = (async () => {
        const [premResp, oiResp, histResp] = await Promise.all([
          fetcher(
            `${BINANCE_FAPI_BASE}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(rawSymbol)}`
          ),
          fetcher(
            `${BINANCE_FAPI_BASE}/fapi/v1/openInterest?symbol=${encodeURIComponent(rawSymbol)}`
          ),
          fetcher(
            `${BINANCE_FAPI_BASE}/futures/data/openInterestHist?symbol=${encodeURIComponent(rawSymbol)}&period=1h&limit=25`
          ).catch(() => null),
        ]);

        if (!premResp.ok) {
          const err = new Error(
            `Upstream premiumIndex failed: ${String(premResp.status)}`
          );
          (err as Error & { statusCode?: number }).statusCode =
            premResp.status === 429 || premResp.status === 418 ? 429 : 502;
          throw err;
        }
        if (!oiResp.ok) {
          const err = new Error(
            `Upstream openInterest failed: ${String(oiResp.status)}`
          );
          (err as Error & { statusCode?: number }).statusCode =
            oiResp.status === 429 || oiResp.status === 418 ? 429 : 502;
          throw err;
        }

        const [premRaw, oiRaw, histRaw] = await Promise.all([
          premResp.json(),
          oiResp.json(),
          histResp && histResp.ok
            ? histResp.json().catch(() => [])
            : Promise.resolve([]),
        ]);

        const prem = parsePremiumIndex(premRaw);
        const openInterest = parseOpenInterest(oiRaw);
        const hist = parseOpenInterestHist(histRaw);

        let openInterestValue: number | null =
          Number.isFinite(openInterest * prem.markPrice)
            ? openInterest * prem.markPrice
            : null;
        let oiChange1hPct: number | null = null;
        let oiChange24hPct: number | null = null;

        if (hist.length > 0) {
          const latestHist = hist[hist.length - 1];
          if (latestHist && latestHist.sumOpenInterestValue > 0) {
            openInterestValue = latestHist.sumOpenInterestValue;
          }
          if (hist.length >= 2) {
            const prev1h = hist[hist.length - 2];
            if (prev1h && prev1h.sumOpenInterest > 0) {
              oiChange1hPct =
                ((openInterest - prev1h.sumOpenInterest) /
                  prev1h.sumOpenInterest) *
                100;
            }
            const oldest = hist[0];
            const latestTs = latestHist?.timestamp ?? 0;
            if (
              oldest &&
              oldest.sumOpenInterest > 0 &&
              latestTs - oldest.timestamp >= 12 * 3600_000
            ) {
              oiChange24hPct =
                ((openInterest - oldest.sumOpenInterest) /
                  oldest.sumOpenInterest) *
                100;
            }
          }
        }

        const snapshot: DerivativesSnapshot = {
          symbol: rawSymbol,
          markPrice: prem.markPrice,
          indexPrice: prem.indexPrice,
          fundingRate: prem.fundingRate,
          nextFundingTime: prem.nextFundingTime,
          fundingExtreme: Math.abs(prem.fundingRate) >= 0.0005,
          openInterest,
          openInterestValue,
          oiChange1hPct,
          oiChange24hPct,
          fetchedAt: now(),
        };
        derivativesCache.set(rawSymbol, snapshot, DERIVATIVES_TTL_MS);
        return snapshot;
      })().finally(() => {
        inFlightDerivatives.delete(rawSymbol);
      });
      inFlightDerivatives.set(rawSymbol, pending);
    }

    return pending;
  }

  const FUTURES_DATA_PERIODS = new Set([
    "5m",
    "15m",
    "30m",
    "1h",
    "2h",
    "4h",
    "6h",
    "12h",
    "1d",
  ]);
  const DERIVATIVES_SERIES_TTL_MS = 5 * 60_000;

  function parseOptionalUnixSec(raw: unknown): number | undefined {
    if (typeof raw !== "string" || raw.trim() === "") return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return Number.NaN;
    return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
  }

  async function handleDerivativesSeriesRequest(
    req: Request,
    res: Response,
    metric: DerivativesMetricKey,
    defaultPeriod: string
  ): Promise<void> {
    const rawSymbol =
      typeof req.query["symbol"] === "string"
        ? req.query["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }

    const period =
      metric === "funding"
        ? "8h"
        : typeof req.query["period"] === "string" &&
            req.query["period"].trim() !== ""
          ? req.query["period"].trim()
          : defaultPeriod;
    if (metric !== "funding" && !FUTURES_DATA_PERIODS.has(period)) {
      res.status(400).json({ error: "Invalid period" });
      return;
    }

    const startSec = parseOptionalUnixSec(req.query["startTime"]);
    const endSecParam = parseOptionalUnixSec(req.query["endTime"]);
    if (Number.isNaN(startSec) || Number.isNaN(endSecParam)) {
      res.status(400).json({ error: "Invalid startTime or endTime" });
      return;
    }
    const nowSec = Math.floor(now() / 1000);
    const endSec = endSecParam ?? nowSec;
    if (startSec !== undefined && startSec > endSec) {
      res.status(400).json({ error: "startTime must be <= endTime" });
      return;
    }
    const maxLimit = metric === "funding" ? 1000 : 500;
    const rawLimit = Number(req.query["limit"]);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(maxLimit, Math.floor(rawLimit))
        : maxLimit;

    const cacheKey = `${metric}:${rawSymbol}:${period}:${String(startSec ?? "")}:${String(endSec)}:${String(limit)}`;
    const memHit = derivativesSeriesCache.get(cacheKey);
    if (memHit) {
      res.json({
        symbol: rawSymbol,
        metric,
        period,
        points: memHit.points,
        count: memHit.points.length,
        cached: true,
        fetchedAt: memHit.fetchedAt,
      });
      return;
    }

    const queryStored = (): readonly unknown[] => {
      const range = {
        ...(startSec !== undefined ? { startSec } : {}),
        endSec,
        limit,
      };
      if (metric === "funding") {
        return derivativesStore.queryFundingRates(rawSymbol, range);
      }
      if (metric === "open_interest") {
        return derivativesStore.queryOpenInterest(rawSymbol, period, range);
      }
      return derivativesStore.queryLongShortRatio(
        rawSymbol,
        metric,
        period,
        range
      );
    };

    const coverage = derivativesStore.getCoverage(rawSymbol, metric, period);
    const isSqliteFresh =
      coverage.count > 0 &&
      coverage.lastUpdatedAtMs !== null &&
      now() - coverage.lastUpdatedAtMs < DERIVATIVES_SERIES_TTL_MS &&
      (endSecParam === undefined ||
        (coverage.maxTsSec !== null && coverage.maxTsSec >= endSec)) &&
      (startSec === undefined ||
        (coverage.minTsSec !== null && coverage.minTsSec <= startSec));
    if (isSqliteFresh) {
      const storedPoints = queryStored();
      const fetchedAt = coverage.lastUpdatedAtMs;
      derivativesSeriesCache.set(
        cacheKey,
        { points: storedPoints, fetchedAt },
        DERIVATIVES_SERIES_TTL_MS
      );
      res.json({
        symbol: rawSymbol,
        metric,
        period,
        points: storedPoints,
        count: storedPoints.length,
        cached: true,
        fetchedAt,
      });
      return;
    }

    try {
      const qs = new URLSearchParams({
        symbol: rawSymbol,
        limit: String(limit),
      });
      if (metric !== "funding") {
        qs.set("period", period);
      }
      if (startSec !== undefined) {
        qs.set("startTime", String(startSec * 1000));
      }
      if (endSecParam !== undefined) {
        qs.set("endTime", String(endSecParam * 1000));
      }

      const upstreamPath =
        metric === "funding"
          ? "/fapi/v1/fundingRate"
          : metric === "open_interest"
            ? "/futures/data/openInterestHist"
            : metric === "global_ls_ratio"
              ? "/futures/data/globalLongShortAccountRatio"
              : "/futures/data/topLongShortPositionRatio";

      const resp = await fetcher(
        `${BINANCE_FAPI_BASE}${upstreamPath}?${qs.toString()}`
      );
      if (!resp.ok) {
        const statusCode =
          resp.status === 429 || resp.status === 418 ? 429 : 502;
        res
          .status(statusCode)
          .json({ error: `Upstream ${metric} failed: ${String(resp.status)}` });
        return;
      }
      const raw = await resp.json();
      const tsNow = now();
      if (metric === "funding") {
        const batch = parseFundingRates(raw);
        derivativesStore.upsertFundingRates(rawSymbol, batch, tsNow);
      } else if (metric === "open_interest") {
        const rawHist = parseOpenInterestHist(raw);
        const converted: HistoricalOpenInterestPoint[] = rawHist.map((p) => ({
          time: Math.floor(p.timestamp / 1000),
          sumOpenInterest: p.sumOpenInterest,
          sumOpenInterestValue: p.sumOpenInterestValue,
        }));
        derivativesStore.upsertOpenInterest(rawSymbol, period, converted, tsNow);
      } else {
        const lsPoints: LongShortRatioPoint[] = parseLongShortRatio(raw);
        derivativesStore.upsertLongShortRatio(
          rawSymbol,
          metric,
          period,
          lsPoints,
          tsNow
        );
      }

      const points = queryStored();
      derivativesSeriesCache.set(
        cacheKey,
        { points, fetchedAt: tsNow },
        DERIVATIVES_SERIES_TTL_MS
      );
      res.json({
        symbol: rawSymbol,
        metric,
        period,
        points,
        count: points.length,
        cached: false,
        fetchedAt: tsNow,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : `Failed to fetch derivatives ${metric}`,
      });
    }
  }

  app.get("/api/derivatives/funding", (req, res) => {
    void handleDerivativesSeriesRequest(req, res, "funding", "8h");
  });

  app.get("/api/derivatives/open-interest", (req, res) => {
    void handleDerivativesSeriesRequest(req, res, "open_interest", "1h");
  });

  app.get("/api/derivatives/global-long-short", (req, res) => {
    void handleDerivativesSeriesRequest(req, res, "global_ls_ratio", "1h");
  });

  app.get("/api/derivatives/top-long-short", (req, res) => {
    void handleDerivativesSeriesRequest(req, res, "top_ls_ratio", "1h");
  });

  app.get("/api/derivatives", async (req, res) => {
    const rawSymbol =
      typeof req.query["symbol"] === "string"
        ? req.query["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }

    try {
      const snapshot = await getDerivativesSnapshot(rawSymbol);
      res.json(snapshot);
    } catch (err) {
      const statusCode =
        err instanceof Error &&
        "statusCode" in err &&
        typeof err.statusCode === "number"
          ? err.statusCode
          : 502;
      res.status(statusCode).json({
        error:
          err instanceof Error
            ? err.message
            : "Failed to load derivatives data",
      });
    }
  });

  app.get("/api/auth/status", (req, res) => {
    res.json(ownerAuth.getStatus(req));
  });

  const loginLimiter = options.disableRateLimit
    ? (_req: Request, _res: Response, next: NextFunction) => {
        next();
      }
    : rateLimit({
        windowMs: 15 * 60_000,
        limit: 10,
        standardHeaders: "draft-7",
        legacyHeaders: false,
      });

  app.post("/api/auth/login", loginLimiter, (req, res) => {
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    const password =
      typeof body["password"] === "string" ? body["password"] : "";

    if (!ownerAuth.verifyPassword(password)) {
      res.status(401).json({ error: "Invalid owner password" });
      return;
    }
    if (ownerAuth.authRequired) {
      const token = ownerAuth.issueToken();
      ownerAuth.setSessionCookie(req, res, token);
    }
    res.json({ authenticated: true });
  });

  app.post("/api/auth/logout", (req, res) => {
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    const everywhere =
      req.query["everywhere"] === "true" || body["everywhere"] === true;

    if (everywhere) {
      if (ownerAuth.authRequired && !ownerAuth.getStatus(req).authenticated) {
        res.status(401).json({ error: "Owner authentication required" });
        return;
      }
      const tokenVersion = ownerAuth.logoutEverywhere();
      ownerAuth.clearSessionCookie(req, res);
      res.json({ authenticated: !ownerAuth.authRequired, tokenVersion });
      return;
    }

    ownerAuth.clearSessionCookie(req, res);
    res.json({ authenticated: !ownerAuth.authRequired });
  });

  app.post("/api/auth/logout-all", ownerAuth.requireOwnerAuth, (req, res) => {
    const tokenVersion = ownerAuth.logoutEverywhere();
    ownerAuth.clearSessionCookie(req, res);
    res.json({ authenticated: !ownerAuth.authRequired, tokenVersion });
  });

  const enableDebugIp =
    options.enableDebugIp ?? process.env["DEBUG_IP"] === "true";
  if (enableDebugIp) {
    app.get("/api/debug/ip", ownerAuth.requireOwnerAuth, (req, res) => {
      res.json({
        ip: req.ip ?? null,
        ips: req.ips,
        cfConnectingIp: req.get("cf-connecting-ip") ?? null,
        xForwardedFor: req.get("x-forwarded-for") ?? null,
      });
    });
  }

  app.get("/api/pins", (req, res) => {
    const rawSymbol =
      typeof req.query["symbol"] === "string"
        ? req.query["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    res.json({ pins: pinsStore.listPins(rawSymbol) });
  });

  app.post("/api/pins", ownerAuth.requireOwnerAuth, (req, res) => {
    try {
      const pin = pinsStore.upsertPin(req.body, now());
      res.status(201).json({ pin });
    } catch (err) {
      if (err instanceof PinValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to save pin" });
    }
  });

  app.delete("/api/pins/:id", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawId = req.params["id"];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) {
      res.status(400).json({ error: "Missing pin id" });
      return;
    }
    const deleted = pinsStore.deletePin(id);
    if (!deleted) {
      res.status(404).json({ error: "Pin not found" });
      return;
    }
    res.json({ deleted: true });
  });

  app.delete("/api/pins", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawSymbol =
      typeof req.query["symbol"] === "string"
        ? req.query["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    let ids: string[] | undefined;
    if (Array.isArray(body["ids"])) {
      ids = body["ids"].filter((v): v is string => typeof v === "string" && v.length > 0);
    } else if (typeof req.query["ids"] === "string" && req.query["ids"].length > 0) {
      ids = req.query["ids"]
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    }
    const deletedCount = pinsStore.deletePins(rawSymbol, ids);
    res.json({ deletedCount });
  });

  app.get("/api/drawings", (req, res) => {
    const rawSymbol =
      typeof req.query["symbol"] === "string"
        ? req.query["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    res.json({ drawings: drawingsStore.listDrawings(rawSymbol) });
  });

  app.post("/api/drawings", ownerAuth.requireOwnerAuth, (req, res) => {
    try {
      const drawing = drawingsStore.upsertDrawing(req.body, now());
      res.status(201).json({ drawing });
    } catch (err) {
      if (err instanceof DrawingValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to save drawing" });
    }
  });

  app.put("/api/drawings/:id", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawId = req.params["id"];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) {
      res.status(400).json({ error: "Missing drawing id" });
      return;
    }
    try {
      const drawing = drawingsStore.updateDrawing(id, req.body, now());
      res.json({ drawing });
    } catch (err) {
      if (err instanceof DrawingValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to update drawing" });
    }
  });

  app.delete("/api/drawings/:id", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawId = req.params["id"];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) {
      res.status(400).json({ error: "Missing drawing id" });
      return;
    }
    const deleted = drawingsStore.deleteDrawing(id);
    if (!deleted) {
      res.status(404).json({ error: "Drawing not found" });
      return;
    }
    res.json({ deleted: true });
  });

  app.delete("/api/drawings", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawSymbol =
      typeof req.query["symbol"] === "string"
        ? req.query["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    const deletedCount = drawingsStore.deleteDrawingsBySymbol(rawSymbol);
    res.json({ deletedCount });
  });

  const fetchSeries = (
    sym: string,
    interval: ExtendedTimeframe,
    limit: number,
    forceRefresh = false
  ) => fetchCachedKlinesBatch(sym, interval, limit, undefined, forceRefresh);

  const screenerService = createScreenerService({
    fetcher,
    fetchSeries,
    getDailyBtcBias: async (forceRefresh = false) => {
      const res = await getOrComputeDailyBtcBias(db, fetchSeries, {
        forceRefresh,
        nowMs: now(),
      });
      return res.today;
    },
    getDerivatives: getDerivativesSnapshot,
    getWatchlistSymbols: () => watchlistStore.getSymbols(),
    getTradingSymbols: async () => {
      const payload = await fetchExchangeSymbolsPayload();
      return new Set(payload.symbols.map((s) => s.symbol));
    },
    onScanLog: options.onScanLog,
    now,
    runCpuTask: <T>(task: CpuWorkerTask) => cpuPool.runTask<T>(task),
  });

  const tradeMonitorService = createTradeMonitorService(tradesStore, {
    fetchSeries,
    now,
    onTradeUpdated: (prev, next, currentPrice) => {
      if (prev.status === "pending" && next.status === "active") {
        const msg = `🟢 *${next.symbol} ${next.direction.toUpperCase()} ENTRY 1 FILLED* @ ${String(next.effectiveEntry)} (Live @ ${String(currentPrice)})`;
        botEvents.publishEvent({
          dedupeKey: `trade:${next.id}:filled`,
          eventType: "trade_update",
          symbol: next.symbol,
          severity: "info",
          textMessage: msg,
          payload: {
            tradeId: next.id,
            status: next.status,
            effectiveEntry: next.effectiveEntry,
            currentPrice,
          },
        });
      }
      if (!prev.zone2Filled && next.zone2Filled) {
        const msg = `📥 *${next.symbol} ${next.direction.toUpperCase()} ZONE 2 (DCA) FILLED* -> Avg Entry ${String(next.effectiveEntry)}`;
        botEvents.publishEvent({
          dedupeKey: `trade:${next.id}:zone2`,
          eventType: "trade_update",
          symbol: next.symbol,
          severity: "info",
          textMessage: msg,
          payload: {
            tradeId: next.id,
            effectiveEntry: next.effectiveEntry,
            filledRiskUnits: next.filledRiskUnits,
            currentPrice,
          },
        });
      }
      const newAlerts = next.alerts.slice(prev.alerts.length);
      for (const alert of newAlerts) {
        const msg = formatTradeUpdateMessage(next, alert, currentPrice);
        botEvents.publishEvent({
          dedupeKey: `trade:${next.id}:${alert.code}:${String(alert.at)}`,
          eventType: "trade_update",
          symbol: next.symbol,
          severity: alert.severity,
          textMessage: msg,
          payload: {
            tradeId: next.id,
            alert,
            status: next.status,
            currentStopLoss: next.currentStopLoss,
            realizedR: next.realizedR,
            currentPrice,
          },
        });
      }
    },
  });

  if (options.enableScheduler) {
    startDailyBtcBiasScheduler(db, fetchSeries, now);
    startScannerPrewarmScheduler(screenerService, now, async (scanRes) => {
      await runAutoScanAlertCycle({
        scanRes,
        getCoinDetail: (sym) =>
          screenerService.getCoinDetail(sym, false, scanRes.profile),
        countDailySignals: (dayKey) => botEvents.countDailySignals(dayKey),
        maxDailySignals: botEvents.maxDailySignals,
        hasEventByDedupeKey: (dedupeKey) =>
          botEvents.hasEventByDedupeKey(dedupeKey),
        hasRecentSymbolDirectionSignal: (sym, dir) =>
          botEvents.hasRecentSymbolDirectionSignal(sym, dir),
        countOpenPaperTrades: () => tradesStore.countOpenPaperTrades(),
        getDailyClosedRealizedR: (dayKey) =>
          tradesStore.getDailyClosedPaperRealizedR(dayKey),
        trackPaperTrade: ({ symbol, entry, currentPrice, dedupeKey, profile }) => {
          const setup = entry.setup;
          const autoTradeId = `auto:${dedupeKey}`.slice(0, 128);
          const grade = entry.grade ?? classifySetupGrade(setup);
          const status = setup.status === "active" ? "active" : "pending";
          const filledAtMs =
            status === "active"
              ? (setup.filledAt ?? setup.formedAt) * 1000
              : undefined;
          tradesStore.trackAutoSignalIfAbsent(
            {
              id: autoTradeId,
              symbol,
              timeframe: entry.sourceTf,
              source:
                entry.category === "Watch Plan" ? "scanner_watch" : "scanner_live",
              mode: "paper",
              direction: setup.direction,
              status,
              entry1: setup.entry,
              zone2Entry: setup.zone2Entry ?? null,
              initialStopLoss: setup.stopLoss,
              tp1: setup.tp1,
              tp2: setup.tp2,
              riskMultiplier:
                entry.riskTier === "half" ? 0.5 : entry.riskMultiplier,
              grade,
              ...(filledAtMs !== undefined ? { filledAt: filledAtMs } : {}),
              ...(currentPrice !== undefined ? { currentPrice } : {}),
              notes: `Auto-tracked (${profile}; formedAt=${String(setup.formedAt)}; dedupe=${dedupeKey})`,
            },
            now()
          );
        },
        nowMs: now(),
        publishEvent: (ev) => botEvents.publishEvent(ev),
        onAlertLog: options.onAlertLog,
      });
    });
    startTradeMonitorScheduler(tradeMonitorService, now);
  }

  app.get("/api/trades", (_req, res) => {
    const trades = tradesStore.listTrades();
    res.json({ trades, stats: computeJournalStats(trades) });
  });

  app.post("/api/trades", ownerAuth.requireOwnerAuth, (req, res) => {
    try {
      const trade = tradesStore.createTrade(req.body, now());
      res.status(201).json({ trade });
    } catch (err) {
      if (err instanceof TradeValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to track trade" });
    }
  });

  app.post("/api/trades/evaluate", ownerAuth.requireOwnerAuth, async (_req, res) => {
    try {
      const trades = await tradeMonitorService.evaluateOpenTrades(now());
      res.json({ trades, stats: computeJournalStats(trades) });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error ? err.message : "Failed to evaluate tracked trades",
      });
    }
  });

  app.post("/api/trades/:id/action", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawId = req.params["id"];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) {
      res.status(400).json({ error: "Missing trade id" });
      return;
    }
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    try {
      const trade = tradesStore.applyManualAction(
        id,
        body["action"],
        body["closePrice"],
        now()
      );
      res.json({ trade });
    } catch (err) {
      if (err instanceof TradeValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to update tracked trade" });
    }
  });

  app.delete("/api/trades/:id", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawId = req.params["id"];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) {
      res.status(400).json({ error: "Missing trade id" });
      return;
    }
    const deleted = tradesStore.deleteTrade(id);
    if (!deleted) {
      res.status(404).json({ error: "Tracked trade not found" });
      return;
    }
    res.json({ deleted: true });
  });

  app.get("/api/btc-bias", async (_req, res) => {
    try {
      const result = await getOrComputeDailyBtcBias(db, fetchSeries, {
        nowMs: now(),
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error ? err.message : "Failed to compute BTC bias",
      });
    }
  });

  app.post("/api/btc-bias/refresh", ownerAuth.requireOwnerAuth, async (_req, res) => {
    try {
      const result = await getOrComputeDailyBtcBias(db, fetchSeries, {
        forceRefresh: true,
        nowMs: now(),
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error ? err.message : "Failed to refresh BTC bias",
      });
    }
  });

  app.get("/api/scanner/watchlist", (_req, res) => {
    res.json({ symbols: watchlistStore.getSymbols() });
  });

  app.put("/api/scanner/watchlist", ownerAuth.requireOwnerAuth, (req, res) => {
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    const raw = body["symbols"];
    if (typeof raw !== "string" && !Array.isArray(raw)) {
      res.status(400).json({ error: "Expected symbols array or string" });
      return;
    }
    const symbols = watchlistStore.setSymbols(raw);
    screenerService.invalidateStage2Cache();
    res.json({ symbols });
  });

  app.get(
    "/api/scanner",
    requireOwnerOnForceRefresh,
    scannerRefreshLimiter,
    async (req, res) => {
      const rawMinVol = Number(req.query["minVolume"]);
      const rawLimit = Number(req.query["limit"]);
      const cryptoOnly = req.query["cryptoOnly"] !== "false";
      const forceRefresh = req.query["forceRefresh"] === "true";
      const profile: StrategyProfileName = isStrategyProfileName(
        req.query["profile"]
      )
        ? req.query["profile"]
        : "quality93b";
      try {
        const result = await screenerService.scanMarket({
          profile,
          ...(Number.isFinite(rawMinVol) && rawMinVol > 0
            ? { minVolumeUsd: rawMinVol }
            : {}),
          ...(Number.isFinite(rawLimit) && rawLimit > 0 ? { limit: rawLimit } : {}),
          cryptoOnly,
          forceRefresh,
        });
        res.json(result);
      } catch (err) {
        const statusCode =
          err instanceof Error &&
          "statusCode" in err &&
          typeof err.statusCode === "number"
            ? err.statusCode
            : 502;
        res.status(statusCode).json({
          error:
            err instanceof Error ? err.message : "Failed to run market scanner",
        });
      }
    }
  );

  app.get(
    "/api/scanner/coin/:symbol",
    requireOwnerOnForceRefresh,
    scannerRefreshLimiter,
    async (req, res) => {
      const rawSymbol =
        typeof req.params["symbol"] === "string"
          ? req.params["symbol"].trim().toUpperCase()
          : "";
      if (!SYMBOL_RE.test(rawSymbol)) {
        res.status(400).json({ error: "Invalid symbol" });
        return;
      }
      const forceRefresh = req.query["forceRefresh"] === "true";
      const profile: StrategyProfileName = isStrategyProfileName(
        req.query["profile"]
      )
        ? req.query["profile"]
        : "quality93b";
      try {
        const result = await screenerService.getCoinDetail(
          rawSymbol,
          forceRefresh,
          profile
        );
        res.json(result);
      } catch (err) {
        const statusCode =
          err instanceof Error &&
          "statusCode" in err &&
          typeof err.statusCode === "number"
            ? err.statusCode
            : 502;
        res.status(statusCode).json({
          error:
            err instanceof Error
              ? err.message
              : "Failed to load scanner coin detail",
        });
      }
    }
  );

  function normalizeBotSymbol(raw: unknown): string {
    if (typeof raw !== "string") return "";
    const clean = raw.trim().toUpperCase();
    if (!clean) return "";
    if (
      !clean.endsWith("USDT") &&
      !clean.endsWith("BUSD") &&
      !clean.includes("_")
    ) {
      return `${clean}USDT`;
    }
    return clean;
  }

  app.get("/api/bot-keys", ownerAuth.requireOwnerAuth, (_req, res) => {
    res.json({ keys: botKeysStore.listKeys() });
  });

  app.post("/api/bot-keys", ownerAuth.requireOwnerAuth, (req, res) => {
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    try {
      const created = botKeysStore.createKey(body["name"], now());
      res.status(201).json(created);
    } catch (err) {
      if (err instanceof BotKeyValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to create bot API key" });
    }
  });

  app.delete("/api/bot-keys/:id", ownerAuth.requireOwnerAuth, (req, res) => {
    const rawId = req.params["id"];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) {
      res.status(400).json({ error: "Missing key id" });
      return;
    }
    const revoked = botKeysStore.revokeKey(id, now());
    if (!revoked) {
      res.status(404).json({ error: "Bot API key not found or already revoked" });
      return;
    }
    res.json({ revoked: true });
  });

  app.get("/api/bot/events", botAuth.requireBotAuth, (req, res) => {
    const rawAfter = Number(req.query["afterId"]);
    const rawLimit = Number(req.query["limit"]);
    const afterId =
      Number.isFinite(rawAfter) && rawAfter >= 0 ? Math.floor(rawAfter) : 0;
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 50;
    res.json(botEvents.listEvents({ afterId, limit }));
  });

  app.get("/api/bot/watchlist", botAuth.requireBotAuth, (_req, res) => {
    const symbols = watchlistStore.getSymbols();
    const text =
      symbols.length > 0
        ? `📌 *Pinned Scanner Watchlist (${String(symbols.length)}):* ${symbols.join(", ")}`
        : "📌 *Pinned Scanner Watchlist is empty.*";
    res.json({ symbols, text });
  });

  app.post("/api/bot/watchlist", botAuth.requireBotAuth, (req, res) => {
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    const action =
      typeof body["action"] === "string"
        ? body["action"].trim().toLowerCase()
        : "add";
    if (action === "set") {
      const raw = body["symbols"];
      if (typeof raw !== "string" && !Array.isArray(raw)) {
        res.status(400).json({ error: "Expected symbols for action=set" });
        return;
      }
      const symbols = watchlistStore.setSymbols(raw);
      screenerService.invalidateStage2Cache();
      res.json({
        symbols,
        text: `📌 Watchlist updated (${String(symbols.length)}): ${symbols.join(", ") || "empty"}`,
      });
      return;
    }
    if (action === "remove") {
      const { symbols, removed } = watchlistStore.removeSymbol(body["symbol"]);
      if (!removed) {
        res.status(400).json({ error: "Symbol not in watchlist or invalid" });
        return;
      }
      screenerService.invalidateStage2Cache();
      res.json({
        symbols,
        removed,
        text: `🗑️ Removed ${removed} from watchlist. Active (${String(symbols.length)}): ${symbols.join(", ") || "empty"}`,
      });
      return;
    }
    const { symbols, added } = watchlistStore.addSymbol(body["symbol"]);
    if (!added) {
      res.status(400).json({ error: "Invalid USDT symbol" });
      return;
    }
    screenerService.invalidateStage2Cache();
    res.json({
      symbols,
      added,
      text: `📌 Pinned ${added} to watchlist. Active (${String(symbols.length)}): ${symbols.join(", ")}`,
    });
  });

  app.get("/api/bot/bias", botAuth.requireBotAuth, async (_req, res) => {
    try {
      const result = await getOrComputeDailyBtcBias(db, fetchSeries, {
        nowMs: now(),
      });
      const b = result.today;
      const text = [
        `🧭 *DAILY BTC BIAS (${b.dayKey} UTC): ${b.bias}*`,
        `BTC: $${String(b.btcPrice)} | 1D: ${b.d1Trend} | 4h: ${b.h4Trend}`,
        b.reasons.join(" · "),
      ]
        .filter((line) => line.length > 0)
        .join("\n");
      res.json({ bias: b, history: result.history, text });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error ? err.message : "Failed to compute BTC bias",
      });
    }
  });

  app.get("/api/bot/scan", botAuth.requireBotAuth, async (req, res) => {
    const rawLimit = Number(req.query["limit"]);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(25, Math.floor(rawLimit))
        : 10;
    try {
      const scan = await screenerService.scanMarket({
        limit,
        cryptoOnly: true,
      });
      const lines = [
        `🔎 *Screener (${String(scan.coins.length)} coins)* · BTC Bias: ${scan.dailyBtcBias.bias}`,
      ];
      if (scan.btcIntradayWarning.active && scan.btcIntradayWarning.message) {
        lines.push(`⚠️ ${scan.btcIntradayWarning.message}`);
      }
      for (const c of scan.coins.slice(0, 8)) {
        const badge = c.hasLiveSetup
          ? `LIVE ${c.bestSetupDirection?.toUpperCase() ?? ""}`
          : c.watchPlanCount > 0
            ? `WATCH (${c.nearestWatchDirection?.toUpperCase() ?? ""} ${c.nearestWatchDistancePct !== null ? `${c.nearestWatchDistancePct.toFixed(1)}%` : ""})`
            : `Score ${String(c.screenerScore)}`;
        lines.push(
          `• ${c.symbol} $${String(c.lastPrice)} (${c.priceChangePercent >= 0 ? "+" : ""}${c.priceChangePercent.toFixed(1)}%) — ${badge}`
        );
      }
      res.json({
        coins: scan.coins,
        dailyBtcBias: scan.dailyBtcBias,
        btcIntradayWarning: scan.btcIntradayWarning,
        text: lines.join("\n"),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : "Failed to run bot scan",
      });
    }
  });

  app.get("/api/bot/signal/:symbol", botAuth.requireBotAuth, async (req, res) => {
    const sym = normalizeBotSymbol(req.params["symbol"]);
    if (!SYMBOL_RE.test(sym)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    try {
      const detail = await screenerService.getCoinDetail(sym);
      const nowSec = Math.floor(now() / 1000);
      const validLiveEntries = detail.liveEntries.filter(
        (e) =>
          !isSetupInvalidatedOrCompleted(e.setup, {
            currentPrice: detail.lastPrice,
          }) && !isLiveSetupStale(e.setup, e.sourceTf, nowSec)
      );
      const minWatchSlDist = (sourceTf: string): number => {
        if (sourceTf === "4h") {
          return sym === "BTCUSDT" || sym === "ETHUSDT" ? 0.006 : 0.01;
        }
        return 0.004;
      };
      const validWatchPlans = detail.watchPlans.filter((wp) => {
        if (
          !Number.isFinite(wp.entry1) ||
          wp.entry1 <= 0 ||
          !Number.isFinite(wp.stopLoss) ||
          wp.stopLoss <= 0 ||
          !Number.isFinite(wp.tp1) ||
          wp.tp1 <= 0 ||
          wp.rewardRisk < 1.8 ||
          wp.distancePct > 12
        ) {
          return false;
        }
        const slDistPct = Math.abs(wp.entry1 - wp.stopLoss) / wp.entry1;
        if (!Number.isFinite(slDistPct) || slDistPct < minWatchSlDist(wp.sourceTf)) {
          return false;
        }
        return !isSetupInvalidatedOrCompleted(
          {
            direction: wp.direction,
            status: "pending",
            stopLoss: wp.stopLoss,
            tp1: wp.tp1,
            formedAt: wp.inspectArtifacts.poi?.formedAt ?? 0,
          },
          { currentPrice: detail.lastPrice }
        );
      });
      const topLive = validLiveEntries[0];
      const topWatch = validWatchPlans[0];
      const card = topLive
        ? formatTradeSignalMessage({
            symbol: sym,
            direction: topLive.setup.direction,
            entry1: topLive.setup.entry,
            entryMode: topLive.setup.status === "active" ? "market" : "limit",
            zone2Entry: topLive.setup.zone2Entry ?? null,
            stopLoss: topLive.setup.stopLoss,
            tp1: topLive.setup.tp1,
            tp2: topLive.setup.tp2,
            riskTier: topLive.riskTier,
            riskMultiplier: topLive.riskTier === "half" ? 0.5 : topLive.riskMultiplier,
            category: topLive.category,
            tradeId: topLive.setup.id,
            timeframe: topLive.sourceTf,
            score: topLive.setup.score,
            warnings: topLive.warnings,
          })
        : topWatch
          ? formatTradeSignalMessage({
              symbol: sym,
              direction: topWatch.direction,
              entry1: topWatch.entry1,
              entryMode: "limit",
              zone2Entry: topWatch.zone2Entry,
              stopLoss: topWatch.stopLoss,
              tp1: topWatch.tp1,
              tp2: topWatch.tp2,
              riskTier: topWatch.riskTier,
              riskMultiplier: topWatch.riskTier === "half" ? 0.5 : topWatch.riskMultiplier,
              category: "Watch Plan",
              tradeId: topWatch.id,
              timeframe: topWatch.sourceTf,
              score: topWatch.score,
              warnings: topWatch.warnings,
            })
          : null;

      const scenarioFallbackText = [
        "⚠️ No active setup right now — Watch Scenario Only",
        ...detail.scenarioMap.summaryLines,
      ].join("\n");

      res.json({
        symbol: sym,
        lastPrice: detail.lastPrice,
        signal: card,
        text: card?.text ?? scenarioFallbackText,
        hasLiveEntry: validLiveEntries.length > 0,
        liveEntries: validLiveEntries,
        watchPlans: validWatchPlans,
      });
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error ? err.message : "Failed to evaluate symbol signal",
      });
    }
  });

  app.get("/api/bot/trades", botAuth.requireBotAuth, (_req, res) => {
    const trades = tradesStore.listTrades();
    const stats = computeJournalStats(trades);
    const openTrades = trades.filter(
      (t) => t.status === "pending" || t.status === "active"
    );
    const lines = [
      `📒 *Tracked Trades (${String(openTrades.length)} open / ${String(trades.length)} total)*`,
      `Win Rate: ${stats.winRate.toFixed(1)}% | Total R: ${String(stats.totalR)}R`,
      ...openTrades
        .slice(0, 8)
        .map(
          (t) =>
            `• [${t.id}] ${t.symbol} ${t.direction.toUpperCase()} (${t.status}) Entry ${String(t.effectiveEntry)} | SL ${String(t.currentStopLoss)} | TP1 ${String(t.tp1)}`
        ),
    ];
    res.json({ trades, stats, text: lines.join("\n") });
  });

  app.post("/api/bot/track", botAuth.requireBotAuth, async (req, res) => {
    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    const sym = normalizeBotSymbol(body["symbol"]);
    if (!SYMBOL_RE.test(sym)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }

    try {
      let tradeInput: Record<string, unknown>;
      if (typeof body["entry1"] === "number") {
        tradeInput = { ...body, symbol: sym };
      } else {
        const detail = await screenerService.getCoinDetail(sym);
        const live = detail.liveEntries[0];
        const watch = detail.watchPlans[0];
        if (live) {
          tradeInput = {
            symbol: sym,
            timeframe: live.sourceTf,
            source: "scanner_live",
            mode: body["mode"] === "live" ? "live" : "paper",
            direction: live.setup.direction,
            entry1: live.setup.entry,
            zone2Entry: live.setup.zone2Entry ?? null,
            initialStopLoss: live.setup.stopLoss,
            tp1: live.setup.tp1,
            tp2: live.setup.tp2,
            riskMultiplier: live.riskMultiplier,
            notes: typeof body["notes"] === "string" ? body["notes"] : `Bot track (${live.category})`,
          };
        } else if (watch) {
          tradeInput = {
            symbol: sym,
            timeframe: watch.sourceTf,
            source: "scanner_watch",
            mode: body["mode"] === "live" ? "live" : "paper",
            direction: watch.direction,
            entry1: watch.entry1,
            zone2Entry: watch.zone2Entry,
            initialStopLoss: watch.stopLoss,
            tp1: watch.tp1,
            tp2: watch.tp2,
            riskMultiplier: watch.riskMultiplier,
            notes: typeof body["notes"] === "string" ? body["notes"] : `Bot track (${watch.zoneLabel})`,
          };
        } else {
          res.status(400).json({
            error: `No active live setup or watch plan available for ${sym}`,
          });
          return;
        }
      }

      const trade = tradesStore.createTrade(tradeInput, now());
      const formatted = formatTradeSignalMessage({
        symbol: trade.symbol,
        direction: trade.direction,
        entry1: trade.entry1,
        entryMode: trade.status === "active" ? "market" : "limit",
        zone2Entry: trade.zone2Entry,
        stopLoss: trade.initialStopLoss,
        tp1: trade.tp1,
        tp2: trade.tp2,
        riskMultiplier: trade.riskMultiplier,
        tradeId: trade.id,
        timeframe: trade.timeframe,
      });
      res.status(201).json({ trade, text: formatted.text });
    } catch (err) {
      if (err instanceof TradeValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : "Failed to track trade",
      });
    }
  });

  app.post("/api/bot/trades/:id/action", botAuth.requireBotAuth, (req, res) => {
    const rawId =
      typeof req.params["id"] === "string" ? req.params["id"].trim() : "";
    if (!rawId) {
      res.status(400).json({ error: "Missing trade id" });
      return;
    }

    const allTrades = tradesStore.listTrades();
    let target = allTrades.find((t) => t.id === rawId);
    if (!target && rawId.length >= 6) {
      const prefixMatches = allTrades.filter((t) => t.id.startsWith(rawId));
      if (prefixMatches.length > 1) {
        res.status(409).json({
          error: `Ambiguous trade id prefix "${rawId}" (${String(prefixMatches.length)} matches)`,
        });
        return;
      }
      target = prefixMatches[0];
    }

    if (!target) {
      res.status(404).json({ error: "Tracked trade not found" });
      return;
    }

    const body = (typeof req.body === "object" && req.body !== null
      ? req.body
      : {}) as Record<string, unknown>;
    try {
      const trade = tradesStore.applyManualAction(
        target.id,
        body["action"],
        body["closePrice"],
        now()
      );
      const text = `✅ Trade ${trade.id} (${trade.symbol}) -> ${trade.status.toUpperCase()} | SL: ${String(trade.currentStopLoss)} | Realized: ${String(trade.realizedR)}R`;
      res.json({ trade, text });
    } catch (err) {
      if (err instanceof TradeValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: "Failed to apply trade action" });
    }
  });

  return app;
}

const port = Number(process.env["PORT"] ?? 3001);
const host = process.env["HOST"] ?? "127.0.0.1";

if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) {
  const app = createApp({ enableScheduler: true });
  const server = app.listen(port, host, () => {
    const addr = server.address();
    const actualPort =
      typeof addr === "object" && addr !== null ? addr.port : port;
    console.log(`Server listening on http://${host}:${String(actualPort)}`);
  });
}
