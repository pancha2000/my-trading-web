import { describe, expect, it } from "vitest";
import type { Candle } from "@trading-app/engine";
import {
  applyLiveKline,
  isCandleStillForming,
  mergeReconnectedCandles,
  parseWsKlineMessage,
  prependOlderCandles,
  upsertRecentCandles,
} from "../src/lib/candles.js";

function makeCandle(time: number, close = 100): Candle {
  return { time, open: close, high: close + 1, low: close - 1, close, volume: 10 };
}

describe("candle merge helpers", () => {
  it("prepends older candles without duplicates and enforces cap", () => {
    const existing = [makeCandle(300), makeCandle(400), makeCandle(500)];
    const older = [makeCandle(100), makeCandle(200), makeCandle(300, 999)];

    const { candles, addedCount } = prependOlderCandles(existing, older, 4);
    expect(addedCount).toBe(1);
    expect(candles.map((c) => c.time)).toEqual([200, 300, 400, 500]);
    // Existing wins for overlapping boundary candle
    expect(candles.find((c) => c.time === 300)?.close).toBe(100);
  });

  it("upserts recent candles on reconnect gap fill", () => {
    const existing = [makeCandle(100), makeCandle(200, 101)];
    const recent = [makeCandle(200, 105), makeCandle(300, 110)];
    const merged = upsertRecentCandles(existing, recent, 10);
    expect(merged.map((c) => c.time)).toEqual([100, 200, 300]);
    expect(merged[1]?.close).toBe(105);
  });

  it("updates forming candle in-place and appends newly opened candles", () => {
    const start = [makeCandle(100, 50)];
    const updated = applyLiveKline(start, makeCandle(100, 55));
    expect(updated).toHaveLength(1);
    expect(updated[0]?.close).toBe(55);

    const next = applyLiveKline(updated, makeCandle(160, 56), 2);
    expect(next.map((c) => c.time)).toEqual([100, 160]);

    const capped = applyLiveKline(next, makeCandle(220, 57), 2);
    expect(capped.map((c) => c.time)).toEqual([160, 220]);
  });

  it("parses valid Binance kline WebSocket frames and distinguishes closed state", () => {
    const forming = parseWsKlineMessage(
      JSON.stringify({
        e: "kline",
        s: "BTCUSDT",
        k: {
          t: 1_700_000_000_000,
          i: "15m",
          o: "35000",
          h: "35100",
          l: "34900",
          c: "35050",
          v: "42.5",
          x: false,
        },
      })
    );
    expect(forming).toEqual({
      symbol: "BTCUSDT",
      interval: "15m",
      candle: {
        time: 1_700_000_000,
        open: 35000,
        high: 35100,
        low: 34900,
        close: 35050,
        volume: 42.5,
      },
      isClosed: false,
    });

    expect(parseWsKlineMessage("not json")).toBeNull();
    expect(parseWsKlineMessage(JSON.stringify({ e: "aggTrade" }))).toBeNull();

    const withTaker = parseWsKlineMessage(
      JSON.stringify({
        e: "kline",
        s: "ETHUSDT",
        k: {
          t: 1_700_000_000_000,
          i: "15m",
          o: "2000",
          h: "2020",
          l: "1990",
          c: "2010",
          v: "100",
          V: "62.5",
          x: true,
        },
      })
    );
    expect(withTaker?.candle.takerBuyVolume).toBe(62.5);
    expect(withTaker?.isClosed).toBe(true);
  });

  it("detects whether initial/reconnected newest candle is already closed vs still forming", () => {
    const closeTime = 1_700_000_899_999;
    const candleWithClose: Candle = {
      ...makeCandle(1_700_000_000),
      closeTime,
    };
    expect(isCandleStillForming(candleWithClose, "15m", closeTime)).toBe(true);
    expect(isCandleStillForming(candleWithClose, "15m", closeTime + 1)).toBe(
      false
    );

    const candleFallback = makeCandle(1_700_000_000);
    expect(
      isCandleStillForming(candleFallback, "15m", 1_700_000_899_000)
    ).toBe(true);
    expect(
      isCandleStillForming(candleFallback, "15m", 1_700_000_900_000)
    ).toBe(false);
  });

  it("preserves WS k.T closeTime and protects newer live WS bars during reconnect backfill", () => {
    const parsedWithClose = parseWsKlineMessage(
      JSON.stringify({
        e: "kline",
        s: "BTCUSDT",
        k: {
          t: 1_700_000_000_000,
          T: 1_700_000_899_999,
          i: "15m",
          o: "35000",
          h: "35100",
          l: "34900",
          c: "35050",
          v: "42.5",
          x: false,
        },
      })
    );
    expect(parsedWithClose?.candle.closeTime).toBe(1_700_000_899_999);

    const existing: Candle[] = [
      makeCandle(100, 50),
      makeCandle(200, 60),
      { ...makeCandle(400, 99), high: 105 }, // Live WS bar received while REST backfill was in flight
    ];
    const recentRest: Candle[] = [
      makeCandle(200, 62), // Pre-disconnect bar updated by REST
      makeCandle(300, 75), // Missed gap bar filled by REST
      { ...makeCandle(400, 91), high: 92, closeTime: 499_999 }, // Stale/cached REST snapshot for bar 400
    ];

    const { candles, droppedLeftCount } = mergeReconnectedCandles(
      existing,
      recentRest,
      new Set([400]),
      3
    );
    expect(droppedLeftCount).toBe(1); // bar 100 dropped due to maxCandles = 3
    expect(candles.map((c) => c.time)).toEqual([200, 300, 400]);
    expect(candles[0]?.close).toBe(62);
    expect(candles[1]?.close).toBe(75);
    expect(candles[2]?.close).toBe(99);
    expect(candles[2]?.high).toBe(105);
    expect(candles[2]?.closeTime).toBe(499_999);
  });
});
