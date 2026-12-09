import { describe, expect, it } from "vitest";
import { computeAtr } from "../src/atr.js";
import {
  detectOrderFlow,
  isInShockCooldown,
} from "../src/orderFlow.js";
import type { Candle } from "../src/types.js";

function makeCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume: number,
  takerBuyVolume?: number
): Candle {
  return {
    time: 1_700_000_000 + idx * 900,
    open,
    high,
    low,
    close,
    volume,
    ...(takerBuyVolume !== undefined ? { takerBuyVolume } : {}),
  };
}

describe("detectOrderFlow", () => {
  it("computes exact takerBuyVolume delta and cumulative CVD vs approximated fallback", () => {
    const candles: Candle[] = [
      makeCandle(0, 100, 105, 95, 104, 100, 75), // exact: buy=75, sell=25, delta=+50
      makeCandle(1, 104, 106, 98, 99, 80, 20), // exact: buy=20, sell=60, delta=-40
      makeCandle(2, 99, 109, 99, 104, 100), // approx: (104-99)/(109-99)=0.5 -> buy=50, sell=50, delta=0
      makeCandle(3, 104, 110, 100, 108, 100), // approx: (108-100)/10=0.8 -> buy=80, sell=20, delta=+60
    ];
    const atr = computeAtr(candles, 14);
    const res = detectOrderFlow(candles, atr);

    expect(res.deltas).toHaveLength(4);
    expect(res.deltas[0]).toMatchObject({
      buyVolume: 75,
      sellVolume: 25,
      delta: 50,
      cvd: 50,
      deltaRatio: 0.5,
      isExact: true,
    });
    expect(res.deltas[1]).toMatchObject({
      buyVolume: 20,
      sellVolume: 60,
      delta: -40,
      cvd: 10,
      deltaRatio: -0.5,
      isExact: true,
    });
    expect(res.deltas[2]).toMatchObject({
      buyVolume: 50,
      sellVolume: 50,
      delta: 0,
      cvd: 10,
      isExact: false,
    });
    expect(res.deltas[3]).toMatchObject({
      buyVolume: 80,
      sellVolume: 20,
      delta: 60,
      cvd: 70,
      isExact: false,
    });
  });

  it("detects bullish and bearish absorption signals using causal previous-20 average volume", () => {
    const candles: Candle[] = [];
    for (let i = 0; i < 20; i++) {
      candles.push(makeCandle(i, 100, 102, 98, 101, 100, 55));
    }
    // Bar 20: avgVol20 = 100 -> volume 200 (>= 1.5x), negative delta absorbed & closes in upper 65%
    // range = 110 - 95 = 15; close = 108 -> closePos = 13/15 = 0.867 >= 0.65; takerBuy=40 -> delta=-120
    candles.push(makeCandle(20, 102, 110, 95, 108, 200, 40));
    // Bar 21: prior avgVol20 = (19*100 + 200)/20 = 105; volume 210 (>= 1.5x), bearish close in lower 50% with delta < 0
    candles.push(makeCandle(21, 107, 109, 94, 96, 210, 50));

    const atr = computeAtr(candles, 14);
    const res = detectOrderFlow(candles, atr);

    expect(res.absorptions).toHaveLength(2);
    expect(res.absorptions[0]).toMatchObject({
      direction: "bullish",
      candleIndex: 20,
      formedAt: candles[20]?.time,
    });
    expect(res.absorptions[1]).toMatchObject({
      direction: "bearish",
      candleIndex: 21,
      formedAt: candles[21]?.time,
    });
  });

  it("triggers Volatility Shock Guard on >=3.5xATR & >=3xVol and manages cooldown causally", () => {
    const candles: Candle[] = [];
    for (let i = 0; i < 20; i++) {
      candles.push(makeCandle(i, 100, 102, 98, 100.5, 100, 50)); // range ~4, vol 100
    }
    // Bar 20: huge whipsaw candle (range = 30 >= 3.5*4=14, vol = 400 >= 3*100=300, body = 2 < 0.3*30=9)
    candles.push(makeCandle(20, 100, 115, 85, 102, 400, 210));
    for (let i = 21; i <= 26; i++) {
      candles.push(makeCandle(i, 102, 104, 100, 103, 100, 55));
    }

    const atr = Array.from({ length: candles.length }, () => 4);
    const res = detectOrderFlow(candles, atr, {
      shockAtrMultiple: 3.5,
      shockVolMultiple: 3.0,
      shockCooldownBars: 4,
    });

    expect(res.shocks).toHaveLength(1);
    expect(res.shocks[0]).toMatchObject({
      direction: "whipsaw",
      candleIndex: 20,
      cooldownUntilIndex: 24,
      formedAt: candles[20]?.time,
    });

    expect(isInShockCooldown(res.shocks, 19)).toBe(false);
    expect(isInShockCooldown(res.shocks, 20)).toBe(true);
    expect(isInShockCooldown(res.shocks, 24)).toBe(true);
    expect(isInShockCooldown(res.shocks, 25)).toBe(false);
  });
});
