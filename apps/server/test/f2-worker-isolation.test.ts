import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createApp, type FetchLike } from "../src/index.js";
import { createCpuWorkerPool, WorkerTimeoutError } from "../src/workerPool.js";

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
  jsonBody?: unknown,
  remoteAddress = "127.0.0.1"
): Promise<TestResponse> {
  return new Promise((resolve) => {
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", {
      value: remoteAddress,
      configurable: true,
    });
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
      if (typeof encoding === "function") return origWrite(chunk, encoding);
      if (encoding !== undefined) return origWrite(chunk, encoding, cb);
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
    if (bodyBuf) req.push(bodyBuf);
    req.push(null);
  });
}

function makeRawKlines(count: number, stepSec: number, endSec: number, base = 50000) {
  const rows: unknown[] = [];
  let price = base;
  const startSec = endSec - count * stepSec;
  for (let i = 0; i < count; i++) {
    const delta = i % 10 >= 6 ? -40 : 75;
    const open = price;
    const close = price + delta;
    const openMs = (startSec + i * stepSec) * 1000;
    rows.push([
      openMs,
      String(open),
      String(Math.max(open, close) + 30),
      String(Math.min(open, close) - 30),
      String(close),
      "1200",
      openMs + stepSec * 1000 - 1,
      String(1200 * close),
      100,
      "650",
    ]);
    price = close;
  }
  return rows;
}

function makeMockFetcher(clockMs: number, klineCount = 120): FetchLike {
  const nowSec = Math.floor(clockMs / 1000);
  return vi.fn<FetchLike>((url) => {
    if (url.includes("/fapi/v1/ticker/24hr")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            {
              symbol: "BTCUSDT",
              lastPrice: "65000",
              priceChangePercent: "2.0",
              highPrice: "66000",
              lowPrice: "64000",
              quoteVolume: "15000000000",
            },
          ]),
      });
    }
    if (url.includes("/fapi/v1/premiumIndex") && !url.includes("symbol=")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            {
              symbol: "BTCUSDT",
              markPrice: "65000",
              lastFundingRate: "0.0001",
              nextFundingTime: clockMs + 3600_000,
            },
          ]),
      });
    }
    if (url.includes("/fapi/v1/premiumIndex?symbol=")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            symbol: "BTCUSDT",
            markPrice: "65000",
            indexPrice: "64990",
            lastFundingRate: "0.0001",
            nextFundingTime: clockMs + 3600_000,
          }),
      });
    }
    if (url.includes("/fapi/v1/openInterest")) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ symbol: "BTCUSDT", openInterest: "100000" }),
      });
    }
    if (url.includes("/futures/data/openInterestHist")) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve([]) });
    }
    if (url.includes("/fapi/v1/klines")) {
      const step = url.includes("interval=1d")
        ? 86400
        : url.includes("interval=4h")
          ? 14400
          : url.includes("interval=1h")
            ? 3600
            : url.includes("interval=15m")
              ? 900
              : url.includes("interval=1w")
                ? 604800
                : 2592000;
      const limitMatch = /limit=(\d+)/.exec(url);
      const n = Math.min(klineCount, limitMatch ? Number(limitMatch[1]) : klineCount);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(makeRawKlines(n, step, nowSec)),
      });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
  });
}

const OWNER_PW = "f2-owner-strong-password-123";
const AUTH_SEC = "f2-auth-secret-minimum-32-characters-long";

async function loginOwner(app: ReturnType<typeof createApp>): Promise<string> {
  const login = await invokeApp(
    app,
    "POST",
    "/api/auth/login",
    {},
    { password: OWNER_PW }
  );
  expect(login.status).toBe(200);
  const rawCookie = login.headers["set-cookie"];
  return ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(";")[0] ?? "";
}

describe("F2: Auth gating, worker_threads isolation, queue/429, timeout, candle cap & rate limits", () => {
  it("requires owner auth for backtest, matrix, and scanner forceRefresh=true while keeping cached reads working", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    const app = createApp({
      fetcher: makeMockFetcher(clockMs),
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: OWNER_PW,
      authSecret: AUTH_SEC,
      now: () => clockMs,
      disableRateLimit: true,
    });

    // Unauthenticated mutations/heavy force-refreshes return 401
    expect(
      (
        await invokeApp(app, "POST", "/api/backtest", {}, {
          symbol: "BTCUSDT",
          interval: "15m",
          candleLimit: 200,
        })
      ).status
    ).toBe(401);

    expect(
      (
        await invokeApp(app, "POST", "/api/backtest/matrix", {}, {
          symbols: ["BTCUSDT"],
          timeframes: ["4h"],
          candleLimit: 200,
        })
      ).status
    ).toBe(401);

    expect(
      (await invokeApp(app, "GET", "/api/scanner?forceRefresh=true&limit=1")).status
    ).toBe(401);

    expect(
      (
        await invokeApp(
          app,
          "GET",
          "/api/scanner/coin/BTCUSDT?forceRefresh=true"
        )
      ).status
    ).toBe(401);

    // Normal cached scanner read works
    expect(
      (await invokeApp(app, "GET", "/api/scanner?limit=1")).status
    ).toBe(200);

    // Owner cookie grants access to all protected heavy endpoints
    const cookie = await loginOwner(app);

    const forceScan = await invokeApp(
      app,
      "GET",
      "/api/scanner?forceRefresh=true&limit=1",
      { cookie }
    );
    expect(forceScan.status).toBe(200);

    const forceCoin = await invokeApp(
      app,
      "GET",
      "/api/scanner/coin/BTCUSDT?forceRefresh=true",
      { cookie }
    );
    expect(forceCoin.status).toBe(200);

    const bt = await invokeApp(
      app,
      "POST",
      "/api/backtest",
      { cookie },
      {
        symbol: "BTCUSDT",
        interval: "15m",
        candleLimit: 200,
        runWalkForward: false,
      }
    );
    expect(bt.status).toBe(200);
  });

  it("runs backtest CPU work off the main thread so /api/health stays <200ms and enforces queue=3 + 429 overflow", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    const app = createApp({
      fetcher: makeMockFetcher(clockMs),
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: OWNER_PW,
      authSecret: AUTH_SEC,
      now: () => clockMs,
      disableRateLimit: true,
      workerPoolSize: 1,
      workerQueueMax: 3,
      workerTimeoutMs: 10_000,
      testBacktestBurnMs: 250,
    });
    const cookie = await loginOwner(app);

    // Fire 5 concurrent backtests: 1 active + 3 queued succeed (200), 5th overflows with 429
    const body = {
      symbol: "BTCUSDT",
      interval: "15m",
      candleLimit: 200,
      runWalkForward: false,
    };
    const promises = Array.from({ length: 5 }, () =>
      invokeApp(app, "POST", "/api/backtest", { cookie }, body)
    );

    // Probe /api/health immediately while workers are busy burning CPU
    await new Promise((r) => setTimeout(r, 40));
    const t0 = performance.now();
    const health = await invokeApp(app, "GET", "/api/health");
    const elapsedMs = performance.now() - t0;

    expect(health.status).toBe(200);
    expect(elapsedMs).toBeLessThan(200);

    const responses = await Promise.all(promises);
    const okCount = responses.filter((r) => r.status === 200).length;
    const fullCount = responses.filter((r) => r.status === 429).length;
    expect(okCount).toBe(4);
    expect(fullCount).toBe(1);
    const overflow = responses.find((r) => r.status === 429);
    expect((overflow?.json() as { error: string }).error).toContain("queue");
  });

  it("terminates timed-out worker and recovers cleanly for subsequent jobs", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    const app = createApp({
      fetcher: makeMockFetcher(clockMs),
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: OWNER_PW,
      authSecret: AUTH_SEC,
      now: () => clockMs,
      disableRateLimit: true,
      workerTimeoutMs: 120,
      testBacktestBurnMs: 1200,
    });
    const cookie = await loginOwner(app);

    const timedOut = await invokeApp(
      app,
      "POST",
      "/api/backtest",
      { cookie },
      {
        symbol: "BTCUSDT",
        interval: "15m",
        candleLimit: 200,
        runWalkForward: false,
      }
    );
    expect(timedOut.status).toBe(504);
    expect((timedOut.json() as { error: string }).error).toContain("terminated");

    // Verify pool directly recovers after worker.terminate() on timeout
    const pool = createCpuWorkerPool({ poolSize: 1, timeoutMs: 2000 });
    try {
      await expect(
        pool.runTask(
          {
            type: "backtestSuite",
            candles: [],
            suiteOpts: {},
            testBurnMs: 600,
          },
          80
        )
      ).rejects.toBeInstanceOf(WorkerTimeoutError);

      // Replacement worker completes fast task cleanly
      const recovered = await pool.runTask<{
        candleCount: number;
        sweep: unknown[];
      }>({
        type: "backtestSuite",
        candles: [],
        suiteOpts: { runWalkForward: false },
      });
      expect(recovered.candleCount).toBe(0);
      expect(Array.isArray(recovered.sweep)).toBe(true);
    } finally {
      await pool.close();
    }
  });

  it("enforces maxBacktestCandles cap and per-route rate limits (5/hr backtest, 6/hr scanner forceRefresh)", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    const fetcher = makeMockFetcher(clockMs, 500);
    const app = createApp({
      fetcher,
      dbPath: ":memory:",
      nodeEnv: "production",
      ownerPassword: OWNER_PW,
      authSecret: AUTH_SEC,
      now: () => clockMs,
      maxBacktestCandles: 250,
      backtestRateLimit: 5,
      scannerRefreshRateLimit: 6,
    });
    const cookie = await loginOwner(app);

    // 5 backtest calls succeed, 6th hits per-route 429 rate limit
    for (let i = 0; i < 5; i += 1) {
      const r = await invokeApp(
        app,
        "POST",
        "/api/backtest",
        { cookie },
        {
          symbol: "BTCUSDT",
          interval: "15m",
          candleLimit: 25_000,
          runWalkForward: false,
        },
        "198.51.100.10"
      );
      expect(r.status).toBe(200);
      const body = r.json() as { candleCount: number };
      expect(body.candleCount).toBe(250);
    }

    const btLimited = await invokeApp(
      app,
      "POST",
      "/api/backtest",
      { cookie },
      { symbol: "BTCUSDT", interval: "15m", candleLimit: 200 },
      "198.51.100.10"
    );
    expect(btLimited.status).toBe(429);

    // 6 scanner forceRefresh=true calls succeed, 7th hits 429, while cached GET stays 200
    for (let i = 0; i < 6; i += 1) {
      const s = await invokeApp(
        app,
        "GET",
        "/api/scanner?forceRefresh=true&limit=1",
        { cookie },
        undefined,
        "198.51.100.10"
      );
      expect(s.status).toBe(200);
    }

    const scanLimited = await invokeApp(
      app,
      "GET",
      "/api/scanner?forceRefresh=true&limit=1",
      { cookie },
      undefined,
      "198.51.100.10"
    );
    expect(scanLimited.status).toBe(429);

    const cachedScanOk = await invokeApp(
      app,
      "GET",
      "/api/scanner?limit=1",
      { cookie },
      undefined,
      "198.51.100.10"
    );
    expect(cachedScanOk.status).toBe(200);
  });
});
