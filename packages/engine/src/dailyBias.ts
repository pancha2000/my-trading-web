import { analyze } from "./analyze.js";
import { getCurrentMarketTrend } from "./structure.js";
import { selectTopSrZones } from "./sr.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type Candle,
  type DailyBtcBiasResult,
  type DailyBtcBiasVerdict,
  type EngineConfig,
} from "./types.js";

export interface ComputeDailyBtcBiasInput {
  readonly d1Candles: readonly Candle[];
  readonly h4Candles: readonly Candle[];
  readonly w1Candles?: readonly Candle[];
  readonly m1Candles?: readonly Candle[];
  readonly nowMs?: number;
  readonly config?: Partial<EngineConfig>;
}

function toUtcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Computes the deterministic Daily BTC Bias from closed 1D/4h candles and optional 1w/1M context.
 */
export function computeDailyBtcBias(
  input: ComputeDailyBtcBiasInput
): DailyBtcBiasResult {
  const nowMs = input.nowMs ?? Date.now();
  const dayKey = toUtcDayKey(nowMs);
  const cfg: EngineConfig = { ...DEFAULT_ENGINE_CONFIG, ...input.config };

  const d1Analysis = analyze(input.d1Candles, cfg);
  const h4Analysis = analyze(input.h4Candles, cfg);

  const d1Trend = getCurrentMarketTrend(d1Analysis);
  const h4Trend = getCurrentMarketTrend(h4Analysis);

  let bias: DailyBtcBiasVerdict = "RANGING";
  if (d1Trend === "bullish" && h4Trend !== "bearish") {
    bias = "BUY";
  } else if (d1Trend === "bearish" && h4Trend !== "bullish") {
    bias = "SELL";
  }

  const lastD1 = input.d1Candles[input.d1Candles.length - 1];
  const lastH4 = input.h4Candles[input.h4Candles.length - 1];
  const btcPrice = lastD1?.close ?? lastH4?.close ?? 0;

  const latestPd = d1Analysis.premiumDiscount[d1Analysis.premiumDiscount.length - 1];
  const inDiscount = latestPd ? btcPrice < latestPd.equilibrium : false;
  const inPremium = latestPd ? btcPrice > latestPd.equilibrium : false;

  const sweepLookbackStart =
    input.d1Candles[Math.max(0, input.d1Candles.length - 3)]?.time ?? 0;
  const pdhSwept = d1Analysis.liquidity.sweeps.some(
    (sw) => sw.kind === "PDH" && sw.time >= sweepLookbackStart
  );
  const pdlSwept = d1Analysis.liquidity.sweeps.some(
    (sw) => sw.kind === "PDL" && sw.time >= sweepLookbackStart
  );

  const lastW1 =
    input.w1Candles && input.w1Candles.length > 0
      ? input.w1Candles[input.w1Candles.length - 1]
      : undefined;
  const lastM1 =
    input.m1Candles && input.m1Candles.length > 0
      ? input.m1Candles[input.m1Candles.length - 1]
      : undefined;

  const prevWeekHigh = lastW1 ? lastW1.high : null;
  const prevWeekLow = lastW1 ? lastW1.low : null;
  const prevMonthHigh = lastM1 ? lastM1.high : null;
  const prevMonthLow = lastM1 ? lastM1.low : null;

  const keyLevels: { label: string; price: number }[] = [];
  if (prevMonthHigh !== null) keyLevels.push({ label: "PMH", price: prevMonthHigh });
  if (prevMonthLow !== null) keyLevels.push({ label: "PML", price: prevMonthLow });
  if (prevWeekHigh !== null) keyLevels.push({ label: "PWH", price: prevWeekHigh });
  if (prevWeekLow !== null) keyLevels.push({ label: "PWL", price: prevWeekLow });

  for (const lvl of d1Analysis.liquidity.levels) {
    if (lvl.status !== "active") continue;
    if (lvl.kind === "PDH" || lvl.kind === "PDL") {
      keyLevels.push({ label: lvl.kind, price: lvl.price });
    }
  }

  for (const zone of selectTopSrZones(d1Analysis.srZones, btcPrice, 2)) {
    keyLevels.push({
      label: zone.role === "support" ? "1D BUY ZONE" : "1D SELL ZONE",
      price: zone.mid,
    });
  }

  if (d1Analysis.volumeProfile) {
    keyLevels.push({ label: "1D POC", price: d1Analysis.volumeProfile.poc });
  }

  const reasons: string[] = [
    `1D Trend: ${d1Trend}, 4h Trend: ${h4Trend} -> Daily Bias: ${bias}`,
  ];
  if (inDiscount) {
    reasons.push("BTC sits in 1D Discount (< 50% equilibrium)");
  } else if (inPremium) {
    reasons.push("BTC sits in 1D Premium (> 50% equilibrium)");
  }
  if (pdhSwept) reasons.push("Recent PDH sweep detected on 1D");
  if (pdlSwept) reasons.push("Recent PDL sweep detected on 1D");
  if (prevWeekHigh !== null && prevWeekLow !== null) {
    reasons.push(`Prev Week range: ${prevWeekLow.toFixed(0)} - ${prevWeekHigh.toFixed(0)}`);
  }

  return {
    dayKey,
    bias,
    btcPrice,
    d1Trend,
    h4Trend,
    inDiscount,
    inPremium,
    pdhSwept,
    pdlSwept,
    prevWeekHigh,
    prevWeekLow,
    prevMonthHigh,
    prevMonthLow,
    keyLevels,
    reasons,
    computedAt: nowMs,
  };
}
