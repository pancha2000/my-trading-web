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

function makeRawKlines(count: number, stepSec: number, endSec: number) {
  const rows: unknown[] = [];
  let price = 60000;
  const startSec = endSec - count * stepSec;
  for (let i = 0; i < count; i++) {
    const cycle = i % 20;
    const delta = cycle >= 12 ? -80 : 140;
    const open = price;
    const close = price + delta;
    const high = Math.max(open, close) + 120;
    const low = Math.min(open, close) - 120;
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

describe("SQLite /api/trades journal, owner auth, manual actions & sequential evaluation", () => {
  it("supports public GET, 401 gating, CRUD, manual actions, and evaluateOpenTrades", async () => {
    const clockMs = 1_700_000_000_000;
    let currentMs = clockMs;
    const nowSec = Math.floor(clockMs / 1000);

    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/klines")) {
        const step = url.includes("interval=1d")
          ? 86400
          : url.includes("interval=4h")
            ? 14400
            : 900;
        if (url.includes("interval=15m")) {
          // Provide historical bars + 1 closed bar after clockMs-ish? No, mock later bars at nowSec + 900
          const rows = makeRawKlines(40, 900, nowSec - 900);
          // Add bar after creation (nowSec + 900) touching entry 60000
          rows.push([
            (nowSec + 900) * 1000,
            "60500",
            "60600",
            "59900",
            "60400",
            "1500",
            (nowSec + 1800) * 1000 - 1,
            "90000000",
            120,
            "800",
          ]);
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve(rows),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(makeRawKlines(120, step, nowSec)),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });

    const app = createApp({
      fetcher,
      dbPath: ":memory:",
      ownerPassword: "trades-secret",
      authSecret: "trades-auth-secret",
      now: () => currentMs,
      disableRateLimit: true,
    });

    const initGet = await invokeApp(app, "GET", "/api/trades");
    expect(initGet.status).toBe(200);
    expect((initGet.json() as { trades: unknown[] }).trades).toEqual([]);

    const sampleTrade = {
      symbol: "BTCUSDT",
      timeframe: "4h",
      source: "scanner_live",
      mode: "paper",
      direction: "long",
      status: "pending",
      entry1: 60000,
      zone2Entry: 59000,
      initialStopLoss: 58000,
      tp1: 64000,
      tp2: 67000,
      riskMultiplier: 1,
      notes: "Phase 9.6 test trade",
    };

    // Unauthenticated mutations fail with 401
    expect(
      (await invokeApp(app, "POST", "/api/trades", {}, sampleTrade)).status
    ).toBe(401);
    expect(
      (await invokeApp(app, "POST", "/api/trades/evaluate")).status
    ).toBe(401);

    // Log in
    const login = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: "trades-secret" }
    );
    expect(login.status).toBe(200);
    const rawCookie = login.headers["set-cookie"];
    const cookiePair =
      ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(
        ";"
      )[0] ?? "";

    // Validation fails on bad SL/TP bounds
    const badCreate = await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      { ...sampleTrade, initialStopLoss: 62000 }
    );
    expect(badCreate.status).toBe(400);

    // Create tracked trade
    const created = await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      { ...sampleTrade, id: "trade:1" }
    );
    expect(created.status).toBe(201);
    const createdTrade = (created.json() as { trade: { id: string; status: string } })
      .trade;
    expect(createdTrade.id).toBe("trade:1");
    expect(createdTrade.status).toBe("pending");

    // Manual action: skip_zone2
    const skipRes = await invokeApp(
      app,
      "POST",
      "/api/trades/trade:1/action",
      { cookie: cookiePair },
      { action: "skip_zone2" }
    );
    expect(skipRes.status).toBe(200);
    expect(
      (skipRes.json() as { trade: { zone2Skipped: boolean } }).trade.zone2Skipped
    ).toBe(true);

    // Advance clock 1h so the 15m bar at nowSec+900 is closed and after creation, then evaluate
    currentMs = clockMs + 3600_000;
    const evalRes = await invokeApp(
      app,
      "POST",
      "/api/trades/evaluate",
      { cookie: cookiePair }
    );
    expect(evalRes.status).toBe(200);
    const evalBody = evalRes.json() as {
      trades: { id: string; status: string }[];
      stats: { active: number };
    };
    expect(evalBody.trades[0]?.status).toBe("active");
    expect(evalBody.stats.active).toBe(1);

    // Manual actions on active trade: move_be then close_now
    const moveBe = await invokeApp(
      app,
      "POST",
      "/api/trades/trade:1/action",
      { cookie: cookiePair },
      { action: "move_be" }
    );
    expect(moveBe.status).toBe(200);
    expect(
      (moveBe.json() as { trade: { currentStopLoss: number } }).trade
        .currentStopLoss
    ).toBe(60000);

    const closeNow = await invokeApp(
      app,
      "POST",
      "/api/trades/trade:1/action",
      { cookie: cookiePair },
      { action: "close_now", closePrice: 62000 }
    );
    expect(closeNow.status).toBe(200);
    const closedTrade = (closeNow.json() as {
      trade: { status: string; realizedR: number };
    }).trade;
    expect(closedTrade.status).toBe("closed");
    expect(closedTrade.realizedR).toBeGreaterThan(0);

    // Create & cancel a second pending trade, then delete both
    await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      { ...sampleTrade, id: "trade:2" }
    );
    const cancelRes = await invokeApp(
      app,
      "POST",
      "/api/trades/trade:2/action",
      { cookie: cookiePair },
      { action: "cancel" }
    );
    expect(cancelRes.status).toBe(200);
    expect(
      (cancelRes.json() as { trade: { status: string } }).trade.status
    ).toBe("cancelled");

    const del1 = await invokeApp(app, "DELETE", "/api/trades/trade:1", {
      cookie: cookiePair,
    });
    expect(del1.status).toBe(200);
    expect((del1.json() as { deleted: boolean }).deleted).toBe(true);

    const delMissing = await invokeApp(
      app,
      "DELETE",
      "/api/trades/does-not-exist",
      { cookie: cookiePair }
    );
    expect(delMissing.status).toBe(404);

    // Reject tracking a setup already breached at currentPrice, stale active setup, or late active setup
    const breachedCreate = await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      { ...sampleTrade, id: "trade:breached", currentPrice: 57500 } // below SL 58000
    );
    expect(breachedCreate.status).toBe(400);

    const staleActive = await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      {
        ...sampleTrade,
        id: "trade:stale-active",
        status: "active",
        currentPrice: 60200,
        filledAt: currentMs - 24 * 3600_000, // 24h > 16h 4h window
      }
    );
    expect(staleActive.status).toBe(400);

    const lateActive = await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      {
        ...sampleTrade,
        id: "trade:late-active",
        status: "active",
        currentPrice: 62000, // 50% toward TP1 (60000 -> 64000) >= 35%
        filledAt: currentMs - 2 * 3600_000,
      }
    );
    expect(lateActive.status).toBe(400);

    // Valid fresh active trade preserves setup filledAt timestamp
    const trueFilledAt = currentMs - 2 * 3600_000;
    const validActive = await invokeApp(
      app,
      "POST",
      "/api/trades",
      { cookie: cookiePair },
      {
        ...sampleTrade,
        id: "trade:valid-active",
        status: "active",
        currentPrice: 60500, // 12.5% toward TP1
        filledAt: trueFilledAt,
      }
    );
    expect(validActive.status).toBe(201);
    expect(
      (validActive.json() as { trade: { filledAt: number } }).trade.filledAt
    ).toBe(trueFilledAt);
  });
});
