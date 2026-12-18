import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  computeConfigHash,
  createIntlNyTimeResolver,
  evaluateBacktestParams,
  evaluateSetupsMetrics,
  formatProfitFactor,
  getDefaultSlippageForSymbol,
  getStrategyProfile,
  prepareBacktestContext,
  simulatePortfolioRisk,
  type BacktestMetrics,
  type BacktestParams,
  type Candle,
  type EngineConfig,
  type HistoricalFundingRate,
  type HtfCandleSeriesInput,
  type PortfolioRiskOptions,
  type PortfolioRiskSimulationResult,
  type PortfolioRiskTradeInput,
  type TradeCrowdingFilterMode,
  type TradeSetup,
} from "../packages/engine/src/index.js";
import {
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
} from "../packages/engine/src/backtest.js";
import {
  discoverCachedUniverseSymbols,
  evaluateRule5Verdict,
  filterWeekdayNySetups,
  isCachedCandleRecord,
  isCachedFundingRecord,
  parseShowdownCliArgs,
  readValidatedCacheArray,
  type DiscoveredCachedSymbol,
  type Rule5Evaluation,
} from "./researchUtils.js";

interface Loaded1hSymbolData {
  readonly symbol: string;
  readonly candles: readonly Candle[];
  readonly htfSeries: readonly HtfCandleSeriesInput[];
  readonly fundingRates: readonly HistoricalFundingRate[];
}

interface Candidate1h {
  readonly id: string;
  readonly label: string;
  readonly weekdayOnlyNy: boolean;
  readonly requireKillZone: boolean;
  readonly minRelVolume: number;
  readonly crowdingFilter: TradeCrowdingFilterMode;
  readonly crowdingWindowDays: number;
  readonly crowdingHighPct: number;
  readonly crowdingLowPct: number;
}

interface TaggedSetup {
  readonly symbol: string;
  readonly setup: TradeSetup;
}

interface WindowMetricsBundle {
  readonly metrics: BacktestMetrics;
  readonly stressMetrics: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly tagged: readonly TaggedSetup[];
}

interface Candidate1hEvaluation {
  readonly candidate: Candidate1h;
  readonly train: WindowMetricsBundle;
  readonly oos: WindowMetricsBundle;
  readonly oosBySymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly symbolsImproved: number;
  readonly rule5: Rule5Evaluation;
}

interface PeriodBucketRow {
  readonly period: string;
  readonly trades: number;
  readonly wins: number;
  readonly winRate: number;
  readonly totalR: number;
  readonly avgR: number;
  readonly profitFactor: number | null;
  readonly maxDrawdown: number;
}

interface PortfolioScenarioSpec {
  readonly id: string;
  readonly label: string;
  readonly options: Omit<
    PortfolioRiskOptions,
    "btcCandles" | "btcCandlesByTimeframe"
  >;
}

const WINDOW_COUNT = 6;
const TRAIN_FRAC = 0.4;
const TEST_FRAC = 0.1;

const CANDIDATES_1H: readonly Candidate1h[] = [
  {
    id: "BASE_1H",
    label: "Baseline (`quality93b` on `1h`)",
    weekdayOnlyNy: false,
    requireKillZone: false,
    minRelVolume: 0,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "H20_WEEKDAY_1H",
    label: "Mon–Fri NY (`weekdayOnlyNy`)",
    weekdayOnlyNy: true,
    requireKillZone: false,
    minRelVolume: 0,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "H12_FUNDING_1H",
    label: "Causal Funding P90/P10 (30d)",
    weekdayOnlyNy: false,
    requireKillZone: false,
    minRelVolume: 0,
    crowdingFilter: "funding_only",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "H20_KILLZONE_1H",
    label: "NY/London Kill Zones",
    weekdayOnlyNy: false,
    requireKillZone: true,
    minRelVolume: 0,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "COMBO_KZ_FUND_1H",
    label: "Kill Zones + Funding P90/P10",
    weekdayOnlyNy: false,
    requireKillZone: true,
    minRelVolume: 0,
    crowdingFilter: "funding_only",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "COMBO_KZ_WD_1H",
    label: "Kill Zones + Weekday NY",
    weekdayOnlyNy: true,
    requireKillZone: true,
    minRelVolume: 0,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "H10_RV12_1H",
    label: "Rel Volume >= 1.2x SMA20",
    weekdayOnlyNy: false,
    requireKillZone: false,
    minRelVolume: 1.2,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "H10_RV15_1H",
    label: "Rel Volume >= 1.5x SMA20",
    weekdayOnlyNy: false,
    requireKillZone: false,
    minRelVolume: 1.5,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
];

const PORTFOLIO_SCENARIOS: readonly PortfolioScenarioSpec[] = [
  { id: "UNCAPPED", label: "Uncapped (no limits)", options: {} },
  {
    id: "MAX_OPEN_3",
    label: "maxSimultaneousOpenTrades=3",
    options: { maxSimultaneousOpenTrades: 3 },
  },
  {
    id: "MAX_OPEN_5",
    label: "maxSimultaneousOpenTrades=5",
    options: { maxSimultaneousOpenTrades: 5 },
  },
  {
    id: "MAX_CORR_2",
    label: "maxCorrelatedSameDirTrades=2 (BTC corr > 0.8)",
    options: {
      maxCorrelatedSameDirTrades: 2,
      correlationThreshold: 0.8,
      correlationLookbackDays: 30,
    },
  },
  {
    id: "DAILY_LOSS_2R",
    label: "dailyLossLimitR=-2R",
    options: { dailyLossLimitR: 2 },
  },
  {
    id: "DAILY_LOSS_3R",
    label: "dailyLossLimitR=-3R",
    options: { dailyLossLimitR: 3 },
  },
  {
    id: "COMBO_CAP3_CORR2_DL2",
    label: "Combined (maxOpen=3, maxCorr=2, dailyLoss=-2R)",
    options: {
      maxSimultaneousOpenTrades: 3,
      maxCorrelatedSameDirTrades: 2,
      correlationThreshold: 0.8,
      correlationLookbackDays: 30,
      dailyLossLimitR: 2,
    },
  },
  {
    id: "COMBO_CAP5_CORR2_DL3",
    label: "Combined (maxOpen=5, maxCorr=2, dailyLoss=-3R)",
    options: {
      maxSimultaneousOpenTrades: 5,
      maxCorrelatedSameDirTrades: 2,
      correlationThreshold: 0.8,
      correlationLookbackDays: 30,
      dailyLossLimitR: 3,
    },
  },
];

function getCommitHash(): string {
  try {
    const hash = execSync("git rev-parse --short HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const dirty =
      execSync("git status --porcelain", {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim().length > 0;
    return dirty ? `${hash} (dirty)` : hash;
  } catch {
    return "unknown";
  }
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function fmtR(v: number): string {
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(3)}R`;
}

function fmtDate(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function load1hSymbol(discovered: DiscoveredCachedSymbol): Loaded1hSymbolData {
  const c1h = readValidatedCacheArray(
    discovered.files.tf1h,
    isCachedCandleRecord,
    200
  );
  const h4 = readValidatedCacheArray(
    discovered.files.htf4h,
    isCachedCandleRecord,
    20
  );
  const h1d = readValidatedCacheArray(
    discovered.files.htf1d,
    isCachedCandleRecord,
    20
  );
  const funding = readValidatedCacheArray(
    discovered.files.funding,
    isCachedFundingRecord,
    1
  );

  if (!c1h || !h4 || !h1d || !funding) {
    throw new Error(`Invalid cached 1h/HTF/funding files for ${discovered.symbol}`);
  }

  return {
    symbol: discovered.symbol,
    candles: c1h,
    htfSeries: [
      { htf: "4h", candles: h4 },
      { htf: "1d", candles: h1d },
    ],
    fundingRates: funding,
  };
}

function getRollingWindowSlices(
  candles: readonly Candle[]
): readonly {
  readonly windowIdx: number;
  readonly trainSlice: readonly Candle[];
  readonly testSlice: readonly Candle[];
}[] {
  const n = candles.length;
  const trainLen = Math.max(250, Math.floor(n * TRAIN_FRAC));
  const testLen = Math.max(80, Math.floor(n * TEST_FRAC));
  const windows: {
    readonly windowIdx: number;
    readonly trainSlice: readonly Candle[];
    readonly testSlice: readonly Candle[];
  }[] = [];

  for (let w = 0; w < WINDOW_COUNT; w++) {
    const startIdx = Math.floor(w * TEST_FRAC * n);
    const splitIdx = startIdx + trainLen;
    const endIdx = Math.min(n, splitIdx + testLen);
    if (splitIdx >= n || endIdx - splitIdx < 40) break;
    windows.push({
      windowIdx: w + 1,
      trainSlice: candles.slice(startIdx, splitIdx),
      testSlice: candles.slice(splitIdx, endIdx),
    });
  }
  return windows;
}

function build1hParams(
  baseConfig: EngineConfig,
  symbol: string,
  cand: Candidate1h,
  fundingRates: readonly HistoricalFundingRate[],
  costMultiplier = 1
): BacktestParams {
  return {
    symbol,
    strictMode: baseConfig.setupStrictMode,
    exitMode: baseConfig.setupExitMode,
    triggerLookbackBars: baseConfig.triggerLookbackBars,
    htfMode: baseConfig.setupHtfMode,
    minRr: baseConfig.setupMinRr,
    entryMode: baseConfig.setupEntryMode,
    slAtrBuffer: baseConfig.setupSlAtrBuffer,
    maxRiskAtr: baseConfig.setupMaxRiskAtr,
    minRiskPct: baseConfig.setupMinRiskPct,
    minScore: baseConfig.setupMinScore,
    requireRejectionBody: baseConfig.setupRequireRejectionBody,
    requireKillZone: cand.requireKillZone,
    dcaEnabled: baseConfig.setupDcaEnabled,
    maxConcurrentTrades: baseConfig.setupMaxConcurrentTrades,
    shockGuard: baseConfig.setupShockGuard,
    useHybridConfluence: baseConfig.setupUseHybridConfluence,
    twoZoneSplit: baseConfig.setupTwoZoneSplit,
    fvgMaxMitigationPct: baseConfig.setupFvgMaxMitigationPct,
    tpTradeThroughAtr: baseConfig.setupTpTradeThroughAtr,
    tpTradeThroughTick: baseConfig.setupTpTradeThroughTick,
    confirmEntryMode: baseConfig.setupConfirmEntryMode,
    minNetRr: baseConfig.setupMinNetRr,
    triggerScope: baseConfig.setupTriggerScope,
    minAtrPct: baseConfig.setupMinAtrPct,
    maxAtrPct: baseConfig.setupMaxAtrPct,
    maxBarRangeAtr: baseConfig.setupMaxBarRangeAtr,
    trailRunnerOnSwing: baseConfig.setupTrailRunnerOnSwing,
    excludeInternalSwingTargets: baseConfig.setupExcludeInternalSwingTargets,
    htfEmaPeriod: baseConfig.setupHtfEmaPeriod,
    poiMaxAgeBars: baseConfig.setupPoiMaxAgeBars,
    fvgPoiMinAtr: baseConfig.setupFvgPoiMinAtr,
    maxConsecutiveLosses: baseConfig.setupMaxConsecutiveLosses,
    lossCooldownBars: baseConfig.setupLossCooldownBars,
    dailyLossLimitR: baseConfig.setupDailyLossLimitR,
    regimeFilter: baseConfig.setupRegimeFilter,
    regimeAdxPeriod: baseConfig.setupRegimeAdxPeriod,
    regimeAdxMin: baseConfig.setupRegimeAdxMin,
    regimeAtrWindow: baseConfig.setupRegimeAtrWindow,
    regimeAtrMinPct: baseConfig.setupRegimeAtrMinPct,
    families: baseConfig.setupFamilies,
    useIfvgPoi: baseConfig.setupUseIfvgPoi,
    ifvgConfluenceScore: baseConfig.setupIfvgConfluenceScore,
    minRelVolume: cand.minRelVolume,
    vpConfluence: baseConfig.setupVpConfluence,
    vpConfluenceScore: baseConfig.setupVpConfluenceScore,
    avoidLowVolumeNodeTp: baseConfig.setupAvoidLowVolumeNodeTp,
    partial1rBe: baseConfig.setupPartial1rBe,
    trailStructureAfterTp1: baseConfig.setupTrailStructureAfterTp1,
    timeStopBars: baseConfig.setupTimeStopBars,
    shockBlackoutAtrMult: baseConfig.setupShockBlackoutAtrMult,
    shockBlackoutBars: baseConfig.setupShockBlackoutBars,
    crowdingFilter: cand.crowdingFilter,
    crowdingFundingWindowDays: cand.crowdingWindowDays,
    crowdingFundingHighPct: cand.crowdingHighPct,
    crowdingFundingLowPct: cand.crowdingLowPct,
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier,
    fundingCostEnabled: true,
    fundingRates,
  };
}

function evaluateTaggedMetrics(
  tagged: readonly TaggedSetup[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>,
  costMultiplier: number
): BacktestMetrics {
  const setupToSymbol = new Map<TradeSetup, string>();
  for (const t of tagged) {
    setupToSymbol.set(t.setup, t.symbol);
  }
  return evaluateSetupsMetrics(
    tagged.map((t) => t.setup),
    {
      resolveSetupCosts: (setup) => {
        const sym = setupToSymbol.get(setup) ?? "BTCUSDT";
        return {
          symbol: sym,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(sym),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier,
          fundingCostEnabled: true,
          fundingRates: fundingBySymbol.get(sym) ?? [],
        };
      },
    }
  ).metrics;
}

function groupByPeriod(
  tagged: readonly TaggedSetup[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>,
  kind: "month" | "quarter"
): PeriodBucketRow[] {
  const buckets = new Map<string, TaggedSetup[]>();
  for (const t of tagged) {
    const closeSec =
      t.setup.resolvedAt ?? t.setup.stoppedAt ?? t.setup.tp2At ?? t.setup.tp1At;
    if (closeSec === undefined) continue;
    const d = new Date(closeSec * 1000).toISOString();
    const key =
      kind === "month"
        ? d.slice(0, 7)
        : `${d.slice(0, 4)}-Q${String(Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1)}`;
    const list = buckets.get(key) ?? [];
    list.push(t);
    buckets.set(key, list);
  }

  return [...buckets.keys()].sort().map((period) => {
    const group = buckets.get(period) ?? [];
    const m = evaluateTaggedMetrics(group, fundingBySymbol, 1);
    return {
      period,
      trades: m.totalTrades,
      wins: m.wins,
      winRate: m.winRate,
      totalR: m.totalR,
      avgR: m.avgR,
      profitFactor: m.profitFactor,
      maxDrawdown: m.maxDrawdown,
    };
  });
}

function runPortfolioSuite(
  taggedOos: readonly TaggedSetup[],
  symbolLookup: ReadonlyMap<string, Loaded1hSymbolData>,
  btcCandles: readonly Candle[]
): readonly {
  readonly spec: PortfolioScenarioSpec;
  readonly result: PortfolioRiskSimulationResult;
}[] {
  const inputs: PortfolioRiskTradeInput[] = [];
  for (const t of taggedOos) {
    const symData = symbolLookup.get(t.symbol);
    if (!symData) continue;
    inputs.push({
      symbol: t.symbol,
      timeframe: "1h",
      setup: t.setup,
      candles: symData.candles,
      fundingRates: symData.fundingRates,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: getDefaultSlippageForSymbol(t.symbol),
      stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
      costMultiplier: 1,
      fundingCostEnabled: true,
    });
  }

  return PORTFOLIO_SCENARIOS.map((spec) => ({
    spec,
    result: simulatePortfolioRisk(inputs, {
      ...spec.options,
      btcCandles,
      btcCandlesByTimeframe: { "1h": btcCandles },
    }),
  }));
}

interface CandidateMutableBuckets {
  readonly trainTagged: TaggedSetup[];
  trainPosWindows: number;
  trainTotalWindows: number;
  readonly oosTagged: TaggedSetup[];
  oosPosWindows: number;
  oosTotalWindows: number;
}

function finalizeBucket(
  tagged: readonly TaggedSetup[],
  positiveWindows: number,
  totalWindows: number,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): WindowMetricsBundle {
  return {
    metrics: evaluateTaggedMetrics(tagged, fundingBySymbol, 1),
    stressMetrics: evaluateTaggedMetrics(tagged, fundingBySymbol, 1.5),
    positiveWindows,
    totalWindows,
    tagged,
  };
}

function main(): void {
  const cli = parseShowdownCliArgs(process.argv.slice(2));
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(scriptDir, "..");
  const cacheDir = cli.cacheDir
    ? path.resolve(cli.cacheDir)
    : path.join(rootDir, ".cache", "backtest");

  const discovered = discoverCachedUniverseSymbols(
    cacheDir,
    cli.targetCandles,
    cli.symbols
  );
  if (discovered.length < cli.minSymbols) {
    throw new Error(
      `Found ${String(discovered.length)} cached symbols in ${cacheDir}, below --min-symbols=${String(cli.minSymbols)}.`
    );
  }

  const profile = getStrategyProfile("quality93b");
  const baseConfig = profile.config;
  const configHash = computeConfigHash(baseConfig);
  const commitHash = getCommitHash();
  const nyResolver = createIntlNyTimeResolver();

  const symbolList = discovered.map((d) => d.symbol);
  console.log(
    `[1h-deep-dive] Discovered ${String(discovered.length)} cached symbols: ${symbolList.join(", ")}`
  );

  const loadedSymbols: Loaded1hSymbolData[] = discovered.map(load1hSymbol);
  const symbolLookup = new Map<string, Loaded1hSymbolData>();
  const fundingBySymbol = new Map<string, readonly HistoricalFundingRate[]>();
  for (const s of loadedSymbols) {
    symbolLookup.set(s.symbol, s);
    fundingBySymbol.set(s.symbol, s.fundingRates);
  }
  const btcData = symbolLookup.get("BTCUSDT");

  const buckets = new Map<string, CandidateMutableBuckets>();
  for (const c of CANDIDATES_1H) {
    buckets.set(c.id, {
      trainTagged: [],
      trainPosWindows: 0,
      trainTotalWindows: 0,
      oosTagged: [],
      oosPosWindows: 0,
      oosTotalWindows: 0,
    });
  }

  console.log(
    `[1h-deep-dive] Evaluating ${String(CANDIDATES_1H.length)} pre-registered 1h candidates across ${String(loadedSymbols.length)} symbols x ${String(WINDOW_COUNT)} windows...`
  );

  for (let idx = 0; idx < loadedSymbols.length; idx++) {
    const symData = loadedSymbols[idx];
    if (!symData) continue;
    const slices = getRollingWindowSlices(symData.candles);

    for (const slice of slices) {
      const trainCtx = prepareBacktestContext(
        slice.trainSlice,
        baseConfig,
        nyResolver,
        symData.htfSeries,
        { fundingRates: symData.fundingRates }
      );
      const testCtx = prepareBacktestContext(
        slice.testSlice,
        baseConfig,
        nyResolver,
        symData.htfSeries,
        { fundingRates: symData.fundingRates }
      );

      for (const cand of CANDIDATES_1H) {
        const b = buckets.get(cand.id);
        if (!b) continue;
        const params = build1hParams(
          baseConfig,
          symData.symbol,
          cand,
          symData.fundingRates,
          1
        );

        const trainRaw = evaluateBacktestParams(trainCtx, params);
        const trainSetups = cand.weekdayOnlyNy
          ? filterWeekdayNySetups(trainRaw.setups)
          : trainRaw.setups;
        for (const st of trainSetups) {
          b.trainTagged.push({ symbol: symData.symbol, setup: st });
        }
        const trainSliceM = evaluateSetupsMetrics(trainSetups, {
          symbol: symData.symbol,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(symData.symbol),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: symData.fundingRates,
        }).metrics;
        b.trainTotalWindows += 1;
        if (trainSliceM.totalTrades > 0 && trainSliceM.expectancy > 0) {
          b.trainPosWindows += 1;
        }

        const testRaw = evaluateBacktestParams(testCtx, params);
        const testSetups = cand.weekdayOnlyNy
          ? filterWeekdayNySetups(testRaw.setups)
          : testRaw.setups;
        for (const st of testSetups) {
          b.oosTagged.push({ symbol: symData.symbol, setup: st });
        }
        const testSliceM = evaluateSetupsMetrics(testSetups, {
          symbol: symData.symbol,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(symData.symbol),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: symData.fundingRates,
        }).metrics;
        b.oosTotalWindows += 1;
        if (testSliceM.totalTrades > 0 && testSliceM.expectancy > 0) {
          b.oosPosWindows += 1;
        }
      }
    }

    if ((idx + 1) % 5 === 0 || idx === loadedSymbols.length - 1) {
      console.log(
        `[1h-deep-dive] Processed ${String(idx + 1)}/${String(loadedSymbols.length)} symbols...`
      );
    }
  }

  const baseBucket = buckets.get("BASE_1H");
  if (!baseBucket) throw new Error("Missing BASE_1H bucket");
  const baseOos = finalizeBucket(
    baseBucket.oosTagged,
    baseBucket.oosPosWindows,
    baseBucket.oosTotalWindows,
    fundingBySymbol
  );

  const baseOosBySym = new Map<string, BacktestMetrics>();
  for (const sym of symbolList) {
    baseOosBySym.set(
      sym,
      evaluateTaggedMetrics(
        baseOos.tagged.filter((t) => t.symbol === sym),
        fundingBySymbol,
        1
      )
    );
  }

  const evaluations: Candidate1hEvaluation[] = CANDIDATES_1H.map((cand) => {
    const b = buckets.get(cand.id);
    if (!b) throw new Error(`Missing bucket for ${cand.id}`);
    const train = finalizeBucket(
      b.trainTagged,
      b.trainPosWindows,
      b.trainTotalWindows,
      fundingBySymbol
    );
    const oos =
      cand.id === "BASE_1H"
        ? baseOos
        : finalizeBucket(
            b.oosTagged,
            b.oosPosWindows,
            b.oosTotalWindows,
            fundingBySymbol
          );

    const oosBySymbol = new Map<string, BacktestMetrics>();
    let symbolsImproved = 0;
    for (const sym of symbolList) {
      const m =
        cand.id === "BASE_1H"
          ? (baseOosBySym.get(sym) ??
            evaluateTaggedMetrics([], fundingBySymbol, 1))
          : evaluateTaggedMetrics(
              oos.tagged.filter((t) => t.symbol === sym),
              fundingBySymbol,
              1
            );
      oosBySymbol.set(sym, m);
      const bm = baseOosBySym.get(sym);
      if (cand.id !== "BASE_1H" && bm && m.expectancy > bm.expectancy) {
        symbolsImproved += 1;
      }
    }

    const rule5 =
      cand.id === "BASE_1H"
        ? {
            beatsOosExpectancy: false,
            positiveOosExpectancy: oos.metrics.expectancy > 0,
            positiveStress15xExpectancy: oos.stressMetrics.expectancy > 0,
            meetsMinTrades: oos.metrics.totalTrades >= 100,
            improvesMajoritySymbols: false,
            majorityThreshold: Math.floor(symbolList.length / 2) + 1,
            passed: false,
            verdict: "REJECT" as const,
          }
        : evaluateRule5Verdict({
            baseOosExpectancy: baseOos.metrics.expectancy,
            candidateOosExpectancy: oos.metrics.expectancy,
            candidateStress15xExpectancy: oos.stressMetrics.expectancy,
            candidateOosTrades: oos.metrics.totalTrades,
            symbolsImproved,
            totalSymbols: symbolList.length,
            minPooledTrades: 100,
          });

    return {
      candidate: cand,
      train,
      oos,
      oosBySymbol,
      symbolsImproved,
      rule5,
    };
  });

  const baseEval = evaluations.find((e) => e.candidate.id === "BASE_1H");
  if (!baseEval) throw new Error("Missing BASE_1H evaluation");

  const adopters = evaluations
    .filter((e) => e.candidate.id !== "BASE_1H" && e.rule5.passed)
    .sort((a, b) => b.oos.metrics.expectancy - a.oos.metrics.expectancy);
  const topNonBase = [...evaluations]
    .filter((e) => e.candidate.id !== "BASE_1H")
    .sort((a, b) => b.oos.metrics.expectancy - a.oos.metrics.expectancy)[0];
  const topFocus = adopters[0] ?? topNonBase ?? baseEval;
  const hasRule5Winner = adopters.length > 0;

  console.log(
    `[1h-deep-dive] Top focus: ${topFocus.candidate.id} (OOS ${fmtR(topFocus.oos.metrics.expectancy)}, 1.5x Stress ${fmtR(topFocus.oos.stressMetrics.expectancy)}, Rule5=${topFocus.rule5.verdict}, Symbols=${String(topFocus.symbolsImproved)}/${String(symbolList.length)})`
  );

  // Time distribution (months & quarters)
  const baseMonths = groupByPeriod(baseEval.oos.tagged, fundingBySymbol, "month");
  const baseQuarters = groupByPeriod(
    baseEval.oos.tagged,
    fundingBySymbol,
    "quarter"
  );
  const focusMonths = groupByPeriod(topFocus.oos.tagged, fundingBySymbol, "month");
  const focusQuarters = groupByPeriod(
    topFocus.oos.tagged,
    fundingBySymbol,
    "quarter"
  );

  // Portfolio risk strictly on 1h OOS setups
  const btc1hCandles = btcData?.candles ?? [];
  const basePortfolio = runPortfolioSuite(
    baseEval.oos.tagged,
    symbolLookup,
    btc1hCandles
  );
  const focusPortfolio =
    topFocus.candidate.id === "BASE_1H"
      ? basePortfolio
      : runPortfolioSuite(topFocus.oos.tagged, symbolLookup, btc1hCandles);

  // Write report docs/reports/phase2-1h-deep-dive.md
  const reportDate = new Date().toISOString().slice(0, 10);
  const sampleFirst = loadedSymbols[0]?.candles[0]?.time ?? 0;
  const sampleLast =
    loadedSymbols[0]?.candles[loadedSymbols[0].candles.length - 1]?.time ?? 0;

  let basePosSymbols = 0;
  let focusPosSymbols = 0;
  for (const sym of symbolList) {
    const bm = baseEval.oosBySymbol.get(sym);
    const fm = topFocus.oosBySymbol.get(sym);
    if (bm && bm.totalTrades > 0 && bm.expectancy > 0) basePosSymbols += 1;
    if (fm && fm.totalTrades > 0 && fm.expectancy > 0) focusPosSymbols += 1;
  }

  const lines: string[] = [
    `# Phase 2 \`1h\` Deep-Dive Diagnostic (${String(symbolList.length)} Symbols)`,
    ``,
    `- **Date:** ${reportDate}`,
    `- **Commit:** \`${commitHash}\``,
    `- **Base Profile:** \`quality93b\` (\`${configHash}\`)`,
    `- **Timeframe:** Strictly \`1h\` (example ${loadedSymbols[0]?.symbol ?? "BTCUSDT"} span: ${fmtDate(sampleFirst)}..${fmtDate(sampleLast)})`,
    `- **Universe (${String(symbolList.length)} symbols):** ${symbolList.join(", ")}`,
    `- **Windows:** ${String(WINDOW_COUNT)} sliding windows per symbol (${String(baseEval.oos.totalWindows)} Train / ${String(baseEval.oos.totalWindows)} OOS slices total)`,
    `- **Realism:** \`0.04%\` fee/side, \`0.01%\` major / \`0.03%\` alt slippage, \`2x\` stop slippage, gap-through stops, historical 8h funding rates, and \`1.5x\` cost stress`,
    `- **Updated Rule 5 Adoption Guard:** Requires \`OOS Trades >= 100\`, \`OOS Exp > BASE\`, \`OOS Exp > 0\`, \`1.5x Stress Exp > 0\`, and \`>= ${String(baseEval.rule5.majorityThreshold)}/${String(symbolList.length)}\` symbols improved.`,
    ``,
    `## 1. Train vs Held-Out OOS Summary (\`1h\` Only)`,
    ``,
    `| Candidate | Description | Train Trades | Train WR | Train Exp | Train PF | OOS Trades | OOS WR | OOS Exp | OOS PF | OOS Total R | OOS Max DD | 1.5x Stress Exp | 1.5x Stress PF | Pos OOS Win | Symbols Imp | Verdict |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`,
  ];

  for (const ev of evaluations) {
    const tr = ev.train.metrics;
    const oos = ev.oos.metrics;
    const st = ev.oos.stressMetrics;
    const symImpStr =
      ev.candidate.id === "BASE_1H"
        ? "—"
        : `${String(ev.symbolsImproved)}/${String(symbolList.length)}`;
    const verdictStr =
      ev.candidate.id === "BASE_1H" ? "BASELINE" : ev.rule5.verdict;
    lines.push(
      `| \`${ev.candidate.id}\` | ${ev.candidate.label} | ${String(tr.totalTrades)} | ${fmtPct(tr.winRate)} | ${fmtR(tr.expectancy)} | ${formatProfitFactor(tr.profitFactor, tr.totalTrades)} | ${String(oos.totalTrades)} | ${fmtPct(oos.winRate)} | ${fmtR(oos.expectancy)} | ${formatProfitFactor(oos.profitFactor, oos.totalTrades)} | ${fmtR(oos.totalR)} | ${oos.maxDrawdown.toFixed(2)}R | ${fmtR(st.expectancy)} | ${formatProfitFactor(st.profitFactor, st.totalTrades)} | ${String(ev.oos.positiveWindows)}/${String(ev.oos.totalWindows)} | ${symImpStr} | **${verdictStr}** |`
    );
  }

  lines.push(
    ``,
    `## 2. Per-Symbol OOS Breakdown (${String(symbolList.length)} Symbols: \`BASE_1H\` vs \`${topFocus.candidate.id}\`)`,
    ``,
    hasRule5Winner
      ? `- Top Rule-5-passing \`1h\` candidate: **\`${topFocus.candidate.id}\`** (${topFocus.candidate.label}).`
      : `- **Note:** No pre-registered \`1h\` candidate passed every updated Rule 5 criterion; showing top OOS \`1h\` candidate **\`${topFocus.candidate.id}\`** (${topFocus.candidate.label}) vs \`BASE_1H\`.`,
    `- **Individually Positive Symbols (\`OOS Exp > 0\`):** \`BASE_1H\` = **${String(basePosSymbols)}/${String(symbolList.length)}**, \`${topFocus.candidate.id}\` = **${String(focusPosSymbols)}/${String(symbolList.length)}**.`,
    ``,
    `| Symbol | Base Trades | Base WR | Base Exp | Base PF | Base Total R | ${topFocus.candidate.id} Trades | ${topFocus.candidate.id} WR | ${topFocus.candidate.id} Exp | ${topFocus.candidate.id} PF | ${topFocus.candidate.id} Total R | Delta Exp | Improved? |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`
  );

  for (const sym of symbolList) {
    const bm = baseEval.oosBySymbol.get(sym);
    const fm = topFocus.oosBySymbol.get(sym);
    if (!bm || !fm) continue;
    const delta = fm.expectancy - bm.expectancy;
    const imp = fm.expectancy > bm.expectancy;
    lines.push(
      `| ${sym} | ${String(bm.totalTrades)} | ${fmtPct(bm.winRate)} | ${fmtR(bm.expectancy)} | ${formatProfitFactor(bm.profitFactor, bm.totalTrades)} | ${fmtR(bm.totalR)} | ${String(fm.totalTrades)} | ${fmtPct(fm.winRate)} | ${fmtR(fm.expectancy)} | ${formatProfitFactor(fm.profitFactor, fm.totalTrades)} | ${fmtR(fm.totalR)} | ${fmtR(delta)} | ${imp ? "Yes" : "No"} |`
    );
  }

  const basePosMonths = baseMonths.filter((m) => m.totalR > 0).length;
  const focusPosMonths = focusMonths.filter((m) => m.totalR > 0).length;
  const basePosQuarters = baseQuarters.filter((q) => q.totalR > 0).length;
  const focusPosQuarters = focusQuarters.filter((q) => q.totalR > 0).length;

  lines.push(
    ``,
    `## 3. Temporal Stability — Quarter-by-Quarter & Month-by-Month OOS Breakdown`,
    ``,
    `- **Positive Quarters:** \`BASE_1H\` = ${String(basePosQuarters)}/${String(baseQuarters.length)}, \`${topFocus.candidate.id}\` = ${String(focusPosQuarters)}/${String(focusQuarters.length)}`,
    `- **Positive Months:** \`BASE_1H\` = ${String(basePosMonths)}/${String(baseMonths.length)}, \`${topFocus.candidate.id}\` = ${String(focusPosMonths)}/${String(focusMonths.length)}`,
    ``,
    `### 3.1 Quarter-by-Quarter OOS (\`BASE_1H\` vs \`${topFocus.candidate.id}\`)`,
    ``,
    `| Quarter | Base Trades | Base WR | Base Exp | Base Total R | Base PF | ${topFocus.candidate.id} Trades | ${topFocus.candidate.id} WR | ${topFocus.candidate.id} Exp | ${topFocus.candidate.id} Total R | ${topFocus.candidate.id} PF |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`
  );

  const allQuarters = [
    ...new Set([
      ...baseQuarters.map((q) => q.period),
      ...focusQuarters.map((q) => q.period),
    ]),
  ].sort();
  const baseQMap = new Map(baseQuarters.map((q) => [q.period, q]));
  const focusQMap = new Map(focusQuarters.map((q) => [q.period, q]));

  for (const q of allQuarters) {
    const bq = baseQMap.get(q);
    const fq = focusQMap.get(q);
    lines.push(
      `| ${q} | ${String(bq?.trades ?? 0)} | ${fmtPct(bq?.winRate ?? 0)} | ${fmtR(bq?.avgR ?? 0)} | ${fmtR(bq?.totalR ?? 0)} | ${formatProfitFactor(bq?.profitFactor ?? 0, bq?.trades ?? 0)} | ${String(fq?.trades ?? 0)} | ${fmtPct(fq?.winRate ?? 0)} | ${fmtR(fq?.avgR ?? 0)} | ${fmtR(fq?.totalR ?? 0)} | ${formatProfitFactor(fq?.profitFactor ?? 0, fq?.trades ?? 0)} |`
    );
  }

  lines.push(
    ``,
    `### 3.2 Month-by-Month OOS (\`BASE_1H\` vs \`${topFocus.candidate.id}\`)`,
    ``,
    `| Month | Base Trades | Base WR | Base Exp | Base Total R | Base PF | Base MaxDD | ${topFocus.candidate.id} Trades | ${topFocus.candidate.id} WR | ${topFocus.candidate.id} Exp | ${topFocus.candidate.id} Total R | ${topFocus.candidate.id} PF | ${topFocus.candidate.id} MaxDD |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|`
  );

  const allMonths = [
    ...new Set([
      ...baseMonths.map((m) => m.period),
      ...focusMonths.map((m) => m.period),
    ]),
  ].sort();
  const baseMMap = new Map(baseMonths.map((m) => [m.period, m]));
  const focusMMap = new Map(focusMonths.map((m) => [m.period, m]));

  for (const mo of allMonths) {
    const bm = baseMMap.get(mo);
    const fm = focusMMap.get(mo);
    lines.push(
      `| ${mo} | ${String(bm?.trades ?? 0)} | ${fmtPct(bm?.winRate ?? 0)} | ${fmtR(bm?.avgR ?? 0)} | ${fmtR(bm?.totalR ?? 0)} | ${formatProfitFactor(bm?.profitFactor ?? 0, bm?.trades ?? 0)} | ${(bm?.maxDrawdown ?? 0).toFixed(2)}R | ${String(fm?.trades ?? 0)} | ${fmtPct(fm?.winRate ?? 0)} | ${fmtR(fm?.avgR ?? 0)} | ${fmtR(fm?.totalR ?? 0)} | ${formatProfitFactor(fm?.profitFactor ?? 0, fm?.trades ?? 0)} | ${(fm?.maxDrawdown ?? 0).toFixed(2)}R |`
    );
  }

  lines.push(
    ``,
    `## 4. Multi-Symbol Portfolio Risk Simulation (\`1h\` OOS Trades Only)`,
    ``,
    `Chronological simulation across ${String(symbolList.length)} symbols with 30d causal BTC log-return correlation (\`corr > 0.8\`), UTC daily realized loss limits, and max simultaneous open slots:`,
    ``,
    `| Strategy | Portfolio Rule | Accepted | Rejected | Win Rate | Net Exp | Total R | Max DD | Return/MaxDD | Sharpe |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|`
  );

  for (const row of basePortfolio) {
    const m = row.result.metrics;
    lines.push(
      `| \`BASE_1H\` | ${row.spec.label} | ${String(row.result.accepted.length)} | ${String(row.result.rejected.length)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${fmtR(m.totalR)} | ${m.maxDrawdown.toFixed(2)}R | ${row.result.returnOverMaxDd.toFixed(2)} | ${row.result.sharpeRatio.toFixed(2)} |`
    );
  }
  if (topFocus.candidate.id !== "BASE_1H") {
    for (const row of focusPortfolio) {
      const m = row.result.metrics;
      lines.push(
        `| \`${topFocus.candidate.id}\` | ${row.spec.label} | ${String(row.result.accepted.length)} | ${String(row.result.rejected.length)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${fmtR(m.totalR)} | ${m.maxDrawdown.toFixed(2)}R | ${row.result.returnOverMaxDd.toFixed(2)} | ${row.result.sharpeRatio.toFixed(2)} |`
      );
    }
  }

  lines.push(
    ``,
    `## 5. Diagnostic Takeaways`,
    ``,
    adopters.length > 0
      ? `- **Rule-5 Passing \`1h\` Candidates (${String(adopters.length)}):** ${adopters.map((a) => `\`${a.candidate.id}\` (OOS ${fmtR(a.oos.metrics.expectancy)}, 1.5x Stress ${fmtR(a.oos.stressMetrics.expectancy)}, ${String(a.oos.metrics.totalTrades)} trades, ${String(a.symbolsImproved)}/${String(symbolList.length)} symbols)`).join("; ")}.`
      : `- **Rule-5 Passing \`1h\` Candidates:** None (top OOS was \`${topFocus.candidate.id}\` at ${fmtR(topFocus.oos.metrics.expectancy)}, 1.5x Stress ${fmtR(topFocus.oos.stressMetrics.expectancy)}, ${String(topFocus.symbolsImproved)}/${String(symbolList.length)} symbols improved, ${String(topFocus.oos.metrics.totalTrades)} trades).`,
    `- **Profile Integrity:** All default \`EngineConfig\` fields, live scanner rules, and existing strategy profiles remain unchanged.`
  );

  const reportPath = path.join(
    rootDir,
    "docs",
    "reports",
    "phase2-1h-deep-dive.md"
  );
  fs.writeFileSync(reportPath, lines.join("\n") + "\n", "utf8");
  console.log(`[1h-deep-dive] Wrote ${reportPath}`);
}

main();
