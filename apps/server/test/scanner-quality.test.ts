import { describe, expect, it, vi } from "vitest";
import type { DailyBtcBiasResult } from "@trading-app/engine";
import { parseBookTickers, type Ticker24hRow } from "../src/binance.js";
import {
  createScreenerService,
  parseNewsBlackoutEnv,
  selectScannerUniverse,
  type ScanCycleLog,
} from "../src/screener.js";
import type { DerivativesSnapshot } from "../src/types.js";

function makeTicker(
  symbol: string,
  quoteVolume: number,
  priceChangePercent = 2.5,
  highPrice = 102,
  lowPrice = 98
): Ticker24hRow {
  return {
    symbol,
    lastPrice: 100,
    priceChangePercent,
    highPrice,
    lowPrice,
    quoteVolume,
  };
}

function makeRawKlines(
  count: number,
  stepSec: number,
  endSec: number,
  options: { readonly flatHaltedTail?: number } = {}
) {
  const rows: unknown[] = [];
  let price = 100;
  const startSec = endSec - count * stepSec;
  for (let i = 0; i < count; i++) {
    const isHalted =
      options.flatHaltedTail !== undefined &&
      i >= count - options.flatHaltedTail;
    const delta = isHalted ? 0 : i % 2 === 0 ? 0.8 : -0.4;
    const open = price;
    const close = isHalted ? open : open + delta;
    const high = isHalted ? open : Math.max(open, close) + 0.5;
    const low = isHalted ? open : Math.min(open, close) - 0.5;
    const vol = isHalted ? "0" : "1500";
    const openMs = (startSec + i * stepSec) * 1000;
    rows.push([
      openMs,
      String(open),
      String(high),
      String(low),
      String(close),
      vol,
      openMs + stepSec * 1000 - 1,
      String(Number(vol) * close),
      100,
      "750",
    ]);
    price = close;
  }
  return rows;
}

describe("Prompt 19 Server Guards: Data Quality, Halted/Delisted, Spread & News Env", () => {
  it("parses NEWS_BLACKOUT_WINDOWS_UTC & NEWS_BLACKOUT_MINUTES cleanly", () => {
    const empty = parseNewsBlackoutEnv("", "");
    expect(empty.newsBlackoutWindowsUtc).toEqual([]);
    expect(empty.newsBlackoutMinutes).toBe(0);

    const parsed = parseNewsBlackoutEnv(
      "2026-12-16T19:00:00Z, 1797534000",
      "45"
    );
    expect(parsed.newsBlackoutWindowsUtc).toEqual([
      Math.floor(Date.parse("2026-12-16T19:00:00Z") / 1000),
      1797534000,
    ]);
    expect(parsed.newsBlackoutMinutes).toBe(45);
  });

  it("filters delisted/non-TRADING symbols, flat halted 24h rows, and extreme spreads in universe selection", () => {
    const tickers = [
      makeTicker("BTCUSDT", 10_000_000_000, 1.5, 101, 99),
      makeTicker("DELISTUSDT", 80_000_000, 4.0, 104, 96),
      makeTicker("FLATUSDT", 50_000_000, 0, 100, 100),
      makeTicker("WIDESPREADUSDT", 90_000_000, 5.0, 105, 95),
    ];

    const bookRows = parseBookTickers([
      { symbol: "BTCUSDT", bidPrice: "100.00", askPrice: "100.02" },
      { symbol: "WIDESPREADUSDT", bidPrice: "98.0", askPrice: "100.5" }, // ~2.5% spread > 0.5%
    ]);
    const bookMap = new Map(bookRows.map((b) => [b.symbol, b]));

    const res = selectScannerUniverse(tickers, {
      tradingSymbols: new Set(["BTCUSDT", "FLATUSDT", "WIDESPREADUSDT"]),
      bookTickers: bookMap,
      maxSpreadPct: 0.5,
    });

    const selectedSyms = res.selected.map((s) => s.ticker.symbol);
    expect(selectedSyms).toEqual(["BTCUSDT"]);
    const skippedMap = new Map(
      (res.skippedQuality ?? []).map((q) => [q.symbol, q.reason])
    );
    expect(skippedMap.get("DELISTUSDT")).toBe("not_trading_status");
    expect(skippedMap.get("FLATUSDT")).toBe("halted_or_flat_24h");
    expect(skippedMap.get("WIDESPREADUSDT")).toContain("extreme_spread");
  });

  it("skips newly listed coins (< 500 4h bars) and flat halted coins in scanMarket with explicit skippedQuality log", async () => {
    const clockMs = Date.UTC(2026, 5, 15, 12, 0, 0);
    const nowSec = Math.floor(clockMs / 1000);
    const logs: ScanCycleLog[] = [];

    const fetcher = vi.fn((url: string) => {
      if (url.includes("/fapi/v1/ticker/24hr")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              makeTicker("BTCUSDT", 15_000_000_000, 1.5, 102, 98),
              makeTicker("NEWCOINUSDT", 120_000_000, 6.0, 105, 95),
              makeTicker("HALTCOINUSDT", 80_000_000, 2.0, 102, 98),
            ]),
        });
      }
      if (url.includes("/fapi/v1/premiumIndex")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve([]),
        });
      }
      if (url.includes("/fapi/v1/ticker/bookTicker")) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve([
              { symbol: "BTCUSDT", bidPrice: "100", askPrice: "100.01" },
              { symbol: "NEWCOINUSDT", bidPrice: "100", askPrice: "100.01" },
              { symbol: "HALTCOINUSDT", bidPrice: "100", askPrice: "100.01" },
            ]),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        json: () => Promise.resolve({}),
      });
    });

    const fetchSeries = (symbol: string, interval: string) => {
      const step = interval === "1d" ? 86400 : 14400;
      const toCandles = (raw: unknown[]) =>
        raw.map((r) => {
          const arr = r as unknown[];
          return {
            time: Math.floor(Number(arr[0]) / 1000),
            open: Number(arr[1]),
            high: Number(arr[2]),
            low: Number(arr[3]),
            close: Number(arr[4]),
            volume: Number(arr[5]),
            closeTime: Number(arr[6]),
          };
        });
      if (symbol === "NEWCOINUSDT" && interval === "4h") {
        // Newly listed: only 120 closed 4h bars (< 500 required)
        return Promise.resolve(toCandles(makeRawKlines(120, step, nowSec)));
      }
      if (symbol === "HALTCOINUSDT" && interval === "4h") {
        // Halted tail: 10 consecutive zero-volume flat bars
        return Promise.resolve(
          toCandles(makeRawKlines(550, step, nowSec, { flatHaltedTail: 10 }))
        );
      }
      return Promise.resolve(
        toCandles(makeRawKlines(interval === "4h" ? 550 : 120, step, nowSec))
      );
    };

    const mockDailyBias: DailyBtcBiasResult = {
      dayKey: "2026-06-15",
      bias: "BUY",
      btcPrice: 100,
      d1Trend: "bullish",
      h4Trend: "bullish",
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
    };
    const fakeDerivs: DerivativesSnapshot = {
      symbol: "BTCUSDT",
      markPrice: 100,
      indexPrice: 100,
      fundingRate: 0.0001,
      fundingExtreme: false,
      openInterest: 1000,
      openInterestValue: 100000,
      oiChange1hPct: 0,
      oiChange24hPct: 0,
      nextFundingTime: clockMs + 3600_000,
      fetchedAt: clockMs,
    };

    const screener = createScreenerService({
      fetcher,
      fetchSeries: (s, tf) => fetchSeries(s, tf),
      getDailyBtcBias: () => Promise.resolve(mockDailyBias),
      getDerivatives: () => Promise.resolve(fakeDerivs),
      onScanLog: (l) => logs.push(l),
      now: () => clockMs,
    });

    const scanRes = await screener.scanMarket({ forceRefresh: true });
    expect(scanRes.coins.map((c) => c.symbol)).toEqual(["BTCUSDT"]);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.skippedQualityCount).toBe(2);
    const skippedScan = new Map(
      (logs[0]?.skippedQuality ?? []).map((q) => [q.symbol, q.reason])
    );
    expect(skippedScan.get("NEWCOINUSDT")).toContain("4h:insufficient_history");
    expect(skippedScan.get("HALTCOINUSDT")).toContain("4h:halted_flat_run");
  });
});
