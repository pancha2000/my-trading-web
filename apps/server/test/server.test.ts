import { describe, expect, it, vi } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp, type FetchLike } from "../src/index.js";

interface TestResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  json(): unknown;
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk);
  if (typeof chunk === "string") return Buffer.from(chunk, "utf8");
  return Buffer.alloc(0);
}

async function invokeApp(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  jsonBody?: unknown
): Promise<TestResponse> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const req = new IncomingMessage(socket);
    req.method = method;
    req.url = url;
    const normalizedHeaders = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    let bodyBuf: Buffer | null = null;
    if (jsonBody !== undefined) {
      bodyBuf = Buffer.from(JSON.stringify(jsonBody), "utf8");
      normalizedHeaders["content-type"] = "application/json";
      normalizedHeaders["content-length"] = String(bodyBuf.byteLength);
    }
    req.headers = normalizedHeaders;

    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);

    res.write = ((
      chunk: unknown,
      encoding?: BufferEncoding | ((error?: Error | null) => void),
      cb?: (error?: Error | null) => void
    ) => {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(toBuffer(chunk));
      }
      if (typeof encoding === "function") {
        return origWrite(chunk, encoding);
      }
      if (encoding !== undefined) {
        return origWrite(chunk, encoding, cb);
      }
      return origWrite(chunk);
    }) as typeof res.write;

    res.end = ((
      chunk?: unknown,
      encoding?: BufferEncoding | (() => void),
      cb?: () => void
    ) => {
      if (chunk !== undefined && chunk !== null && typeof chunk !== "function") {
        chunks.push(toBuffer(chunk));
      }
      const result =
        typeof chunk === "function"
          ? origEnd(chunk)
          : typeof encoding === "function"
            ? origEnd(chunk, encoding)
            : encoding !== undefined
              ? origEnd(chunk, encoding, cb)
              : origEnd(chunk);

      const rawBody = Buffer.concat(chunks).toString("utf8");
      resolve({
        status: res.statusCode,
        headers: res.getHeaders() as Record<string, string | string[] | undefined>,
        body: rawBody,
        json: () => JSON.parse(rawBody) as unknown,
      });
      return result;
    }) as typeof res.end;

    app(req, res);
    if (bodyBuf) {
      req.push(bodyBuf);
    }
    req.push(null);
  });
}

describe("server routes", () => {
  it("caches exchangeInfo for 1 hour and validates kline parameters", async () => {
    let clock = 1_700_000_000_000;
    const fetcher = vi.fn<FetchLike>((url: string) => {
      if (url.includes("/exchangeInfo")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              symbols: [
                {
                  symbol: "BTCUSDT",
                  baseAsset: "BTC",
                  quoteAsset: "USDT",
                  contractType: "PERPETUAL",
                  status: "TRADING",
                  filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }],
                },
              ],
            }),
        });
      }
      if (url.includes("/klines")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              [1_700_000_000_000, "50000", "50100", "49900", "50050", "123"],
            ]),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ serverTime: clock }),
      });
    });

    const app = createApp({
      fetcher,
      now: () => clock,
      allowedOrigins: ["http://127.0.0.1:5173"],
      disableRateLimit: true,
    });

    const s1 = await invokeApp(app, "GET", "/api/symbols");
    expect(s1.status).toBe(200);
    const body1 = s1.json() as { symbols: unknown[] };
    expect(body1.symbols).toHaveLength(1);

    // Cached within 1 hour
    clock += 30 * 60 * 1000;
    const s2 = await invokeApp(app, "GET", "/api/symbols");
    expect(s2.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Invalid interval rejected
    const bad = await invokeApp(
      app,
      "GET",
      "/api/klines?symbol=BTCUSDT&interval=2m"
    );
    expect(bad.status).toBe(400);

    // Valid klines fetched and cached
    const k1 = await invokeApp(
      app,
      "GET",
      "/api/klines?symbol=BTCUSDT&interval=15m&limit=100"
    );
    expect(k1.status).toBe(200);
    const kBody = k1.json() as { candles: unknown[] };
    expect(kBody.candles).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Cached hit for same kline query
    const k2 = await invokeApp(
      app,
      "GET",
      "/api/klines?symbol=BTCUSDT&interval=15m&limit=100"
    );
    expect(k2.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Closed CORS rejects disallowed origin and allows configured origin
    const blocked = await invokeApp(app, "GET", "/api/health", {
      Origin: "https://evil.example",
    });
    expect(blocked.status).toBe(403);

    const allowed = await invokeApp(app, "GET", "/api/health", {
      Origin: "http://127.0.0.1:5173",
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "http://127.0.0.1:5173"
    );
  });

  it("runs POST /api/backtest over paginated klines and returns sweep + walk-forward", async () => {
    const makeBatch = (startMs: number, stepSec: number, count: number) =>
      Array.from({ length: count }, (_, i) => {
        const openTime = startMs + i * stepSec * 1000;
        const base = 30000 + Math.sin(i / 6) * 200;
        return [
          openTime,
          String(base),
          String(base + 50),
          String(base - 50),
          String(base + 10),
          "100",
          openTime + stepSec * 1000 - 1,
        ];
      });

    const latestSec = 1_705_000_000;
    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/fundingRate")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              {
                symbol: "BTCUSDT",
                fundingTime: (latestSec - 28_800) * 1000,
                fundingRate: "0.0001",
              },
            ]),
        });
      }
      if (url.includes("interval=15m")) {
        const endMatch = /endTime=(\d+)/.exec(url);
        const endMs = endMatch ? Number(endMatch[1]) : latestSec * 1000;
        const startMs = endMs - 300 * 900 * 1000;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(makeBatch(startMs, 900, 300)),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve(
            makeBatch((latestSec - 100 * 14400) * 1000, 14400, 100)
          ),
      });
    });

    const app = createApp({
      fetcher,
      now: () => (latestSec + 20_000) * 1000,
      disableRateLimit: true,
    });

    const bt = await invokeApp(
      app,
      "POST",
      "/api/backtest",
      {},
      {
        symbol: "BTCUSDT",
        interval: "15m",
        candleLimit: 250,
        minRrValues: [1.5, 2],
        entryModes: ["midpoint"],
        slAtrBuffers: [0.1],
        htfModes: ["score"],
        requireKillZoneOptions: [false],
        dcaOptions: [false, true],
        runWalkForward: true,
        includeFunding: true,
        tpTradeThroughAtr: 0.05,
      }
    );

    expect(bt.status).toBe(200);
    const parsed = bt.json() as {
      symbol: string;
      interval: string;
      candleCount: number;
      sweep: unknown[];
      walkForward: { trainCandleCount: number; testCandleCount: number } | null;
      rollingWalkForward: { windows: unknown[] } | null;
      stressedMetrics: { totalTrades: number };
      costModel: { fundingCostEnabled: boolean; fundingRateCount: number; symbolClass: string };
    };
    expect(parsed.symbol).toBe("BTCUSDT");
    expect(parsed.interval).toBe("15m");
    expect(parsed.candleCount).toBe(250);
    expect(parsed.sweep).toHaveLength(4);
    expect(parsed.walkForward?.trainCandleCount).toBe(175);
    expect(parsed.walkForward?.testCandleCount).toBe(75);
    expect(parsed.rollingWalkForward?.windows.length).toBeGreaterThanOrEqual(4);
    expect(typeof parsed.stressedMetrics.totalTrades).toBe("number");
    expect(parsed.costModel.fundingCostEnabled).toBe(true);
    expect(parsed.costModel.fundingRateCount).toBe(1);
    expect(parsed.costModel.symbolClass).toBe("major");

    const matrix = await invokeApp(
      app,
      "POST",
      "/api/backtest/matrix",
      {},
      {
        symbols: ["BTCUSDT"],
        timeframes: ["15m"],
        candleLimit: 250,
      }
    );
    expect(matrix.status).toBe(200);
    const matrixBody = matrix.json() as {
      feeRatePerSide: number;
      slippageRatePerSide: number;
      rows: { symbol: string; timeframe: string; variant: string }[];
    };
    expect(matrixBody.feeRatePerSide).toBe(0.0004);
    expect(matrixBody.slippageRatePerSide).toBe(0.0001);
    expect(matrixBody.rows).toHaveLength(4);
    expect(matrixBody.rows[0]?.symbol).toBe("BTCUSDT");
    expect(matrixBody.rows[0]?.timeframe).toBe("15m");
  });

  it("refetches full 1d HTF history for 4h after shorter 15m/1h slices in POST /api/backtest/matrix", async () => {
    const latestSec = 1_705_006_800; // divisible by 3600, NOT by 14400
    const makeBatch = (alignedEndMs: number, stepSec: number, count: number) => {
      const stepMs = stepSec * 1000;
      const anchorEndMs = Math.floor(alignedEndMs / stepMs) * stepMs;
      const startMs = anchorEndMs - count * stepMs;
      return Array.from({ length: count }, (_, i) => {
        const openTime = startMs + i * stepMs;
        const base = 30000 + i * 2;
        return [
          openTime,
          String(base),
          String(base + 40),
          String(base - 40),
          String(base + 15),
          "100",
          openTime + stepMs - 1,
        ];
      });
    };

    const dailyCalls: string[] = [];
    const fetcher = vi.fn<FetchLike>((url) => {
      const endMatch = /endTime=(\d+)/.exec(url);
      const endMs = endMatch ? Number(endMatch[1]) : latestSec * 1000;
      if (url.includes("interval=1d")) {
        dailyCalls.push(url);
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(makeBatch(endMs, 86400, 600)),
        });
      }
      const stepSec = url.includes("interval=15m")
        ? 900
        : url.includes("interval=1h")
          ? 3600
          : 14400;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(makeBatch(endMs, stepSec, 400)),
      });
    });

    const app = createApp({
      fetcher,
      now: () => (latestSec + 30_000) * 1000,
      disableRateLimit: true,
    });

    const matrix = await invokeApp(
      app,
      "POST",
      "/api/backtest/matrix",
      {},
      {
        symbols: ["BTCUSDT"],
        timeframes: ["15m", "1h", "4h"],
        candleLimit: 400,
      }
    );
    expect(matrix.status).toBe(200);
    // 1h needs ~16.6 days + 100d warmup; 4h needs ~66.6 days + 100d warmup.
    // Because 4h's requiredStartMs precedes the 1h cache start, 1d MUST be refetched for 4h (2+ calls).
    expect(dailyCalls.length).toBeGreaterThanOrEqual(2);
    const body = matrix.json() as { rows: { timeframe: string }[] };
    expect(body.rows).toHaveLength(12);

    const matrix93b = await invokeApp(
      app,
      "POST",
      "/api/backtest/matrix",
      {},
      {
        preset: "phase93b",
        symbols: ["BTCUSDT"],
        timeframes: ["4h"],
        candleLimit: 400,
      }
    );
    expect(matrix93b.status).toBe(200);
    const body93b = matrix93b.json() as {
      rows: { variant: string; timeframe: string }[];
    };
    expect(body93b.rows).toHaveLength(4);
    expect(body93b.rows.map((r) => r.variant)).toEqual([
      "9.3b HTF+TwoZone (Score ≥ 0, 0.1 ATR)",
      "9.3b Quality (Score ≥ 60, 0.25 ATR)",
      "9.3b Strict (Score ≥ 70, 0.25 ATR)",
      "9.3b Swing 1.5R (Score ≥ 60, 0.25 ATR)",
    ]);
  });

  it("serves GET /api/derivatives with 60s caching and graceful openInterestHist degradation", async () => {
    let clockMs = 1_700_000_000_000;
    let histOk = true;
    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/premiumIndex")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              symbol: "BTCUSDT",
              markPrice: "50000",
              indexPrice: "49990",
              lastFundingRate: "0.0006",
              nextFundingTime: clockMs + 3_600_000,
            }),
        });
      }
      if (url.includes("/fapi/v1/openInterest")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              symbol: "BTCUSDT",
              openInterest: "120000",
            }),
        });
      }
      if (url.includes("/futures/data/openInterestHist")) {
        if (!histOk) {
          return Promise.resolve({
            ok: false,
            status: 503,
            json: () => Promise.resolve({}),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              { timestamp: clockMs - 24 * 3600_000, sumOpenInterest: "100000", sumOpenInterestValue: "5000000000" },
              { timestamp: clockMs - 3600_000, sumOpenInterest: "115000", sumOpenInterestValue: "5750000000" },
              { timestamp: clockMs, sumOpenInterest: "120000", sumOpenInterestValue: "6000000000" },
            ]),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });

    const app = createApp({
      fetcher,
      now: () => clockMs,
      disableRateLimit: true,
    });

    const r1 = await invokeApp(app, "GET", "/api/derivatives?symbol=BTCUSDT");
    expect(r1.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(r1.json()).toMatchObject({
      symbol: "BTCUSDT",
      markPrice: 50000,
      indexPrice: 49990,
      fundingRate: 0.0006,
      fundingExtreme: true,
      openInterest: 120000,
      openInterestValue: 6_000_000_000,
    });
    const d1 = r1.json() as { oiChange1hPct: number; oiChange24hPct: number };
    expect(d1.oiChange1hPct).toBeCloseTo(((120000 - 115000) / 115000) * 100, 4);
    expect(d1.oiChange24hPct).toBeCloseTo(20, 4);

    // Cached within 60s
    clockMs += 30_000;
    const r2 = await invokeApp(app, "GET", "/api/derivatives?symbol=BTCUSDT");
    expect(r2.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(3);

    // After 60s + openInterestHist failing -> degrades gracefully without 500
    clockMs += 61_000;
    histOk = false;
    const r3 = await invokeApp(app, "GET", "/api/derivatives?symbol=BTCUSDT");
    expect(r3.status).toBe(200);
    expect(r3.json()).toMatchObject({
      symbol: "BTCUSDT",
      openInterest: 120000,
      oiChange1hPct: null,
      oiChange24hPct: null,
    });
  });
});
