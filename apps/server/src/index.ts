import express, { type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import compression from "compression";
import rateLimit from "express-rate-limit";
import {
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_HTF_MAPPING,
  DEFAULT_MATRIX_VARIANTS,
  DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  PHASE_93_MATRIX_VARIANTS,
  PHASE_93B_MATRIX_VARIANTS,
  TIMEFRAME_SECONDS,
  computeJournalStats,
  evaluateWalkForwardComparisonMatrix,
  isTimeframe,
  runBacktestSuite,
  type BacktestParams,
  type BacktestSuiteOptions,
  type Candle,
  type MatrixComparisonRow,
  type Timeframe,
  type TradeEntryMode,
} from "@trading-app/engine";
import {
  BINANCE_FAPI_BASE,
  DERIVATIVES_TTL_MS,
  EXCHANGE_INFO_TTL_MS,
  computeKlineCacheTtlMs,
  parseExchangeInfo,
  parseKlines,
  parseOpenInterest,
  parseOpenInterestHist,
  parsePremiumIndex,
} from "./binance.js";
import { TtlCache } from "./cache.js";
import { createOwnerAuth } from "./auth.js";
import {
  getOrComputeDailyBtcBias,
  startDailyBtcBiasScheduler,
  type ExtendedTimeframe,
} from "./dailyBias.js";
import { createAppDatabase } from "./db.js";
import { DrawingValidationError, createDrawingsStore } from "./drawings.js";
import { createPinsStore } from "./pins.js";
import { PinValidationError } from "./pins.js";
import {
  createScreenerService,
  startScannerPrewarmScheduler,
} from "./screener.js";
import {
  TradeValidationError,
  createTradeMonitorService,
  createTradesStore,
  startTradeMonitorScheduler,
} from "./trades.js";
import type { DerivativesSnapshot, SymbolInfo } from "./types.js";

export type FetchLike = (url: string) => Promise<{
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
  readonly enableScheduler?: boolean;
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

  const symbolsCache = new TtlCache<SymbolsPayload>({ maxEntries: 2, now });
  const klinesCache = new TtlCache<Candle[]>({ maxEntries: 500, now });
  const derivativesCache = new TtlCache<DerivativesSnapshot>({
    maxEntries: 100,
    now,
  });
  const inFlightSymbols = new Map<string, Promise<SymbolsPayload>>();
  const inFlightKlines = new Map<string, Promise<Candle[]>>();
  const inFlightDerivatives = new Map<string, Promise<DerivativesSnapshot>>();
  let timeOffset: TimeOffsetState | null = null;

  const db = createAppDatabase(options.dbPath);
  const pinsStore = createPinsStore(db);
  const drawingsStore = createDrawingsStore(db);
  const tradesStore = createTradesStore(db);
  const ownerAuth = createOwnerAuth({
    ownerPassword: options.ownerPassword,
    authSecret: options.authSecret,
    now,
  });

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(compression());
  app.use(express.json({ limit: "256kb" }));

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
      "GET, POST, DELETE, OPTIONS"
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization"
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

  app.get("/api/symbols", async (_req, res) => {
    const cacheKey = "exchangeInfo";
    const cached = symbolsCache.get(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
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

      const payload = await pending;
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

  app.post("/api/backtest", async (req, res) => {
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
    const candleLimit = Math.max(200, Math.min(25_000, rawLimit));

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

    try {
      const candles = await fetchPaginatedKlines(
        rawSymbol,
        rawInterval,
        candleLimit,
        startTimeMs,
        endTimeMs
      );

      if (candles.length < 50) {
        res.status(400).json({
          error: `Insufficient historical candles returned (${String(candles.length)})`,
        });
        return;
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
            ...(rawBase["htfMode"] === "required" ||
            rawBase["htfMode"] === "score"
              ? { htfMode: rawBase["htfMode"] }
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
            ...(typeof rawBase["feeRatePerSide"] === "number"
              ? { feeRatePerSide: rawBase["feeRatePerSide"] }
              : {}),
            ...(typeof rawBase["slippageRatePerSide"] === "number"
              ? { slippageRatePerSide: rawBase["slippageRatePerSide"] }
              : {}),
          }
        : undefined;

      const suiteOpts: BacktestSuiteOptions = {
        htfSeries,
        baselineParams: parsedBaseline,
        minRrValues: parseNumberList(body["minRrValues"]),
        entryModes: parseEntryModes(body["entryModes"]),
        slAtrBuffers: parseNumberList(body["slAtrBuffers"]),
        requireHtfOptions: parseBoolList(body["requireHtfOptions"]),
        requireKillZoneOptions: parseBoolList(body["requireKillZoneOptions"]),
        dcaOptions: parseBoolList(body["dcaOptions"]),
        runWalkForward: body["runWalkForward"] !== false,
      };

      const result = runBacktestSuite(candles, suiteOpts);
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
  });

  app.post("/api/backtest/matrix", async (req, res) => {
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
    const candleLimit = Math.max(200, Math.min(25_000, rawLimit));
    const variants =
      body["preset"] === "phase93b"
        ? PHASE_93B_MATRIX_VARIANTS
        : body["preset"] === "phase93"
          ? PHASE_93_MATRIX_VARIANTS
          : DEFAULT_MATRIX_VARIANTS;

    try {
      const rows: MatrixComparisonRow[] = [];
      for (const sym of symbols) {
        const htfCache = new Map<Timeframe, Candle[]>();
        for (const tf of timeframes) {
          const candles = await fetchPaginatedKlines(sym, tf, candleLimit);
          if (candles.length < 40) continue;

          const firstCandleMs = (candles[0]?.time ?? 0) * 1000;
          const lastCandleMs = (candles[candles.length - 1]?.time ?? 0) * 1000;
          const htfSeries = [];
          for (const htf of DEFAULT_HTF_MAPPING[tf]) {
            const warmupMs = TIMEFRAME_SECONDS[htf] * 100 * 1000;
            const requiredStartMs = Math.max(0, firstCandleMs - warmupMs);
            const requiredEndMs = lastCandleMs + TIMEFRAME_SECONDS[tf] * 1000;
            const toleranceMs = TIMEFRAME_SECONDS[htf] * 2000;
            const cachedHtf = htfCache.get(htf);
            const firstHtfMs = (cachedHtf?.[0]?.time ?? Number.POSITIVE_INFINITY) * 1000;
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

          rows.push(
            ...evaluateWalkForwardComparisonMatrix(
              sym,
              tf,
              candles,
              htfSeries,
              variants
            )
          );
        }
      }

      res.json({
        feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
        slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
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
  });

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
    ownerAuth.clearSessionCookie(req, res);
    res.json({ authenticated: !ownerAuth.authRequired });
  });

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
    now,
  });

  const tradeMonitorService = createTradeMonitorService(tradesStore, {
    fetchSeries,
    now,
  });

  if (options.enableScheduler) {
    startDailyBtcBiasScheduler(db, fetchSeries, now);
    startScannerPrewarmScheduler(screenerService, now);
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

  app.get("/api/scanner", async (req, res) => {
    const rawMinVol = Number(req.query["minVolume"]);
    const rawLimit = Number(req.query["limit"]);
    const cryptoOnly = req.query["cryptoOnly"] !== "false";
    const forceRefresh = req.query["forceRefresh"] === "true";
    try {
      const result = await screenerService.scanMarket({
        ...(Number.isFinite(rawMinVol) && rawMinVol > 0
          ? { minVolumeUsd: rawMinVol }
          : {}),
        ...(Number.isFinite(rawLimit) && rawLimit > 0 ? { limit: rawLimit } : {}),
        cryptoOnly,
        forceRefresh,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : "Failed to run market scanner",
      });
    }
  });

  app.get("/api/scanner/coin/:symbol", async (req, res) => {
    const rawSymbol =
      typeof req.params["symbol"] === "string"
        ? req.params["symbol"].trim().toUpperCase()
        : "";
    if (!SYMBOL_RE.test(rawSymbol)) {
      res.status(400).json({ error: "Invalid symbol" });
      return;
    }
    const forceRefresh = req.query["forceRefresh"] === "true";
    try {
      const result = await screenerService.getCoinDetail(rawSymbol, forceRefresh);
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error:
          err instanceof Error
            ? err.message
            : "Failed to load scanner coin detail",
      });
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
