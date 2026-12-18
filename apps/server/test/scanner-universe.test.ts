import { describe, expect, it, vi } from "vitest";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { createApp, type FetchLike } from "../src/index.js";
import { createAppDatabase } from "../src/db.js";
import { createBotEventService } from "../src/botEvents.js";
import { createTradesStore } from "../src/trades.js";
import {
  runAutoScanAlertCycle,
  selectScannerUniverse,
  type AlertCycleLog,
  type ScanCycleLog,
  type ScannerCoinDetailResponse,
  type ScreenerResponse,
} from "../src/screener.js";
import {
  computeCoinDetailPure,
  computeScreenerCoinRowPure,
} from "../src/screenerAnalysis.js";
import { createWatchlistStore, parseWatchlistSymbols } from "../src/watchlist.js";
import type { Ticker24hRow } from "../src/binance.js";
import {
  DEFAULT_ENGINE_CONFIG,
  analyze,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
} from "@trading-app/engine";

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
        const barCount = step === 14400 ? 550 : 120;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(makeRawKlines(barCount, step, nowSec)),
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

    function awaitDetail(
      sym: string,
      entry: MtfLiveEntry,
      lastPriceOverride?: number
    ) {
      const price = lastPriceOverride ?? entry.setup.entry;
      return {
        profile: "quality93b" as const,
        symbol: sym,
        lastPrice: price,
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
          currentPrice: price,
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
      "score<80",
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
      allowedTimeframes: ["4h"],
      requireKillZone: false,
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
      allowedTimeframes: ["4h"],
      requireKillZone: false,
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
                    stopLoss: 0.0095,
                    tp1: 0.0115,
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
      "score<80",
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
        { ...solCoin, symbol: "FULLCOIN", bestSetupScore: 82 },
      ],
      scannedCount: 2,
    };
    const log9 = await runAutoScanAlertCycle({
      scanRes: fullVsHalfScan,
      allowedTimeframes: ["1h", "4h"],
      requireKillZone: false,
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
                    entry: 148,
                    effectiveEntry: 148,
                    stopLoss: 154,
                    tp1: 134,
                    score: 82,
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
      allowedTimeframes: ["1h", "4h"],
      requireKillZone: false,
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
                    stopLoss: 154,
                    tp1: 134,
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
      "score<80",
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
      allowedTimeframes: ["4h"],
      requireKillZone: false,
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

  it("enforces stale setup age, SL/TP already-hit, tight SL, and 24h symbol+direction cooldown across setup and watch IDs", async () => {
    const db = createAppDatabase(":memory:");
    let clockMs = Date.UTC(2026, 6, 1, 12, 0, 0);
    const botEvents = createBotEventService(db, {
      maxDailySignals: 10,
      symbolDirectionCooldownHours: 24,
      now: () => clockMs,
    });

    const nowSec = Math.floor(clockMs / 1000);
    const makeScan = (
      coins: ScreenerResponse["coins"],
      bias: "BUY" | "SELL" = "SELL"
    ): ScreenerResponse => ({
      profile: "quality93b",
      dailyBtcBias: {
        dayKey: new Date(clockMs).toISOString().slice(0, 10),
        bias,
        btcPrice: 65000,
        d1Trend: bias === "BUY" ? "bullish" : "bearish",
        h4Trend: bias === "BUY" ? "bullish" : "bearish",
        inDiscount: false,
        inPremium: true,
        pdhSwept: false,
        pdlSwept: false,
        prevWeekHigh: null,
        prevWeekLow: null,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: [],
        computedAt: clockMs,
      },
      btcIntradayWarning: {
        active: false,
        btcLivePrice: 65000,
        intradayMovePct: 0,
        btc24hPct: 0,
        message: null,
      },
      coins,
      universeSize: 10,
      scannedCount: coins.length,
      bucketCounts: {
        volume: coins.length,
        mover: 0,
        watchlist: 0,
        volumeQualified: coins.length,
        moverQualified: 0,
        watchlistMatched: 0,
        deduplicatedTotal: coins.length,
        cappedTotal: coins.length,
      },
      watchlist: [],
      fetchedAt: clockMs,
    });

    const baseCoinRow = {
      symbol: "1000PEPEUSDT",
      bucket: "volume" as const,
      buckets: ["volume" as const],
      lastPrice: 0.01,
      priceChangePercent: -2,
      quoteVolume: 200_000_000,
      rangePct: 5,
      rsVsBtc: -1,
      fundingRate: 0.0001,
      fundingExtreme: false,
      d1Trend: "bearish" as const,
      h4Trend: "bearish" as const,
      screenerScore: 85,
      hasLiveSetup: true,
      bestSetupDirection: "short" as const,
      bestSetupScore: 86,
      watchPlanCount: 0,
      nearestWatchDirection: null,
      nearestWatchDistancePct: null,
      poiProximityAtr: 0.4,
      reasons: [],
    };

    const makeEntry = (overrides: {
      id: string;
      sourceTf?: "15m" | "1h" | "4h" | "1d";
      direction?: "long" | "short";
      formedAt?: number;
      entry?: number;
      stopLoss?: number;
      tp1?: number;
      category?: "Swing" | "Watch Plan";
    }): MtfLiveEntry => ({
      id: overrides.id,
      category: overrides.category ?? "Swing",
      sourceTf: overrides.sourceTf ?? "4h",
      htfAlignedWith: ["1d"],
      setup: {
        id: overrides.id,
        direction: overrides.direction ?? "short",
        poiKind: "ob",
        poiId: "ob:1",
        poiLow: 0.0098,
        poiHigh: 0.0102,
        entry: overrides.entry ?? 0.01,
        effectiveEntry: overrides.entry ?? 0.01,
        stopLoss: overrides.stopLoss ?? 0.0105,
        tp1: overrides.tp1 ?? 0.0085,
        tp2: null,
        risk: Math.abs((overrides.entry ?? 0.01) - (overrides.stopLoss ?? 0.0105)),
        tp1Rr: 3.0,
        tp2Rr: null,
        rewardRisk: 3.0,
        score: 86,
        reasons: ["HTF aligned"],
        reasonsLine: "HTF aligned",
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
        riskTier: "full",
        riskMultiplier: 1,
        hasVpConfluence: true,
        hasSrConfluence: false,
        hasAbsorption: false,
        formedAt: overrides.formedAt ?? nowSec - 3600,
        formIndex: 100,
        status: "pending",
        realizedR: null,
      },
      chaseStatus: "fresh",
      progressToTp1Pct: 0,
      riskTier: "full",
      riskMultiplier: 1,
      warnings: [],
      inspectArtifacts: { confirmations: [] },
    });

    const makeDetail = (
      symbol: string,
      lastPrice: number,
      liveEntries: MtfLiveEntry[],
      watchPlans: PreEntryWatchPlan[] = []
    ) => ({
      profile: "quality93b" as const,
      symbol,
      lastPrice,
      dailyBtcBias: makeScan([]).dailyBtcBias,
      btcIntradayWarning: makeScan([]).btcIntradayWarning,
      derivatives: null,
      mtfTrends: {
        d1: "bearish" as const,
        h4: "bearish" as const,
        h1: "bearish" as const,
        m15: "bearish" as const,
      },
      liveEntries,
      watchPlans,
      scenarioMap: {
        symbol,
        currentPrice: lastPrice,
        upsideMagnets: [],
        downsideMagnets: [],
        bullishScenario: null,
        bearishScenario: null,
        invalidationLevel: null,
        summaryLines: [],
      },
      aiSnapshot: symbol,
      fetchedAt: clockMs,
    });

    // 1. Stale 4h setup (> 16h), already-hit SL/TP1, and tight 4h SL (< 1% alt, < 0.6% BTC) are rejected
    const staleLog = await runAutoScanAlertCycle({
      scanRes: makeScan([
        { ...baseCoinRow, symbol: "STALEUSDT" },
        { ...baseCoinRow, symbol: "HITUSDT" },
        { ...baseCoinRow, symbol: "TIGHTALTUSDT" },
        { ...baseCoinRow, symbol: "TIGHTBTCUSDT" },
      ]),
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: (sym) => {
        if (sym === "STALEUSDT") {
          return Promise.resolve(
            makeDetail(sym, 0.01, [
              makeEntry({
                id: "setup:stale:1",
                sourceTf: "4h",
                formedAt: nowSec - 8 * 86_400, // 8 days old
              }),
            ])
          );
        }
        if (sym === "HITUSDT") {
          return Promise.resolve(
            makeDetail(sym, 0.0084, [
              // lastPrice 0.0084 <= tp1 0.0085 (already reached TP1)
              makeEntry({ id: "setup:hit:1", tp1: 0.0085 }),
            ])
          );
        }
        if (sym === "TIGHTALTUSDT") {
          return Promise.resolve(
            makeDetail(sym, 100, [
              // 0.5% SL (< 1.0% min on 4h altcoin)
              makeEntry({
                id: "setup:tightalt:1",
                entry: 100,
                stopLoss: 100.5,
                tp1: 98.5,
              }),
            ])
          );
        }
        return Promise.resolve(
          makeDetail(sym, 60000, [
            // 0.4% SL (< 0.6% min on 4h BTC/ETH)
            makeEntry({
              id: "setup:tightbtc:1",
              entry: 60000,
              stopLoss: 60240,
              tp1: 59000,
            }),
          ])
        );
      },
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      hasEventByDedupeKey: (k) => botEvents.hasEventByDedupeKey(k),
      hasRecentSymbolDirectionSignal: (s, d) =>
        botEvents.hasRecentSymbolDirectionSignal(s, d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(staleLog.outcome).toBe("skipped");
    expect(staleLog.reason).toBe("failed_aplus_quality_gate");
    const staleGate = await runAutoScanAlertCycle({
      scanRes: makeScan([{ ...baseCoinRow, symbol: "TIGHTBTCUSDT" }]),
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: (sym) =>
        Promise.resolve(
          makeDetail(sym, 60000, [
            makeEntry({
              id: "setup:tightbtc:1",
              entry: 60000,
              stopLoss: 60240,
              tp1: 59000,
            }),
          ])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(staleLog.gateRejections?.find((r) => r.symbol === "STALEUSDT")?.reasons).toContain(
      "stale_setup"
    );
    expect(staleLog.gateRejections?.find((r) => r.symbol === "HITUSDT")?.reasons).toContain(
      "already_hit_sl_or_tp1"
    );
    expect(
      staleLog.gateRejections?.find((r) => r.symbol === "TIGHTALTUSDT")?.reasons
    ).toContain("sl_too_tight");
    expect(staleGate.gateRejections?.[0]?.reasons).toContain("sl_too_tight");

    // 2. Emit 1000PEPEUSDT short (setup:short:pepe:1), then suppress BOTH new setup ID and watch ID within 24h
    const emitPepe = await runAutoScanAlertCycle({
      scanRes: makeScan([baseCoinRow]),
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: (sym) =>
        Promise.resolve(
          makeDetail(sym, 0.01, [makeEntry({ id: "setup:short:pepe:1" })])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      hasEventByDedupeKey: (k) => botEvents.hasEventByDedupeKey(k),
      hasRecentSymbolDirectionSignal: (s, d) =>
        botEvents.hasRecentSymbolDirectionSignal(s, d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(emitPepe.outcome).toBe("emitted");

    // 6 hours later: a different setup ID and a Watch Plan on 1000PEPEUSDT short are blocked by 24h cooldown
    clockMs += 6 * 3600_000;
    const nowSec6h = Math.floor(clockMs / 1000);
    const cooldownNewSetup = await runAutoScanAlertCycle({
      scanRes: makeScan([baseCoinRow]),
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: (sym) =>
        Promise.resolve(
          makeDetail(sym, 0.01, [
            makeEntry({
              id: "setup:short:pepe:2",
              formedAt: nowSec6h - 1800,
            }),
          ])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      hasEventByDedupeKey: (k) => botEvents.hasEventByDedupeKey(k),
      hasRecentSymbolDirectionSignal: (s, d) =>
        botEvents.hasRecentSymbolDirectionSignal(s, d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(cooldownNewSetup.outcome).toBe("skipped");
    expect(cooldownNewSetup.reason).toBe("symbol_direction_cooldown");

    const watchPlanCooldownTarget: PreEntryWatchPlan = {
      id: "watch:4h:short:ob:pepe:1",
      direction: "short",
      sourceTf: "4h",
      zoneKind: "ob",
      zoneLabel: "4h Bearish OB",
      zoneLow: 0.01,
      zoneHigh: 0.0102,
      entry1: 0.01005,
      zone2Entry: 0.01015,
      stopLoss: 0.0105,
      tp1: 0.0085,
      tp2: null,
      rewardRisk: 3.4,
      distancePct: 0.5,
      status: "approaching",
      score: 88,
      riskTier: "full",
      riskMultiplier: 1,
      reasons: ["1D+4h bearish"],
      warnings: [],
      cancelRules: [],
      inspectArtifacts: { confirmations: [] },
    };

    const cooldownWatch = await runAutoScanAlertCycle({
      scanRes: makeScan([baseCoinRow]),
      allowWatchPlans: true,
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: (sym) =>
        Promise.resolve(
          makeDetail(sym, 0.01, [], [watchPlanCooldownTarget])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      hasEventByDedupeKey: (k) => botEvents.hasEventByDedupeKey(k),
      hasRecentSymbolDirectionSignal: (s, d) =>
        botEvents.hasRecentSymbolDirectionSignal(s, d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(cooldownWatch.outcome).toBe("skipped");
    expect(cooldownWatch.reason).toBe("symbol_direction_cooldown");

    // Past 24h cooldown: new setup on 1000PEPEUSDT short emits cleanly
    clockMs += 19 * 3600_000; // total +25h
    const nowSec25h = Math.floor(clockMs / 1000);
    const afterCooldown = await runAutoScanAlertCycle({
      scanRes: makeScan([baseCoinRow]),
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: (sym) =>
        Promise.resolve(
          makeDetail(sym, 0.01, [
            makeEntry({
              id: "setup:short:pepe:3",
              formedAt: nowSec25h - 1800,
            }),
          ])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      hasEventByDedupeKey: (k) => botEvents.hasEventByDedupeKey(k),
      hasRecentSymbolDirectionSignal: (s, d) =>
        botEvents.hasRecentSymbolDirectionSignal(s, d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(afterCooldown.outcome).toBe("emitted");
    expect(afterCooldown.emittedSymbol).toBe("1000PEPEUSDT");
  });

  it("filters stale and breached setups cleanly in computeScreenerCoinRowPure and computeCoinDetailPure", () => {
    // Verify computeScreenerCoinRowPure / computeCoinDetailPure exclude setups breached by live lastPrice or closed 15m bars
    const baseMs = Date.UTC(2026, 7, 1, 12, 0, 0);
    const baseSec = Math.floor(baseMs / 1000);
    const makeBars = (count: number, stepSec: number) => {
      const bars = [];
      let px = 100;
      const start = baseSec - count * stepSec;
      for (let i = 0; i < count; i++) {
        const up = i % 10 < 7;
        const open = px;
        const close = up ? px + 1.5 : px - 1.0;
        bars.push({
          time: start + i * stepSec,
          open,
          high: Math.max(open, close) + 0.5,
          low: Math.min(open, close) - 0.5,
          close,
          volume: 1000,
        });
        px = close;
      }
      return bars;
    };

    const d1Candles = makeBars(80, 86400);
    const h4Candles = makeBars(120, 14400);
    const h1Candles = makeBars(120, 3600);
    const m15Candles = makeBars(120, 900);
    const lastClosedH4 = h4Candles[h4Candles.length - 1];
    expect(lastClosedH4).toBeDefined();

    // Verify sanity check: normal analyze works and extreme lastPrice cannot report hasLiveSetup when breached
    const detail = computeCoinDetailPure({
      symbol: "TESTUSDT",
      d1Candles,
      h4Candles,
      h1Candles,
      m15Candles,
      w1Candles: [],
      m1Candles: [],
      derivatives: null,
      dailyBtcBias: {
        dayKey: "2026-08-01",
        bias: "BUY",
        btcPrice: 65000,
        d1Trend: "bullish",
        h4Trend: "bullish",
        inDiscount: false,
        inPremium: false,
        pdhSwept: false,
        pdlSwept: false,
        prevWeekHigh: null,
        prevWeekLow: null,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: [],
        computedAt: baseMs,
      },
      nowMs: baseMs,
      currentPrice: 1, // extreme low breaches any bullish stopLoss above 1
    });
    for (const entry of detail.liveEntries) {
      if (entry.setup.direction === "long") {
        expect(entry.setup.stopLoss).toBeLessThan(1);
      }
    }

    const row = computeScreenerCoinRowPure({
      symbol: "TESTUSDT",
      lastPrice: 1,
      priceChangePercent: -50,
      quoteVolume: 300_000_000,
      highPrice: 200,
      lowPrice: 1,
      btcChange24h: 0,
      fundingRate: 0,
      d1Candles,
      h4Candles,
      dailyBtcBias: {
        dayKey: "2026-08-01",
        bias: "BUY",
        btcPrice: 65000,
        d1Trend: "bullish",
        h4Trend: "bullish",
        inDiscount: false,
        inPremium: false,
        pdhSwept: false,
        pdlSwept: false,
        prevWeekHigh: null,
        prevWeekLow: null,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: [],
        computedAt: baseMs,
      },
      nowMs: baseMs,
    });
    if (row.bestSetupDirection === "long") {
      expect(row.hasLiveSetup).toBe(false);
    }
    expect(typeof analyze([], DEFAULT_ENGINE_CONFIG)).toBe("object");
  });

  it("blocks Watch Plans from auto-alerts by default, allows when enabled with score>=80, and rejects full-risk score=75", async () => {
    const db = createAppDatabase(":memory:");
    const clockMs = Date.UTC(2026, 8, 1, 12, 0, 0);
    const nowSec = Math.floor(clockMs / 1000);
    const botEvents = createBotEventService(db, {
      maxDailySignals: 10,
      now: () => clockMs,
    });

    const scanCoin = {
      symbol: "LINKUSDT",
      bucket: "volume" as const,
      buckets: ["volume" as const],
      lastPrice: 15.0,
      priceChangePercent: 2.0,
      quoteVolume: 200_000_000,
      rangePct: 4.5,
      rsVsBtc: 1.1,
      fundingRate: 0.0001,
      fundingExtreme: false,
      d1Trend: "bullish" as const,
      h4Trend: "bullish" as const,
      screenerScore: 84,
      hasLiveSetup: true,
      bestSetupDirection: "long" as const,
      bestSetupScore: 75,
      watchPlanCount: 1,
      nearestWatchDirection: "long" as const,
      nearestWatchDistancePct: 0.5,
      poiProximityAtr: 0.3,
      reasons: [],
    };

    const scanRes: ScreenerResponse = {
      profile: "quality93b",
      dailyBtcBias: {
        dayKey: "2026-09-01",
        bias: "BUY",
        btcPrice: 65000,
        d1Trend: "bullish",
        h4Trend: "bullish",
        inDiscount: true,
        inPremium: false,
        pdhSwept: false,
        pdlSwept: false,
        prevWeekHigh: null,
        prevWeekLow: null,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: [],
        computedAt: clockMs,
      },
      btcIntradayWarning: {
        active: false,
        btcLivePrice: 65000,
        intradayMovePct: 0,
        btc24hPct: 0,
        message: null,
      },
      coins: [scanCoin],
      universeSize: 1,
      scannedCount: 1,
      bucketCounts: {
        volume: 1,
        mover: 0,
        watchlist: 0,
        volumeQualified: 1,
        moverQualified: 0,
        watchlistMatched: 0,
        deduplicatedTotal: 1,
        cappedTotal: 1,
      },
      watchlist: [],
      fetchedAt: clockMs,
    };

    const makeWatch = (id: string, score: number): PreEntryWatchPlan => ({
      id,
      direction: "long",
      sourceTf: "4h",
      zoneKind: "ob",
      zoneLabel: "4h Bullish OB",
      zoneLow: 14.8,
      zoneHigh: 15.0,
      entry1: 14.9,
      zone2Entry: 14.7,
      stopLoss: 14.5, // 2.68% SL
      tp1: 16.0, // 2.75R
      tp2: null,
      rewardRisk: 2.75,
      distancePct: 0.5,
      status: "approaching",
      score,
      riskTier: "full",
      riskMultiplier: 1,
      reasons: ["1D+4h bullish"],
      warnings: [],
      cancelRules: [],
      inspectArtifacts: {
        confirmations: [{ id: "htf", label: "1D + 4h Trend Aligned", passed: true }],
        poi: {
          kind: "ob",
          low: 14.8,
          high: 15.0,
          startTime: nowSec - 14_400,
          formedAt: nowSec - 14_400,
          direction: "bullish",
          label: "4h Bullish OB",
        },
      },
    });

    const fullScore75Entry: MtfLiveEntry = {
      id: "4h:setup:long:link:75",
      category: "Swing",
      sourceTf: "4h",
      htfAlignedWith: ["1d"],
      setup: {
        id: "setup:long:link:75",
        direction: "long",
        poiKind: "ob",
        poiId: "ob:link:1",
        poiLow: 14.8,
        poiHigh: 15.1,
        entry: 15.0,
        effectiveEntry: 15.0,
        stopLoss: 14.6, // 2.67% SL
        tp1: 16.1, // 2.75R
        tp2: null,
        risk: 0.4,
        tp1Rr: 2.75,
        tp2Rr: null,
        rewardRisk: 2.75,
        score: 75,
        reasons: ["HTF aligned"],
        reasonsLine: "HTF aligned",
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
        riskTier: "full",
        riskMultiplier: 1,
        hasVpConfluence: false,
        hasSrConfluence: false,
        hasAbsorption: false,
        formedAt: nowSec - 3600,
        formIndex: 100,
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

    const makeDetailObj = (
      liveEntries: MtfLiveEntry[],
      watchPlans: PreEntryWatchPlan[]
    ): ScannerCoinDetailResponse => ({
      profile: "quality93b",
      symbol: "LINKUSDT",
      lastPrice: 15.0,
      dailyBtcBias: scanRes.dailyBtcBias,
      btcIntradayWarning: scanRes.btcIntradayWarning,
      derivatives: null,
      mtfTrends: { d1: "bullish", h4: "bullish", h1: "bullish", m15: "bullish" },
      liveEntries,
      watchPlans,
      scenarioMap: {
        symbol: "LINKUSDT",
        currentPrice: 15.0,
        upsideMagnets: [],
        downsideMagnets: [],
        bullishScenario: null,
        bearishScenario: null,
        invalidationLevel: null,
        summaryLines: [],
      },
      aiSnapshot: "LINKUSDT",
      fetchedAt: clockMs,
    });

    // 1. Both full-risk score=75 Swing and score=86 Watch Plan are rejected by default
    const blockedLog = await runAutoScanAlertCycle({
      scanRes,
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: () =>
        Promise.resolve(
          makeDetailObj([fullScore75Entry], [makeWatch("watch:4h:link:86", 86)])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(blockedLog.outcome).toBe("skipped");
    expect(blockedLog.reason).toBe("failed_aplus_quality_gate");
    // Watch Plan score 86 sorts first in diagnoseAPlusRejections and shows watch_plan_disabled_for_auto_alert
    expect(blockedLog.gateRejections?.[0]?.reasons).toContain(
      "watch_plan_disabled_for_auto_alert"
    );

    // 2. Specifically confirm full-risk score=75 setup is rejected with "score<80"
    const score75Log = await runAutoScanAlertCycle({
      scanRes,
      allowWatchPlans: true,
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: () =>
        Promise.resolve(
          makeDetailObj([fullScore75Entry], [makeWatch("watch:4h:link:75", 75)])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(score75Log.outcome).toBe("skipped");
    expect(score75Log.reason).toBe("failed_aplus_quality_gate");
    expect(score75Log.gateRejections?.[0]?.reasons).toEqual(["score<80"]);

    // 3. When allowWatchPlans: true and score >= 80, Watch Plan emits with UNCONFIRMED WATCH LIMIT label
    const allowedLog = await runAutoScanAlertCycle({
      scanRes,
      allowWatchPlans: true,
      allowedTimeframes: ["4h"],
      requireKillZone: false,
      getCoinDetail: () =>
        Promise.resolve(
          makeDetailObj([], [makeWatch("watch:4h:link:86", 86)])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(allowedLog.outcome).toBe("emitted");
    const watchEv = botEvents
      .listEvents({ afterId: 0, limit: 10 })
      .events.find((e) => e.eventType === "signal" && e.symbol === "LINKUSDT");
    expect(watchEv?.textMessage).toContain(
      "⚠️ UNCONFIRMED WATCH LIMIT (Pre-Entry)"
    );
  });

  it("enforces Phase 2 quality1hKillzone defaults (1h timeframe, causal Kill Zone, 1h SL guards, portfolio guardrails, and idempotent auto-paper-tracking)", async () => {
    const db = createAppDatabase(":memory:");
    // 2026-06-10T12:00:00Z (NY AM Kill Zone in EDT = 08:00 ET)
    const clockMs = Date.UTC(2026, 5, 10, 12, 0, 0);
    const nowSec = Math.floor(clockMs / 1000);
    const kzFormedSec = Math.floor(Date.parse("2026-06-10T11:30:00Z") / 1000); // 07:30 EDT (NY AM KZ)
    const nonKzFormedSec = Math.floor(Date.parse("2026-06-10T18:00:00Z") / 1000); // 14:00 EDT (outside KZ)

    const botEvents = createBotEventService(db, {
      maxDailySignals: 10,
      now: () => clockMs,
    });
    const tradesStore = createTradesStore(db);

    const makeScan = (
      coins: ScreenerResponse["coins"],
      profile: "quality1hKillzone" | "quality93b" = "quality1hKillzone"
    ): ScreenerResponse => ({
      profile,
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
        prevWeekHigh: null,
        prevWeekLow: null,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: [],
        computedAt: clockMs,
      },
      btcIntradayWarning: {
        active: false,
        btcLivePrice: 65000,
        intradayMovePct: 0,
        btc24hPct: 0,
        message: null,
      },
      coins,
      universeSize: 10,
      scannedCount: coins.length,
      bucketCounts: {
        volume: coins.length,
        mover: 0,
        watchlist: 0,
        volumeQualified: coins.length,
        moverQualified: 0,
        watchlistMatched: 0,
        deduplicatedTotal: coins.length,
        cappedTotal: coins.length,
      },
      watchlist: [],
      fetchedAt: clockMs,
    });

    const baseRow = {
      symbol: "ETHUSDT",
      bucket: "volume" as const,
      buckets: ["volume" as const],
      lastPrice: 3000,
      priceChangePercent: 2.5,
      quoteVolume: 500_000_000,
      rangePct: 4.5,
      rsVsBtc: 1.0,
      fundingRate: 0.0001,
      fundingExtreme: false,
      d1Trend: "bullish" as const,
      h4Trend: "bullish" as const,
      screenerScore: 88,
      hasLiveSetup: true,
      bestSetupDirection: "long" as const,
      bestSetupScore: 86,
      bestSetupTimeframe: "1h" as const,
      watchPlanCount: 0,
      nearestWatchDirection: null,
      nearestWatchDistancePct: null,
      poiProximityAtr: 0.3,
      reasons: [],
    };

    const build1hEntry = (overrides: {
      id: string;
      sourceTf?: "1h" | "4h";
      formedAt?: number;
      entry?: number;
      stopLoss?: number;
      tp1?: number;
      status?: "pending" | "active";
      filledAt?: number;
    }): MtfLiveEntry => {
      const entryPrice = overrides.entry ?? 3000;
      const slPrice = overrides.stopLoss ?? 2960; // 1.33% SL
      const tp1Price = overrides.tp1 ?? 3100; // 2.5R
      return {
        id: overrides.id,
        category: "Swing",
        sourceTf: overrides.sourceTf ?? "1h",
        htfAlignedWith: ["4h", "1d"],
        setup: {
          id: overrides.id,
          direction: "long",
          poiKind: "ob",
          poiId: "ob:1h:1",
          poiLow: slPrice + 5,
          poiHigh: entryPrice + 5,
          entry: entryPrice,
          effectiveEntry: entryPrice,
          stopLoss: slPrice,
          tp1: tp1Price,
          tp2: null,
          risk: Math.abs(entryPrice - slPrice),
          tp1Rr: 2.5,
          tp2Rr: null,
          rewardRisk: 2.5,
          score: 86,
          reasons: ["HTF aligned", "Kill zone"],
          reasonsLine: "HTF aligned · Kill zone",
          strictMode: true,
          htfAligned: true,
          hasSweep: true,
          hasValidPoiBonus: true,
          inPdZone: true,
          inOteZone: false,
          inKillZone: true,
          hasDisplacement: true,
          dcaEnabled: false,
          dcaAdds: [],
          riskTier: "full",
          riskMultiplier: 1,
          hasVpConfluence: false,
          hasSrConfluence: false,
          hasAbsorption: false,
          formedAt: overrides.formedAt ?? kzFormedSec,
          formIndex: 100,
          status: overrides.status ?? "pending",
          ...(overrides.filledAt !== undefined
            ? { filledAt: overrides.filledAt }
            : {}),
          realizedR: null,
        },
        chaseStatus:
          overrides.status === "active" ? "active_near_entry" : "fresh",
        progressToTp1Pct: 0,
        riskTier: "full",
        riskMultiplier: 1,
        grade: "A+",
        warnings: [],
        inspectArtifacts: { confirmations: [] },
      };
    };

    const wrapDetail = (
      symbol: string,
      lastPrice: number,
      liveEntries: MtfLiveEntry[]
    ): ScannerCoinDetailResponse => ({
      profile: "quality1hKillzone",
      symbol,
      lastPrice,
      dailyBtcBias: makeScan([]).dailyBtcBias,
      btcIntradayWarning: makeScan([]).btcIntradayWarning,
      derivatives: null,
      mtfTrends: { d1: "bullish", h4: "bullish", h1: "bullish", m15: "bullish" },
      liveEntries,
      watchPlans: [],
      scenarioMap: {
        symbol,
        currentPrice: lastPrice,
        upsideMagnets: [],
        downsideMagnets: [],
        bullishScenario: null,
        bearishScenario: null,
        invalidationLevel: null,
        summaryLines: [],
      },
      aiSnapshot: symbol,
      fetchedAt: clockMs,
    });

    // 1. Default ALERT_TIMEFRAMES="1h" & ALERT_REQUIRE_KILLZONE="true" rejects 4h, outside KZ, and tight 1h SLs
    const gateLog = await runAutoScanAlertCycle({
      scanRes: makeScan([
        { ...baseRow, symbol: "FOURHUSDT" },
        { ...baseRow, symbol: "OUTKZUSDT" },
        { ...baseRow, symbol: "TIGHTALTUSDT" },
        { ...baseRow, symbol: "TIGHTETHUSDT" },
      ]),
      getCoinDetail: (sym) => {
        if (sym === "FOURHUSDT") {
          return Promise.resolve(
            wrapDetail(sym, 100, [
              build1hEntry({
                id: "setup:4h:1",
                sourceTf: "4h",
                entry: 100,
                stopLoss: 98,
                tp1: 105,
              }),
            ])
          );
        }
        if (sym === "OUTKZUSDT") {
          return Promise.resolve(
            wrapDetail(sym, 100, [
              build1hEntry({
                id: "setup:outkz:1",
                formedAt: nonKzFormedSec,
                entry: 100,
                stopLoss: 98,
                tp1: 105,
              }),
            ])
          );
        }
        if (sym === "TIGHTALTUSDT") {
          return Promise.resolve(
            wrapDetail(sym, 100, [
              // 0.6% SL < 0.8% altcoin 1h minimum
              build1hEntry({
                id: "setup:tightalt:1",
                entry: 100,
                stopLoss: 99.4,
                tp1: 102,
              }),
            ])
          );
        }
        return Promise.resolve(
          wrapDetail(sym, 3000, [
            // 0.4% SL < 0.5% ETHUSDT 1h minimum
            build1hEntry({
              id: "setup:tighteth:1",
              entry: 3000,
              stopLoss: 2988,
              tp1: 3040,
            }),
          ])
        );
      },
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(gateLog.outcome).toBe("skipped");
    expect(gateLog.reason).toBe("failed_aplus_quality_gate");
    expect(
      gateLog.gateRejections?.find((r) => r.symbol === "FOURHUSDT")?.reasons
    ).toContain("timeframe_not_enabled");
    expect(
      gateLog.gateRejections?.find((r) => r.symbol === "OUTKZUSDT")?.reasons
    ).toContain("outside_kill_zone");
    expect(
      gateLog.gateRejections?.find((r) => r.symbol === "TIGHTALTUSDT")?.reasons
    ).toContain("sl_too_tight");

    // 2. Valid 1h Kill Zone signal emits [1h · KZ] header and auto-creates paper trade idempotently
    const validEntry = build1hEntry({
      id: "setup:1h:eth:valid:1",
      entry: 3000,
      stopLoss: 2970, // 1.0% >= 0.5%
      tp1: 3075,
      status: "active",
      filledAt: kzFormedSec,
    });
    const emitResult = await runAutoScanAlertCycle({
      scanRes: makeScan([{ ...baseRow, symbol: "ETHUSDT" }]),
      getCoinDetail: (sym) => Promise.resolve(wrapDetail(sym, 3005, [validEntry])),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      countOpenPaperTrades: () => tradesStore.countOpenPaperTrades(),
      getDailyClosedRealizedR: (d) =>
        tradesStore.getDailyClosedPaperRealizedR(d),
      trackPaperTrade: ({ symbol, entry, currentPrice, dedupeKey, profile }) => {
        const setup = entry.setup;
        tradesStore.trackAutoSignalIfAbsent(
          {
            id: `auto:${dedupeKey}`.slice(0, 128),
            symbol,
            timeframe: entry.sourceTf,
            source: "scanner_live",
            mode: "paper",
            direction: setup.direction,
            status: setup.status === "active" ? "active" : "pending",
            entry1: setup.entry,
            zone2Entry: setup.zone2Entry ?? null,
            initialStopLoss: setup.stopLoss,
            tp1: setup.tp1,
            tp2: setup.tp2,
            riskMultiplier: entry.riskMultiplier,
            grade: entry.grade,
            filledAt: (setup.filledAt ?? setup.formedAt) * 1000,
            ...(currentPrice !== undefined ? { currentPrice } : {}),
            notes: `Auto-tracked (${profile}; formedAt=${String(setup.formedAt)})`,
          },
          clockMs
        );
      },
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(emitResult.outcome).toBe("emitted");
    expect(emitResult.autoPaperTracked).toBe(true);

    const kzSignalEv = botEvents
      .listEvents({ afterId: 0, limit: 20 })
      .events.find((e) => e.eventType === "signal" && e.symbol === "ETHUSDT");
    expect(kzSignalEv?.textMessage).toContain("*ETHUSDT LONG 📈* [1h · KZ]");

    const allPaper = tradesStore.listTrades();
    expect(allPaper).toHaveLength(1);
    expect(allPaper[0]).toMatchObject({
      symbol: "ETHUSDT",
      timeframe: "1h",
      mode: "paper",
      status: "active",
      grade: "A+",
    });
    expect(allPaper[0]?.notes).toContain("quality1hKillzone");

    // Verify trackAutoSignalIfAbsent is strictly idempotent (does not overwrite existing trade)
    const idemp = tradesStore.trackAutoSignalIfAbsent(
      {
        id: allPaper[0]?.id ?? "missing",
        symbol: "ETHUSDT",
        timeframe: "1h",
        source: "scanner_live",
        mode: "paper",
        direction: "long",
        status: "pending",
        entry1: 9999,
        zone2Entry: null,
        initialStopLoss: 9000,
        tp1: 11000,
        tp2: null,
        riskMultiplier: 1,
      },
      clockMs + 10_000
    );
    expect(idemp.created).toBe(false);
    expect(idemp.trade.entry1).toBe(3000);

    // 3. Portfolio guardrail: ALERT_MAX_OPEN_TRADES blocks once 3 open paper trades exist
    for (const sym of ["SOLUSDT", "LINKUSDT"]) {
      tradesStore.createTrade(
        {
          id: `manual:open:${sym}`,
          symbol: sym,
          timeframe: "1h",
          source: "scanner_live",
          mode: "paper",
          direction: "long",
          status: "pending",
          entry1: 100,
          initialStopLoss: 98,
          tp1: 105,
        },
        clockMs
      );
    }
    expect(tradesStore.countOpenPaperTrades()).toBe(3);

    const maxOpenLog = await runAutoScanAlertCycle({
      scanRes: makeScan([{ ...baseRow, symbol: "AVAXUSDT" }]),
      getCoinDetail: (sym) =>
        Promise.resolve(
          wrapDetail(sym, 25, [
            build1hEntry({
              id: "setup:1h:avax:1",
              entry: 25,
              stopLoss: 24.5,
              tp1: 26.5,
            }),
          ])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      countOpenPaperTrades: () => tradesStore.countOpenPaperTrades(),
      getDailyClosedRealizedR: (d) =>
        tradesStore.getDailyClosedPaperRealizedR(d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(maxOpenLog.outcome).toBe("skipped");
    expect(maxOpenLog.reason).toBe("max_open_trades_reached");

    // 4. Portfolio guardrail: ALERT_DAILY_LOSS_LIMIT_R skips for rest of UTC day when daily realizedR <= -2R
    tradesStore.applyManualAction("manual:open:SOLUSDT", "cancel", undefined, clockMs);
    tradesStore.applyManualAction("manual:open:LINKUSDT", "cancel", undefined, clockMs);
    const firstTracked = allPaper[0];
    if (!firstTracked) throw new Error("Expected auto-tracked trade");
    tradesStore.saveTrade({
      ...firstTracked,
      status: "closed",
      realizedR: -2.15,
      closedAt: clockMs + 60_000,
      updatedAt: clockMs + 60_000,
    });
    expect(tradesStore.getDailyClosedPaperRealizedR("2026-06-10")).toBeLessThanOrEqual(
      -2
    );

    const dailyLossLog = await runAutoScanAlertCycle({
      scanRes: makeScan([{ ...baseRow, symbol: "AVAXUSDT" }]),
      getCoinDetail: (sym) =>
        Promise.resolve(
          wrapDetail(sym, 25, [
            build1hEntry({
              id: "setup:1h:avax:2",
              entry: 25,
              stopLoss: 24.5,
              tp1: 26.5,
            }),
          ])
        ),
      countDailySignals: (k) => botEvents.countDailySignals(k),
      maxDailySignals: botEvents.maxDailySignals,
      countOpenPaperTrades: () => tradesStore.countOpenPaperTrades(),
      getDailyClosedRealizedR: (d) =>
        tradesStore.getDailyClosedPaperRealizedR(d),
      nowMs: clockMs,
      publishEvent: (ev) => botEvents.publishEvent(ev),
    });
    expect(dailyLossLog.outcome).toBe("skipped");
    expect(dailyLossLog.reason).toBe("daily_loss_limit_reached");
    expect(nowSec).toBeGreaterThan(0);

    // 5. Stage 2 computeScreenerCoinRowPure accepts optional h1Candles and quality1hKillzone profile cleanly
    const synthBars = (count: number, stepSec: number) => {
      const bars = [];
      const start = kzFormedSec - count * stepSec;
      for (let i = 0; i < count; i++) {
        const px = 100 + Math.sin(i / 4) * 5;
        bars.push({
          time: start + i * stepSec,
          open: px,
          high: px + 1,
          low: px - 1,
          close: px + 0.5,
          volume: 1000,
        });
      }
      return bars;
    };
    const stage2Row = computeScreenerCoinRowPure({
      profile: "quality1hKillzone",
      symbol: "ETHUSDT",
      lastPrice: 101,
      priceChangePercent: 2,
      quoteVolume: 500_000_000,
      highPrice: 106,
      lowPrice: 96,
      btcChange24h: 1,
      fundingRate: 0.0001,
      d1Candles: synthBars(60, 86_400),
      h4Candles: synthBars(120, 14_400),
      h1Candles: synthBars(160, 3_600),
      dailyBtcBias: makeScan([]).dailyBtcBias,
      nowMs: clockMs,
    });
    expect(stage2Row.symbol).toBe("ETHUSDT");
    expect(stage2Row.bestSetupTimeframe).toBeNull();
  });
});
