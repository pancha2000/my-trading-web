import express, { type Request, type Response, type NextFunction } from "express";
import helmet from "helmet";
import compression from "compression";
import rateLimit from "express-rate-limit";
import { isTimeframe, type Candle } from "@trading-app/engine";
import {
  BINANCE_FAPI_BASE,
  EXCHANGE_INFO_TTL_MS,
  computeKlineCacheTtlMs,
  parseExchangeInfo,
  parseKlines,
} from "./binance.js";
import { TtlCache } from "./cache.js";
import type { SymbolInfo } from "./types.js";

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
  const inFlightSymbols = new Map<string, Promise<SymbolsPayload>>();
  const inFlightKlines = new Map<string, Promise<Candle[]>>();
  let timeOffset: TimeOffsetState | null = null;

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(compression());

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
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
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

  return app;
}

const port = Number(process.env["PORT"] ?? 3001);
const host = process.env["HOST"] ?? "127.0.0.1";

if (process.env["NODE_ENV"] !== "test" && !process.env["VITEST"]) {
  const app = createApp();
  const server = app.listen(port, host, () => {
    const addr = server.address();
    const actualPort =
      typeof addr === "object" && addr !== null ? addr.port : port;
    console.log(`Server listening on http://${host}:${String(actualPort)}`);
  });
}
