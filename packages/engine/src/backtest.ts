import { computeAtr } from "./atr.js";
import { detectStructureBreaks } from "./bosChoch.js";
import { detectBreakers } from "./breaker.js";
import { detectDisplacements } from "./displacement.js";
import { detectFvgs } from "./fvg.js";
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
  detectTradeSetupsWithDiagnostics,
  type TradeSetupEngineInputs,
  type TradeSetupHtfInput,
} from "./tradeSetup.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
  type TradeDirection,
  type TradeEntryMode,
  type TradeExitMode,
  type TradeHtfMode,
  type TradeSetup,
  type TradeSetupFunnel,
  type TradeSetupStatus,
} from "./types.js";

export const DEFAULT_FEE_RATE_PER_SIDE = 0.0004;
export const DEFAULT_SLIPPAGE_RATE_PER_SIDE = 0.0001;
const MIN_WALK_FORWARD_TRAIN_TRADES = 15;

export interface BacktestParams {
  readonly strictMode?: boolean;
  readonly exitMode?: TradeExitMode;
  readonly triggerLookbackBars?: number;
  readonly htfMode?: TradeHtfMode;
  readonly minRr: number;
  readonly entryMode: TradeEntryMode;
  readonly slAtrBuffer: number;
  readonly maxRiskAtr?: number;
  readonly minRiskPct?: number;
  readonly minScore?: number;
  readonly requireRejectionBody?: boolean;
  readonly requireHtf: boolean;
  readonly requireKillZone: boolean;
  readonly dcaEnabled: boolean;
  readonly maxConcurrentTrades?: number;
  readonly shockGuard?: boolean;
  readonly useHybridConfluence?: boolean;
  readonly twoZoneSplit?: boolean;
  readonly feeRatePerSide?: number;
  readonly slippageRatePerSide?: number;
}

export interface EquityPoint {
  readonly time: number;
  readonly cumulativeR: number;
  readonly tradeR: number;
  readonly status: TradeSetupStatus;
  readonly direction: TradeDirection;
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
  readonly stopped: number;
  readonly expired: number;
  readonly winRate: number;
  readonly lossRate: number;
  readonly avgR: number;
  readonly expectancy: number;
  readonly profitFactor: number;
  readonly maxDrawdown: number;
  readonly totalR: number;
  readonly grossProfitR: number;
  readonly grossLossR: number;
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
}

export interface HtfCandleSeriesInput {
  readonly htf: Timeframe;
  readonly candles: readonly Candle[];
}

export interface BacktestSuiteOptions {
  readonly baseConfig?: EngineConfig;
  readonly nyTimeResolver?: NyTimeResolver;
  readonly htfSeries?: readonly HtfCandleSeriesInput[];
  readonly baselineParams?: Partial<BacktestParams>;
  readonly minRrValues?: readonly number[];
  readonly entryModes?: readonly TradeEntryMode[];
  readonly slAtrBuffers?: readonly number[];
  readonly requireHtfOptions?: readonly boolean[];
  readonly requireKillZoneOptions?: readonly boolean[];
  readonly dcaOptions?: readonly boolean[];
  readonly runWalkForward?: boolean;
}

export interface BacktestSuiteResult {
  readonly candleCount: number;
  readonly startTime: number | null;
  readonly endTime: number | null;
  readonly dcaOff: BacktestRunResult;
  readonly dcaOn: BacktestRunResult;
  readonly sweep: readonly BacktestSweepRow[];
  readonly walkForward: WalkForwardResult | null;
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
  htfSeries: readonly HtfCandleSeriesInput[] = []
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
    },
    htfInputs,
  };
}

/**
 * Computes net realized R (after round-trip fees and slippage) for a resolved trade setup,
 * returning null for unresolved (`pending`, `active`, `expired`) setups.
 */
export function computeTradeNetR(
  setup: TradeSetup,
  costs: {
    readonly feeRatePerSide?: number;
    readonly slippageRatePerSide?: number;
  } = {}
): number | null {
  let grossR: number;
  if (setup.status === "tp1") {
    grossR =
      setup.realizedR ?? (setup.tp2 === null ? setup.tp1Rr : 0.5 * setup.tp1Rr);
  } else if (setup.status === "tp2") {
    grossR =
      setup.realizedR ??
      0.5 * setup.tp1Rr + 0.5 * (setup.tp2Rr ?? setup.tp1Rr);
  } else if (setup.status === "stopped") {
    grossR = setup.realizedR ?? -1;
  } else {
    return null;
  }

  if (setup.risk <= 0 || !Number.isFinite(setup.risk)) return grossR;
  const feeRatePerSide = Math.max(
    0,
    costs.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE
  );
  const slippageRatePerSide = Math.max(
    0,
    costs.slippageRatePerSide ?? DEFAULT_SLIPPAGE_RATE_PER_SIDE
  );
  const initialWeight = setup.zone2Entry !== undefined ? 0.5 : 1.0;
  let positionFactor = initialWeight;
  for (const add of setup.dcaAdds) {
    positionFactor += add.sizeMultiplier;
  }
  const costR =
    (2 *
      (feeRatePerSide + slippageRatePerSide) *
      setup.effectiveEntry *
      positionFactor) /
    setup.risk;
  return grossR - costR;
}

/**
 * Computes full backtest metrics and cumulative-R equity curve from causal trade setups,
 * deducting round-trip transaction fees & slippage in R from every filled trade.
 */
export function evaluateSetupsMetrics(
  setups: readonly TradeSetup[],
  costs: {
    readonly feeRatePerSide?: number;
    readonly slippageRatePerSide?: number;
  } = {}
): {
  readonly metrics: BacktestMetrics;
  readonly equityCurve: readonly EquityPoint[];
} {
  let pending = 0;
  let active = 0;
  let tp1 = 0;
  let tp2 = 0;
  let stopped = 0;
  let expired = 0;

  const resolvedSetups: {
    readonly time: number;
    readonly r: number;
    readonly status: TradeSetupStatus;
    readonly direction: TradeDirection;
  }[] = [];

  for (const s of setups) {
    if (s.status === "pending") {
      pending += 1;
    } else if (s.status === "active") {
      active += 1;
    } else if (s.status === "tp1") {
      tp1 += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.tp1At ?? s.formedAt,
        r: computeTradeNetR(s, costs) ?? 0,
        status: s.status,
        direction: s.direction,
      });
    } else if (s.status === "tp2") {
      tp2 += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.tp2At ?? s.formedAt,
        r: computeTradeNetR(s, costs) ?? 0,
        status: s.status,
        direction: s.direction,
      });
    } else if (s.status === "stopped") {
      stopped += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.stoppedAt ?? s.formedAt,
        r: computeTradeNetR(s, costs) ?? -1,
        status: s.status,
        direction: s.direction,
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
  const equityCurve: EquityPoint[] = [];

  for (const item of resolvedSetups) {
    if (item.r >= 0) grossProfitR += item.r;
    else grossLossR += Math.abs(item.r);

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

  const wins = tp1 + tp2;
  const losses = stopped;
  const totalTrades = wins + losses;
  const winRate = totalTrades > 0 ? wins / totalTrades : 0;
  const lossRate = totalTrades > 0 ? losses / totalTrades : 0;
  const avgR = totalTrades > 0 ? cumulativeR / totalTrades : 0;
  const profitFactor =
    grossLossR > 0
      ? grossProfitR / grossLossR
      : grossProfitR > 0
        ? 999.99
        : 0;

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
      stopped,
      expired,
      winRate,
      lossRate,
      avgR,
      expectancy: avgR,
      profitFactor,
      maxDrawdown,
      totalR: cumulativeR,
      grossProfitR,
      grossLossR,
    },
    equityCurve,
  };
}

export function evaluateBacktestParams(
  context: PreparedBacktestContext,
  params: BacktestParams
): BacktestRunResult {
  const effectiveHtfMode: TradeHtfMode =
    params.htfMode ?? (params.requireHtf ? "required" : "score");
  const detection = detectTradeSetupsWithDiagnostics(context.inputs, {
    setupStrictMode: params.strictMode,
    setupExitMode: params.exitMode,
    triggerLookbackBars: params.triggerLookbackBars,
    setupHtfMode: params.htfMode,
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
    htfContext: {
      overlays: context.htfInputs,
      enabled: context.htfInputs.length > 0,
      mode: effectiveHtfMode,
    },
  });
  const setups = detection.setups;
  const funnel = detection.funnel;
  const { metrics, equityCurve } = evaluateSetupsMetrics(setups, {
    feeRatePerSide: params.feeRatePerSide,
    slippageRatePerSide: params.slippageRatePerSide,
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
    params.htfMode ??
    (params.requireHtf !== undefined
      ? params.requireHtf
        ? "required"
        : "score"
      : baseConfig.setupHtfMode);
  const resolved: BacktestParams = {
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
    requireHtf: params.requireHtf ?? effectiveHtfMode === "required",
    requireKillZone: params.requireKillZone ?? baseConfig.setupRequireKillZone,
    dcaEnabled: params.dcaEnabled ?? baseConfig.setupDcaEnabled,
    maxConcurrentTrades:
      params.maxConcurrentTrades ?? baseConfig.setupMaxConcurrentTrades,
    shockGuard: params.shockGuard ?? baseConfig.setupShockGuard,
    useHybridConfluence:
      params.useHybridConfluence ?? baseConfig.setupUseHybridConfluence,
    twoZoneSplit: params.twoZoneSplit ?? baseConfig.setupTwoZoneSplit,
    feeRatePerSide: params.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide:
      params.slippageRatePerSide ?? DEFAULT_SLIPPAGE_RATE_PER_SIDE,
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

function buildSweepGrid(options: BacktestSuiteOptions): BacktestParams[] {
  const minRrs = uniqueSortedNumbers(options.minRrValues, [2]);
  const entryModes = uniqueValues<TradeEntryMode>(options.entryModes, [
    "midpoint",
  ]);
  const slBuffers = uniqueSortedNumbers(options.slAtrBuffers, [0.1]);
  const htfFlags = uniqueValues(options.requireHtfOptions, [false]);
  const kzFlags = uniqueValues(options.requireKillZoneOptions, [false]);
  const dcaFlags = uniqueValues(options.dcaOptions, [false]);
  const strictMode =
    options.baselineParams?.strictMode ?? DEFAULT_ENGINE_CONFIG.setupStrictMode;
  const exitMode =
    options.baselineParams?.exitMode ?? DEFAULT_ENGINE_CONFIG.setupExitMode;
  const triggerLookbackBars =
    options.baselineParams?.triggerLookbackBars ??
    DEFAULT_ENGINE_CONFIG.triggerLookbackBars;
  const maxRiskAtr =
    options.baselineParams?.maxRiskAtr ?? DEFAULT_ENGINE_CONFIG.setupMaxRiskAtr;
  const minRiskPct =
    options.baselineParams?.minRiskPct ?? DEFAULT_ENGINE_CONFIG.setupMinRiskPct;
  const minScore =
    options.baselineParams?.minScore ?? DEFAULT_ENGINE_CONFIG.setupMinScore;
  const requireRejectionBody =
    options.baselineParams?.requireRejectionBody ??
    DEFAULT_ENGINE_CONFIG.setupRequireRejectionBody;
  const shockGuard =
    options.baselineParams?.shockGuard ?? DEFAULT_ENGINE_CONFIG.setupShockGuard;
  const useHybridConfluence =
    options.baselineParams?.useHybridConfluence ??
    DEFAULT_ENGINE_CONFIG.setupUseHybridConfluence;
  const twoZoneSplit =
    options.baselineParams?.twoZoneSplit ??
    DEFAULT_ENGINE_CONFIG.setupTwoZoneSplit;
  const feeRatePerSide =
    options.baselineParams?.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE;
  const slippageRatePerSide =
    options.baselineParams?.slippageRatePerSide ??
    DEFAULT_SLIPPAGE_RATE_PER_SIDE;

  const grid: BacktestParams[] = [];
  for (const minRr of minRrs) {
    for (const entryMode of entryModes) {
      for (const slAtrBuffer of slBuffers) {
        for (const requireHtf of htfFlags) {
          for (const requireKillZone of kzFlags) {
            for (const dcaEnabled of dcaFlags) {
              grid.push({
                strictMode,
                exitMode,
                triggerLookbackBars,
                htfMode: requireHtf ? "required" : "score",
                minRr,
                entryMode,
                slAtrBuffer,
                maxRiskAtr,
                minRiskPct,
                minScore,
                requireRejectionBody,
                requireHtf,
                requireKillZone,
                dcaEnabled,
                shockGuard,
                useHybridConfluence,
                twoZoneSplit,
                feeRatePerSide,
                slippageRatePerSide,
              });
            }
          }
        }
      }
    }
  }
  return grid;
}

function pickBestTrainRow(rows: readonly BacktestSweepRow[]): BacktestSweepRow | null {
  if (rows.length === 0) return null;
  const withEnoughTrades = rows.filter(
    (r) => r.metrics.totalTrades >= MIN_WALK_FORWARD_TRAIN_TRADES
  );
  const withAnyTrades = rows.filter((r) => r.metrics.totalTrades > 0);
  const pool =
    withEnoughTrades.length > 0
      ? withEnoughTrades
      : withAnyTrades.length > 0
        ? withAnyTrades
        : rows;

  const sorted = [...pool].sort((a, b) => {
    if (b.metrics.profitFactor !== a.metrics.profitFactor) {
      return b.metrics.profitFactor - a.metrics.profitFactor;
    }
    if (b.metrics.expectancy !== a.metrics.expectancy) {
      return b.metrics.expectancy - a.metrics.expectancy;
    }
    return b.metrics.totalTrades - a.metrics.totalTrades;
  });

  return sorted[0] ?? null;
}

/**
 * Runs headless backtest comparison (DCA off vs DCA on), parameter grid sweep,
 * and optional 70% Train / 30% Test out-of-sample walk-forward validation.
 */
export function runBacktestSuite(
  candles: readonly Candle[],
  options: BacktestSuiteOptions = {}
): BacktestSuiteResult {
  const baseConfig = options.baseConfig ?? DEFAULT_ENGINE_CONFIG;
  const nyResolver = options.nyTimeResolver ?? createIntlNyTimeResolver();
  const htfSeries = options.htfSeries ?? [];

  const baseParams: BacktestParams = {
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
    requireHtf:
      options.baselineParams?.requireHtf ??
      (options.baselineParams?.htfMode ?? baseConfig.setupHtfMode) ===
        "required",
    requireKillZone: options.baselineParams?.requireKillZone ?? false,
    dcaEnabled: false,
    shockGuard:
      options.baselineParams?.shockGuard ?? baseConfig.setupShockGuard,
    useHybridConfluence:
      options.baselineParams?.useHybridConfluence ??
      baseConfig.setupUseHybridConfluence,
    twoZoneSplit:
      options.baselineParams?.twoZoneSplit ?? baseConfig.setupTwoZoneSplit,
    feeRatePerSide:
      options.baselineParams?.feeRatePerSide ?? DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide:
      options.baselineParams?.slippageRatePerSide ??
      DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  };

  const fullContext = prepareBacktestContext(
    candles,
    baseConfig,
    nyResolver,
    htfSeries
  );
  const dcaOff = evaluateBacktestParams(fullContext, {
    ...baseParams,
    dcaEnabled: false,
  });
  const dcaOn = evaluateBacktestParams(fullContext, {
    ...baseParams,
    dcaEnabled: true,
  });

  const grid = buildSweepGrid(options);
  const sweep: BacktestSweepRow[] = grid.map((params) => {
    const res = evaluateBacktestParams(fullContext, params);
    return { params, metrics: res.metrics };
  });
  sweep.sort((a, b) => {
    if (b.metrics.profitFactor !== a.metrics.profitFactor) {
      return b.metrics.profitFactor - a.metrics.profitFactor;
    }
    if (b.metrics.expectancy !== a.metrics.expectancy) {
      return b.metrics.expectancy - a.metrics.expectancy;
    }
    return b.metrics.totalTrades - a.metrics.totalTrades;
  });

  let walkForward: WalkForwardResult | null = null;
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
    const bestTrain = pickBestTrainRow(trainRows);

    if (bestTrain) {
      const testCtx = prepareBacktestContext(
        testCandles,
        baseConfig,
        nyResolver,
        htfSeries
      );
      const testRes = evaluateBacktestParams(testCtx, bestTrain.params);
      walkForward = {
        splitIndex,
        splitTime,
        trainCandleCount: trainCandles.length,
        testCandleCount: testCandles.length,
        bestParams: bestTrain.params,
        trainMetrics: bestTrain.metrics,
        testMetrics: testRes.metrics,
        testEquityCurve: testRes.equityCurve,
        remainsProfitable:
          testRes.metrics.totalTrades > 0 &&
          testRes.metrics.profitFactor > 1 &&
          testRes.metrics.avgR > 0,
      };
    }
  }

  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    candleCount: candles.length,
    startTime: first ? first.time : null,
    endTime: last ? last.time : null,
    dcaOff,
    dcaOn,
    sweep,
    walkForward,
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
      requireHtf: false,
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
      requireHtf: true,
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
      requireHtf: false,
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
      requireHtf: false,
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
      requireHtf: false,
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
      requireHtf: false,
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
      requireHtf: false,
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
      requireHtf: false,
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
      requireHtf: true,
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
      requireHtf: true,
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
      requireHtf: true,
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
      requireHtf: true,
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
  readonly trainProfitFactor: number;
  readonly testTrades: number;
  readonly testWins: number;
  readonly testLosses: number;
  readonly testWinRate: number;
  readonly testTotalR: number;
  readonly testAvgR: number;
  readonly testProfitFactor: number;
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
    const trainProfitFactor =
      a.trainGrossLossR > 0
        ? a.trainGrossProfitR / a.trainGrossLossR
        : a.trainGrossProfitR > 0
          ? 999.99
          : 0;
    const testProfitFactor =
      a.testGrossLossR > 0
        ? a.testGrossProfitR / a.testGrossLossR
        : a.testGrossProfitR > 0
          ? 999.99
          : 0;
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
  nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver()
): MatrixComparisonRow[] {
  if (candles.length < 40) return [];
  const splitIndex = Math.floor(candles.length * 0.7);
  const trainSlice = candles.slice(0, splitIndex);
  const testSlice = candles.slice(splitIndex);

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
    const trainRes = evaluateBacktestParams(trainCtx, v.params);
    const testRes = evaluateBacktestParams(testCtx, v.params);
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
        testRes.metrics.totalTrades > 0 &&
        testRes.metrics.profitFactor > 1 &&
        testRes.metrics.avgR > 0,
    };
  });
}
