import { describe, expect, it, vi } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp, type FetchLike } from "../src/index.js";
import { createAppDatabase } from "../src/db.js";
import { createBotEventService } from "../src/botEvents.js";
import {
  runAutoScanAlertCycle,
  selectScannerUniverse,
  type AlertCycleLog,
  type ScanCycleLog,
  type ScreenerResponse,
} from "../src/screener.js";
import { createWatchlistStore, parseWatchlistSymbols } from "../src/watchlist.js";
import type { Ticker24hRow } from "../src/binance.js";
import type { MtfLiveEntry } from "@trading-app/engine";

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

function makeTicker(
  symbol: string,
  quoteVolume: number,
  priceChangePercent: number,
  rangePct = 4
): Ticker24hRow {
  const lastPrice = 100;
  const half = (rangePct / 100) * lastPrice * 0.5;
  return {
    symbol,
    lastPrice,
    priceChangePercent,
    highPrice: lastPrice + half,
    lowPrice: Math.max(1, lastPrice - half),
    quoteVolume,
  };
}

function makeRawKlines(count: number, stepSec: number, endSec: number, basePrice = 100) {
  const rows: unknown[] = [];
  let price = basePrice;
  const startSec = endSec - count * stepSec;
  for (let i = 0; i < count; i++) {
    const delta = i % 12 >= 8 ? -1 : 1.5;
    const open = price;
    const close = price + delta;
    const high = Math.max(open, close) + 1;
    const low = Math.min(open, close) - 1;
    const openMs = (startSec + i * stepSec) * 1000;
    rows.push([
      openMs,
      String(open),
      String(high),
      String(low),
      String(close),
      "1000",
      openMs + stepSec * 1000 - 1,
      String(1000 * close),
      50,
      "550",
    ]);
    price = close;
  }
  return rows;
}

describe("3-Bucket Smart Coin Universe Selector, Watchlist & Structured Logs", () => {
  it("selects deduplicated Top Volume (A), Top Movers (B) above $10M floor, and Watchlist (C) capped safely", () => {
    const tickers: Ticker24hRow[] = [];
    // 30 high-volume coins ($100M .. $1B)
    for (let i = 0; i < 30; i++) {
      tickers.push(
        makeTicker(`VOL${String(i).padStart(2, "0")}USDT`, (1000 - i * 25) * 1_000_000, 2.0, 2.5)
      );
    }
    // 25 legitimate volatile movers ($12M .. $19M, below $20M Bucket A floor, >= $10M Bucket B floor)
    for (let i = 0; i < 25; i++) {
      tickers.push(
        makeTicker(`MOV${String(i).padStart(2, "0")}USDT`, 15_000_000, 8 + i * 0.6, 9 + i * 0.5)
      );
    }
    // Illiquid scam wick ($2M < $10M floor) -> excluded from A & B
    tickers.push(makeTicker("SCAMWICKUSDT", 2_000_000, 28, 30));
    // Extreme blowoff (>35% change) -> excluded from A & B
    tickers.push(makeTicker("BLOWOFFUSDT", 120_000_000, 48, 45));
    // Non-crypto perp -> excluded when cryptoOnly=true
    tickers.push(makeTicker("NVDAUSDT", 900_000_000, 5, 5));
    // Low-volume pinned watchlist coin ($1.5M) -> MUST be included via Bucket C regardless of rank/floor
    tickers.push(makeTicker("PINLOWUSDT", 1_500_000, 1.2, 1.5));

    // Also include VOL00USDT in watchlist to verify deduplication + watchlist precedence
    const res = selectScannerUniverse(tickers, {
      cryptoOnly: true,
      topVolumeCount: 25,
      minVolumeUsd: 20_000_000,
      topMoverCount: 20,
      minMoverVolumeUsd: 10_000_000,
      watchlistSymbols: ["PINLOWUSDT", "VOL00USDT"],
      maxTotal: 55,
    });

    const syms = res.selected.map((s) => s.ticker.symbol);
    // Deduplication: no duplicate symbols
    expect(new Set(syms).size).toBe(syms.length);
    // Bucket A (25) + Bucket B (20) + Bucket C unique extra PINLOWUSDT (1) = 46 <= 55
    expect(res.bucketCounts.volumeQualified).toBe(25);
    expect(res.bucketCounts.moverQualified).toBe(20);
    expect(res.bucketCounts.watchlistMatched).toBe(2);
    expect(res.bucketCounts.deduplicatedTotal).toBe(46);
    expect(res.bucketCounts.cappedTotal).toBe(46);

    // Watchlist pinning verified
    const pinLow = res.selected.find((s) => s.ticker.symbol === "PINLOWUSDT");
    expect(pinLow?.bucket).toBe("watchlist");
    const vol00 = res.selected.find((s) => s.ticker.symbol === "VOL00USDT");
    expect(vol00?.bucket).toBe("watchlist");
    expect(vol00?.buckets).toEqual(["watchlist", "volume"]);

    // Top mover included and non-qualifying rejected
    expect(syms).toContain("MOV24USDT"); // highest mover rank (8 + 24*0.6 = 22.4%)
    expect(syms).not.toContain("MOV00USDT"); // ranked 25th mover (only top 20 selected)
    expect(syms).not.toContain("SCAMWICKUSDT"); // < $10M liquidity floor
    expect(syms).not.toContain("BLOWOFFUSDT"); // > 35% outlier
    expect(syms).not.toContain("NVDAUSDT"); // TradFi equity excluded

    // Verify strict total cap (e.g. maxTotal = 12) keeps watchlist + highest volume first
    const capped = selectScannerUniverse(tickers, {
      cryptoOnly: true,
      topVolumeCount: 25,
      minVolumeUsd: 20_000_000,
      topMoverCount: 20,
      minMoverVolumeUsd: 10_000_000,
      watchlistSymbols: ["PINLOWUSDT", "VOL00USDT"],
      maxTotal: 12,
    });
    expect(capped.selected).toHaveLength(12);
    expect(capped.bucketCounts.cappedTotal).toBe(12);
    expect(capped.selected.map((s) => s.ticker.symbol)).toContain("PINLOWUSDT");
    expect(capped.selected.map((s) => s.ticker.symbol)).toContain("VOL00USDT");
  });

  it("persists watchlist via DB/env, exposes bucket counts in /api/scanner, and supports UI/bot watchlist APIs", async () => {
    const clockMs = Date.UTC(2026, 5, 10, 12, 0, 0);
    const nowSec = Math.floor(clockMs / 1000);
    const scanLogs: ScanCycleLog[] = [];
    let tickerFetches = 0;

    const fetcher = vi.fn<FetchLike>((url) => {
      if (url.includes("/fapi/v1/ticker/24hr")) {
        tickerFetches += 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              makeTicker("BTCUSDT", 15_000_000_000, 1.5, 2.0),
              makeTicker("SUIUSDT", 14_000_000, 12.5, 14.0), // Qualifies as Bucket B mover (>= $10M, < $20M)
              makeTicker("OPUSDT", 2_500_000, 2.0, 2.5), // Below floors, only appears if pinned!
              makeTicker("JUNKUSDT", 3_000_000, 18.0, 20.0), // Below $10M floor -> excluded
            ]),
        });
      }
      if (url.includes("/fapi/v1/premiumIndex") && !url.includes("symbol=")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              { symbol: "BTCUSDT", markPrice: "100", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "SUIUSDT", markPrice: "100", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
              { symbol: "OPUSDT", markPrice: "100", lastFundingRate: "0.0001", nextFundingTime: clockMs + 3600_000 },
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
      ownerPassword: "universe-secret",
      authSecret: "universe-auth-secret-32-chars-minimum",
      botApiKey: "trb_test_bot_key",
      scannerWatchlist: "OPUSDT",
      onScanLog: (log) => scanLogs.push(log),
      now: () => clockMs,
      disableRateLimit: true,
    });

    // Public read of seeded env watchlist
    const wlGet1 = await invokeApp(app, "GET", "/api/scanner/watchlist");
    expect(wlGet1.status).toBe(200);
    expect((wlGet1.json() as { symbols: string[] }).symbols).toEqual(["OPUSDT"]);

    // Scanner selects BTCUSDT (volume), SUIUSDT (mover), OPUSDT (watchlist), skips JUNKUSDT (< $10M)
    const scanRes = await invokeApp(app, "GET", "/api/scanner");
    expect(scanRes.status).toBe(200);
    const body = scanRes.json() as ScreenerResponse;
    expect(tickerFetches).toBe(1);
    expect(body.watchlist).toEqual(["OPUSDT"]);
    expect(body.bucketCounts).toMatchObject({
      volume: 1,
      mover: 1,
      watchlist: 1,
      cappedTotal: 3,
    });
    expect(body.coins.find((c) => c.symbol === "BTCUSDT")?.bucket).toBe("volume");
    expect(body.coins.find((c) => c.symbol === "SUIUSDT")?.bucket).toBe("mover");
    expect(body.coins.find((c) => c.symbol === "OPUSDT")?.bucket).toBe("watchlist");
    expect(body.coins.find((c) => c.symbol === "JUNKUSDT")).toBeUndefined();
    expect(scanLogs).toHaveLength(1);
    expect(scanLogs[0]?.bucketCounts.cappedTotal).toBe(3);

    // Owner auth gated PUT /api/scanner/watchlist
    const unauthPut = await invokeApp(
      app,
      "PUT",
      "/api/scanner/watchlist",
      {},
      { symbols: ["SOL"] }
    );
    expect(unauthPut.status).toBe(401);

    // Bot API can add/remove pinned symbols
    const botAdd = await invokeApp(
      app,
      "POST",
      "/api/bot/watchlist",
      { "x-bot-key": "trb_test_bot_key" },
      { action: "add", symbol: "eth" }
    );
    expect(botAdd.status).toBe(200);
    expect((botAdd.json() as { symbols: string[] }).symbols).toEqual([
      "OPUSDT",
      "ETHUSDT",
    ]);

    const botRemove = await invokeApp(
      app,
      "POST",
      "/api/bot/watchlist",
      { "x-bot-key": "trb_test_bot_key" },
      { action: "remove", symbol: "op" }
    );
    expect(botRemove.status).toBe(200);
    expect((botRemove.json() as { symbols: string[] }).symbols).toEqual(["ETHUSDT"]);

    // Direct store parsing helper check
    const db = createAppDatabase(":memory:");
    const store = createWatchlistStore(db, "btc, eth , sui");
    expect(store.getSymbols()).toEqual(["BTCUSDT", "ETHUSDT", "SUIUSDT"]);
    expect(parseWatchlistSymbols("sol, BTCUSDT, invalid!")).toEqual([
      "SOLUSDT",
      "BTCUSDT",
    ]);
  });

  it("logs alert_cycle outcomes for emitted, deduped, and skipped scan cycles", async () => {
    const db = createAppDatabase(":memory:");
    const botEvents = createBotEventService(db, {
      maxDailySignals: 4,
      now: () => Date.UTC(2026, 5, 10, 12, 0, 0),
    });

    const baseScan: ScreenerResponse = {
      profile: "quality93b",
      dailyBtcBias: {
        dayKey: "2026-06-10",
        bias: "BUY",
        btcPrice: 65000,
        d1Trend: "bullish",
        h4Trend: "bullish",
        inDiscount: true,
        inPremium: false,
        pdhSwept: false,
        pdlSwept: true,
        prevWeekHigh: 67000,
        prevWeekLow: 63000,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: ["1D bullish"],
        computedAt: Date.UTC(2026, 5, 10, 0, 5, 0),
      },
      btcIntradayWarning: {
        active: false,
        btcLivePrice: 65000,
        intradayMovePct: 0.4,
        btc24hPct: 1.2,
        message: null,
      },
      coins: [
        {
          symbol: "SOLUSDT",
          bucket: "mover",
          buckets: ["mover"],
          lastPrice: 150,
          priceChangePercent: 5,
          quoteVolume: 300_000_000,
          rangePct: 6,
          rsVsBtc: 3.8,
          fundingRate: 0.0001,
          fundingExtreme: false,
          d1Trend: "bullish",
          h4Trend: "bullish",
          screenerScore: 86,
          hasLiveSetup: true,
          bestSetupDirection: "long",
          bestSetupScore: 85,
          watchPlanCount: 0,
          nearestWatchDirection: null,
          nearestWatchDistancePct: null,
          poiProximityAtr: 0.5,
          reasons: ["1D+4h bullish"],
        },
      ],
      universeSize: 30,
      scannedCount: 1,
      bucketCounts: {
        volume: 0,
        mover: 1,
        watchlist: 0,
        volumeQualified: 0,
        moverQualified: 1,
        watchlistMatched: 0,
        deduplicatedTotal: 1,
        cappedTotal: 1,
      },
      watchlist: [],
      fetchedAt: Date.UTC(2026, 5, 10, 12, 0, 0),
    };

    const aPlusEntry: MtfLiveEntry = {
      id: "entry:sol:1",
      category: "Swing",
      sourceTf: "1h",
      htfAlignedWith: ["4h", "1d"],
      setup: {
        id: "setup:long:sol:1",
        direction: "long",
        poiKind: "ob",
        poiId: "ob:1",
        poiLow: 145,
        poiHigh: 149,
        entry: 148,
        effectiveEntry: 148,
        stopLoss: 142,
        tp1: 164,
        tp2: null,
        risk: 6,
        tp1Rr: 2.67,
        tp2Rr: null,
        rewardRisk: 2.67,
        score: 85,
        reasons: ["HTF aligned", "Valid OB"],
        reasonsLine: "HTF aligned · Valid OB",
        strictMode: true,
        htfAligned: true,
        hasSweep: true,
        hasValidPoiBonus: true,
        inPdZone: true,
        inOteZone: true,
        inKillZone: true,
        hasDisplacement: true,
        dcaEnabled: false,
        dcaAdds: [],
        riskTier: "full",
        riskMultiplier: 1,
        hasVpConfluence: true,
        hasSrConfluence: true,
        hasAbsorption: false,
        formedAt: 1_781_090_000,
        formIndex: 50,
        status: "pending",
        realizedR: null,
      },
      chaseStatus: "fresh",
      progressToTp1Pct: 0,
      riskTier: "full",
      riskMultiplier: 1,
      warnings: [],
      inspectArtifacts: { confirmations: [] },
    };

    const alertLogs: AlertCycleLog[] = [];
    const getDetail = () =>
      Promise.resolve({
        profile: "quality93b" as const,
        symbol: "SOLUSDT",
        lastPrice: 150,
        dailyBtcBias: baseScan.dailyBtcBias,
        btcIntradayWarning: baseScan.btcIntradayWarning,
        derivatives: null,
        mtfTrends: { d1: "bullish" as const, h4: "bullish" as const, h1: "bullish" as const, m15: "bullish" as const },
        liveEntries: [aPlusEntry],
        watchPlans: [],
        scenarioMap: {
          symbol: "SOLUSDT",
          currentPrice: 150,
          upsideMagnets: [],
          downsideMagnets: [],
          bullishScenario: null,
          bearishScenario: null,
          invalidationLevel: null,
          summaryLines: [],
        },
        aiSnapshot: "SOLUSDT",
        fetchedAt: Date.UTC(2026, 5, 10, 12, 0, 0),
      });

    // 1. First run emits
    const log1 = await runAutoScanAlertCycle({
      scanRes: baseScan,
      getCoinDetail: getDetail,
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log1.outcome).toBe("emitted");
    expect(log1.emittedSymbol).toBe("SOLUSDT");

    // 2. Same signal on next 15m close is deduped cleanly
    const log2 = await runAutoScanAlertCycle({
      scanRes: baseScan,
      getCoinDetail: getDetail,
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log2.outcome).toBe("deduped");
    expect(log2.reason).toBe("already_sent_today");

    // 3. Ranging bias skips with clear reason
    const log3 = await runAutoScanAlertCycle({
      scanRes: {
        ...baseScan,
        dailyBtcBias: { ...baseScan.dailyBtcBias, bias: "RANGING" },
      },
      getCoinDetail: getDetail,
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log3.outcome).toBe("skipped");
    expect(log3.reason).toBe("btc_bias_ranging");
    expect(alertLogs).toHaveLength(3);

    // 4. Candidate #1 already deduped -> candidate #2 emitted cleanly with full ID
    const solCoin = baseScan.coins[0];
    if (!solCoin) throw new Error("Expected base coin");
    const avaxCoin = {
      ...solCoin,
      symbol: "AVAXUSDT",
      bestSetupScore: 80,
    };
    const avaxEntry: MtfLiveEntry = {
      ...aPlusEntry,
      id: "entry:avax:1",
      setup: {
        ...aPlusEntry.setup,
        id: "setup:long:avax:1781090000:xyz",
        score: 80,
      },
    };
    const twoCoinScan: ScreenerResponse = {
      ...baseScan,
      coins: [solCoin, avaxCoin],
      scannedCount: 2,
    };
    const twoCoinDetail = (sym: string) =>
      sym === "AVAXUSDT"
        ? Promise.resolve({
            ...(awaitDetail(sym, avaxEntry)),
          })
        : getDetail();

    function awaitDetail(sym: string, entry: MtfLiveEntry) {
      return {
        profile: "quality93b" as const,
        symbol: sym,
        lastPrice: 30,
        dailyBtcBias: baseScan.dailyBtcBias,
        btcIntradayWarning: baseScan.btcIntradayWarning,
        derivatives: null,
        mtfTrends: {
          d1: "bullish" as const,
          h4: "bullish" as const,
          h1: "bullish" as const,
          m15: "bullish" as const,
        },
        liveEntries: [entry],
        watchPlans: [],
        scenarioMap: {
          symbol: sym,
          currentPrice: 30,
          upsideMagnets: [],
          downsideMagnets: [],
          bullishScenario: null,
          bearishScenario: null,
          invalidationLevel: null,
          summaryLines: [],
        },
        aiSnapshot: sym,
        fetchedAt: Date.UTC(2026, 5, 10, 12, 0, 0),
      };
    }

    const log4 = await runAutoScanAlertCycle({
      scanRes: twoCoinScan,
      getCoinDetail: twoCoinDetail,
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log4.outcome).toBe("emitted");
    expect(log4.reason).toBe("published_after_dedupe");
    expect(log4.dedupedCandidates).toBe(1);
    expect(log4.emittedSymbol).toBe("AVAXUSDT");

    const latestEvents = botEvents.listEvents({ afterId: 0, limit: 10 }).events;
    const avaxEv = latestEvents.find((e) => e.symbol === "AVAXUSDT");
    expect(avaxEv?.textMessage).toContain("ID: setup:long:avax:1781090000:xyz");

    // 5. All qualifying candidates already deduped -> outcome "deduped" with count
    const log5 = await runAutoScanAlertCycle({
      scanRes: twoCoinScan,
      getCoinDetail: twoCoinDetail,
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log5.outcome).toBe("deduped");
    expect(log5.reason).toBe("already_sent_today");
    expect(log5.dedupedCandidates).toBe(2);

    // 6. Candidates failing A+ gate populate granular gateRejections in log
    const rejectedScan: ScreenerResponse = {
      ...baseScan,
      coins: [
        { ...solCoin, symbol: "1000PEPEUSDT" },
        { ...solCoin, symbol: "BNBUSDT" },
      ],
      scannedCount: 2,
    };
    const log6 = await runAutoScanAlertCycle({
      scanRes: rejectedScan,
      getCoinDetail: (sym) =>
        Promise.resolve(
          awaitDetail(
            sym,
            sym === "1000PEPEUSDT"
              ? {
                  ...aPlusEntry,
                  setup: { ...aPlusEntry.setup, score: 70, rewardRisk: 1.85 },
                  riskTier: "half",
                  riskMultiplier: 0.5,
                }
              : {
                  ...aPlusEntry,
                  chaseStatus: "running_late",
                }
          )
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log6.outcome).toBe("skipped");
    expect(log6.reason).toBe("failed_aplus_quality_gate");
    expect(log6.gateRejections).toBeDefined();
    expect(log6.gateRejections).toHaveLength(2);
    const pepeRej = log6.gateRejections?.find((r) => r.symbol === "1000PEPEUSDT");
    expect(pepeRej?.reasons).toEqual([
      "riskTier=half(score<80)",
      "rr<2.2(1.85)",
    ]);
    const bnbRej = log6.gateRejections?.find((r) => r.symbol === "BNBUSDT");
    expect(bnbRej?.reasons).toEqual(["chase=running_late"]);

    // 7. Trend-aligned half riskTier (score >= 80, rr >= 2.2) passes and emits half-risk warning
    const sellBiasScan: ScreenerResponse = {
      ...baseScan,
      dailyBtcBias: {
        ...baseScan.dailyBtcBias,
        dayKey: "2026-06-11",
        bias: "SELL",
        d1Trend: "bearish",
        h4Trend: "bearish",
      },
      coins: [{ ...solCoin, symbol: "1000PEPEUSDT", bestSetupDirection: "short", bestSetupScore: 85 }],
      scannedCount: 1,
    };
    const pepeHalfEntry: MtfLiveEntry = {
      ...aPlusEntry,
      id: "4h:setup:short:ob:pepe:1",
      sourceTf: "4h",
      setup: {
        ...aPlusEntry.setup,
        id: "setup:short:ob:pepe:1",
        direction: "short",
        entry: 0.01,
        effectiveEntry: 0.01,
        stopLoss: 0.0105,
        tp1: 0.0085,
        rewardRisk: 3.01,
        tp1Rr: 3.01,
        score: 85,
        riskTier: "half",
        riskMultiplier: 0.5,
      },
      riskTier: "half",
      riskMultiplier: 0.5,
      warnings: [],
    };
    const log7 = await runAutoScanAlertCycle({
      scanRes: sellBiasScan,
      getCoinDetail: (sym) => Promise.resolve(awaitDetail(sym, pepeHalfEntry)),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log7.outcome).toBe("emitted");
    expect(log7.emittedSymbol).toBe("1000PEPEUSDT");
    expect(log7.emittedRiskTier).toBe("half");

    const pepeEv = botEvents
      .listEvents({ afterId: 0, limit: 20 })
      .events.find((e) => e.symbol === "1000PEPEUSDT");
    expect(pepeEv?.textMessage).toContain(
      "⚠️ HALF RISK · Use Half Wallet Size (1.5% vs 3% normal)"
    );
    expect(pepeEv?.textMessage).not.toContain("\nUse 1.5% Wallet Size");

    // 8. Counter-trend half setup and low-score (<80) half setup are rejected with explicit reasons
    const badHalfScan: ScreenerResponse = {
      ...sellBiasScan,
      dailyBtcBias: {
        ...sellBiasScan.dailyBtcBias,
        dayKey: "2026-06-12",
      },
      coins: [
        { ...solCoin, symbol: "DOGEUSDT" },
        { ...solCoin, symbol: "SHIBUSDT" },
      ],
      scannedCount: 2,
    };
    const log8 = await runAutoScanAlertCycle({
      scanRes: badHalfScan,
      getCoinDetail: (sym) =>
        Promise.resolve(
          awaitDetail(
            sym,
            sym === "DOGEUSDT"
              ? {
                  ...pepeHalfEntry,
                  setup: {
                    ...pepeHalfEntry.setup,
                    direction: "long", // Counter BTC SELL bias
                    score: 90,
                  },
                }
              : {
                  ...pepeHalfEntry,
                  setup: {
                    ...pepeHalfEntry.setup,
                    direction: "short",
                    score: 79, // Below half-risk 80 bar
                  },
                }
          )
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log8.outcome).toBe("skipped");
    expect(log8.reason).toBe("failed_aplus_quality_gate");
    expect(log8.gateRejections?.find((r) => r.symbol === "DOGEUSDT")?.reasons).toEqual([
      "riskTier=half(counterTrend)",
    ]);
    expect(log8.gateRejections?.find((r) => r.symbol === "SHIBUSDT")?.reasons).toEqual([
      "riskTier=half(score<80)",
    ]);

    // 9. full candidate still outranks higher-score half candidate in the same cycle
    const fullVsHalfScan: ScreenerResponse = {
      ...sellBiasScan,
      dailyBtcBias: {
        ...sellBiasScan.dailyBtcBias,
        dayKey: "2026-06-13",
      },
      coins: [
        { ...solCoin, symbol: "HALFCOIN", bestSetupScore: 92 },
        { ...solCoin, symbol: "FULLCOIN", bestSetupScore: 76 },
      ],
      scannedCount: 2,
    };
    const log9 = await runAutoScanAlertCycle({
      scanRes: fullVsHalfScan,
      getCoinDetail: (sym) =>
        Promise.resolve(
          awaitDetail(
            sym,
            sym === "HALFCOIN"
              ? {
                  ...pepeHalfEntry,
                  setup: { ...pepeHalfEntry.setup, score: 92, rewardRisk: 3.5 },
                }
              : {
                  ...aPlusEntry,
                  setup: {
                    ...aPlusEntry.setup,
                    id: "setup:short:fullcoin:1",
                    direction: "short",
                    score: 76,
                    rewardRisk: 2.3,
                  },
                  riskTier: "full",
                  riskMultiplier: 1,
                }
          )
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log9.outcome).toBe("emitted");
    expect(log9.emittedSymbol).toBe("FULLCOIN");
    expect(log9.emittedRiskTier).toBe("full");

    // 10. Cross-UTC-midnight dedupe: same active setup.id across new dayKey is deduped,
    // while a genuinely new setup.id alerts cleanly; also logs gateRejections for non-deduped failures.
    const nextUtcDayScan: ScreenerResponse = {
      ...sellBiasScan,
      dailyBtcBias: {
        ...sellBiasScan.dailyBtcBias,
        dayKey: "2026-06-14",
      },
      coins: [
        { ...solCoin, symbol: "1000PEPEUSDT", bestSetupDirection: "short", bestSetupScore: 85 },
        { ...solCoin, symbol: "WIFUSDT", bestSetupDirection: "short", bestSetupScore: 70 },
      ],
      scannedCount: 2,
    };
    const log10 = await runAutoScanAlertCycle({
      scanRes: nextUtcDayScan,
      getCoinDetail: (sym) =>
        Promise.resolve(
          awaitDetail(
            sym,
            sym === "1000PEPEUSDT"
              ? pepeHalfEntry
              : {
                  ...aPlusEntry,
                  setup: {
                    ...aPlusEntry.setup,
                    id: "setup:short:wif:1",
                    direction: "short",
                    score: 70,
                  },
                }
          )
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log10.outcome).toBe("deduped");
    expect(log10.dedupeKey).toBe(
      "signal:1000PEPEUSDT:short:4h:setup:short:ob:pepe:1"
    );
    expect(log10.gateRejections).toBeDefined();
    expect(log10.gateRejections?.find((r) => r.symbol === "WIFUSDT")?.reasons).toEqual([
      "score<75(70)",
    ]);

    // A genuinely new setup ID on the same symbol & timeframe emits cleanly
    const log11 = await runAutoScanAlertCycle({
      scanRes: {
        ...nextUtcDayScan,
        coins: [
          {
            ...solCoin,
            symbol: "1000PEPEUSDT",
            bestSetupDirection: "short",
            bestSetupScore: 85,
          },
        ],
        scannedCount: 1,
      },
      getCoinDetail: (sym) =>
        Promise.resolve(
          awaitDetail(sym, {
            ...pepeHalfEntry,
            setup: {
              ...pepeHalfEntry.setup,
              id: "setup:short:ob:pepe:2",
            },
          })
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      publishEvent: (ev) => botEvents.publishEvent(ev),
      onAlertLog: (l) => alertLogs.push(l),
    });
    expect(log11.outcome).toBe("emitted");
    expect(log11.dedupeKey).toBe(
      "signal:1000PEPEUSDT:short:4h:setup:short:ob:pepe:2"
    );
  });
});
