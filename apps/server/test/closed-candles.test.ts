import { describe, expect, it } from "vitest";
import type { Candle } from "@trading-app/engine";
import { filterClosedCandles, isCandleClosed } from "../src/closedCandles.js";

function bar(time: number, closeTime?: number): Candle {
  return {
    time,
    open: 100,
    high: 105,
    low: 95,
    close: 102,
    volume: 1000,
    ...(closeTime !== undefined ? { closeTime } : {}),
  };
}

describe("B1/B2 closedCandles", () => {
  it("keeps a forming 31-day monthly candle (Dec 31) excluded with and without closeTime", () => {
    const decOpenSec = Date.UTC(2026, 11, 1, 0, 0, 0) / 1000;
    const decCloseMs = Date.UTC(2026, 11, 31, 23, 59, 59, 999);
    const novBar = bar(
      Date.UTC(2026, 10, 1, 0, 0, 0) / 1000,
      Date.UTC(2026, 10, 30, 23, 59, 59, 999)
    );

    const dec31NoonMs = Date.UTC(2026, 11, 31, 12, 0, 0); // 30.5 days after Dec 1
    expect(
      filterClosedCandles([novBar, bar(decOpenSec, decCloseMs)], "1M", dec31NoonMs)
    ).toEqual([novBar]);

    // Fallback without closeTime also uses calendar month rather than fixed 30 days
    expect(
      filterClosedCandles([novBar, bar(decOpenSec)], "1M", dec31NoonMs)
    ).toHaveLength(1);
    expect(
      filterClosedCandles([novBar, bar(decOpenSec)], "1M", dec31NoonMs)[0]?.time
    ).toBe(novBar.time);
  });

  it("closes a 28-day February monthly candle immediately at Mar 1 00:00:00 UTC", () => {
    const febOpenSec = Date.UTC(2026, 1, 1, 0, 0, 0) / 1000;
    const febCloseMs = Date.UTC(2026, 1, 28, 23, 59, 59, 999);
    const marStartMs = Date.UTC(2026, 2, 1, 0, 0, 0); // closeTime + 1

    const febWithClose = bar(febOpenSec, febCloseMs);
    expect(filterClosedCandles([febWithClose], "1M", febCloseMs)).toEqual([]);
    expect(filterClosedCandles([febWithClose], "1M", marStartMs)).toEqual([
      febWithClose,
    ]);

    // Fallback without closeTime also closes at Mar 1 00:00 UTC
    const febNoClose = bar(febOpenSec);
    expect(filterClosedCandles([febNoClose], "1M", febCloseMs)).toEqual([]);
    expect(filterClosedCandles([febNoClose], "1M", marStartMs)).toEqual([
      febNoClose,
    ]);
  });

  it("checks single-element arrays instead of returning a forming candle unconditionally", () => {
    const openSec = 1_700_000_000;
    const closeMs = (openSec + 3600) * 1000 - 1;
    const singleForming = bar(openSec, closeMs);

    expect(filterClosedCandles([singleForming], "1h", closeMs)).toEqual([]);
    expect(
      filterClosedCandles([bar(openSec)], "1h", (openSec + 1800) * 1000)
    ).toEqual([]);
  });

  it("treats now === closeTime as forming and now === closeTime + 1 as closed", () => {
    const openSec = Date.UTC(2026, 5, 1, 0, 0, 0) / 1000;
    const weekCloseMs = openSec * 1000 + 7 * 86_400_000 - 1;
    const weekly = bar(openSec, weekCloseMs);

    expect(isCandleClosed(weekly, "1w", weekCloseMs)).toBe(false);
    expect(filterClosedCandles([weekly], "1w", weekCloseMs)).toEqual([]);

    expect(isCandleClosed(weekly, "1w", weekCloseMs + 1)).toBe(true);
    expect(filterClosedCandles([weekly], "1w", weekCloseMs + 1)).toEqual([weekly]);
  });
});
