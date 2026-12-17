import { describe, expect, it, vi } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp, type FetchLike } from "../src/index.js";
import { isCryptoPerpSymbol } from "../src/screener.js";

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

function makeRawKlines(
  count: number,
  stepSec: number,
  endSec: number,
  basePrice = 50000,
  direction: "up" | "down" = "up"
) {
  const rows: unknown[] = [];
  let price = basePrice;
  const startSec = endSec - count * stepSec;
  for (let i = 0; i < count; i++) {
    const cycle = i % 20;
    const rawDelta = cycle >= 12 ? -80 : 140;
    const delta = direction === "up" ? rawDelta : -rawDelta;
    const open = price;
    const close = price + delta;
    const high = Math.max(open, close) + 60;
    const low = Math.min(open, close) - 60;
    const openMs = (startSec + i * stepSec) * 1000;
    rows.push([
      openMs,
      String(open),
      String(high),
      String(low),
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

describe("Daily BTC Bias, 2-Stage Screener, and Deep Coin routes", () => {
  it("computes and persists GET /api/btc-bias into SQLite and gates POST /api/btc-bias/refresh", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 0, 10, 0);
    const nowSec = Math.floor(clockMs / 1000);
    let klineCalls = 0;

    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/klines")) {
        klineCalls += 1;
        if (url.includes("interval=1d")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(makeRawKlines(120, 86400, nowSec)),
          });
        }
        if (url.includes("interval=4h")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(makeRawKlines(150, 14400, nowSec)),
          });
        }
        if (url.includes("interval=1w")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(makeRawKlines(20, 604800, nowSec)),
          });
        }
        if (url.includes("interval=1M")) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(makeRawKlines(10, 2592000, nowSec)),
          });
        }
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });

    const app = createApp({
      fetcher,
      dbPath: ":memory:",
      ownerPassword: "bias-secret",
      authSecret: "bias-auth-secret",
      now: () => clockMs,
      disableRateLimit: true,
    });

    const r1 = await invokeApp(app, "GET", "/api/btc-bias");
    expect(r1.status).toBe(200);
    const body1 = r1.json() as {
      today: { dayKey: string; bias: string };
      history: unknown[];
    };
    expect(body1.today.dayKey).toBe("2026-03-15");
    expect(["BUY", "SELL", "RANGING"]).toContain(body1.today.bias);
    expect(body1.history).toHaveLength(1);
    const callsAfterFirst = klineCalls;
    expect(callsAfterFirst).toBeGreaterThanOrEqual(2);

    // Second GET serves cached day from SQLite without refetching klines
    const r2 = await invokeApp(app, "GET", "/api/btc-bias");
    expect(r2.status).toBe(200);
    expect(klineCalls).toBe(callsAfterFirst);

    // Unauthenticated refresh returns 401
    const unauthRefresh = await invokeApp(app, "POST", "/api/btc-bias/refresh");
    expect(unauthRefresh.status).toBe(401);

    // Sign in & refresh recomputes
    const login = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: "bias-secret" }
    );
    const rawCookie = login.headers["set-cookie"];
    const cookiePair = ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(";")[0] ?? "";
    const authedRefresh = await invokeApp(app, "POST", "/api/btc-bias/refresh", {
      cookie: cookiePair,
    });
    expect(authedRefresh.status).toBe(200);
    expect(klineCalls).toBeGreaterThan(callsAfterFirst);
  });

  it("runs 2-stage screener filtering outliers/volume and serves deep coin detail", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    const nowSec = Math.floor(clockMs / 1000);
    let tickerCalls = 0;

    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/ticker/24hr")) {
        tickerCalls += 1;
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
              {
                symbol: "ETHUSDT",
                lastPrice: "3500",
                priceChangePercent: "4.5",
                highPrice: "3600",
                lowPrice: "3400",
                quoteVolume: "5000000000",
              },
              {
                symbol: "ILLIQUSDT",
                lastPrice: "1.2",
                priceChangePercent: "3.0",
                highPrice: "1.25",
                lowPrice: "1.18",
                quoteVolume: "5000000", // excluded (< 50M)
              },
              {
                symbol: "BLOWOFFUSDT",
                lastPrice: "10",
                priceChangePercent: "52.0", // excluded (outlier > 35%)
                highPrice: "14",
                lowPrice: "6",
                quoteVolume: "250000000",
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
              { symbol: "BTCUSDT", markPrice: "65000", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "ETHUSDT", markPrice: "3500", lastFundingRate: "0.0006", nextFundingTime: clockMs + 3600_000 },
              { symbol: "ILLIQUSDT", markPrice: "1.2", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "BLOWOFFUSDT", markPrice: "10", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
            ]),
        });
      }
      if (url.includes("/fapi/v1/premiumIndex?symbol=")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              symbol: "ETHUSDT",
              markPrice: "3500",
              indexPrice: "3498",
              lastFundingRate: "0.0006",
              nextFundingTime: clockMs + 3600_000,
            }),
        });
      }
      if (url.includes("/fapi/v1/openInterest")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ symbol: "ETHUSDT", openInterest: "200000" }),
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
        const base = url.includes("ETHUSDT") ? 3500 : 65000;
        const barCount = step === 14400 ? 550 : 120;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(makeRawKlines(barCount, step, nowSec, base)),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });

    const app = createApp({
      fetcher,
      dbPath: ":memory:",
      now: () => clockMs,
      disableRateLimit: true,
    });

    const scan1 = await invokeApp(app, "GET", "/api/scanner?minVolume=50000000&limit=10");
    expect(scan1.status).toBe(200);
    const body = scan1.json() as {
      coins: { symbol: string; rsVsBtc: number; fundingExtreme: boolean }[];
    };
    const syms = body.coins.map((c) => c.symbol);
    expect(syms).toContain("BTCUSDT");
    expect(syms).toContain("ETHUSDT");
    expect(syms).not.toContain("ILLIQUSDT");
    expect(syms).not.toContain("BLOWOFFUSDT");
    const eth = body.coins.find((c) => c.symbol === "ETHUSDT");
    expect(eth?.rsVsBtc).toBeCloseTo(2.5, 4);
    expect(eth?.fundingExtreme).toBe(true);
    expect(tickerCalls).toBe(1);

    // Repeat call hits 180s cache
    const scan2 = await invokeApp(app, "GET", "/api/scanner?minVolume=50000000&limit=10");
    expect(scan2.status).toBe(200);
    expect(tickerCalls).toBe(1);

    // Deep coin MTF detail
    const detail = await invokeApp(app, "GET", "/api/scanner/coin/ETHUSDT");
    expect(detail.status).toBe(200);
    const detailBody = detail.json() as {
      symbol: string;
      dailyBtcBias: { bias: string };
      liveEntries: unknown[];
      watchPlans: unknown[];
      btcIntradayWarning: { active: boolean };
      scenarioMap: { upsideMagnets: unknown[]; downsideMagnets: unknown[] };
      aiSnapshot: string;
    };
    expect(detailBody.symbol).toBe("ETHUSDT");
    expect(["BUY", "SELL", "RANGING"]).toContain(detailBody.dailyBtcBias.bias);
    expect(Array.isArray(detailBody.liveEntries)).toBe(true);
    expect(Array.isArray(detailBody.watchPlans)).toBe(true);
    expect(typeof detailBody.btcIntradayWarning.active).toBe("boolean");
    expect(detailBody.scenarioMap).toBeDefined();
    expect(detailBody.aiSnapshot).toContain("ETHUSDT");
  });

  it("filters non-crypto TradFi/commodity perps when cryptoOnly=true and fires btcIntradayWarning on >=3% counter-bias pump", async () => {
    expect(isCryptoPerpSymbol("BTCUSDT")).toBe(true);
    expect(isCryptoPerpSymbol("ETHUSDT")).toBe(true);
    expect(isCryptoPerpSymbol("SOLUSDT")).toBe(true);
    expect(isCryptoPerpSymbol("BNBUSDT")).toBe(true);
    expect(isCryptoPerpSymbol("SUIUSDT")).toBe(true);
    expect(isCryptoPerpSymbol("PEPEUSDT")).toBe(true);
    expect(isCryptoPerpSymbol("QQQUSDT")).toBe(false);
    expect(isCryptoPerpSymbol("NVDAUSDT")).toBe(false);
    expect(isCryptoPerpSymbol("XAUUSDT")).toBe(false);
    expect(isCryptoPerpSymbol("SOXLUSDT")).toBe(false);
    expect(isCryptoPerpSymbol("BTCUSDC")).toBe(false);

    const clockMs = Date.UTC(2026, 2, 16, 12, 0, 0);
    const nowSec = Math.floor(clockMs / 1000);

    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/ticker/24hr")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              {
                symbol: "BTCUSDT",
                lastPrice: "62700",
                priceChangePercent: "4.5", // triggers BTC SELL counter-move caution (>= 4.0%)
                highPrice: "63500",
                lowPrice: "60000",
                quoteVolume: "18000000000",
              },
              {
                symbol: "QQQUSDT",
                lastPrice: "500",
                priceChangePercent: "2.2",
                highPrice: "510",
                lowPrice: "490",
                quoteVolume: "900000000",
              },
              {
                symbol: "XAUUSDT",
                lastPrice: "2800",
                priceChangePercent: "1.9",
                highPrice: "2850",
                lowPrice: "2760",
                quoteVolume: "800000000",
              },
              {
                symbol: "SUIUSDT",
                lastPrice: "3.2",
                priceChangePercent: "6.0",
                highPrice: "3.35",
                lowPrice: "3.0",
                quoteVolume: "600000000",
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
              { symbol: "BTCUSDT", markPrice: "62700", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "QQQUSDT", markPrice: "500", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "XAUUSDT", markPrice: "2800", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "SUIUSDT", markPrice: "3.2", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
            ]),
        });
      }
      if (url.includes("/fapi/v1/klines")) {
        const step = url.includes("interval=1d")
          ? 86400
          : url.includes("interval=4h")
            ? 14400
            : url.includes("interval=1w")
              ? 604800
              : 2592000;
        const isBtc = url.includes("BTCUSDT");
        const barCount = step === 14400 ? 550 : 120;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve(
              makeRawKlines(barCount, step, nowSec, isBtc ? 75000 : 10, isBtc ? "down" : "up")
            ),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });

    const app = createApp({
      fetcher,
      dbPath: ":memory:",
      now: () => clockMs,
      disableRateLimit: true,
    });

    const cryptoOnlyRes = await invokeApp(
      app,
      "GET",
      "/api/scanner?minVolume=50000000&limit=10&cryptoOnly=true"
    );
    expect(cryptoOnlyRes.status).toBe(200);
    const cryptoBody = cryptoOnlyRes.json() as {
      profile: string;
      dailyBtcBias: { bias: string };
      btcIntradayWarning: { active: boolean; btc24hPct: number; message: string | null };
      coins: { symbol: string }[];
    };
    expect(cryptoBody.profile).toBe("quality93b");
    expect(cryptoBody.dailyBtcBias.bias).toBe("SELL");
    expect(cryptoBody.btcIntradayWarning.active).toBe(true);
    expect(cryptoBody.btcIntradayWarning.btc24hPct).toBeCloseTo(4.5, 2);
    expect(cryptoBody.btcIntradayWarning.message).toBeTruthy();

    const cryptoSyms = cryptoBody.coins.map((c) => c.symbol);
    expect(cryptoSyms).toContain("BTCUSDT");
    expect(cryptoSyms).toContain("SUIUSDT");
    expect(cryptoSyms).not.toContain("QQQUSDT");
    expect(cryptoSyms).not.toContain("XAUUSDT");

    const allMarketsRes = await invokeApp(
      app,
      "GET",
      "/api/scanner?minVolume=50000000&limit=10&cryptoOnly=false"
    );
    expect(allMarketsRes.status).toBe(200);
    const allSyms = (allMarketsRes.json() as { coins: { symbol: string }[] }).coins.map(
      (c) => c.symbol
    );
    expect(allSyms).toContain("QQQUSDT");
    expect(allSyms).toContain("XAUUSDT");
  });
});
