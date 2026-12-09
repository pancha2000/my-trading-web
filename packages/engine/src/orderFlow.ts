import type {
  AbsorptionSignal,
  Candle,
  CandleDeltaPoint,
  OrderFlowResult,
  VolatilityShock,
} from "./types.js";

export interface OrderFlowConfig {
  readonly shockAtrMultiple?: number;
  readonly shockVolMultiple?: number;
  readonly shockCooldownBars?: number;
}

export function splitCandleBuySellVolume(candle: Candle): {
  readonly buyVolume: number;
  readonly sellVolume: number;
  readonly isExact: boolean;
} {
  const vol = Math.max(0, candle.volume);
  if (
    candle.takerBuyVolume !== undefined &&
    Number.isFinite(candle.takerBuyVolume)
  ) {
    const buyVolume = Math.max(0, Math.min(vol, candle.takerBuyVolume));
    return {
      buyVolume,
      sellVolume: Math.max(0, vol - buyVolume),
      isExact: true,
    };
  }

  const range = candle.high - candle.low;
  const buyRatio = range > 0 ? (candle.close - candle.low) / range : 0.5;
  const buyVolume = Math.max(0, Math.min(vol, buyRatio * vol));
  return {
    buyVolume,
    sellVolume: Math.max(0, vol - buyVolume),
    isExact: false,
  };
}

/**
 * Computes causal order flow signals from closed candles only:
 * candle buy/sell delta + CVD, volume absorption spikes, and volatility shock guards.
 */
export function detectOrderFlow(
  candles: readonly Candle[],
  atr: readonly number[],
  config: OrderFlowConfig = {}
): OrderFlowResult {
  const shockAtrMult = Math.max(1, config.shockAtrMultiple ?? 3.5);
  const shockVolMult = Math.max(1, config.shockVolMultiple ?? 3.0);
  const shockCooldownBars = Math.max(
    1,
    Math.floor(config.shockCooldownBars ?? 4)
  );

  const deltas: CandleDeltaPoint[] = [];
  const absorptions: AbsorptionSignal[] = [];
  const shocks: VolatilityShock[] = [];

  let cvd = 0;
  let rollingVolSum = 0;
  const volWindow = 20;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c) continue;

    const { buyVolume, sellVolume, isExact } = splitCandleBuySellVolume(c);
    const delta = buyVolume - sellVolume;
    cvd += delta;
    const totalVol = Math.max(0, c.volume);
    const deltaRatio = totalVol > 0 ? delta / totalVol : 0;

    deltas.push({
      time: c.time,
      buyVolume,
      sellVolume,
      delta,
      cvd,
      deltaRatio,
      isExact,
    });

    // Strict previous-20 average volume (never includes current bar i)
    const countPrev = Math.min(i, volWindow);
    const avgVol20 = countPrev > 0 ? rollingVolSum / countPrev : 0;
    const range = c.high - c.low;
    const atrVal = atr[i] ?? 0;

    if (avgVol20 > 0 && totalVol >= 1.8 * avgVol20 && range > 0) {
      const volumeRatio = totalVol / avgVol20;
      const lowerWick = Math.min(c.open, c.close) - c.low;
      const upperWick = c.high - Math.max(c.open, c.close);
      const closeFromLow = (c.close - c.low) / range;
      const closeFromHigh = (c.high - c.close) / range;

      const isBullAbs =
        (lowerWick / range >= 0.45 && closeFromLow >= 0.55) ||
        (isExact && delta < 0 && c.close >= c.open && closeFromLow >= 0.6);
      const isBearAbs =
        (upperWick / range >= 0.45 && closeFromHigh >= 0.55) ||
        (isExact && delta > 0 && c.close <= c.open && closeFromHigh >= 0.6);

      if (isBullAbs) {
        absorptions.push({
          id: `abs:bull:${String(c.time)}`,
          direction: "bullish",
          time: c.time,
          candleIndex: i,
          price: c.low,
          volumeRatio,
          delta,
          formedAt: c.time,
        });
      } else if (isBearAbs) {
        absorptions.push({
          id: `abs:bear:${String(c.time)}`,
          direction: "bearish",
          time: c.time,
          candleIndex: i,
          price: c.high,
          volumeRatio,
          delta,
          formedAt: c.time,
        });
      }
    }

    if (
      atrVal > 0 &&
      range >= shockAtrMult * atrVal &&
      avgVol20 > 0 &&
      totalVol >= shockVolMult * avgVol20
    ) {
      const body = Math.abs(c.close - c.open);
      const direction: VolatilityShock["direction"] =
        body < 0.3 * range ? "whipsaw" : c.close > c.open ? "up" : "down";

      shocks.push({
        id: `shock:${direction}:${String(c.time)}`,
        direction,
        time: c.time,
        candleIndex: i,
        rangeAtrMultiple: range / atrVal,
        volumeRatio: totalVol / avgVol20,
        cooldownUntilIndex: i + shockCooldownBars,
        formedAt: c.time,
      });
    }

    rollingVolSum += totalVol;
    if (i >= volWindow) {
      const drop = candles[i - volWindow];
      if (drop) rollingVolSum -= Math.max(0, drop.volume);
    }
  }

  return { deltas, absorptions, shocks };
}

/**
 * Checks causally whether `barIndex` falls inside an active shock cooldown window.
 */
export function isInShockCooldown(
  shocks: readonly VolatilityShock[],
  barIndex: number
): boolean {
  for (let i = shocks.length - 1; i >= 0; i--) {
    const s = shocks[i];
    if (!s) continue;
    if (s.candleIndex <= barIndex && barIndex <= s.cooldownUntilIndex) {
      return true;
    }
    if (s.cooldownUntilIndex < barIndex) {
      break;
    }
  }
  return false;
}
