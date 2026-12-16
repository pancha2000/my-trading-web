import { describe, expect, it } from "vitest";
import {
  EXCHANGE_INFO_TTL_MS,
  HISTORICAL_KLINES_TTL_MS,
  computeKlineCacheTtlMs,
  parseExchangeInfo,
  parseFundingRates,
  parseKlines,
  precisionFromTickSize,
} from "../src/binance.js";
import { TtlCache } from "../src/cache.js";

describe("precisionFromTickSize", () => {
  it("computes decimals while stripping trailing zeros", () => {
    expect(precisionFromTickSize("0.01")).toBe(2);
    expect(precisionFromTickSize("0.10")).toBe(1);
    expect(precisionFromTickSize("0.000100")).toBe(4);
    expect(precisionFromTickSize("1")).toBe(0);
    expect(precisionFromTickSize("1.00")).toBe(0);
  });
});

describe("parseExchangeInfo", () => {
  it("keeps only TRADING USDT PERPETUAL symbols and extracts tickSize precision", () => {
    const raw = {
      symbols: [
        {
          symbol: "ETHUSDT",
          baseAsset: "ETH",
          quoteAsset: "USDT",
          contractType: "PERPETUAL",
          status: "TRADING",
          pricePrecision: 2,
          filters: [{ filterType: "PRICE_FILTER", tickSize: "0.01" }],
        },
        {
          symbol: "BTCUSDT",
          baseAsset: "BTC",
          quoteAsset: "USDT",
          contractType: "PERPETUAL",
          status: "TRADING",
          pricePrecision: 2,
          filters: [{ filterType: "PRICE_FILTER", tickSize: "0.10" }],
        },
        {
          symbol: "BTCUSDT_250328",
          baseAsset: "BTC",
          quoteAsset: "USDT",
          contractType: "CURRENT_QUARTER",
          status: "TRADING",
          filters: [{ filterType: "PRICE_FILTER", tickSize: "0.1" }],
        },
        {
          symbol: "BTCBUSD",
          baseAsset: "BTC",
          quoteAsset: "BUSD",
          contractType: "PERPETUAL",
          status: "TRADING",
          filters: [{ filterType: "PRICE_FILTER", tickSize: "0.1" }],
        },
        {
          symbol: "DEADUSDT",
          baseAsset: "DEAD",
          quoteAsset: "USDT",
          contractType: "PERPETUAL",
          status: "SETTLING",
          filters: [{ filterType: "PRICE_FILTER", tickSize: "0.001" }],
        },
      ],
    };

    expect(parseExchangeInfo(raw)).toEqual([
      {
        symbol: "BTCUSDT",
        baseAsset: "BTC",
        quoteAsset: "USDT",
        tickSize: "0.10",
        precision: 1,
      },
      {
        symbol: "ETHUSDT",
        baseAsset: "ETH",
        quoteAsset: "USDT",
        tickSize: "0.01",
        precision: 2,
      },
    ]);
  });
});

describe("parseKlines", () => {
  it("parses Binance kline arrays into UTC-second candles sorted ascending", () => {
    const raw = [
      [1_700_000_900_000, "101.5", "103", "100", "102.25", "12.5"],
      [1_700_000_000_000, "100", "102", "99.5", "101.5", "10"],
    ];

    expect(parseKlines(raw)).toEqual([
      {
        time: 1_700_000_000,
        open: 100,
        high: 102,
        low: 99.5,
        close: 101.5,
        volume: 10,
      },
      {
        time: 1_700_000_900,
        open: 101.5,
        high: 103,
        low: 100,
        close: 102.25,
        volume: 12.5,
      },
    ]);
  });

  it("parses row[9] takerBuyVolume when present", () => {
    const withTakerBuy = [
      [
        1_700_000_000_000,
        "100",
        "105",
        "98",
        "104",
        "20",
        1_700_000_899_999,
        "2000",
        50,
        "13.5",
      ],
    ];
    expect(parseKlines(withTakerBuy)).toEqual([
      {
        time: 1_700_000_000,
        open: 100,
        high: 105,
        low: 98,
        close: 104,
        volume: 20,
        closeTime: 1_700_000_899_999,
        takerBuyVolume: 13.5,
      },
    ]);
  });
});

describe("parseFundingRates", () => {
  it("parses Binance fundingRate history into unix-second ascending points", () => {
    const raw = [
      { symbol: "BTCUSDT", fundingTime: 1_700_028_800_000, fundingRate: "0.00025" },
      { symbol: "BTCUSDT", fundingTime: 1_700_000_000_000, fundingRate: "-0.0001" },
    ];
    expect(parseFundingRates(raw)).toEqual([
      { fundingTime: 1_700_000_000, fundingRate: -0.0001 },
      { fundingTime: 1_700_028_800, fundingRate: 0.00025 },
    ]);
  });
});

describe("computeKlineCacheTtlMs", () => {
  it("uses short TTL for latest data and long TTL for closed historical ranges", () => {
    const now = 1_700_000_000_000;
    expect(computeKlineCacheTtlMs("15m", undefined, now)).toBe(10_000);
    expect(computeKlineCacheTtlMs("1m", undefined, now)).toBe(5_000);
    expect(computeKlineCacheTtlMs("15m", now - 60 * 60 * 1000, now)).toBe(
      HISTORICAL_KLINES_TTL_MS
    );
    expect(EXCHANGE_INFO_TTL_MS).toBe(3_600_000);
  });
});

describe("TtlCache", () => {
  it("expires entries and evicts oldest on capacity overflow", () => {
    let clock = 1000;
    const cache = new TtlCache<string>({ maxEntries: 2, now: () => clock });
    cache.set("a", "1", 500);
    cache.set("b", "2", 500);
    expect(cache.get("a")).toBe("1");
    cache.set("c", "3", 500); // evicts "b" (oldest after "a" was touched)
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("1");
    clock = 1600;
    expect(cache.get("a")).toBeUndefined();
  });
});
