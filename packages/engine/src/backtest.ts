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
  applyHtfAlignmentToTradeSetups,
  detectTradeSetups,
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
  type TradeSetup,
  type TradeSetupStatus,
} from "./types.js";

export interface BacktestParams {
  readonly minRr: number;
  readonly entryMode: TradeEntryMode;
  readonly slAtrBuffer: number;
  readonly requireHtf: boolean;
  readonly requireKillZone: boolean;
  readonly dcaEnabled: boolean;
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
    },
    htfInputs,
  };
}

/**
 * Computes full backtest metrics and cumulative-R equity curve from causal trade setups.
 */
export function evaluateSetupsMetrics(setups: readonly TradeSetup[]): {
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
        r: s.realizedR ?? s.tp1Rr,
        status: s.status,
        direction: s.direction,
      });
    } else if (s.status === "tp2") {
      tp2 += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.tp2At ?? s.formedAt,
        r: s.realizedR ?? s.tp2Rr ?? s.tp1Rr,
        status: s.status,
        direction: s.direction,
      });
    } else if (s.status === "stopped") {
      stopped += 1;
      resolvedSetups.push({
        time: s.resolvedAt ?? s.stoppedAt ?? s.formedAt,
        r: s.realizedR ?? -1,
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
  const rawSetups = detectTradeSetups(context.inputs, {
    setupEntryMode: params.entryMode,
    setupMinRr: params.minRr,
    setupSlAtrBuffer: params.slAtrBuffer,
    setupRequireKillZone: params.requireKillZone,
    setupDcaEnabled: params.dcaEnabled,
  });
  const setups = applyHtfAlignmentToTradeSetups(
    rawSetups,
    context.htfInputs,
    context.htfInputs.length > 0,
    params.requireHtf
  );
  const { metrics, equityCurve } = evaluateSetupsMetrics(setups);
  return {
    params,
    metrics,
    equityCurve,
    setups,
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
  const resolved: BacktestParams = {
    minRr: params.minRr ?? baseConfig.setupMinRr,
    entryMode: params.entryMode ?? baseConfig.setupEntryMode,
    slAtrBuffer: params.slAtrBuffer ?? baseConfig.setupSlAtrBuffer,
    requireHtf: params.requireHtf ?? baseConfig.setupRequireHtf,
    requireKillZone: params.requireKillZone ?? baseConfig.setupRequireKillZone,
    dcaEnabled: params.dcaEnabled ?? baseConfig.setupDcaEnabled,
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

  const grid: BacktestParams[] = [];
  for (const minRr of minRrs) {
    for (const entryMode of entryModes) {
      for (const slAtrBuffer of slBuffers) {
        for (const requireHtf of htfFlags) {
          for (const requireKillZone of kzFlags) {
            for (const dcaEnabled of dcaFlags) {
              grid.push({
                minRr,
                entryMode,
                slAtrBuffer,
                requireHtf,
                requireKillZone,
                dcaEnabled,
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
  const withEnoughTrades = rows.filter((r) => r.metrics.totalTrades >= 3);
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
    minRr: options.baselineParams?.minRr ?? baseConfig.setupMinRr,
    entryMode: options.baselineParams?.entryMode ?? baseConfig.setupEntryMode,
    slAtrBuffer:
      options.baselineParams?.slAtrBuffer ?? baseConfig.setupSlAtrBuffer,
    requireHtf: options.baselineParams?.requireHtf ?? false,
    requireKillZone: options.baselineParams?.requireKillZone ?? false,
    dcaEnabled: false,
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
