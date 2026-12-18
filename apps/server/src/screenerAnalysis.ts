import {
  analyze,
  buildScenarioMap,
  detectPreEntryWatchPlans,
  evaluateMtfLiveEntries,
  formatAiSnapshot,
  getCurrentMarketTrend,
  getStrategyProfile,
  isLiveSetupStale,
  isSetupInvalidatedOrCompleted,
  type AnalysisResult,
  type Candle,
  type DailyBtcBiasResult,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
  type ScenarioMapResult,
  type StrategyProfileName,
  type Timeframe,
  type TradeSetupFamily,
  type TrendDirection,
} from "@trading-app/engine";
import type { DerivativesSnapshot } from "./types.js";

export type ScannerBucket = "volume" | "mover" | "watchlist";

export interface ScreenerCoinRow {
  readonly symbol: string;
  readonly bucket: ScannerBucket;
  readonly buckets: readonly ScannerBucket[];
  readonly lastPrice: number;
  readonly priceChangePercent: number;
  readonly quoteVolume: number;
  readonly rangePct: number;
  readonly rsVsBtc: number;
  readonly fundingRate: number;
  readonly fundingExtreme: boolean;
  readonly d1Trend: TrendDirection;
  readonly h4Trend: TrendDirection;
  readonly screenerScore: number;
  readonly hasLiveSetup: boolean;
  readonly bestSetupDirection: "long" | "short" | null;
  readonly bestSetupScore: number | null;
  readonly bestSetupFamily?: TradeSetupFamily | null;
  readonly bestSetupTimeframe?: Timeframe | null;
  readonly watchPlanCount: number;
  readonly nearestWatchDirection: "long" | "short" | null;
  readonly nearestWatchDistancePct: number | null;
  readonly poiProximityAtr: number | null;
  readonly reasons: readonly string[];
}

export interface ScreenerAnalyzeCoinInput {
  readonly profile?: StrategyProfileName;
  readonly symbol: string;
  readonly bucket?: ScannerBucket;
  readonly buckets?: readonly ScannerBucket[];
  readonly lastPrice: number;
  readonly priceChangePercent: number;
  readonly quoteVolume: number;
  readonly highPrice: number;
  readonly lowPrice: number;
  readonly btcChange24h: number;
  readonly fundingRate: number;
  readonly d1Candles: readonly Candle[];
  readonly h4Candles: readonly Candle[];
  readonly h1Candles?: readonly Candle[];
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly nowMs?: number;
}

export interface CoinDetailAnalyzeInput {
  readonly profile?: StrategyProfileName;
  readonly symbol: string;
  readonly d1Candles: readonly Candle[];
  readonly h4Candles: readonly Candle[];
  readonly h1Candles: readonly Candle[];
  readonly m15Candles: readonly Candle[];
  readonly w1Candles: readonly Candle[];
  readonly m1Candles: readonly Candle[];
  readonly derivatives: DerivativesSnapshot | null;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly nowMs?: number;
  readonly currentPrice?: number;
}

export interface CoinDetailComputed {
  readonly lastPrice: number;
  readonly mtfTrends: {
    readonly d1: TrendDirection;
    readonly h4: TrendDirection;
    readonly h1: TrendDirection;
    readonly m15: TrendDirection;
  };
  readonly liveEntries: readonly MtfLiveEntry[];
  readonly watchPlans: readonly PreEntryWatchPlan[];
  readonly scenarioMap: ScenarioMapResult;
  readonly aiSnapshot: string;
  readonly familyCounts?: Readonly<Record<TradeSetupFamily, number>>;
}

function computePoiProximityAtr(
  price: number,
  atrVal: number,
  d1: AnalysisResult,
  h4: AnalysisResult
): number | null {
  if (!Number.isFinite(atrVal) || atrVal <= 0 || price <= 0) return null;
  let minDist = Infinity;

  const inspectZones = (a: AnalysisResult) => {
    for (const z of a.srZones) {
      if (z.status !== "active") continue;
      const dist = price < z.low ? z.low - price : price > z.high ? price - z.high : 0;
      if (dist < minDist) minDist = dist;
    }
    for (const ob of [...a.orderBlocks.major, ...a.orderBlocks.internal]) {
      if (ob.status === "invalidated") continue;
      const dist = price < ob.low ? ob.low - price : price > ob.high ? price - ob.high : 0;
      if (dist < minDist) minDist = dist;
    }
    for (const fvg of a.fvgs) {
      if (fvg.status === "filled") continue;
      const dist = price < fvg.low ? fvg.low - price : price > fvg.high ? price - fvg.high : 0;
      if (dist < minDist) minDist = dist;
    }
    if (a.volumeProfile) {
      for (const lv of [a.volumeProfile.poc, a.volumeProfile.vah, a.volumeProfile.val]) {
        const dist = Math.abs(price - lv);
        if (dist < minDist) minDist = dist;
      }
    }
  };

  inspectZones(h4);
  inspectZones(d1);
  if (!Number.isFinite(minDist)) return null;
  return Number((minDist / atrVal).toFixed(2));
}

export function computeScreenerCoinRowPure(
  input: ScreenerAnalyzeCoinInput
): ScreenerCoinRow {
  const profileObj = getStrategyProfile(input.profile ?? "quality93b");
  const cfg = profileObj.config;
  const d1Analysis = analyze(input.d1Candles, cfg);
  const h4Analysis = analyze(input.h4Candles, cfg, undefined, {
    overlays: [{ htf: "1d", rawAnalysis: d1Analysis }],
    enabled: true,
    mode: cfg.setupHtfMode,
  });
  const h1Analysis =
    input.h1Candles && input.h1Candles.length > 0
      ? analyze(input.h1Candles, cfg, undefined, {
          overlays: [{ htf: "4h", rawAnalysis: h4Analysis }],
          enabled: true,
          mode: cfg.setupHtfMode,
        })
      : null;

  const d1Trend = getCurrentMarketTrend(d1Analysis);
  const h4Trend = getCurrentMarketTrend(h4Analysis);
  const fundingExtreme = Math.abs(input.fundingRate) >= 0.0005;
  const rsVsBtc = input.priceChangePercent - input.btcChange24h;
  const rangePct = ((input.highPrice - input.lowPrice) / input.lastPrice) * 100;
  const lastH4Atr =
    h4Analysis.atr[h4Analysis.atr.length - 1] ?? input.lastPrice * 0.02;
  const poiProximityAtr = computePoiProximityAtr(
    input.lastPrice,
    lastH4Atr,
    d1Analysis,
    h4Analysis
  );

  let score = 0;
  const reasons: string[] = [];

  // 1. Liquidity
  if (input.quoteVolume >= 1_000_000_000) {
    score += 20;
    reasons.push("High Liq ($1B+)");
  } else if (input.quoteVolume >= 250_000_000) {
    score += 15;
  } else {
    score += 10;
  }

  // 2. Healthy Volatility
  if (rangePct >= 2 && rangePct <= 12) {
    score += 15;
    reasons.push(`Range ${rangePct.toFixed(1)}%`);
  } else {
    score += 8;
  }

  // 3. Relative Strength/Weakness vs BTC
  const wantedBiasDir =
    input.dailyBtcBias.bias === "BUY"
      ? "bullish"
      : input.dailyBtcBias.bias === "SELL"
        ? "bearish"
        : "ranging";
  if (
    (wantedBiasDir === "bullish" && rsVsBtc > 0) ||
    (wantedBiasDir === "bearish" && rsVsBtc < 0)
  ) {
    score += 15;
    reasons.push(`RS ${rsVsBtc >= 0 ? "+" : ""}${rsVsBtc.toFixed(1)}%`);
  } else {
    score += 5;
  }

  // 4. HTF Structure Alignment
  if (
    wantedBiasDir !== "ranging" &&
    d1Trend === wantedBiasDir &&
    h4Trend === wantedBiasDir
  ) {
    score += 20;
    reasons.push(`1D+4h ${wantedBiasDir}`);
  } else if (d1Trend === h4Trend && d1Trend !== "ranging") {
    score += 12;
    reasons.push(`1D+4h ${d1Trend}`);
  }

  // 5. HTF POI Proximity
  if (poiProximityAtr !== null && poiProximityAtr <= 1.0) {
    score += 20;
    reasons.push(`At HTF POI (${String(poiProximityAtr)} ATR)`);
  } else if (poiProximityAtr !== null && poiProximityAtr <= 1.5) {
    score += 12;
  }

  // 6. Funding Health
  if (!fundingExtreme) {
    score += 10;
  } else {
    const crowdedWithTrend =
      (input.fundingRate > 0 && d1Trend === "bullish") ||
      (input.fundingRate < 0 && d1Trend === "bearish");
    if (crowdedWithTrend) {
      score = Math.max(0, score - 5);
      reasons.push("Crowded funding");
    }
  }

  const lastH4Time = input.h4Candles[input.h4Candles.length - 1]?.time;
  const lastH1Time =
    input.h1Candles && input.h1Candles.length > 0
      ? input.h1Candles[input.h1Candles.length - 1]?.time
      : undefined;
  const refNowSec =
    input.nowMs !== undefined && Number.isFinite(input.nowMs)
      ? Math.floor(input.nowMs / 1000)
      : lastH1Time !== undefined
        ? lastH1Time + 3_600
        : lastH4Time !== undefined
          ? lastH4Time + 14_400
          : undefined;
  const live4hSetups = h4Analysis.tradeSetups.filter(
    (s) =>
      (s.status === "active" || s.status === "pending") &&
      s.score >= cfg.setupMinScore &&
      (cfg.setupHtfMode !== "required" || s.htfAligned) &&
      !isSetupInvalidatedOrCompleted(s, { currentPrice: input.lastPrice }) &&
      (refNowSec === undefined || !isLiveSetupStale(s, "4h", refNowSec))
  );
  const live1hSetups = h1Analysis
    ? h1Analysis.tradeSetups.filter(
        (s) =>
          (s.status === "active" || s.status === "pending") &&
          s.score >= cfg.setupMinScore &&
          (cfg.setupHtfMode !== "required" || s.htfAligned) &&
          !isSetupInvalidatedOrCompleted(s, { currentPrice: input.lastPrice }) &&
          (refNowSec === undefined || !isLiveSetupStale(s, "1h", refNowSec))
      )
    : [];

  const targetTfOnly1h = profileObj.targetTimeframe === "1h";
  const candidatePool: { readonly tf: Timeframe; readonly setup: (typeof live4hSetups)[number] }[] =
    targetTfOnly1h
      ? live1hSetups.map((setup) => ({ tf: "1h", setup }))
      : [
          ...live1hSetups.map((setup) => ({ tf: "1h" as const, setup })),
          ...live4hSetups.map((setup) => ({ tf: "4h" as const, setup })),
        ];
  candidatePool.sort((a, b) => {
    if (b.setup.score !== a.setup.score) {
      return b.setup.score - a.setup.score;
    }
    return b.setup.formedAt - a.setup.formedAt;
  });
  const topPick = candidatePool[0] ?? null;
  const topSetup = topPick?.setup;
  const topSetupTf = topPick?.tf ?? null;

  const watchPlans = detectPreEntryWatchPlans({
    symbol: input.symbol,
    currentPrice: input.lastPrice,
    d1Analysis,
    h4Analysis,
    d1Candles: input.d1Candles,
    h4Candles: input.h4Candles,
    dailyBtcBias: input.dailyBtcBias,
    derivatives: { fundingRate: input.fundingRate, fundingExtreme },
    maxPlans: 3,
  });
  const nearestWatch = watchPlans[0];

  return {
    symbol: input.symbol,
    bucket: input.bucket ?? "volume",
    buckets: input.buckets && input.buckets.length > 0 ? input.buckets : ["volume"],
    lastPrice: input.lastPrice,
    priceChangePercent: input.priceChangePercent,
    quoteVolume: input.quoteVolume,
    rangePct,
    rsVsBtc,
    fundingRate: input.fundingRate,
    fundingExtreme,
    d1Trend,
    h4Trend,
    screenerScore: Math.min(100, Math.round(score)),
    hasLiveSetup: Boolean(topSetup),
    bestSetupDirection: topSetup ? topSetup.direction : null,
    bestSetupScore: topSetup ? topSetup.score : null,
    bestSetupFamily: topSetup ? (topSetup.family ?? "poi_rejection") : null,
    bestSetupTimeframe: topSetupTf,
    watchPlanCount: watchPlans.length,
    nearestWatchDirection: nearestWatch ? nearestWatch.direction : null,
    nearestWatchDistancePct: nearestWatch ? nearestWatch.distancePct : null,
    poiProximityAtr,
    reasons,
  };
}

export function computeCoinDetailPure(
  input: CoinDetailAnalyzeInput
): CoinDetailComputed {
  const profileName: StrategyProfileName = input.profile ?? "quality93b";
  const cfg = getStrategyProfile(profileName).config;
  const d1Analysis = analyze(input.d1Candles, cfg);
  const h4Analysis = analyze(input.h4Candles, cfg, undefined, {
    overlays: [{ htf: "1d", rawAnalysis: d1Analysis }],
    enabled: true,
    mode: cfg.setupHtfMode,
  });
  const h1Analysis = analyze(input.h1Candles, cfg, undefined, {
    overlays: [{ htf: "4h", rawAnalysis: h4Analysis }],
    enabled: true,
    mode: cfg.setupHtfMode,
  });
  const m15Analysis = analyze(input.m15Candles, cfg, undefined, {
    overlays: [
      { htf: "4h", rawAnalysis: h4Analysis },
      { htf: "1h", rawAnalysis: h1Analysis },
    ],
    enabled: true,
    mode: cfg.setupHtfMode,
  });

  const closedPrice =
    input.m15Candles[input.m15Candles.length - 1]?.close ??
    input.h1Candles[input.h1Candles.length - 1]?.close ??
    input.h4Candles[input.h4Candles.length - 1]?.close ??
    input.d1Candles[input.d1Candles.length - 1]?.close ??
    0;
  const lastPrice =
    input.currentPrice !== undefined &&
    Number.isFinite(input.currentPrice) &&
    input.currentPrice > 0
      ? input.currentPrice
      : closedPrice;
  const refNowSec =
    input.nowMs !== undefined && Number.isFinite(input.nowMs)
      ? Math.floor(input.nowMs / 1000)
      : undefined;

  const mtfTrends = {
    d1: getCurrentMarketTrend(d1Analysis),
    h4: getCurrentMarketTrend(h4Analysis),
    h1: getCurrentMarketTrend(h1Analysis),
    m15: getCurrentMarketTrend(m15Analysis),
  };

  const derivSummary = input.derivatives
    ? {
        fundingRate: input.derivatives.fundingRate,
        fundingExtreme: input.derivatives.fundingExtreme,
        openInterest: input.derivatives.openInterest,
        oiChange24hPct: input.derivatives.oiChange24hPct,
      }
    : null;

  const liveEntries = evaluateMtfLiveEntries({
    symbol: input.symbol,
    profile: profileName,
    config: cfg,
    currentPrice: lastPrice,
    ltfCandles: input.m15Candles,
    nowSec: refNowSec,
    d1Analysis,
    h4Analysis,
    h1Analysis,
    m15Analysis,
    dailyBtcBias: input.dailyBtcBias,
    derivatives: derivSummary,
  });

  const watchPlans = detectPreEntryWatchPlans({
    symbol: input.symbol,
    currentPrice: lastPrice,
    d1Analysis,
    h4Analysis,
    d1Candles: input.d1Candles,
    h4Candles: input.h4Candles,
    dailyBtcBias: input.dailyBtcBias,
    derivatives: derivSummary,
    maxPlans: 3,
  });

  const lastW1 = input.w1Candles[input.w1Candles.length - 1];
  const lastM1 = input.m1Candles[input.m1Candles.length - 1];

  const scenarioMap = buildScenarioMap({
    symbol: input.symbol,
    currentPrice: lastPrice,
    d1Analysis,
    h4Analysis,
    w1HighLow: lastW1 ? { high: lastW1.high, low: lastW1.low } : null,
    m1HighLow: lastM1 ? { high: lastM1.high, low: lastM1.low } : null,
  });

  const aiSnapshot = formatAiSnapshot({
    symbol: input.symbol,
    timeframe: "4h",
    currentPrice: lastPrice,
    dailyBtcBias: input.dailyBtcBias,
    mtfTrends,
    analysis: h4Analysis,
    derivatives: derivSummary,
    liveEntries,
    watchPlans,
    scenarioMap,
  });

  const familyCounts: Record<TradeSetupFamily, number> = {
    poi_rejection: 0,
    trend_pullback: 0,
    breakout_retest: 0,
  };
  for (const e of liveEntries) {
    const fam = e.setup.family ?? "poi_rejection";
    familyCounts[fam] += 1;
  }

  return {
    lastPrice,
    mtfTrends,
    liveEntries,
    watchPlans,
    scenarioMap,
    aiSnapshot,
    familyCounts,
  };
}
