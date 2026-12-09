import { describe, expect, it } from "vitest";
import { computeDailyBtcBias } from "../src/dailyBias.js";
import type { Candle } from "../src/types.js";

function makeTrendSeries(
  count: number,
  stepSec: number,
  direction: "up" | "down" | "flat",
  baseTime = 1_700_000_000
): Candle[] {
  const out: Candle[] = [];
  let price = direction === "down" ? 45000 : 35000;
  for (let i = 0; i < count; i++) {
    // Zigzag structure producing confirmed major swings (majorSwingN=10 -> clean HH/HL or LH/LL)
    const cycle = i % 24;
    const impulse =
      direction === "up" ? 180 : direction === "down" ? -180 : 0;
    const pull = cycle >= 14 ? -impulse * 0.45 : impulse * 0.85;
    const drift = direction === "flat" ? Math.sin(i / 4) * 150 : pull;
    const open = price;
    const close = Math.max(1000, open + drift);
    const high = Math.max(open, close) + 120;
    const low = Math.min(open, close) - 120;
    out.push({
      time: baseTime + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 7) * 100,
    });
    price = close;
  }
  return out;
}

describe("computeDailyBtcBias", () => {
  it("computes BUY bias when 1D is bullish and 4h agrees, extracting weekly/monthly bounds and key levels", () => {
    const d1Candles = makeTrendSeries(120, 86400, "up");
    const h4Candles = makeTrendSeries(160, 14400, "up");
    const w1Candles = [
      {
        time: 1_700_000_000,
        open: 34000,
        high: 38500,
        low: 33100,
        close: 37800,
        volume: 5000,
      },
    ];
    const m1Candles = [
      {
        time: 1_698_000_000,
        open: 31000,
        high: 39200,
        low: 30400,
        close: 38000,
        volume: 20000,
      },
    ];

    const res = computeDailyBtcBias({
      d1Candles,
      h4Candles,
      w1Candles,
      m1Candles,
      nowMs: Date.UTC(2026, 2, 15, 0, 5, 0),
    });

    expect(res.dayKey).toBe("2026-03-15");
    expect(res.d1Trend).toBe("bullish");
    expect(res.h4Trend).toBe("bullish");
    expect(res.bias).toBe("BUY");
    expect(res.prevWeekHigh).toBe(38500);
    expect(res.prevWeekLow).toBe(33100);
    expect(res.prevMonthHigh).toBe(39200);
    expect(res.prevMonthLow).toBe(30400);
    expect(res.keyLevels.length).toBeGreaterThan(0);
    expect(res.reasons.length).toBeGreaterThan(0);
  });

  it("computes SELL bias when 1D is bearish and 4h agrees, with nullable 1w/1M fallback", () => {
    const d1Candles = makeTrendSeries(120, 86400, "down");
    const h4Candles = makeTrendSeries(160, 14400, "down");

    const res = computeDailyBtcBias({
      d1Candles,
      h4Candles,
      nowMs: Date.UTC(2026, 2, 16, 0, 5, 0),
    });

    expect(res.dayKey).toBe("2026-03-16");
    expect(res.d1Trend).toBe("bearish");
    expect(res.h4Trend).toBe("bearish");
    expect(res.bias).toBe("SELL");
    expect(res.prevWeekHigh).toBeNull();
    expect(res.prevMonthHigh).toBeNull();
  });

  it("returns RANGING when 1D and 4h conflict", () => {
    const d1Candles = makeTrendSeries(120, 86400, "up");
    const h4Candles = makeTrendSeries(160, 14400, "down");

    const res = computeDailyBtcBias({
      d1Candles,
      h4Candles,
      nowMs: Date.UTC(2026, 2, 17, 0, 5, 0),
    });

    expect(res.d1Trend).toBe("bullish");
    expect(res.h4Trend).toBe("bearish");
    expect(res.bias).toBe("RANGING");
  });
});
