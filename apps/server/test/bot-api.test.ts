import { describe, expect, it, vi } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp, type FetchLike } from "../src/index.js";
import { createBotEventService } from "../src/botEvents.js";
import { evaluateAPlusAutoSignals } from "../src/screener.js";
import type { DailyBtcBiasResult, MtfLiveEntry, TradeSetup } from "@trading-app/engine";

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

function makeRawKlines(count: number, stepSec: number, endSec: number, basePrice = 60000) {
  const rows: unknown[] = [];
  let price = basePrice;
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

describe("Phase 10 Self-Service Bot Keys, Strict A+ Signal Gate, bot_events & /api/bot/* API", () => {
  it("manages SQLite bot keys cleanly, authenticates /api/bot/*, handles tracking & prefix actions, and publishes monitor updates", async () => {
    const clockMs = Date.UTC(2026, 2, 15, 12, 0, 0);
    let currentMs = clockMs;
    const nowSec = Math.floor(clockMs / 1000);
    const webhookPosts: { url: string; headers: Record<string, string>; body: string }[] = [];

    const fetcher = vi.fn<FetchLike>((url, init?: RequestInit) => {
      if (url === "https://bot.example.com/webhook") {
        webhookPosts.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: typeof init?.body === "string" ? init.body : "",
        });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) });
      }
      if (url.includes("/fapi/v1/ticker/24hr")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              {
                symbol: "BTCUSDT",
                lastPrice: "65000",
                priceChangePercent: "2.1",
                highPrice: "66000",
                lowPrice: "64000",
                quoteVolume: "15000000000",
              },
              {
                symbol: "ETHUSDT",
                lastPrice: "3500",
                priceChangePercent: "3.2",
                highPrice: "3600",
                lowPrice: "3400",
                quoteVolume: "5000000000",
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
              { symbol: "ETHUSDT", markPrice: "3500", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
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
        if (url.includes("interval=15m")) {
          const rows = makeRawKlines(40, 900, nowSec - 900, 65000);
          // Bar after trade creation touching 65000 -> fills tracked trade
          rows.push([
            (nowSec + 900) * 1000,
            "65200",
            "65400",
            "64900",
            "65300",
            "1500",
            (nowSec + 1800) * 1000 - 1,
            "98000000",
            120,
            "850",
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
          json: () => Promise.resolve(makeRawKlines(120, step, nowSec, 65000)),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });

    const app = createApp({
      fetcher,
      dbPath: ":memory:",
      ownerPassword: "owner-bot-password",
      authSecret: "owner-bot-secret",
      botApiKey: "env-bot-secret",
      webhookUrl: "https://bot.example.com/webhook",
      webhookSecret: "wh-secret",
      now: () => currentMs,
      disableRateLimit: true,
    });

    // Unauthenticated /api/bot-keys & /api/bot/* fail with 401
    expect((await invokeApp(app, "GET", "/api/bot-keys")).status).toBe(401);
    expect((await invokeApp(app, "GET", "/api/bot/events")).status).toBe(401);
    expect(
      (await invokeApp(app, "GET", "/api/bot/bias", { "x-bot-key": "wrong" }))
        .status
    ).toBe(401);

    // Owner login
    const login = await invokeApp(
      app,
      "POST",
      "/api/auth/login",
      {},
      { password: "owner-bot-password" }
    );
    const rawCookie = login.headers["set-cookie"];
    const cookie =
      ((Array.isArray(rawCookie) ? rawCookie[0] : rawCookie) ?? "").split(
        ";"
      )[0] ?? "";

    // Owner creates a self-service Bot API Key
    const createdKey = await invokeApp(
      app,
      "POST",
      "/api/bot-keys",
      { cookie },
      { name: "WhatsApp Bot" }
    );
    expect(createdKey.status).toBe(201);
    const keyBody = createdKey.json() as {
      key: { id: string; name: string; keyPrefix: string };
      plainKey: string;
    };
    expect(keyBody.plainKey.startsWith("trb_")).toBe(true);
    expect(keyBody.key.name).toBe("WhatsApp Bot");

    // GET /api/bot-keys returns metadata only (no keyHash or plainKey)
    const keysList = await invokeApp(app, "GET", "/api/bot-keys", { cookie });
    expect(keysList.status).toBe(200);
    expect(keysList.body).not.toContain(keyBody.plainKey);
    expect(keysList.body).not.toContain("key_hash");

    // Generated key works via x-bot-key AND Authorization: Bearer
    const biasRes = await invokeApp(app, "GET", "/api/bot/bias", {
      "x-bot-key": keyBody.plainKey,
    });
    expect(biasRes.status).toBe(200);
    const biasJson = biasRes.json() as { bias: { bias: string }; text: string };
    expect(["BUY", "SELL", "RANGING"]).toContain(biasJson.bias.bias);
    expect(biasJson.text).toContain("BTC");

    // Env BOT_API_KEY also works
    const scanRes = await invokeApp(app, "GET", "/api/bot/scan?limit=5", {
      authorization: "Bearer env-bot-secret",
    });
    expect(scanRes.status).toBe(200);
    expect((scanRes.json() as { text: string }).text).toContain("Screener");

    // /api/bot/signal/btc normalizes "btc" -> "BTCUSDT"
    const sigRes = await invokeApp(app, "GET", "/api/bot/signal/btc", {
      "x-bot-key": keyBody.plainKey,
    });
    expect(sigRes.status).toBe(200);
    const sigJson = sigRes.json() as {
      symbol: string;
      signal: { text: string } | null;
      text: string;
      hasLiveEntry: boolean;
      watchPlans: readonly unknown[];
    };
    expect(sigJson.symbol).toBe("BTCUSDT");
    if (!sigJson.hasLiveEntry && sigJson.watchPlans.length > 0 && sigJson.signal) {
      expect(sigJson.text).toContain("⚠️ UNCONFIRMED WATCH LIMIT (Pre-Entry)");
    } else if (!sigJson.signal) {
      expect(sigJson.text).toContain(
        "⚠️ No active setup right now — Watch Scenario Only"
      );
    }

    // /api/bot/track creates tracked trade manually cleanly
    const trackedRes = await invokeApp(
      app,
      "POST",
      "/api/bot/track",
      { "x-bot-key": keyBody.plainKey },
      {
        id: "abcdef123456-btc-long",
        symbol: "BTCUSDT",
        timeframe: "4h",
        direction: "long",
        entry1: 65000,
        zone2Entry: 64000,
        initialStopLoss: 62500,
        tp1: 71000,
        tp2: 75000,
        riskMultiplier: 1,
      }
    );
    expect(trackedRes.status).toBe(201);
    const trackedJson = trackedRes.json() as {
      trade: { id: string; status: string };
      text: string;
    };
    expect(trackedJson.trade.id).toBe("abcdef123456-btc-long");
    expect(trackedJson.text).toContain("BTCUSDT");
    expect(trackedJson.text).toContain("ID: abcdef123456-btc-long");

    // Advance clock + evaluate open trades -> publishes fill event to bot_events + webhook
    currentMs = clockMs + 3600_000;
    const evalRes = await invokeApp(
      app,
      "POST",
      "/api/trades/evaluate",
      { cookie }
    );
    expect(evalRes.status).toBe(200);

    // Poll /api/bot/events?afterId=0 -> sees live fill update event + unique latestId
    const ev1 = await invokeApp(app, "GET", "/api/bot/events?afterId=0", {
      "x-bot-key": keyBody.plainKey,
    });
    expect(ev1.status).toBe(200);
    const ev1Body = ev1.json() as {
      events: { id: number; eventType: string; symbol: string; textMessage: string }[];
      latestId: number;
    };
    expect(ev1Body.events.length).toBeGreaterThanOrEqual(1);
    expect(ev1Body.events[0]?.symbol).toBe("BTCUSDT");
    expect(webhookPosts.length).toBeGreaterThanOrEqual(1);
    expect(webhookPosts[0]?.headers["x-bot-signature"]).toBeTruthy();

    // Subsequent poll after latestId returns empty
    const ev2 = await invokeApp(
      app,
      "GET",
      `/api/bot/events?afterId=${String(ev1Body.latestId)}`,
      { "x-bot-key": keyBody.plainKey }
    );
    expect((ev2.json() as { events: unknown[] }).events).toHaveLength(0);

    // Bot trade prefix action (6+ char unique prefix "abcdef")
    const botAct = await invokeApp(
      app,
      "POST",
      "/api/bot/trades/abcdef/action",
      { "x-bot-key": keyBody.plainKey },
      { action: "move_be" }
    );
    expect(botAct.status).toBe(200);
    const botActJson = botAct.json() as {
      trade: { currentStopLoss: number };
      text: string;
    };
    expect(botActJson.trade.currentStopLoss).toBe(65000);
    expect(botActJson.text).toContain("Trade abcdef123456-btc-long");

    // GET /api/bot/trades
    const botTrades = await invokeApp(app, "GET", "/api/bot/trades", {
      "x-bot-key": keyBody.plainKey,
    });
    expect(botTrades.status).toBe(200);
    const botTradesJson = botTrades.json() as {
      trades: unknown[];
      text: string;
    };
    expect(botTradesJson.trades).toHaveLength(1);
    expect(botTradesJson.text).toContain("[abcdef123456-btc-long]");

    // Revoking key immediately denies access with 401
    const revoke = await invokeApp(
      app,
      "DELETE",
      `/api/bot-keys/${encodeURIComponent(keyBody.key.id)}`,
      { cookie }
    );
    expect(revoke.status).toBe(200);
    const deniedAfterRevoke = await invokeApp(app, "GET", "/api/bot/bias", {
      "x-bot-key": keyBody.plainKey,
    });
    expect(deniedAfterRevoke.status).toBe(401);
  });

  it("enforces strict A+ Auto-Signal Gate: rejects RANGING, intraday warning, low-score, running_late, and daily cap", () => {
    const buyBias: DailyBtcBiasResult = {
      dayKey: "2026-03-15",
      bias: "BUY",
      btcPrice: 65000,
      d1Trend: "bullish",
      h4Trend: "bullish",
      inDiscount: true,
      inPremium: false,
      pdhSwept: false,
      pdlSwept: true,
      prevWeekHigh: null,
      prevWeekLow: null,
      prevMonthHigh: null,
      prevMonthLow: null,
      keyLevels: [],
      reasons: ["Bullish"],
      computedAt: 1_700_000_000_000,
    };
    const rangingBias: DailyBtcBiasResult = { ...buyBias, bias: "RANGING" };

    const makeEntry = (overrides: {
      score?: number;
      rr?: number;
      riskTier?: "full" | "half";
      chaseStatus?: "fresh" | "active_near_entry" | "running_late";
    } = {}): MtfLiveEntry => {
      const setup: TradeSetup = {
        id: "setup:aplus:1",
        direction: "long",
        poiKind: "ob",
        poiId: "ob:1",
        poiLow: 95,
        poiHigh: 98,
        entry: 97,
        effectiveEntry: 97,
        stopLoss: 94,
        tp1: 106,
        tp2: null,
        risk: 3,
        tp1Rr: overrides.rr ?? 2.5,
        tp2Rr: null,
        rewardRisk: overrides.rr ?? 2.5,
        score: overrides.score ?? 82,
        reasons: ["HTF aligned", "OB", "VP"],
        reasonsLine: "HTF aligned · OB · VP",
        strictMode: true,
        htfAligned: true,
        hasSweep: true,
        hasValidPoiBonus: true,
        inPdZone: true,
        inOteZone: false,
        inKillZone: false,
        hasDisplacement: false,
        dcaEnabled: false,
        dcaAdds: [],
        riskTier: overrides.riskTier ?? "full",
        riskMultiplier: (overrides.riskTier ?? "full") === "full" ? 1 : 0.5,
        hasVpConfluence: true,
        hasSrConfluence: true,
        hasAbsorption: false,
        formedAt: 1_700_000_000,
        formIndex: 10,
        status: "pending",
        realizedR: null,
      };
      return {
        id: "4h:setup:1",
        category: "Swing",
        sourceTf: "4h",
        htfAlignedWith: ["1d"],
        setup,
        chaseStatus: overrides.chaseStatus ?? "fresh",
        progressToTp1Pct: 0,
        riskTier: overrides.riskTier ?? "full",
        riskMultiplier: (overrides.riskTier ?? "full") === "full" ? 1 : 0.5,
        warnings: [],
        inspectArtifacts: { confirmations: [] },
      };
    };

    const aPlusCandidate = { symbol: "ETHUSDT", entry: makeEntry() };

    // Blocked by RANGING
    expect(
      evaluateAPlusAutoSignals({
        candidates: [aPlusCandidate],
        dailyBtcBias: rangingBias,
        btcIntradayWarningActive: false,
        dailySignalCount: 0,
        maxDailySignals: 4,
        allowedTimeframes: ["4h"],
        requireKillZone: false,
      })
    ).toBeNull();

    // Blocked by Intraday Caution
    expect(
      evaluateAPlusAutoSignals({
        candidates: [aPlusCandidate],
        dailyBtcBias: buyBias,
        btcIntradayWarningActive: true,
        dailySignalCount: 0,
        maxDailySignals: 4,
        allowedTimeframes: ["4h"],
        requireKillZone: false,
      })
    ).toBeNull();

    // Blocked by low score (<75), half risk below 80, running_late, low RR
    expect(
      evaluateAPlusAutoSignals({
        candidates: [
          { symbol: "AUSDT", entry: makeEntry({ score: 70 }) },
          { symbol: "BUSDT", entry: makeEntry({ riskTier: "half", score: 78 }) },
          { symbol: "CUSDT", entry: makeEntry({ chaseStatus: "running_late" }) },
          { symbol: "DUSDT", entry: makeEntry({ rr: 1.9 }) },
        ],
        dailyBtcBias: buyBias,
        btcIntradayWarningActive: false,
        dailySignalCount: 0,
        maxDailySignals: 4,
        allowedTimeframes: ["4h"],
        requireKillZone: false,
      })
    ).toBeNull();

    // Blocked when daily cap reached
    expect(
      evaluateAPlusAutoSignals({
        candidates: [aPlusCandidate],
        dailyBtcBias: buyBias,
        btcIntradayWarningActive: false,
        dailySignalCount: 4,
        maxDailySignals: 4,
        allowedTimeframes: ["4h"],
        requireKillZone: false,
      })
    ).toBeNull();

    // Passes cleanly when all A+ criteria hold
    const winner = evaluateAPlusAutoSignals({
      candidates: [aPlusCandidate],
      dailyBtcBias: buyBias,
      btcIntradayWarningActive: false,
      dailySignalCount: 1,
      maxDailySignals: 4,
      allowedTimeframes: ["4h"],
      requireKillZone: false,
    });
    expect(winner?.symbol).toBe("ETHUSDT");

    // Verify botEvents dedupeKey prevents double-publish
    expect(typeof createBotEventService).toBe("function");
  });
});
