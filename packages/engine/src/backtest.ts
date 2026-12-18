import { computeAtr } from "./atr.js";
import { detectStructureBreaks } from "./bosChoch.js";
import { detectBreakers } from "./breaker.js";
import { detectDisplacements } from "./displacement.js";
import { detectFvgs } from "./fvg.js";
import { detectIfvgs } from "./ifvg.js";
import { filterClosedHtfCandles } from "./htf.js";
import { detectInducements } from "./inducement.js";
import type { Timeframe } from "./index.js";
import { detectLiquidity } from "./liquidity.js";
import { detectOrderBlocks } from "./ob.js";
import { detectOrderFlow } from "./orderFlow.js";
import { detectPremiumDiscount } from "./premiumDiscount.js";
import {
  createIntlNyTimeResolver,
  detectSessions,
  type NyTimeResolver,
} from "./sessions.js";
import { detectSrZones } from "./sr.js";
import { detectMarketStructure } from "./structure.js";
import { detectSwings } from "./swings.js";
import {
  classifySetupGrade,
  detectTradeSetupsWithDiagnostics,
  type TradeSetupEngineInputs,
  type TradeSetupHtfInput,
} from "./tradeSetup.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
  type HistoricalOpenInterestPoint,
  type SetupGrade,
  type TradeConfirmEntryMode,
  type TradeCrowdingFilterMode,
  type TradeCrowdingOiMode,
  type TradeDirection,
  type TradeEntryMode,
  type TradeExitMode,
  type TradeHtfMode,
  type TradeRegimeFilterMode,
  type TradeSetup,
  type TradeSetupDerivativesContext,
  type TradeSetupFamily,
  type TradeSetupFunnel,
  type TradeSetupStatus,
  type TradeTriggerScope,
} from "./types.js";
import {
  getStrategyProfile,
  type StrategyProfileName,
} from "./profiles.js";

export const DEFAULT_FEE_RATE_PER_SIDE = 0.0004;
export const DEFAULT_SLIPPAGE_RATE_PER_SIDE = 0.0001;
export const DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE = 0.0003;
export const DEFAULT_STOP_SLIPPAGE_MULTIPLIER = 2.0;
export const DEFAULT_MIN_TRAIN_TRADES = 100;
export const DEFAULT_MIN_TEST_TRADES = 50;

export type SymbolClass = "major" | "alt";

export interface HistoricalFundingRate {
  readonly fundingTime: number; // unix seconds (UTC settlement time)
  readonly fundingRate: number; // signed decimal rate (e.g. 0.0001 = 0.01%)
}

export function classifySymbol(symbol?: string): SymbolClass {
  if (!symbol) return "major";
  const upper = symbol.trim().toUpperCase();
  if (upper.startsWith("BTC") || upper.startsWith("ETH")) {
    return "major";
  }
  return "alt";
}

export function getDefaultSlippageForSymbol(symbol?: string): number {
  return classifySymbol(symbol) === "major"
    ? DEFAULT_SLIPPAGE_RATE_PER_SIDE
    : DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE;
}

export function formatProfitFactor(
  pf: number | null | undefined,
  totalTrades?: number
): string {
  if (totalTrades === 0) return "0.00";
  if (pf === null || pf === undefined || !Number.isFinite(pf)) {
    return "n/a, no losses";
  }
  return pf.toFixed(2);
}

export interface BacktestParams {
  readonly symbol?: string;
  readonly strictMode?: boolean;
  readonly exitMode?: TradeExitMode;
  readonly triggerLookbackBars?: number;
  readonly htfMode: TradeHtfMode;
  readonly minRr: number;
  readonly entryMode: TradeEntryMode;
  readonly slAtrBuffer: number;
  readonly maxRiskAtr?: number;
  readonly minRiskPct?: number;
  readonly minScore?: number;
  readonly requireRejectionBody?: boolean;
  readonly requireKillZone: boolean;
  readonly dcaEnabled: boolean;
  readonly maxConcurrentTrades?: number;
  readonly shockGuard?: boolean;
  readonly useHybridConfluence?: boolean;
  readonly twoZoneSplit?: boolean;
  readonly fvgMaxMitigationPct?: number;
  readonly tpTradeThroughAtr?: number;
  readonly tpTradeThroughTick?: number;
  readonly confirmEntryMode?: TradeConfirmEntryMode;
  readonly minNetRr?: number;
  readonly triggerScope?: TradeTriggerScope;
  readonly minAtrPct?: number;
  readonly maxAtrPct?: number;
  readonly maxBarRangeAtr?: number;
  readonly trailRunnerOnSwing?: boolean;
  readonly excludeInternalSwingTargets?: boolean;
  readonly htfEmaPeriod?: number;
  readonly poiMaxAgeBars?: number;
  readonly fvgPoiMinAtr?: number;
  readonly maxConsecutiveLosses?: number;
  readonly lossCooldownBars?: number;
  readonly dailyLossLimitR?: number;
  readonly regimeFilter?: TradeRegimeFilterMode;
  readonly regimeAdxPeriod?: number;
  readonly regimeAdxMin?: number;
  readonly regimeAtrWindow?: number;
  readonly regimeAtrMinPct?: number;
  readonly families?: readonly TradeSetupFamily[];
  readonly useIfvgPoi?: boolean;
  readonly ifvgConfluenceScore?: number;
  readonly minRelVolume?: number;
  readonly vpConfluence?: boolean;
  readonly vpConfluenceScore?: number;
  readonly avoidLowVolumeNodeTp?: boolean;
  readonly partial1rBe?: boolean;
  readonly trailStructureAfterTp1?: boolean;
  readonly timeStopBars?: number;
  readonly shockBlackoutAtrMult?: number;
  readonly shockBlackoutBars?: number;
  readonly newsBlackoutWindowsUtc?: readonly number[];
  readonly newsBlackoutMinutes?: number;
  readonly crowdingFilter?: TradeCrowdingFilterMode;
  readonly crowdingFundingWindowDays?: number;
  readonly crowdingFundingHighPct?: number;
  readonly crowdingFundingLowPct?: number;
  readonly crowdingOiMode?: TradeCrowdingOiMode;
  readonly crowdingOiLookbackBars?: number;
  readonly openInterestHist?: readonly HistoricalOpenInterestPoint[];
  readonly feeRatePerSide?: number;
  readonly slippageRatePerSide?: number;
  readonly stopSlippageMultiplier?: number;
  readonly costMultiplier?: number;
  readonly fundingCostEnabled?: boolean;
  readonly fundingRates?: readonly HistoricalFundingRate[];
}

export interface EquityPoint {
  readonly time: number;
  readonly cumulativeR: number;
  readonly tradeR: number;
  readonly status: TradeSetupStatus;
  readonly direction: TradeDirection;
}

export interface DirectionMetrics {
  readonly trades: number;
  readonly wins: number;
  readonly losses: number;
  readonly winRate: number;
  readonly totalR: number;
  readonly avgR: number;
  readonly profitFactor: number | null;
}

export interface GradeMetrics {
  readonly count: number;
  readonly trades: number;
  readonly wins: number;
  readonly losses: number;
  readonly winRate: number;
  readonly totalR: number;
  readonly avgR: number;
  readonly netExpectancy: number;
  readonly profitFactor: number | null;
}

export interface MonthlyMetricsRow {
  readonly month: string; // YYYY-MM UTC
  readonly trades: number;
  readonly wins: number;
  readonly losses: number;
  readonly winRate: number;
  readonly totalR: number;
  readonly avgR: number;
  readonly profitFactor: number | null;
  readonly maxDrawdown: number;
}

export interface BacktestMetrics {
  readonly totalSignals: number;
  readonly totalTrades: number;
  readonly wins: number;
  readonly losses: number;
  readonly pending: number;
  readonly active: number;
  readonly tp1: number;
  readonly tp2: number;
  readonly openTp1Runners: number;
  readonly stopped: number;
  readonly expired: number;
  readonly winRate: number;
  readonly lossRate: number;
  readonly avgR: number;
  readonly avgWinR: number;
  readonly avgLossR: number;
  readonly expectancy: number;
  readonly profitFactor: number | null;
  readonly maxDrawdown: number;
  readonly longestLosingStreak: number;
  readonly top5ShareOfProfit: number;
  readonly totalR: number;
  readonly grossProfitR: number;
  readonly grossLossR: number;
  readonly byDirection: {
    readonly long: DirectionMetrics;
    readonly short: DirectionMetrics;
  };
  readonly byFamily: Readonly<Record<TradeSetupFamily, DirectionMetrics>>;
  readonly byGrade: Readonly<Record<SetupGrade, GradeMetrics>>;
  readonly byMonth: readonly MonthlyMetricsRow[];
}

export interface BacktestRunResult {
  readonly params: BacktestParams;
  readonly metrics: BacktestMetrics;
  readonly equityCurve: readonly EquityPoint[];
  readonly setups: readonly TradeSetup[];
  readonly funnel: TradeSetupFunnel;
}

export interface BacktestSweepRow {
  readonly params: BacktestParams;
  readonly metrics: BacktestMetrics;
}

export interface WalkForwardResult {
  readonly splitIndex: number;
  readonly splitTime: number;
  readonly trainCandleCount: number;
  readonly testCandleCount: number;
  readonly bestParams: BacktestParams;
  readonly trainMetrics: BacktestMetrics;
  readonly testMetrics: BacktestMetrics;
  readonly testEquityCurve: readonly EquityPoint[];
  readonly remainsProfitable: boolean;
  readonly meetsMinTrainTrades: boolean;
  readonly meetsMinTestTrades: boolean;
}

export interface RollingWalkForwardWindow {
  readonly windowIndex: number;
  readonly trainStartTime: number;
  readonly trainEndTime: number;
  readonly testStartTime: number;
  readonly testEndTime: number;
  readonly trainCandles: number;
  readonly testCandles: number;
  readonly bestParams: BacktestParams;
  readonly trainMetrics: BacktestMetrics;
  readonly testMetrics: BacktestMetrics;
  readonly isPositive: boolean;
  readonly meetsMinTrainTrades: boolean;
  readonly meetsMinTestTrades: boolean;
}

export interface RollingWalkForwardResult {
  readonly windows: readonly RollingWalkForwardWindow[];
  readonly pooledOosMetrics: BacktestMetrics;
  readonly pooledOosSetups: readonly TradeSetup[];
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly positiveWindowPct: number;
}

export interface HtfCandleSeriesInput {
  readonly htf: Timeframe;
  readonly candles: readonly Candle[];
}

export interface BacktestSuiteOptions {
  readonly symbol?: string;
  readonly profile?: StrategyProfileName;
  readonly baseConfig?: EngineConfig;
  readonly nyTimeResolver?: NyTimeResolver;
  readonly htfSeries?: readonly HtfCandleSeriesInput[];
  readonly baselineParams?: Partial<BacktestParams>;
  readonly minRrValues?: readonly number[];
  readonly entryModes?: readonly TradeEntryMode[];
  readonly slAtrBuffers?: readonly number[];
  readonly htfModes?: readonly TradeHtfMode[];
  readonly requireKillZoneOptions?: readonly boolean[];
  readonly dcaOptions?: readonly boolean[];
  readonly runWalkForward?: boolean;
  readonly rollingWindows?: number;
  readonly minTrainTrades?: number;
  readonly minTestTrades?: number;
  readonly fundingRates?: readonly HistoricalFundingRate[];
  readonly openInterestHist?: readonly HistoricalOpenInterestPoint[];
}

export interface BacktestSuiteResult {
  readonly profile: StrategyProfileName;
  readonly candleCount: number;
  readonly startTime: number | null;
  readonly endTime: number | null;
  readonly dcaOff: BacktestRunResult;
  readonly dcaOn: BacktestRunResult;
  readonly sweep: readonly BacktestSweepRow[];
  readonly walkForward: WalkForwardResult | null;
  readonly rollingWalkForward: RollingWalkForwardResult | null;
}

export interface PreparedBacktestContext {
  readonly candles: readonly Candle[];
  readonly inputs: TradeSetupEngineInputs;
  readonly htfInputs: readonly TradeSetupHtfInput[];
}

function buildMinimalHtfAnalysis(
  candles: readonly Candle[],
  config: EngineConfig,
  nyTimeResolver: NyTimeResolver
): AnalysisResult {
  const atr = computeAtr(candles, 14);
  const internalSwings = detectSwings(
    candles,
    config.internalSwingN,
    "internal"
  );
  const majorSwings = detectSwings(candles, config.majorSwingN, "major");
  const structure = detectMarketStructure(majorSwings);
  const internalBreaks = detectStructureBreaks(
    candles,
    internalSwings,
    "internal"
  );
  const majorBreaks = detectStructureBreaks(candles, majorSwings, "major");
  const srZones = detectSrZones(candles, majorSwings, atr, config);
  const fvgs = detectFvgs(candles, atr, config);
  const sessions = detectSessions(candles, nyTimeResolver);
  const lastCandle = candles[candles.length - 1];

  return {
    atr,
    swings: { internal: internalSwings, major: majorSwings },
    structure: { labels: structure.labels, trend: structure.trend },
    structureBreaks: {
      internal: internalBreaks.breaks,
      major: majorBreaks.breaks,
    },
    sweeps: {
      internal: internalBreaks.sweeps,
      major: majorBreaks.sweeps,
    },
    srZones,
    fvgs,
    ifvgs: [],
    orderBlocks: { internal: [], major: [] },
    breakers: { internal: [], major: [] },
    liquidity: { levels: [], sweeps: [] },
    premiumDiscount: [],
    sessions,
    displacements: [],
    inducements: [],
    tradeSetups: [],
    orderFlow: { deltas: [], absorptions: [], shocks: [] },
    volumeProfile: null,
    estimatedLiquidations: [],
    trendlines: [],
    lastClosedTime: lastCandle ? lastCandle.time : null,
  };
}

/**
 * Computes all upstream SMC/ICT stages once per candle slice so multi-parameter
 * sweeps evaluate setup combinations in milliseconds without redoing swing/OB/FVG work.
 */
export function prepareBacktestContext(
  candles: readonly Candle[],
  baseConfig: EngineConfig = DEFAULT_ENGINE_CONFIG,
  nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver(),
  htfSeries: readonly HtfCandleSeriesInput[] = [],
  derivatives?: TradeSetupDerivativesContext
): PreparedBacktestContext {
  const atr = computeAtr(candles, 14);
  const internalSwings = detectSwings(
    candles,
    baseConfig.internalSwingN,
    "internal"
  );
  const majorSwings = detectSwings(candles, baseConfig.majorSwingN, "major");
  const structure = detectMarketStructure(majorSwings);
  const internalBreaks = detectStructureBreaks(
    candles,
    internalSwings,
    "internal"
  );
  const majorBreaks = detectStructureBreaks(candles, majorSwings, "major");
  const fvgs = detectFvgs(candles, atr, baseConfig);
  const ifvgs = detectIfvgs(candles, fvgs);
  const internalObs = detectOrderBlocks(
    candles,
    internalBreaks.breaks,
    fvgs,
    baseConfig
  );
  const majorObs = detectOrderBlocks(
    candles,
    majorBreaks.breaks,
    fvgs,
    baseConfig
  );
  const internalBreakers = detectBreakers(
    candles,
    internalObs,
    internalBreaks.breaks
  );
  const majorBreakers = detectBreakers(
    candles,
    majorObs,
    majorBreaks.breaks
  );
  const liqSwings =
    baseConfig.liquidityScope === "internal" ? internalSwings : majorSwings;
  const liquidity = detectLiquidity(candles, liqSwings, atr, baseConfig);
  const premiumDiscount = detectPremiumDiscount(majorSwings);
  const sessions = detectSessions(candles, nyTimeResolver);
  const displacements = detectDisplacements(candles, atr, fvgs, baseConfig);
  const inducements = detectInducements(
    candles,
    majorBreaks.breaks,
    internalSwings
  );
  const srZones = detectSrZones(candles, majorSwings, atr, baseConfig);
  const orderFlow = detectOrderFlow(candles, atr, baseConfig);

  const lastCandle = candles[candles.length - 1];
  const htfInputs: TradeSetupHtfInput[] = [];
  if (lastCandle && htfSeries.length > 0) {
    for (const series of htfSeries) {
      const closedHtf = filterClosedHtfCandles(
        series.candles,
        series.htf,
        lastCandle.time
      );
      htfInputs.push({
        htf: series.htf,
        rawAnalysis:
          closedHtf.length > 0
            ? buildMinimalHtfAnalysis(closedHtf, baseConfig, nyTimeResolver)
            : null,
        candles: closedHtf,
      });
    }
  }

  return {
    candles,
    inputs: {
      candles,
      atr,
      majorSwings,
      internalSwings,
      structureLabels: structure.labels,
      majorBreaks: majorBreaks.breaks,
      internalBreaks: internalBreaks.breaks,
      majorSweeps: majorBreaks.sweeps,
      internalSweeps: internalBreaks.sweeps,
      fvgs,
      ifvgs,
      orderBlocks: [...internalObs, ...majorObs],
      breakers: [...internalBreakers, ...majorBreakers],
      liquidityLevels: liquidity.levels,
      liquiditySweeps: liquidity.sweeps,
      sessionLevels: sessions.levels,
      sessionSweeps: sessions.sweeps,
      killZones: sessions.killZones,
      inducements,
      premiumDiscount,
      displacements,
      srZones,
      orderFlow,
      ...(derivatives !== undefined ? { derivatives } : {}),
    },
    htfInputs,
  };
}

function isSetupClosedForMetrics(s: TradeSetup): boolean {
  if (s.isRunnerOpen) return false;
  if (s.status === "stopped" || s.status === "tp2") return true;
  if (s.status === "tp1") {
    return s.tp2 === null || s.resolvedAt !== undefined;
  }
  return false;
}

function computeProfitFactor(
  grossProfitR: number,
  grossLossR: number
): number | null {
  if (grossLossR > 0) return grossProfitR / grossLossR;
  if (grossProfitR > 0) return null;
  return 0;
}

export interface BacktestCostOptions {
  readonly symbol?: string;
  readonly feeRatePerSide?: number;
  readonly slippageRatePerSide?: number;
  readonly stopSlippageMultiplier?: number;
  readonly costMultiplier?: number;
  readonly fundingCostEnabled?: boolean;
  readonly fundingRates?: readonly HistoricalFundingRate[];
  readonly resolveSetupCosts?: (setup: TradeSetup) => BacktestCostOptions;
}

function lowerBoundFunding(
  rates: readonly HistoricalFundingRate[],
  timeSec: number
): number {
  let lo = 0;
  let hi = rates.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const item = rates[mid];
    if (item && item.fundingTime <= timeSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Computes net historical funding cost (positive = paid/deducted, negative = received)
 * in R-multiples across a filled trade's holding interval `(startSec, endSec]`.
 */
export function computeTradeFundingR(
  setup: TradeSetup,
  fundingRates: readonly HistoricalFundingRate[]
): number {
  if (
    fundingRates.length === 0 ||
    setup.risk <= 0 ||
    !Number.isFinite(setup.risk)
  ) {
    return 0;
  }
  const startSec = setup.filledAt ?? setup.formedAt;
  const endSec =
    setup.resolvedAt ??
    setup.stoppedAt ??
    setup.tp2At ??
    setup.tp1At ??
    startSec;
  if (endSec <= startSec) return 0;

  const initialWeight = setup.zone2Entry !== undefined ? 0.5 : 1.0;
  let positionFactor = initialWeight;
  for (const add of setup.dcaAdds) {
    positionFactor += add.sizeMultiplier;
  }

  const dirSign = setup.direction === "long" ? 1 : -1;
  const tp1SplitTime =
    setup.tp2 !== null && setup.tp1At !== undefined ? setup.tp1At : undefined;

  let idx = lowerBoundFunding(fundingRates, startSec);
  let totalFundingR = 0;
  while (idx < fundingRates.length) {
    const f = fundingRates[idx];
    if (!f || f.fundingTime > endSec) break;
    const heldFactor =
      tp1SplitTime !== undefined && f.fundingTime > tp1SplitTime
        ? 0.5 * positionFactor
        : positionFactor;
    totalFundingR +=
      (dirSign * f.fundingRate * setup.effectiveEntry * heldFactor) /
      setup.risk;
    idx += 1;
  }
  return totalFundingR;
}

/**
 * Computes net realized R (after round-trip fees, symbol-class & stop-exit slippage,
 * cost stress multiplier, and optional historical funding) for a closed trade setup,
 * returning null for open (`pending`, `active`, unresolved `tp1` runner) or `expired` setups.
 */
export function computeTradeNetR(
  setup: TradeSetup,
  costs: BacktestCostOptions = {}
): number | null {
  if (!isSetupClosedForMetrics(setup)) return null;

  let grossR: number;
  if (setup.status === "tp1") {
    grossR =
      setup.realizedR ?? (setup.tp2 === null ? setup.tp1Rr : 0.5 * setup.tp1Rr);
  } else if (setup.status === "tp2") {
    grossR =
      setup.realizedR ??
      0.5 * setup.tp1Rr + 0.5 * (setup.tp2Rr ?? setup.tp1Rr);
  } else {
    grossR = setup.realizedR ?? -1;
  }

  if (setup.risk <= 0 || !Number.isFinite(setup.risk)) return grossR;

  const mult = Math.max(0, costs.costMultiplier ?? 1);
  const feeRatePerSide =
    Math.max(0, costs.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE) * mult;
  const baseSlippage =
    Math.max(
      0,
      costs.slippageRatePerSide ?? getDefaultSlippageForSymbol(costs.symbol)
    ) * mult;
  const stopMult = Math.max(
    1,
    costs.stopSlippageMultiplier ??
      (costs.slippageRatePerSide !== undefined && costs.symbol === undefined
        ? 1
        : DEFAULT_STOP_SLIPPAGE_MULTIPLIER)
  );

  const entryCostRate = feeRatePerSide + baseSlippage;
  let exitSlippageRate = baseSlippage;
  if (setup.status === "stopped") {
    exitSlippageRate = baseSlippage * stopMult;
  } else if (
    setup.status === "tp1" &&
    (setup.tp2 !== null ||
      (setup.resolvedAt !== undefined && setup.resolvedAt !== setup.tp1At))
  ) {
    // 50% TP/1R limit exit + 50% BE/structural runner stop exit
    exitSlippageRate = 0.5 * baseSlippage + 0.5 * (baseSlippage * stopMult);
  }
  const exitCostRate = feeRatePerSide + exitSlippageRate;

  const initialWeight = setup.zone2Entry !== undefined ? 0.5 : 1.0;
  let positionFactor = initialWeight;
  for (const add of setup.dcaAdds) {
    positionFactor += add.sizeMultiplier;
  }

  const tradingCostR =
    ((entryCostRate + exitCostRate) * setup.effectiveEntry * positionFactor) /
    setup.risk;
  const fundingCostR =
    costs.fundingCostEnabled && costs.fundingRates
      ? computeTradeFundingR(setup, costs.fundingRates)
      : 0;

  return grossR - tradingCostR - fundingCostR;
}

function summarizeDirectionStats(
  items: readonly { readonly r: number }[]
): DirectionMetrics {
  let wins = 0;
  let losses = 0;
  let totalR = 0;
  let grossProfitR = 0;
  let grossLossR = 0;
  for (const item of items) {
    totalR += item.r;
    if (item.r > 0) {
      wins += 1;
      grossProfitR += item.r;
    } else {
      losses += 1;
      grossLossR += Math.abs(item.r);
    }
  }
  const trades = items.length;
  return {
    trades,
    wins,
    losses,
    winRate: trades > 0 ? wins / trades : 0,
    totalR,
    avgR: trades > 0 ? totalR / trades : 0,
    profitFactor: computeProfitFactor(grossProfitR, grossLossR),
  };
}

function summarizeGradeStats(
  items: readonly { readonly r: number }[]
): GradeMetrics {
  const base = summarizeDirectionStats(items);
  return {
    ...base,
    count: base.trades,
    netExpectancy: base.avgR,
  };
}

/**
 * Computes full backtest metrics and cumulative-R equity curve from closed trade setups,
 * keeping unresolved TP1 runners separate and deducting costs + optional funding.
 */
export function evaluateSetupsMetrics(
  setups: readonly TradeSetup[],
  costs: BacktestCostOptions = {}
): {
  readonly metrics: BacktestMetrics;
  readonly equityCurve: readonly EquityPoint[];
} {
  let pending = 0;
  let active = 0;
  let tp1 = 0;
  let tp2 = 0;
  let openTp1Runners = 0;
  let stopped = 0;
  let expired = 0;

  const resolvedSetups: {
    readonly time: number;
    readonly r: number;
    readonly status: TradeSetupStatus;
    readonly direction: TradeDirection;
    readonly family: TradeSetupFamily;
    readonly grade: SetupGrade;
  }[] = [];

  for (const s of setups) {
    const fam: TradeSetupFamily = s.family ?? "poi_rejection";
    const grade = classifySetupGrade(s);
    const resolvedCosts = costs.resolveSetupCosts
      ? { ...costs, ...costs.resolveSetupCosts(s) }
      : costs;
    if (s.status === "pending") {
      pending += 1;
    } else if (s.status === "active") {
      active += 1;
    } else if (s.status === "tp1") {
      if (!isSetupClosedForMetrics(s)) {
        openTp1Runners += 1;
      } else {
        tp1 += 1;
        resolvedSetups.push({
          time: s.resolvedAt ?? s.tp1At ?? s.formedAt,
          r: computeTradeNetR(s, resolvedCosts) ?? 0,
          status: s.status,
          direction: s.direction,
          family: fam,
          grade,
        });
      }
    } else if (s.status === "tp2") {
      tp2 += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.tp2At ?? s.formedAt,
        r: computeTradeNetR(s, resolvedCosts) ?? 0,
        status: s.status,
        direction: s.direction,
        family: fam,
        grade,
      });
    } else if (s.status === "stopped") {
      stopped += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.stoppedAt ?? s.formedAt,
        r: computeTradeNetR(s, resolvedCosts) ?? -1,
        status: s.status,
        direction: s.direction,
        family: fam,
        grade,
      });
    } else {
      expired += 1;
    }
  }

  resolvedSetups.sort((a, b) => a.time - b.time);

  let cumulativeR = 0;
  let peakR = 0;
  let maxDrawdown = 0;
  let grossProfitR = 0;
  let grossLossR = 0;
  let wins = 0;
  let losses = 0;
  let currentLosingStreak = 0;
  let longestLosingStreak = 0;
  const positiveRs: number[] = [];
  const longItems: { readonly r: number }[] = [];
  const shortItems: { readonly r: number }[] = [];
  const poiRejectionItems: { readonly r: number }[] = [];
  const trendPullbackItems: { readonly r: number }[] = [];
  const breakoutRetestItems: { readonly r: number }[] = [];
  const gradeAPlusItems: { readonly r: number }[] = [];
  const gradeAItems: { readonly r: number }[] = [];
  const gradeBItems: { readonly r: number }[] = [];
  const monthMap = new Map<string, { readonly r: number }[]>();
  const equityCurve: EquityPoint[] = [];

  for (const item of resolvedSetups) {
    if (item.r > 0) {
      wins += 1;
      grossProfitR += item.r;
      positiveRs.push(item.r);
      currentLosingStreak = 0;
    } else {
      losses += 1;
      grossLossR += Math.abs(item.r);
      currentLosingStreak += 1;
      if (currentLosingStreak > longestLosingStreak) {
        longestLosingStreak = currentLosingStreak;
      }
    }

    if (item.direction === "long") longItems.push(item);
    else shortItems.push(item);

    if (item.family === "trend_pullback") trendPullbackItems.push(item);
    else if (item.family === "breakout_retest") breakoutRetestItems.push(item);
    else poiRejectionItems.push(item);

    if (item.grade === "A+") gradeAPlusItems.push(item);
    else if (item.grade === "A") gradeAItems.push(item);
    else gradeBItems.push(item);

    const monthKey = new Date(item.time * 1000).toISOString().slice(0, 7);
    const mBucket = monthMap.get(monthKey);
    if (mBucket) mBucket.push(item);
    else monthMap.set(monthKey, [item]);

    cumulativeR += item.r;
    if (cumulativeR > peakR) {
      peakR = cumulativeR;
    }
    const dd = peakR - cumulativeR;
    if (dd > maxDrawdown) {
      maxDrawdown = dd;
    }
    equityCurve.push({
      time: item.time,
      cumulativeR,
      tradeR: item.r,
      status: item.status,
      direction: item.direction,
    });
  }

  const totalTrades = wins + losses;
  const winRate = totalTrades > 0 ? wins / totalTrades : 0;
  const lossRate = totalTrades > 0 ? losses / totalTrades : 0;
  const avgR = totalTrades > 0 ? cumulativeR / totalTrades : 0;
  const avgWinR = wins > 0 ? grossProfitR / wins : 0;
  const avgLossR = losses > 0 ? -(grossLossR / losses) : 0;
  const profitFactor = computeProfitFactor(grossProfitR, grossLossR);

  positiveRs.sort((a, b) => b - a);
  let top5Sum = 0;
  for (let i = 0; i < Math.min(5, positiveRs.length); i++) {
    top5Sum += positiveRs[i] ?? 0;
  }
  const top5ShareOfProfit = grossProfitR > 0 ? top5Sum / grossProfitR : 0;

  const byMonth: MonthlyMetricsRow[] = [...monthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, mItems]) => {
      const d = summarizeDirectionStats(mItems);
      let mCum = 0;
      let mPeak = 0;
      let mDd = 0;
      for (const it of mItems) {
        mCum += it.r;
        if (mCum > mPeak) mPeak = mCum;
        const localDd = mPeak - mCum;
        if (localDd > mDd) mDd = localDd;
      }
      return {
        month,
        trades: d.trades,
        wins: d.wins,
        losses: d.losses,
        winRate: d.winRate,
        totalR: d.totalR,
        avgR: d.avgR,
        profitFactor: d.profitFactor,
        maxDrawdown: mDd,
      };
    });

  return {
    metrics: {
      totalSignals: setups.length,
      totalTrades,
      wins,
      losses,
      pending,
      active,
      tp1,
      tp2,
      openTp1Runners,
      stopped,
      expired,
      winRate,
      lossRate,
      avgR,
      avgWinR,
      avgLossR,
      expectancy: avgR,
      profitFactor,
      maxDrawdown,
      longestLosingStreak,
      top5ShareOfProfit,
      totalR: cumulativeR,
      grossProfitR,
      grossLossR,
      byDirection: {
        long: summarizeDirectionStats(longItems),
        short: summarizeDirectionStats(shortItems),
      },
      byFamily: {
        poi_rejection: summarizeDirectionStats(poiRejectionItems),
        trend_pullback: summarizeDirectionStats(trendPullbackItems),
        breakout_retest: summarizeDirectionStats(breakoutRetestItems),
      },
      byGrade: {
        "A+": summarizeGradeStats(gradeAPlusItems),
        A: summarizeGradeStats(gradeAItems),
        B: summarizeGradeStats(gradeBItems),
      },
      byMonth,
    },
    equityCurve,
  };
}

export function evaluateBacktestParams(
  context: PreparedBacktestContext,
  params: BacktestParams
): BacktestRunResult {
  const effectiveHtfMode: TradeHtfMode = params.htfMode;
  const mergedFundingRates =
    params.fundingRates ?? context.inputs.derivatives?.fundingRates;
  const mergedOpenInterest =
    params.openInterestHist ?? context.inputs.derivatives?.openInterestHist;
  const crowdingDerivatives: TradeSetupDerivativesContext | undefined =
    mergedFundingRates !== undefined || mergedOpenInterest !== undefined
      ? {
          ...(mergedFundingRates !== undefined
            ? { fundingRates: mergedFundingRates }
            : {}),
          ...(mergedOpenInterest !== undefined
            ? { openInterestHist: mergedOpenInterest }
            : {}),
        }
      : undefined;
  const detection = detectTradeSetupsWithDiagnostics(context.inputs, {
    setupStrictMode: params.strictMode,
    setupExitMode: params.exitMode,
    triggerLookbackBars: params.triggerLookbackBars,
    setupHtfMode: effectiveHtfMode,
    setupEntryMode: params.entryMode,
    setupMinRr: params.minRr,
    setupSlAtrBuffer: params.slAtrBuffer,
    setupMaxRiskAtr: params.maxRiskAtr,
    setupMinRiskPct: params.minRiskPct,
    setupMinScore: params.minScore,
    setupRequireRejectionBody: params.requireRejectionBody,
    setupRequireKillZone: params.requireKillZone,
    setupDcaEnabled: params.dcaEnabled,
    setupMaxConcurrentTrades: params.maxConcurrentTrades ?? 1,
    setupShockGuard: params.shockGuard,
    setupUseHybridConfluence: params.useHybridConfluence,
    setupTwoZoneSplit: params.twoZoneSplit,
    setupFvgMaxMitigationPct: params.fvgMaxMitigationPct,
    setupTpTradeThroughAtr: params.tpTradeThroughAtr,
    setupTpTradeThroughTick: params.tpTradeThroughTick,
    setupConfirmEntryMode: params.confirmEntryMode,
    setupMinNetRr: params.minNetRr,
    setupCostRatePerSide:
      (params.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE) +
      (params.slippageRatePerSide ?? getDefaultSlippageForSymbol(params.symbol)),
    setupTriggerScope: params.triggerScope,
    setupMinAtrPct: params.minAtrPct,
    setupMaxAtrPct: params.maxAtrPct,
    setupMaxBarRangeAtr: params.maxBarRangeAtr,
    setupTrailRunnerOnSwing: params.trailRunnerOnSwing,
    setupExcludeInternalSwingTargets: params.excludeInternalSwingTargets,
    setupHtfEmaPeriod: params.htfEmaPeriod,
    setupPoiMaxAgeBars: params.poiMaxAgeBars,
    setupFvgPoiMinAtr: params.fvgPoiMinAtr,
    setupMaxConsecutiveLosses: params.maxConsecutiveLosses,
    setupLossCooldownBars: params.lossCooldownBars,
    setupDailyLossLimitR: params.dailyLossLimitR,
    setupRegimeFilter: params.regimeFilter,
    setupRegimeAdxPeriod: params.regimeAdxPeriod,
    setupRegimeAdxMin: params.regimeAdxMin,
    setupRegimeAtrWindow: params.regimeAtrWindow,
    setupRegimeAtrMinPct: params.regimeAtrMinPct,
    setupFamilies: params.families,
    setupUseIfvgPoi: params.useIfvgPoi,
    setupIfvgConfluenceScore: params.ifvgConfluenceScore,
    setupMinRelVolume: params.minRelVolume,
    setupVpConfluence: params.vpConfluence,
    setupVpConfluenceScore: params.vpConfluenceScore,
    setupAvoidLowVolumeNodeTp: params.avoidLowVolumeNodeTp,
    setupPartial1rBe: params.partial1rBe,
    setupTrailStructureAfterTp1: params.trailStructureAfterTp1,
    setupTimeStopBars: params.timeStopBars,
    setupShockBlackoutAtrMult: params.shockBlackoutAtrMult,
    setupShockBlackoutBars: params.shockBlackoutBars,
    newsBlackoutWindowsUtc: params.newsBlackoutWindowsUtc,
    newsBlackoutMinutes: params.newsBlackoutMinutes,
    setupCrowdingFilter: params.crowdingFilter,
    setupCrowdingFundingWindowDays: params.crowdingFundingWindowDays,
    setupCrowdingFundingHighPct: params.crowdingFundingHighPct,
    setupCrowdingFundingLowPct: params.crowdingFundingLowPct,
    setupCrowdingOiMode: params.crowdingOiMode,
    setupCrowdingOiLookbackBars: params.crowdingOiLookbackBars,
    ...(crowdingDerivatives !== undefined
      ? { derivatives: crowdingDerivatives }
      : {}),
    htfContext: {
      overlays: context.htfInputs,
      enabled: context.htfInputs.length > 0,
      mode: effectiveHtfMode,
    },
  });
  const setups = detection.setups;
  const funnel = detection.funnel;
  const { metrics, equityCurve } = evaluateSetupsMetrics(setups, {
    symbol: params.symbol,
    feeRatePerSide: params.feeRatePerSide,
    slippageRatePerSide: params.slippageRatePerSide,
    stopSlippageMultiplier:
      params.stopSlippageMultiplier ?? DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier: params.costMultiplier,
    fundingCostEnabled: params.fundingCostEnabled,
    fundingRates: params.fundingRates,
  });
  return {
    params,
    metrics,
    equityCurve,
    setups,
    funnel,
  };
}

/**
 * Runs a single headless backtest for one parameter set over historical candles.
 */
export function runBacktest(
  candles: readonly Candle[],
  params: Partial<BacktestParams> = {},
  baseConfig: EngineConfig = DEFAULT_ENGINE_CONFIG,
  nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver(),
  htfSeries: readonly HtfCandleSeriesInput[] = []
): BacktestRunResult {
  const effectiveHtfMode: TradeHtfMode =
    params.htfMode ?? baseConfig.setupHtfMode;
  const resolved: BacktestParams = {
    ...(params.symbol !== undefined ? { symbol: params.symbol } : {}),
    strictMode: params.strictMode ?? baseConfig.setupStrictMode,
    exitMode: params.exitMode ?? baseConfig.setupExitMode,
    triggerLookbackBars:
      params.triggerLookbackBars ?? baseConfig.triggerLookbackBars,
    htfMode: effectiveHtfMode,
    minRr: params.minRr ?? baseConfig.setupMinRr,
    entryMode: params.entryMode ?? baseConfig.setupEntryMode,
    slAtrBuffer: params.slAtrBuffer ?? baseConfig.setupSlAtrBuffer,
    maxRiskAtr: params.maxRiskAtr ?? baseConfig.setupMaxRiskAtr,
    minRiskPct: params.minRiskPct ?? baseConfig.setupMinRiskPct,
    minScore: params.minScore ?? baseConfig.setupMinScore,
    requireRejectionBody:
      params.requireRejectionBody ?? baseConfig.setupRequireRejectionBody,
    requireKillZone: params.requireKillZone ?? baseConfig.setupRequireKillZone,
    dcaEnabled: params.dcaEnabled ?? baseConfig.setupDcaEnabled,
    maxConcurrentTrades:
      params.maxConcurrentTrades ?? baseConfig.setupMaxConcurrentTrades,
    shockGuard: params.shockGuard ?? baseConfig.setupShockGuard,
    useHybridConfluence:
      params.useHybridConfluence ?? baseConfig.setupUseHybridConfluence,
    twoZoneSplit: params.twoZoneSplit ?? baseConfig.setupTwoZoneSplit,
    fvgMaxMitigationPct:
      params.fvgMaxMitigationPct ?? baseConfig.setupFvgMaxMitigationPct,
    tpTradeThroughAtr:
      params.tpTradeThroughAtr ?? baseConfig.setupTpTradeThroughAtr,
    tpTradeThroughTick:
      params.tpTradeThroughTick ?? baseConfig.setupTpTradeThroughTick,
    confirmEntryMode:
      params.confirmEntryMode ?? baseConfig.setupConfirmEntryMode,
    minNetRr: params.minNetRr ?? baseConfig.setupMinNetRr,
    triggerScope: params.triggerScope ?? baseConfig.setupTriggerScope,
    minAtrPct: params.minAtrPct ?? baseConfig.setupMinAtrPct,
    maxAtrPct: params.maxAtrPct ?? baseConfig.setupMaxAtrPct,
    maxBarRangeAtr:
      params.maxBarRangeAtr ?? baseConfig.setupMaxBarRangeAtr,
    trailRunnerOnSwing:
      params.trailRunnerOnSwing ?? baseConfig.setupTrailRunnerOnSwing,
    excludeInternalSwingTargets:
      params.excludeInternalSwingTargets ??
      baseConfig.setupExcludeInternalSwingTargets,
    htfEmaPeriod: params.htfEmaPeriod ?? baseConfig.setupHtfEmaPeriod,
    poiMaxAgeBars: params.poiMaxAgeBars ?? baseConfig.setupPoiMaxAgeBars,
    fvgPoiMinAtr: params.fvgPoiMinAtr ?? baseConfig.setupFvgPoiMinAtr,
    maxConsecutiveLosses:
      params.maxConsecutiveLosses ?? baseConfig.setupMaxConsecutiveLosses,
    lossCooldownBars:
      params.lossCooldownBars ?? baseConfig.setupLossCooldownBars,
    dailyLossLimitR:
      params.dailyLossLimitR ?? baseConfig.setupDailyLossLimitR,
    regimeFilter: params.regimeFilter ?? baseConfig.setupRegimeFilter,
    regimeAdxPeriod:
      params.regimeAdxPeriod ?? baseConfig.setupRegimeAdxPeriod,
    regimeAdxMin: params.regimeAdxMin ?? baseConfig.setupRegimeAdxMin,
    regimeAtrWindow:
      params.regimeAtrWindow ?? baseConfig.setupRegimeAtrWindow,
    regimeAtrMinPct:
      params.regimeAtrMinPct ?? baseConfig.setupRegimeAtrMinPct,
    families: params.families ?? baseConfig.setupFamilies,
    useIfvgPoi: params.useIfvgPoi ?? baseConfig.setupUseIfvgPoi,
    ifvgConfluenceScore:
      params.ifvgConfluenceScore ?? baseConfig.setupIfvgConfluenceScore,
    minRelVolume: params.minRelVolume ?? baseConfig.setupMinRelVolume,
    vpConfluence: params.vpConfluence ?? baseConfig.setupVpConfluence,
    vpConfluenceScore:
      params.vpConfluenceScore ?? baseConfig.setupVpConfluenceScore,
    avoidLowVolumeNodeTp:
      params.avoidLowVolumeNodeTp ?? baseConfig.setupAvoidLowVolumeNodeTp,
    partial1rBe: params.partial1rBe ?? baseConfig.setupPartial1rBe,
    trailStructureAfterTp1:
      params.trailStructureAfterTp1 ?? baseConfig.setupTrailStructureAfterTp1,
    timeStopBars: params.timeStopBars ?? baseConfig.setupTimeStopBars,
    shockBlackoutAtrMult:
      params.shockBlackoutAtrMult ?? baseConfig.setupShockBlackoutAtrMult,
    shockBlackoutBars:
      params.shockBlackoutBars ?? baseConfig.setupShockBlackoutBars,
    newsBlackoutWindowsUtc:
      params.newsBlackoutWindowsUtc ?? baseConfig.newsBlackoutWindowsUtc,
    newsBlackoutMinutes:
      params.newsBlackoutMinutes ?? baseConfig.newsBlackoutMinutes,
    crowdingFilter: params.crowdingFilter ?? baseConfig.setupCrowdingFilter,
    crowdingFundingWindowDays:
      params.crowdingFundingWindowDays ??
      baseConfig.setupCrowdingFundingWindowDays,
    crowdingFundingHighPct:
      params.crowdingFundingHighPct ?? baseConfig.setupCrowdingFundingHighPct,
    crowdingFundingLowPct:
      params.crowdingFundingLowPct ?? baseConfig.setupCrowdingFundingLowPct,
    crowdingOiMode: params.crowdingOiMode ?? baseConfig.setupCrowdingOiMode,
    crowdingOiLookbackBars:
      params.crowdingOiLookbackBars ?? baseConfig.setupCrowdingOiLookbackBars,
    ...(params.openInterestHist !== undefined
      ? { openInterestHist: params.openInterestHist }
      : {}),
    feeRatePerSide: params.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide:
      params.slippageRatePerSide ?? getDefaultSlippageForSymbol(params.symbol),
    stopSlippageMultiplier:
      params.stopSlippageMultiplier ?? DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier: params.costMultiplier ?? 1,
    fundingCostEnabled: params.fundingCostEnabled ?? false,
    ...(params.fundingRates !== undefined
      ? { fundingRates: params.fundingRates }
      : {}),
  };
  const ctx = prepareBacktestContext(
    candles,
    baseConfig,
    nyTimeResolver,
    htfSeries
  );
  return evaluateBacktestParams(ctx, resolved);
}

function uniqueSortedNumbers(
  values: readonly number[] | undefined,
  fallback: readonly number[]
): number[] {
  const src = values && values.length > 0 ? values : fallback;
  return [...new Set(src.filter((n) => Number.isFinite(n)))].sort(
    (a, b) => a - b
  );
}

function uniqueValues<T>(
  values: readonly T[] | undefined,
  fallback: readonly T[]
): T[] {
  const src = values && values.length > 0 ? values : fallback;
  return [...new Set(src)];
}

function buildSweepGrid(
  options: BacktestSuiteOptions,
  baseConfig: EngineConfig
): BacktestParams[] {
  const minRrs = uniqueSortedNumbers(options.minRrValues, [baseConfig.setupMinRr]);
  const entryModes = uniqueValues<TradeEntryMode>(options.entryModes, [
    baseConfig.setupEntryMode,
  ]);
  const slBuffers = uniqueSortedNumbers(options.slAtrBuffers, [
    baseConfig.setupSlAtrBuffer,
  ]);
  const htfModes = uniqueValues<TradeHtfMode>(options.htfModes, [
    options.baselineParams?.htfMode ?? baseConfig.setupHtfMode,
  ]);
  const kzFlags = uniqueValues(options.requireKillZoneOptions, [
    baseConfig.setupRequireKillZone,
  ]);
  const dcaFlags = uniqueValues(options.dcaOptions, [baseConfig.setupDcaEnabled]);
  const strictMode =
    options.baselineParams?.strictMode ?? baseConfig.setupStrictMode;
  const exitMode =
    options.baselineParams?.exitMode ?? baseConfig.setupExitMode;
  const triggerLookbackBars =
    options.baselineParams?.triggerLookbackBars ??
    baseConfig.triggerLookbackBars;
  const maxRiskAtr =
    options.baselineParams?.maxRiskAtr ?? baseConfig.setupMaxRiskAtr;
  const minRiskPct =
    options.baselineParams?.minRiskPct ?? baseConfig.setupMinRiskPct;
  const minScore =
    options.baselineParams?.minScore ?? baseConfig.setupMinScore;
  const requireRejectionBody =
    options.baselineParams?.requireRejectionBody ??
    baseConfig.setupRequireRejectionBody;
  const shockGuard =
    options.baselineParams?.shockGuard ?? baseConfig.setupShockGuard;
  const useHybridConfluence =
    options.baselineParams?.useHybridConfluence ??
    baseConfig.setupUseHybridConfluence;
  const twoZoneSplit =
    options.baselineParams?.twoZoneSplit ?? baseConfig.setupTwoZoneSplit;
  const fvgMaxMitigationPct =
    options.baselineParams?.fvgMaxMitigationPct ??
    baseConfig.setupFvgMaxMitigationPct;
  const tpTradeThroughAtr =
    options.baselineParams?.tpTradeThroughAtr ??
    baseConfig.setupTpTradeThroughAtr;
  const tpTradeThroughTick =
    options.baselineParams?.tpTradeThroughTick ??
    baseConfig.setupTpTradeThroughTick;
  const confirmEntryMode =
    options.baselineParams?.confirmEntryMode ??
    baseConfig.setupConfirmEntryMode;
  const minNetRr =
    options.baselineParams?.minNetRr ?? baseConfig.setupMinNetRr;
  const triggerScope =
    options.baselineParams?.triggerScope ?? baseConfig.setupTriggerScope;
  const minAtrPct =
    options.baselineParams?.minAtrPct ?? baseConfig.setupMinAtrPct;
  const maxAtrPct =
    options.baselineParams?.maxAtrPct ?? baseConfig.setupMaxAtrPct;
  const maxBarRangeAtr =
    options.baselineParams?.maxBarRangeAtr ?? baseConfig.setupMaxBarRangeAtr;
  const trailRunnerOnSwing =
    options.baselineParams?.trailRunnerOnSwing ??
    baseConfig.setupTrailRunnerOnSwing;
  const excludeInternalSwingTargets =
    options.baselineParams?.excludeInternalSwingTargets ??
    baseConfig.setupExcludeInternalSwingTargets;
  const htfEmaPeriod =
    options.baselineParams?.htfEmaPeriod ?? baseConfig.setupHtfEmaPeriod;
  const poiMaxAgeBars =
    options.baselineParams?.poiMaxAgeBars ?? baseConfig.setupPoiMaxAgeBars;
  const fvgPoiMinAtr =
    options.baselineParams?.fvgPoiMinAtr ?? baseConfig.setupFvgPoiMinAtr;
  const maxConsecutiveLosses =
    options.baselineParams?.maxConsecutiveLosses ??
    baseConfig.setupMaxConsecutiveLosses;
  const lossCooldownBars =
    options.baselineParams?.lossCooldownBars ??
    baseConfig.setupLossCooldownBars;
  const dailyLossLimitR =
    options.baselineParams?.dailyLossLimitR ??
    baseConfig.setupDailyLossLimitR;
  const minRelVolume =
    options.baselineParams?.minRelVolume ?? baseConfig.setupMinRelVolume;
  const vpConfluence =
    options.baselineParams?.vpConfluence ?? baseConfig.setupVpConfluence;
  const vpConfluenceScore =
    options.baselineParams?.vpConfluenceScore ??
    baseConfig.setupVpConfluenceScore;
  const avoidLowVolumeNodeTp =
    options.baselineParams?.avoidLowVolumeNodeTp ??
    baseConfig.setupAvoidLowVolumeNodeTp;
  const partial1rBe =
    options.baselineParams?.partial1rBe ?? baseConfig.setupPartial1rBe;
  const trailStructureAfterTp1 =
    options.baselineParams?.trailStructureAfterTp1 ??
    baseConfig.setupTrailStructureAfterTp1;
  const timeStopBars =
    options.baselineParams?.timeStopBars ?? baseConfig.setupTimeStopBars;
  const shockBlackoutAtrMult =
    options.baselineParams?.shockBlackoutAtrMult ??
    baseConfig.setupShockBlackoutAtrMult;
  const shockBlackoutBars =
    options.baselineParams?.shockBlackoutBars ??
    baseConfig.setupShockBlackoutBars;
  const newsBlackoutWindowsUtc =
    options.baselineParams?.newsBlackoutWindowsUtc ??
    baseConfig.newsBlackoutWindowsUtc;
  const newsBlackoutMinutes =
    options.baselineParams?.newsBlackoutMinutes ??
    baseConfig.newsBlackoutMinutes;
  const crowdingFilter =
    options.baselineParams?.crowdingFilter ?? baseConfig.setupCrowdingFilter;
  const crowdingFundingWindowDays =
    options.baselineParams?.crowdingFundingWindowDays ??
    baseConfig.setupCrowdingFundingWindowDays;
  const crowdingFundingHighPct =
    options.baselineParams?.crowdingFundingHighPct ??
    baseConfig.setupCrowdingFundingHighPct;
  const crowdingFundingLowPct =
    options.baselineParams?.crowdingFundingLowPct ??
    baseConfig.setupCrowdingFundingLowPct;
  const crowdingOiMode =
    options.baselineParams?.crowdingOiMode ?? baseConfig.setupCrowdingOiMode;
  const crowdingOiLookbackBars =
    options.baselineParams?.crowdingOiLookbackBars ??
    baseConfig.setupCrowdingOiLookbackBars;
  const openInterestHist = options.baselineParams?.openInterestHist;
  const feeRatePerSide =
    options.baselineParams?.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE;
  const slippageRatePerSide =
    options.baselineParams?.slippageRatePerSide ??
    getDefaultSlippageForSymbol(options.symbol);
  const stopSlippageMultiplier =
    options.baselineParams?.stopSlippageMultiplier ??
    DEFAULT_STOP_SLIPPAGE_MULTIPLIER;
  const costMultiplier = options.baselineParams?.costMultiplier ?? 1;
  const fundingCostEnabled =
    options.baselineParams?.fundingCostEnabled ?? false;
  const fundingRates =
    options.baselineParams?.fundingRates ?? options.fundingRates;

  const grid: BacktestParams[] = [];
  for (const minRr of minRrs) {
    for (const entryMode of entryModes) {
      for (const slAtrBuffer of slBuffers) {
        for (const htfMode of htfModes) {
          for (const requireKillZone of kzFlags) {
            for (const dcaEnabled of dcaFlags) {
              grid.push({
                ...(options.symbol !== undefined
                  ? { symbol: options.symbol }
                  : {}),
                strictMode,
                exitMode,
                triggerLookbackBars,
                htfMode,
                minRr,
                entryMode,
                slAtrBuffer,
                maxRiskAtr,
                minRiskPct,
                minScore,
                requireRejectionBody,
                requireKillZone,
                dcaEnabled,
                shockGuard,
                useHybridConfluence,
                twoZoneSplit,
                fvgMaxMitigationPct,
                tpTradeThroughAtr,
                tpTradeThroughTick,
                confirmEntryMode,
                minNetRr,
                triggerScope,
                minAtrPct,
                maxAtrPct,
                maxBarRangeAtr,
                trailRunnerOnSwing,
                excludeInternalSwingTargets,
                htfEmaPeriod,
                poiMaxAgeBars,
                fvgPoiMinAtr,
                maxConsecutiveLosses,
                lossCooldownBars,
                dailyLossLimitR,
                minRelVolume,
                vpConfluence,
                vpConfluenceScore,
                avoidLowVolumeNodeTp,
                partial1rBe,
                trailStructureAfterTp1,
                timeStopBars,
                shockBlackoutAtrMult,
                shockBlackoutBars,
                newsBlackoutWindowsUtc,
                newsBlackoutMinutes,
                crowdingFilter,
                crowdingFundingWindowDays,
                crowdingFundingHighPct,
                crowdingFundingLowPct,
                crowdingOiMode,
                crowdingOiLookbackBars,
                ...(openInterestHist !== undefined ? { openInterestHist } : {}),
                feeRatePerSide,
                slippageRatePerSide,
                stopSlippageMultiplier,
                costMultiplier,
                fundingCostEnabled,
                ...(fundingRates !== undefined ? { fundingRates } : {}),
              });
            }
          }
        }
      }
    }
  }
  return grid;
}

function compareRowsByNetExpectancy(
  a: BacktestSweepRow,
  b: BacktestSweepRow
): number {
  if (Math.abs(b.metrics.expectancy - a.metrics.expectancy) > 1e-12) {
    return b.metrics.expectancy - a.metrics.expectancy;
  }
  if (Math.abs(a.metrics.maxDrawdown - b.metrics.maxDrawdown) > 1e-12) {
    return a.metrics.maxDrawdown - b.metrics.maxDrawdown;
  }
  return b.metrics.totalTrades - a.metrics.totalTrades;
}

export function pickBestTrainRow(
  rows: readonly BacktestSweepRow[],
  minTrainTrades = DEFAULT_MIN_TRAIN_TRADES
): BacktestSweepRow | null {
  if (rows.length === 0) return null;
  const withEnoughTrades = rows.filter(
    (r) => r.metrics.totalTrades >= minTrainTrades
  );
  const withAnyTrades = rows.filter((r) => r.metrics.totalTrades > 0);
  const pool =
    withEnoughTrades.length > 0
      ? withEnoughTrades
      : withAnyTrades.length > 0
        ? withAnyTrades
        : rows;

  const sorted = [...pool].sort(compareRowsByNetExpectancy);
  return sorted[0] ?? null;
}

export interface RollingWalkForwardOptions {
  readonly symbol?: string;
  readonly profile?: StrategyProfileName;
  readonly baseConfig?: EngineConfig;
  readonly nyTimeResolver?: NyTimeResolver;
  readonly htfSeries?: readonly HtfCandleSeriesInput[];
  readonly paramGrid?: readonly BacktestParams[];
  readonly baselineParams?: Partial<BacktestParams>;
  readonly windowCount?: number;
  readonly minTrainTrades?: number;
  readonly minTestTrades?: number;
  readonly fundingRates?: readonly HistoricalFundingRate[];
  readonly openInterestHist?: readonly HistoricalOpenInterestPoint[];
}

/**
 * Evaluates a sliding rolling walk-forward across `windowCount` (default 6)
 * disjoint OOS test windows covering the final 60% of historical bars (each window
 * uses a sliding 40% train window strictly before the OOS test window, selecting
 * parameters on train only by net expectancy).
 */
export function evaluateRollingWalkForward(
  candles: readonly Candle[],
  options: RollingWalkForwardOptions = {}
): RollingWalkForwardResult | null {
  const windowCount = Math.max(2, Math.floor(options.windowCount ?? 6));
  if (candles.length < 120) return null;

  const resolvedProfile = getStrategyProfile(options.profile);
  const baseConfig = options.baseConfig ?? resolvedProfile.config;
  const nyResolver = options.nyTimeResolver ?? createIntlNyTimeResolver();
  const htfSeries = options.htfSeries ?? [];
  const minTrainTrades = Math.max(
    1,
    Math.floor(options.minTrainTrades ?? DEFAULT_MIN_TRAIN_TRADES)
  );
  const minTestTrades = Math.max(
    1,
    Math.floor(options.minTestTrades ?? DEFAULT_MIN_TEST_TRADES)
  );
  const fundingRates =
    options.baselineParams?.fundingRates ?? options.fundingRates;
  const openInterestHist =
    options.baselineParams?.openInterestHist ?? options.openInterestHist;
  const wfDerivatives: TradeSetupDerivativesContext | undefined =
    fundingRates !== undefined || openInterestHist !== undefined
      ? {
          ...(fundingRates !== undefined ? { fundingRates } : {}),
          ...(openInterestHist !== undefined ? { openInterestHist } : {}),
        }
      : undefined;

  const grid: readonly BacktestParams[] =
    options.paramGrid && options.paramGrid.length > 0
      ? options.paramGrid
      : [
          {
            ...(options.symbol !== undefined ? { symbol: options.symbol } : {}),
            strictMode:
              options.baselineParams?.strictMode ?? baseConfig.setupStrictMode,
            exitMode:
              options.baselineParams?.exitMode ?? baseConfig.setupExitMode,
            triggerLookbackBars:
              options.baselineParams?.triggerLookbackBars ??
              baseConfig.triggerLookbackBars,
            htfMode: options.baselineParams?.htfMode ?? baseConfig.setupHtfMode,
            minRr: options.baselineParams?.minRr ?? baseConfig.setupMinRr,
            entryMode:
              options.baselineParams?.entryMode ?? baseConfig.setupEntryMode,
            slAtrBuffer:
              options.baselineParams?.slAtrBuffer ?? baseConfig.setupSlAtrBuffer,
            maxRiskAtr:
              options.baselineParams?.maxRiskAtr ?? baseConfig.setupMaxRiskAtr,
            minRiskPct:
              options.baselineParams?.minRiskPct ?? baseConfig.setupMinRiskPct,
            minScore:
              options.baselineParams?.minScore ?? baseConfig.setupMinScore,
            requireRejectionBody:
              options.baselineParams?.requireRejectionBody ??
              baseConfig.setupRequireRejectionBody,
            requireKillZone:
              options.baselineParams?.requireKillZone ??
              baseConfig.setupRequireKillZone,
            dcaEnabled:
              options.baselineParams?.dcaEnabled ?? baseConfig.setupDcaEnabled,
            maxConcurrentTrades:
              options.baselineParams?.maxConcurrentTrades ??
              baseConfig.setupMaxConcurrentTrades,
            shockGuard:
              options.baselineParams?.shockGuard ?? baseConfig.setupShockGuard,
            useHybridConfluence:
              options.baselineParams?.useHybridConfluence ??
              baseConfig.setupUseHybridConfluence,
            twoZoneSplit:
              options.baselineParams?.twoZoneSplit ??
              baseConfig.setupTwoZoneSplit,
            fvgMaxMitigationPct:
              options.baselineParams?.fvgMaxMitigationPct ??
              baseConfig.setupFvgMaxMitigationPct,
            tpTradeThroughAtr:
              options.baselineParams?.tpTradeThroughAtr ??
              baseConfig.setupTpTradeThroughAtr,
            tpTradeThroughTick:
              options.baselineParams?.tpTradeThroughTick ??
              baseConfig.setupTpTradeThroughTick,
            crowdingFilter:
              options.baselineParams?.crowdingFilter ??
              baseConfig.setupCrowdingFilter,
            crowdingFundingWindowDays:
              options.baselineParams?.crowdingFundingWindowDays ??
              baseConfig.setupCrowdingFundingWindowDays,
            crowdingFundingHighPct:
              options.baselineParams?.crowdingFundingHighPct ??
              baseConfig.setupCrowdingFundingHighPct,
            crowdingFundingLowPct:
              options.baselineParams?.crowdingFundingLowPct ??
              baseConfig.setupCrowdingFundingLowPct,
            crowdingOiMode:
              options.baselineParams?.crowdingOiMode ??
              baseConfig.setupCrowdingOiMode,
            crowdingOiLookbackBars:
              options.baselineParams?.crowdingOiLookbackBars ??
              baseConfig.setupCrowdingOiLookbackBars,
            ...(openInterestHist !== undefined ? { openInterestHist } : {}),
            feeRatePerSide:
              options.baselineParams?.feeRatePerSide ??
              DEFAULT_FEE_RATE_PER_SIDE,
            slippageRatePerSide:
              options.baselineParams?.slippageRatePerSide ??
              getDefaultSlippageForSymbol(options.symbol),
            stopSlippageMultiplier:
              options.baselineParams?.stopSlippageMultiplier ??
              DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
            costMultiplier: options.baselineParams?.costMultiplier ?? 1,
            fundingCostEnabled:
              options.baselineParams?.fundingCostEnabled ?? false,
            ...(fundingRates !== undefined ? { fundingRates } : {}),
          },
        ];

  const trainSpan = Math.floor(candles.length * 0.4);
  const oosTotal = candles.length - trainSpan;
  const testStep = Math.floor(oosTotal / windowCount);
  if (trainSpan < 40 || testStep < 20) return null;

  const windows: RollingWalkForwardWindow[] = [];
  const allOosSetups: TradeSetup[] = [];

  for (let w = 0; w < windowCount; w++) {
    const testStart = trainSpan + w * testStep;
    const testEnd =
      w === windowCount - 1 ? candles.length : testStart + testStep;
    const trainStart = Math.max(0, testStart - trainSpan);
    const trainEnd = testStart;

    const trainSlice = candles.slice(trainStart, trainEnd);
    const testSlice = candles.slice(testStart, testEnd);
    if (trainSlice.length < 40 || testSlice.length < 20) continue;

    const trainCtx = prepareBacktestContext(
      trainSlice,
      baseConfig,
      nyResolver,
      htfSeries,
      wfDerivatives
    );
    const trainRows: BacktestSweepRow[] = grid.map((p) => ({
      params: p,
      metrics: evaluateBacktestParams(trainCtx, p).metrics,
    }));
    const bestTrain = pickBestTrainRow(trainRows, minTrainTrades);
    if (!bestTrain) continue;

    const testCtx = prepareBacktestContext(
      testSlice,
      baseConfig,
      nyResolver,
      htfSeries,
      wfDerivatives
    );
    const testRes = evaluateBacktestParams(testCtx, bestTrain.params);
    allOosSetups.push(...testRes.setups);

    const isPositive =
      testRes.metrics.totalTrades > 0 &&
      testRes.metrics.expectancy > 0 &&
      (testRes.metrics.profitFactor === null ||
        testRes.metrics.profitFactor > 1);

    windows.push({
      windowIndex: windows.length + 1,
      trainStartTime: trainSlice[0]?.time ?? 0,
      trainEndTime: trainSlice[trainSlice.length - 1]?.time ?? 0,
      testStartTime: testSlice[0]?.time ?? 0,
      testEndTime: testSlice[testSlice.length - 1]?.time ?? 0,
      trainCandles: trainSlice.length,
      testCandles: testSlice.length,
      bestParams: bestTrain.params,
      trainMetrics: bestTrain.metrics,
      testMetrics: testRes.metrics,
      isPositive,
      meetsMinTrainTrades: bestTrain.metrics.totalTrades >= minTrainTrades,
      meetsMinTestTrades: testRes.metrics.totalTrades >= minTestTrades,
    });
  }

  if (windows.length === 0) return null;

  const sampleParams = windows[0]?.bestParams;
  const pooledOosMetrics = evaluateSetupsMetrics(allOosSetups, {
    symbol: options.symbol,
    feeRatePerSide: sampleParams?.feeRatePerSide,
    slippageRatePerSide: sampleParams?.slippageRatePerSide,
    stopSlippageMultiplier: sampleParams?.stopSlippageMultiplier,
    costMultiplier: sampleParams?.costMultiplier,
    fundingCostEnabled: sampleParams?.fundingCostEnabled,
    fundingRates,
  }).metrics;

  const positiveWindows = windows.filter((w) => w.isPositive).length;
  return {
    windows,
    pooledOosMetrics,
    pooledOosSetups: allOosSetups,
    positiveWindows,
    totalWindows: windows.length,
    positiveWindowPct: positiveWindows / windows.length,
  };
}

export interface ProposalCriterionCheck {
  readonly id: string;
  readonly criterion: string;
  readonly threshold: string;
  readonly actual: string;
  readonly passed: boolean;
}

/**
 * Evaluates Section 4.5 proposal pass criteria against pooled/per-symbol OOS & stress results.
 */
export function evaluateProposalCriteria(input: {
  readonly pooledOosMetrics: BacktestMetrics;
  readonly stressedOosMetrics: BacktestMetrics;
  readonly oosTradesPerSymbol: Readonly<Record<string, number>>;
  readonly oosTotalRPerSymbol: Readonly<Record<string, number>>;
  readonly positiveWindows: number;
  readonly totalWindows: number;
}): ProposalCriterionCheck[] {
  const symbolEntries = Object.entries(input.oosTradesPerSymbol);
  const minSymbolTrades =
    symbolEntries.length > 0
      ? Math.min(...symbolEntries.map(([, n]) => n))
      : 0;
  const minSymbolLabel =
    symbolEntries.length > 0
      ? symbolEntries.reduce((minPair, cur) =>
          cur[1] < minPair[1] ? cur : minPair
        )[0]
      : "none";

  const pooledTotalR = input.pooledOosMetrics.totalR;
  const symREntries = Object.entries(input.oosTotalRPerSymbol);
  const maxSymbolR =
    symREntries.length > 0
      ? symREntries.reduce((maxPair, cur) =>
          cur[1] > maxPair[1] ? cur : maxPair
        )
      : ["none", 0] as const;
  const maxShare =
    pooledTotalR > 0 ? maxSymbolR[1] / pooledTotalR : Number.POSITIVE_INFINITY;

  const positiveWindowPct =
    input.totalWindows > 0 ? input.positiveWindows / input.totalWindows : 0;

  const pfVal = input.pooledOosMetrics.profitFactor;
  const pfPassed = pfVal !== null && pfVal >= 1.3;

  const stressed = input.stressedOosMetrics;
  const stressSurvived =
    stressed.totalTrades > 0 &&
    stressed.expectancy > 0 &&
    (stressed.profitFactor === null || stressed.profitFactor > 1);

  return [
    {
      id: "pooled_oos_trades",
      criterion: "Pooled out-of-sample trades",
      threshold: ">= 300",
      actual: String(input.pooledOosMetrics.totalTrades),
      passed: input.pooledOosMetrics.totalTrades >= 300,
    },
    {
      id: "per_symbol_oos_trades",
      criterion: "Minimum OOS trades per symbol",
      threshold: ">= 40",
      actual: `${String(minSymbolTrades)} (${minSymbolLabel})`,
      passed: symbolEntries.length > 0 && minSymbolTrades >= 40,
    },
    {
      id: "pooled_expectancy",
      criterion: "Pooled OOS net expectancy",
      threshold: ">= +0.15R",
      actual: `${input.pooledOosMetrics.expectancy >= 0 ? "+" : ""}${input.pooledOosMetrics.expectancy.toFixed(2)}R`,
      passed: input.pooledOosMetrics.expectancy >= 0.15,
    },
    {
      id: "pooled_pf",
      criterion: "Pooled OOS profit factor",
      threshold: ">= 1.30 (with real losses)",
      actual: formatProfitFactor(
        pfVal,
        input.pooledOosMetrics.totalTrades
      ),
      passed: pfPassed,
    },
    {
      id: "pooled_max_dd",
      criterion: "Pooled OOS max drawdown",
      threshold: "<= 15.0R",
      actual: `${input.pooledOosMetrics.maxDrawdown.toFixed(2)}R`,
      passed: input.pooledOosMetrics.maxDrawdown <= 15,
    },
    {
      id: "single_symbol_concentration",
      criterion: "Max single-symbol share of total OOS R",
      threshold: "<= 50% (and total R > 0)",
      actual:
        pooledTotalR > 0
          ? `${(maxShare * 100).toFixed(1)}% (${maxSymbolR[0]})`
          : `n/a (total R ${pooledTotalR.toFixed(2)}R <= 0)`,
      passed: pooledTotalR > 0 && maxShare <= 0.5,
    },
    {
      id: "positive_windows",
      criterion: "Share of positive OOS test windows",
      threshold: ">= 70%",
      actual: `${(positiveWindowPct * 100).toFixed(1)}% (${String(input.positiveWindows)}/${String(input.totalWindows)})`,
      passed: input.totalWindows > 0 && positiveWindowPct >= 0.7,
    },
    {
      id: "cost_stress_1_5x",
      criterion: "Survives +50% fees & slippage stress (1.5x)",
      threshold: "Net Exp > 0R & PF > 1.00",
      actual: `${stressed.expectancy >= 0 ? "+" : ""}${stressed.expectancy.toFixed(2)}R / PF ${formatProfitFactor(stressed.profitFactor, stressed.totalTrades)}`,
      passed: stressSurvived,
    },
  ];
}

/**
 * Runs headless backtest comparison (DCA off vs DCA on), parameter grid sweep,
 * 70/30 walk-forward, and 6-window rolling walk-forward validation.
 */
export function runBacktestSuite(
  candles: readonly Candle[],
  options: BacktestSuiteOptions = {}
): BacktestSuiteResult {
  const resolvedProfile = getStrategyProfile(options.profile);
  const baseConfig = options.baseConfig ?? resolvedProfile.config;
  const nyResolver = options.nyTimeResolver ?? createIntlNyTimeResolver();
  const htfSeries = options.htfSeries ?? [];
  const minTrainTrades = Math.max(
    1,
    Math.floor(options.minTrainTrades ?? DEFAULT_MIN_TRAIN_TRADES)
  );
  const minTestTrades = Math.max(
    1,
    Math.floor(options.minTestTrades ?? DEFAULT_MIN_TEST_TRADES)
  );
  const fundingRates =
    options.baselineParams?.fundingRates ?? options.fundingRates;
  const openInterestHist =
    options.baselineParams?.openInterestHist ?? options.openInterestHist;
  const wfDerivatives: TradeSetupDerivativesContext | undefined =
    fundingRates !== undefined || openInterestHist !== undefined
      ? {
          ...(fundingRates !== undefined ? { fundingRates } : {}),
          ...(openInterestHist !== undefined ? { openInterestHist } : {}),
        }
      : undefined;

  const baseParams: BacktestParams = {
    ...(options.symbol !== undefined ? { symbol: options.symbol } : {}),
    strictMode:
      options.baselineParams?.strictMode ?? baseConfig.setupStrictMode,
    exitMode: options.baselineParams?.exitMode ?? baseConfig.setupExitMode,
    triggerLookbackBars:
      options.baselineParams?.triggerLookbackBars ??
      baseConfig.triggerLookbackBars,
    htfMode: options.baselineParams?.htfMode ?? baseConfig.setupHtfMode,
    minRr: options.baselineParams?.minRr ?? baseConfig.setupMinRr,
    entryMode: options.baselineParams?.entryMode ?? baseConfig.setupEntryMode,
    slAtrBuffer:
      options.baselineParams?.slAtrBuffer ?? baseConfig.setupSlAtrBuffer,
    maxRiskAtr:
      options.baselineParams?.maxRiskAtr ?? baseConfig.setupMaxRiskAtr,
    minRiskPct:
      options.baselineParams?.minRiskPct ?? baseConfig.setupMinRiskPct,
    minScore: options.baselineParams?.minScore ?? baseConfig.setupMinScore,
    requireRejectionBody:
      options.baselineParams?.requireRejectionBody ??
      baseConfig.setupRequireRejectionBody,
    requireKillZone: options.baselineParams?.requireKillZone ?? false,
    dcaEnabled: false,
    shockGuard:
      options.baselineParams?.shockGuard ?? baseConfig.setupShockGuard,
    useHybridConfluence:
      options.baselineParams?.useHybridConfluence ??
      baseConfig.setupUseHybridConfluence,
    twoZoneSplit:
      options.baselineParams?.twoZoneSplit ?? baseConfig.setupTwoZoneSplit,
    fvgMaxMitigationPct:
      options.baselineParams?.fvgMaxMitigationPct ??
      baseConfig.setupFvgMaxMitigationPct,
    tpTradeThroughAtr:
      options.baselineParams?.tpTradeThroughAtr ??
      baseConfig.setupTpTradeThroughAtr,
    tpTradeThroughTick:
      options.baselineParams?.tpTradeThroughTick ??
      baseConfig.setupTpTradeThroughTick,
    confirmEntryMode:
      options.baselineParams?.confirmEntryMode ??
      baseConfig.setupConfirmEntryMode,
    minNetRr: options.baselineParams?.minNetRr ?? baseConfig.setupMinNetRr,
    triggerScope:
      options.baselineParams?.triggerScope ?? baseConfig.setupTriggerScope,
    minAtrPct: options.baselineParams?.minAtrPct ?? baseConfig.setupMinAtrPct,
    maxAtrPct: options.baselineParams?.maxAtrPct ?? baseConfig.setupMaxAtrPct,
    maxBarRangeAtr:
      options.baselineParams?.maxBarRangeAtr ?? baseConfig.setupMaxBarRangeAtr,
    trailRunnerOnSwing:
      options.baselineParams?.trailRunnerOnSwing ??
      baseConfig.setupTrailRunnerOnSwing,
    excludeInternalSwingTargets:
      options.baselineParams?.excludeInternalSwingTargets ??
      baseConfig.setupExcludeInternalSwingTargets,
    htfEmaPeriod:
      options.baselineParams?.htfEmaPeriod ?? baseConfig.setupHtfEmaPeriod,
    poiMaxAgeBars:
      options.baselineParams?.poiMaxAgeBars ?? baseConfig.setupPoiMaxAgeBars,
    fvgPoiMinAtr:
      options.baselineParams?.fvgPoiMinAtr ?? baseConfig.setupFvgPoiMinAtr,
    maxConsecutiveLosses:
      options.baselineParams?.maxConsecutiveLosses ??
      baseConfig.setupMaxConsecutiveLosses,
    lossCooldownBars:
      options.baselineParams?.lossCooldownBars ??
      baseConfig.setupLossCooldownBars,
    dailyLossLimitR:
      options.baselineParams?.dailyLossLimitR ??
      baseConfig.setupDailyLossLimitR,
    feeRatePerSide:
      options.baselineParams?.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide:
      options.baselineParams?.slippageRatePerSide ??
      getDefaultSlippageForSymbol(options.symbol),
    stopSlippageMultiplier:
      options.baselineParams?.stopSlippageMultiplier ??
      DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier: options.baselineParams?.costMultiplier ?? 1,
    fundingCostEnabled:
      options.baselineParams?.fundingCostEnabled ?? false,
    ...(fundingRates !== undefined ? { fundingRates } : {}),
  };

  const fullContext = prepareBacktestContext(
    candles,
    baseConfig,
    nyResolver,
    htfSeries,
    wfDerivatives
  );
  const dcaOff = evaluateBacktestParams(fullContext, {
    ...baseParams,
    dcaEnabled: false,
  });
  const dcaOn = evaluateBacktestParams(fullContext, {
    ...baseParams,
    dcaEnabled: true,
  });

  const grid = buildSweepGrid(options, baseConfig);
  const sweep: BacktestSweepRow[] = grid.map((params) => {
    const res = evaluateBacktestParams(fullContext, params);
    return { params, metrics: res.metrics };
  });
  sweep.sort(compareRowsByNetExpectancy);

  let walkForward: WalkForwardResult | null = null;
  let rollingWalkForward: RollingWalkForwardResult | null = null;
  if (options.runWalkForward && candles.length >= 20) {
    const splitIndex = Math.floor(candles.length * 0.7);
    const trainCandles = candles.slice(0, splitIndex);
    const testCandles = candles.slice(splitIndex);
    const splitTime = testCandles[0]?.time ?? 0;

    const trainCtx = prepareBacktestContext(
      trainCandles,
      baseConfig,
      nyResolver,
      htfSeries
    );
    const trainRows: BacktestSweepRow[] = grid.map((params) => ({
      params,
      metrics: evaluateBacktestParams(trainCtx, params).metrics,
    }));
    const bestTrain = pickBestTrainRow(trainRows, minTrainTrades);

    if (bestTrain) {
      const testCtx = prepareBacktestContext(
        testCandles,
        baseConfig,
        nyResolver,
        htfSeries
      );
      const testRes = evaluateBacktestParams(testCtx, bestTrain.params);
      const meetsMinTrainTrades =
        bestTrain.metrics.totalTrades >= minTrainTrades;
      const meetsMinTestTrades = testRes.metrics.totalTrades >= minTestTrades;
      walkForward = {
        splitIndex,
        splitTime,
        trainCandleCount: trainCandles.length,
        testCandleCount: testCandles.length,
        bestParams: bestTrain.params,
        trainMetrics: bestTrain.metrics,
        testMetrics: testRes.metrics,
        testEquityCurve: testRes.equityCurve,
        meetsMinTrainTrades,
        meetsMinTestTrades,
        remainsProfitable:
          meetsMinTestTrades &&
          testRes.metrics.expectancy > 0 &&
          (testRes.metrics.profitFactor === null ||
            testRes.metrics.profitFactor > 1),
      };
    }

    rollingWalkForward = evaluateRollingWalkForward(candles, {
      symbol: options.symbol,
      profile: resolvedProfile.name,
      baseConfig,
      nyTimeResolver: nyResolver,
      htfSeries,
      paramGrid: grid,
      baselineParams: options.baselineParams,
      windowCount: options.rollingWindows ?? 6,
      minTrainTrades,
      minTestTrades,
      fundingRates,
    });
  }

  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    profile: resolvedProfile.name,
    candleCount: candles.length,
    startTime: first ? first.time : null,
    endTime: last ? last.time : null,
    dcaOff,
    dcaOn,
    sweep,
    walkForward,
    rollingWalkForward,
  };
}

export interface MatrixVariantSpec {
  readonly label: string;
  readonly params: BacktestParams;
}

export interface MatrixComparisonRow {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly variant: string;
  readonly candleCount: number;
  readonly trainCandles: number;
  readonly testCandles: number;
  readonly train: BacktestMetrics;
  readonly test: BacktestMetrics;
  readonly remainsProfitable: boolean;
}

export const DEFAULT_MATRIX_VARIANTS: readonly MatrixVariantSpec[] = [
  {
    label: "Strict ON | Single TP | HTF Score",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "Strict ON | Single TP | HTF Required",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "required",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "Strict ON | Partial BE | HTF Score",
    params: {
      strictMode: true,
      exitMode: "partialBe",
      triggerLookbackBars: 15,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "Strict OFF | Single TP | HTF Score",
    params: {
      strictMode: false,
      exitMode: "singleTp",
      triggerLookbackBars: 50,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
];

export const PHASE_93_MATRIX_VARIANTS: readonly MatrixVariantSpec[] = [
  {
    label: "8c Baseline",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: false,
      useHybridConfluence: false,
      twoZoneSplit: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "9.3 Hybrid (Single TP)",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "9.3 Hybrid (Structure BE)",
    params: {
      strictMode: true,
      exitMode: "structureBe",
      triggerLookbackBars: 15,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: false,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "9.3 Hybrid (Two-Zone Split)",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "score",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: true,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
];

export const PHASE_93B_MATRIX_VARIANTS: readonly MatrixVariantSpec[] = [
  {
    label: "9.3b HTF+TwoZone (Score ≥ 0, 0.1 ATR)",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "required",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.1,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      minScore: 0,
      requireRejectionBody: false,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: true,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "9.3b Quality (Score ≥ 60, 0.25 ATR)",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "required",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.25,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      minScore: 60,
      requireRejectionBody: true,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: true,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "9.3b Strict (Score ≥ 70, 0.25 ATR)",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "required",
      minRr: 2,
      entryMode: "midpoint",
      slAtrBuffer: 0.25,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      minScore: 70,
      requireRejectionBody: true,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: true,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
  {
    label: "9.3b Swing 1.5R (Score ≥ 60, 0.25 ATR)",
    params: {
      strictMode: true,
      exitMode: "singleTp",
      triggerLookbackBars: 15,
      htfMode: "required",
      minRr: 1.5,
      entryMode: "midpoint",
      slAtrBuffer: 0.25,
      maxRiskAtr: 3.0,
      minRiskPct: 0.004,
      minScore: 60,
      requireRejectionBody: true,
      requireKillZone: false,
      dcaEnabled: false,
      shockGuard: true,
      useHybridConfluence: true,
      twoZoneSplit: true,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
    },
  },
];

export interface MatrixVariantAggregate {
  readonly variant: string;
  readonly pairCount: number;
  readonly trainTrades: number;
  readonly trainWins: number;
  readonly trainLosses: number;
  readonly trainWinRate: number;
  readonly trainTotalR: number;
  readonly trainAvgR: number;
  readonly trainProfitFactor: number | null;
  readonly testTrades: number;
  readonly testWins: number;
  readonly testLosses: number;
  readonly testWinRate: number;
  readonly testTotalR: number;
  readonly testAvgR: number;
  readonly testProfitFactor: number | null;
}

/**
 * Aggregates Train/Test metrics per variant across all evaluated symbol/timeframe pairs.
 */
export function aggregateMatrixRows(
  rows: readonly MatrixComparisonRow[]
): MatrixVariantAggregate[] {
  const map = new Map<
    string,
    {
      pairCount: number;
      trainTrades: number;
      trainWins: number;
      trainLosses: number;
      trainTotalR: number;
      trainGrossProfitR: number;
      trainGrossLossR: number;
      testTrades: number;
      testWins: number;
      testLosses: number;
      testTotalR: number;
      testGrossProfitR: number;
      testGrossLossR: number;
    }
  >();

  for (const r of rows) {
    let acc = map.get(r.variant);
    if (!acc) {
      acc = {
        pairCount: 0,
        trainTrades: 0,
        trainWins: 0,
        trainLosses: 0,
        trainTotalR: 0,
        trainGrossProfitR: 0,
        trainGrossLossR: 0,
        testTrades: 0,
        testWins: 0,
        testLosses: 0,
        testTotalR: 0,
        testGrossProfitR: 0,
        testGrossLossR: 0,
      };
      map.set(r.variant, acc);
    }
    acc.pairCount += 1;
    acc.trainTrades += r.train.totalTrades;
    acc.trainWins += r.train.wins;
    acc.trainLosses += r.train.losses;
    acc.trainTotalR += r.train.totalR;
    acc.trainGrossProfitR += r.train.grossProfitR;
    acc.trainGrossLossR += r.train.grossLossR;
    acc.testTrades += r.test.totalTrades;
    acc.testWins += r.test.wins;
    acc.testLosses += r.test.losses;
    acc.testTotalR += r.test.totalR;
    acc.testGrossProfitR += r.test.grossProfitR;
    acc.testGrossLossR += r.test.grossLossR;
  }

  const out: MatrixVariantAggregate[] = [];
  for (const [variant, a] of map.entries()) {
    const trainProfitFactor = computeProfitFactor(
      a.trainGrossProfitR,
      a.trainGrossLossR
    );
    const testProfitFactor = computeProfitFactor(
      a.testGrossProfitR,
      a.testGrossLossR
    );
    out.push({
      variant,
      pairCount: a.pairCount,
      trainTrades: a.trainTrades,
      trainWins: a.trainWins,
      trainLosses: a.trainLosses,
      trainWinRate: a.trainTrades > 0 ? a.trainWins / a.trainTrades : 0,
      trainTotalR: a.trainTotalR,
      trainAvgR: a.trainTrades > 0 ? a.trainTotalR / a.trainTrades : 0,
      trainProfitFactor,
      testTrades: a.testTrades,
      testWins: a.testWins,
      testLosses: a.testLosses,
      testWinRate: a.testTrades > 0 ? a.testWins / a.testTrades : 0,
      testTotalR: a.testTotalR,
      testAvgR: a.testTrades > 0 ? a.testTotalR / a.testTrades : 0,
      testProfitFactor,
    });
  }
  return out;
}

/**
 * Evaluates multiple strategy variants on a strict 70% Train / 30% Test
 * out-of-sample split for one (symbol, timeframe) pair using shared upstream context.
 */
export function evaluateWalkForwardComparisonMatrix(
  symbol: string,
  timeframe: Timeframe,
  candles: readonly Candle[],
  htfSeries: readonly HtfCandleSeriesInput[] = [],
  variants: readonly MatrixVariantSpec[] = DEFAULT_MATRIX_VARIANTS,
  baseConfig: EngineConfig = DEFAULT_ENGINE_CONFIG,
  nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver(),
  options: {
    readonly minTestTrades?: number;
    readonly costMultiplier?: number;
    readonly fundingCostEnabled?: boolean;
    readonly fundingRates?: readonly HistoricalFundingRate[];
  } = {}
): MatrixComparisonRow[] {
  if (candles.length < 40) return [];
  const splitIndex = Math.floor(candles.length * 0.7);
  const trainSlice = candles.slice(0, splitIndex);
  const testSlice = candles.slice(splitIndex);
  const minTestTrades = Math.max(
    1,
    Math.floor(options.minTestTrades ?? DEFAULT_MIN_TEST_TRADES)
  );

  const trainCtx = prepareBacktestContext(
    trainSlice,
    baseConfig,
    nyTimeResolver,
    htfSeries
  );
  const testCtx = prepareBacktestContext(
    testSlice,
    baseConfig,
    nyTimeResolver,
    htfSeries
  );

  return variants.map((v) => {
    const resolvedVariantParams: BacktestParams = {
      ...v.params,
      symbol,
      slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
      stopSlippageMultiplier:
        v.params.stopSlippageMultiplier ?? DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
      costMultiplier: options.costMultiplier ?? v.params.costMultiplier ?? 1,
      fundingCostEnabled:
        options.fundingCostEnabled ?? v.params.fundingCostEnabled ?? false,
      ...(options.fundingRates !== undefined
        ? { fundingRates: options.fundingRates }
        : {}),
    };
    const trainRes = evaluateBacktestParams(trainCtx, resolvedVariantParams);
    const testRes = evaluateBacktestParams(testCtx, resolvedVariantParams);
    return {
      symbol,
      timeframe,
      variant: v.label,
      candleCount: candles.length,
      trainCandles: trainSlice.length,
      testCandles: testSlice.length,
      train: trainRes.metrics,
      test: testRes.metrics,
      remainsProfitable:
        testRes.metrics.totalTrades >= minTestTrades &&
        testRes.metrics.expectancy > 0 &&
        (testRes.metrics.profitFactor === null ||
          testRes.metrics.profitFactor > 1),
    };
  });
}

export interface PortfolioRiskTradeInput {
  readonly symbol: string;
  readonly timeframe?: string;
  readonly setup: TradeSetup;
  readonly candles?: readonly Candle[];
  readonly fundingRates?: readonly HistoricalFundingRate[];
  readonly feeRatePerSide?: number;
  readonly slippageRatePerSide?: number;
  readonly stopSlippageMultiplier?: number;
  readonly costMultiplier?: number;
  readonly fundingCostEnabled?: boolean;
}

export interface PortfolioRiskOptions {
  readonly maxSimultaneousOpenTrades?: number;
  readonly maxCorrelatedSameDirTrades?: number;
  readonly correlationThreshold?: number;
  readonly correlationLookbackDays?: number;
  readonly dailyLossLimitR?: number;
  readonly btcCandles?: readonly Candle[];
  readonly btcCandlesByTimeframe?: Readonly<Record<string, readonly Candle[]>>;
}

export type PortfolioRejectionReason =
  | "max_open"
  | "correlated_same_dir"
  | "daily_loss_limit";

export interface PortfolioRejectedTrade {
  readonly trade: PortfolioRiskTradeInput;
  readonly reason: PortfolioRejectionReason;
  readonly entryTime: number;
}

export interface PortfolioRiskSimulationResult {
  readonly accepted: readonly PortfolioRiskTradeInput[];
  readonly rejected: readonly PortfolioRejectedTrade[];
  readonly metrics: BacktestMetrics;
  readonly equityCurve: readonly EquityPoint[];
  readonly sharpeRatio: number;
  readonly returnOverMaxDd: number;
}

function inferBarStepSeconds(candles: readonly Candle[]): number {
  if (candles.length < 2) return 3600;
  let minPos = Number.POSITIVE_INFINITY;
  const limit = Math.min(candles.length, 20);
  for (let i = 1; i < limit; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (prev && curr && curr.time > prev.time) {
      minPos = Math.min(minPos, curr.time - prev.time);
    }
  }
  return Number.isFinite(minPos) && minPos >= 60 ? minPos : 3600;
}

/**
 * Computes strictly causal Pearson correlation of log returns between `symbolCandles`
 * and `btcCandles` over the trailing `lookbackDays` ending at `asOfTimeSec`, using
 * only bars whose close timestamp is `<= asOfTimeSec`.
 */
export function computeCausalReturnCorrelation(
  symbolCandles: readonly Candle[],
  btcCandles: readonly Candle[],
  asOfTimeSec: number,
  lookbackDays = 30
): number | null {
  if (symbolCandles.length < 5 || btcCandles.length < 5) return null;
  const symStep = inferBarStepSeconds(symbolCandles);
  const btcStep = inferBarStepSeconds(btcCandles);
  const bucketSec = Math.max(symStep, btcStep);
  const lookbackSec = Math.max(1, lookbackDays) * 86400;
  const windowStart = asOfTimeSec - lookbackSec;

  const buildBucketCloses = (
    series: readonly Candle[],
    stepSec: number
  ): Map<number, number> => {
    const out = new Map<number, number>();
    for (const c of series) {
      const closeSec =
        c.closeTime !== undefined && Number.isFinite(c.closeTime)
          ? Math.floor(c.closeTime / 1000)
          : c.time + stepSec;
      if (closeSec > asOfTimeSec) break;
      if (c.time < windowStart) continue;
      const bucket = Math.floor(c.time / bucketSec) * bucketSec;
      out.set(bucket, c.close);
    }
    return out;
  };

  const symMap = buildBucketCloses(symbolCandles, symStep);
  const btcMap = buildBucketCloses(btcCandles, btcStep);
  const commonBuckets = [...symMap.keys()]
    .filter((t) => btcMap.has(t))
    .sort((a, b) => a - b);
  if (commonBuckets.length < 5) return null;

  const symRets: number[] = [];
  const btcRets: number[] = [];
  for (let i = 1; i < commonBuckets.length; i++) {
    const tPrev = commonBuckets[i - 1];
    const tCurr = commonBuckets[i];
    if (tPrev === undefined || tCurr === undefined) continue;
    const s0 = symMap.get(tPrev) ?? 0;
    const s1 = symMap.get(tCurr) ?? 0;
    const b0 = btcMap.get(tPrev) ?? 0;
    const b1 = btcMap.get(tCurr) ?? 0;
    if (s0 > 0 && s1 > 0 && b0 > 0 && b1 > 0) {
      symRets.push(Math.log(s1 / s0));
      btcRets.push(Math.log(b1 / b0));
    }
  }
  if (symRets.length < 4) return null;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < symRets.length; i++) {
    sumX += symRets[i] ?? 0;
    sumY += btcRets[i] ?? 0;
  }
  const meanX = sumX / symRets.length;
  const meanY = sumY / btcRets.length;
  let num = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < symRets.length; i++) {
    const dx = (symRets[i] ?? 0) - meanX;
    const dy = (btcRets[i] ?? 0) - meanY;
    num += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  if (denom <= 1e-12 || !Number.isFinite(denom)) return null;
  return Math.max(-1, Math.min(1, num / denom));
}

function utcDayKeyFromSec(timeSec: number): string {
  return new Date(timeSec * 1000).toISOString().slice(0, 10);
}

/**
 * Chronologically simulates multi-symbol portfolio risk caps (`maxSimultaneousOpenTrades`,
 * causal 30d BTC-correlated same-direction cap `maxCorrelatedSameDirTrades`, and
 * UTC-day realized loss cutoff `dailyLossLimitR`). Zero future data is read at entry.
 */
export function simulatePortfolioRisk(
  trades: readonly PortfolioRiskTradeInput[],
  options: PortfolioRiskOptions = {}
): PortfolioRiskSimulationResult {
  const maxOpen = Math.max(
    0,
    Math.floor(options.maxSimultaneousOpenTrades ?? 0)
  );
  const maxCorrSameDir = Math.max(
    0,
    Math.floor(options.maxCorrelatedSameDirTrades ?? 0)
  );
  const corrThreshold = options.correlationThreshold ?? 0.8;
  const corrLookbackDays = Math.max(1, options.correlationLookbackDays ?? 30);
  const absDailyLimit = Math.abs(options.dailyLossLimitR ?? 0);

  interface ChronologicalCandidate {
    readonly trade: PortfolioRiskTradeInput;
    readonly entryTime: number;
    readonly exitTime: number;
    readonly netR: number;
    readonly costs: BacktestCostOptions;
  }

  const candidates: ChronologicalCandidate[] = [];
  for (const t of trades) {
    const costs: BacktestCostOptions = {
      symbol: t.symbol,
      ...(t.feeRatePerSide !== undefined
        ? { feeRatePerSide: t.feeRatePerSide }
        : {}),
      ...(t.slippageRatePerSide !== undefined
        ? { slippageRatePerSide: t.slippageRatePerSide }
        : {}),
      ...(t.stopSlippageMultiplier !== undefined
        ? { stopSlippageMultiplier: t.stopSlippageMultiplier }
        : {}),
      ...(t.costMultiplier !== undefined
        ? { costMultiplier: t.costMultiplier }
        : {}),
      ...(t.fundingCostEnabled !== undefined
        ? { fundingCostEnabled: t.fundingCostEnabled }
        : {}),
      ...(t.fundingRates !== undefined ? { fundingRates: t.fundingRates } : {}),
    };
    const netR = computeTradeNetR(t.setup, costs);
    if (netR === null) continue;
    const entryTime = t.setup.filledAt ?? t.setup.formedAt;
    const exitTime =
      t.setup.resolvedAt ??
      t.setup.stoppedAt ??
      t.setup.tp2At ??
      t.setup.tp1At ??
      entryTime;
    candidates.push({
      trade: t,
      entryTime,
      exitTime: Math.max(entryTime, exitTime),
      netR,
      costs,
    });
  }

  candidates.sort((a, b) => {
    if (a.entryTime !== b.entryTime) return a.entryTime - b.entryTime;
    if (a.exitTime !== b.exitTime) return a.exitTime - b.exitTime;
    if (a.trade.symbol !== b.trade.symbol) {
      return a.trade.symbol.localeCompare(b.trade.symbol);
    }
    return a.trade.setup.id.localeCompare(b.trade.setup.id);
  });

  const active: {
    readonly symbol: string;
    readonly direction: TradeDirection;
    readonly exitTime: number;
    readonly netR: number;
    readonly highBtcCorr: boolean;
  }[] = [];
  const dailyRealizedR = new Map<string, number>();
  const corrCache = new Map<string, number | null>();

  const accepted: PortfolioRiskTradeInput[] = [];
  const acceptedCandidates: ChronologicalCandidate[] = [];
  const rejected: PortfolioRejectedTrade[] = [];

  for (const cand of candidates) {
    // 1. Causally settle positions closed at or before current entryTime
    for (let idx = active.length - 1; idx >= 0; idx--) {
      const pos = active[idx];
      if (!pos || pos.exitTime > cand.entryTime) continue;
      const dayKey = utcDayKeyFromSec(pos.exitTime);
      dailyRealizedR.set(dayKey, (dailyRealizedR.get(dayKey) ?? 0) + pos.netR);
      active.splice(idx, 1);
    }

    // 2. Daily realized loss limit check (strictly from already closed trades)
    if (absDailyLimit > 0) {
      const entryDay = utcDayKeyFromSec(cand.entryTime);
      const dayPnl = dailyRealizedR.get(entryDay) ?? 0;
      if (dayPnl <= -absDailyLimit + 1e-9) {
        rejected.push({
          trade: cand.trade,
          reason: "daily_loss_limit",
          entryTime: cand.entryTime,
        });
        continue;
      }
    }

    // 3. Max simultaneous open trades across pooled symbols
    if (maxOpen > 0 && active.length >= maxOpen) {
      rejected.push({
        trade: cand.trade,
        reason: "max_open",
        entryTime: cand.entryTime,
      });
      continue;
    }

    // 4. Causal 30-day rolling BTC correlation limit for same-direction alts
    const symUpper = cand.trade.symbol.toUpperCase();
    const isAlt = symUpper !== "BTCUSDT";
    let highBtcCorr = false;
    if (maxCorrSameDir > 0 && isAlt) {
      const btcSeries =
        (cand.trade.timeframe
          ? options.btcCandlesByTimeframe?.[cand.trade.timeframe]
          : undefined) ?? options.btcCandles;
      if (cand.trade.candles && btcSeries) {
        const cacheKey = `${symUpper}:${cand.trade.timeframe ?? ""}:${String(cand.entryTime)}`;
        let corr = corrCache.get(cacheKey);
        if (corr === undefined) {
          corr = computeCausalReturnCorrelation(
            cand.trade.candles,
            btcSeries,
            cand.entryTime,
            corrLookbackDays
          );
          corrCache.set(cacheKey, corr);
        }
        if (corr !== null && corr > corrThreshold) {
          highBtcCorr = true;
          let openCorrSameDir = 0;
          for (const pos of active) {
            if (
              pos.symbol.toUpperCase() !== "BTCUSDT" &&
              pos.highBtcCorr &&
              pos.direction === cand.trade.setup.direction
            ) {
              openCorrSameDir += 1;
            }
          }
          if (openCorrSameDir >= maxCorrSameDir) {
            rejected.push({
              trade: cand.trade,
              reason: "correlated_same_dir",
              entryTime: cand.entryTime,
            });
            continue;
          }
        }
      }
    }

    active.push({
      symbol: cand.trade.symbol,
      direction: cand.trade.setup.direction,
      exitTime: cand.exitTime,
      netR: cand.netR,
      highBtcCorr,
    });
    accepted.push(cand.trade);
    acceptedCandidates.push(cand);
  }

  const setupCostMap = new Map<TradeSetup, BacktestCostOptions>();
  for (const ac of acceptedCandidates) {
    setupCostMap.set(ac.trade.setup, ac.costs);
  }
  const { metrics, equityCurve } = evaluateSetupsMetrics(
    accepted.map((a) => a.setup),
    {
      resolveSetupCosts: (s) => setupCostMap.get(s) ?? {},
    }
  );

  let sharpeRatio = 0;
  if (acceptedCandidates.length >= 2) {
    const dayRets = new Map<string, number>();
    let minDayMs = Number.POSITIVE_INFINITY;
    let maxDayMs = Number.NEGATIVE_INFINITY;
    for (const ac of acceptedCandidates) {
      const dStr = utcDayKeyFromSec(ac.exitTime);
      const dMs = Date.parse(`${dStr}T00:00:00Z`);
      if (dMs < minDayMs) minDayMs = dMs;
      if (dMs > maxDayMs) maxDayMs = dMs;
      dayRets.set(dStr, (dayRets.get(dStr) ?? 0) + ac.netR);
    }
    const dayValues: number[] = [];
    for (let ms = minDayMs; ms <= maxDayMs; ms += 86_400_000) {
      const key = new Date(ms).toISOString().slice(0, 10);
      dayValues.push(dayRets.get(key) ?? 0);
    }
    if (dayValues.length >= 2) {
      const n = dayValues.length;
      const mean = dayValues.reduce((s, v) => s + v, 0) / n;
      const variance =
        dayValues.reduce((s, v) => s + (v - mean) * (v - mean), 0) / (n - 1);
      const std = Math.sqrt(Math.max(0, variance));
      sharpeRatio = std > 1e-12 ? (mean / std) * Math.sqrt(365) : 0;
    }
  }

  const returnOverMaxDd =
    metrics.maxDrawdown > 0
      ? metrics.totalR / metrics.maxDrawdown
      : metrics.totalR > 0
        ? Number.POSITIVE_INFINITY
        : 0;

  return {
    accepted,
    rejected,
    metrics,
    equityCurve,
    sharpeRatio,
    returnOverMaxDd,
  };
}
