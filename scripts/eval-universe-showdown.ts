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
  type Timeframe,
  type TradeCrowdingFilterMode,
  type TradeSetup,
} from "../packages/engine/src/index.js";
import {
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
} from "../packages/engine/src/backtest.js";
import {
  PRIMARY_UNIVERSE_TFS,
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

interface LoadedPairData {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candles: readonly Candle[];
  readonly htfSeries: readonly HtfCandleSeriesInput[];
  readonly fundingRates: readonly HistoricalFundingRate[];
}

interface ShowdownCandidate {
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
  readonly tf: Timeframe;
  readonly setup: TradeSetup;
}

interface WindowMetricsBundle {
  readonly metrics: BacktestMetrics;
  readonly stressMetrics: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly tagged: readonly TaggedSetup[];
}

interface CandidateEvaluation {
  readonly candidate: ShowdownCandidate;
  readonly train: WindowMetricsBundle;
  readonly oos: WindowMetricsBundle;
  readonly oosBySymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly oosByTimeframe: ReadonlyMap<Timeframe, BacktestMetrics>;
  readonly symbolsImproved: number;
  readonly rule5: Rule5Evaluation;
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

const SHOWDOWN_CANDIDATES: readonly ShowdownCandidate[] = [
  {
    id: "BASE",
    label: "Baseline (`quality93b`)",
    weekdayOnlyNy: false,
    requireKillZone: false,
    minRelVolume: 0,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "H20_WEEKDAY",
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
    id: "H12_FUNDING",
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
    id: "H20_KILLZONE",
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
    id: "H10_RV15",
    label: "Rel Volume >= 1.5x SMA20",
    weekdayOnlyNy: false,
    requireKillZone: false,
    minRelVolume: 1.5,
    crowdingFilter: "off",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "COMBO_WD_FUND",
    label: "Weekday NY + Funding P90/P10",
    weekdayOnlyNy: true,
    requireKillZone: false,
    minRelVolume: 0,
    crowdingFilter: "funding_only",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "COMBO_WD_FUND_RV12",
    label: "Weekday NY + Funding + RV >= 1.2x",
    weekdayOnlyNy: true,
    requireKillZone: false,
    minRelVolume: 1.2,
    crowdingFilter: "funding_only",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
  {
    id: "COMBO_KZ_FUND",
    label: "Kill Zones + Funding P90/P10",
    weekdayOnlyNy: false,
    requireKillZone: true,
    minRelVolume: 0,
    crowdingFilter: "funding_only",
    crowdingWindowDays: 30,
    crowdingHighPct: 0.9,
    crowdingLowPct: 0.1,
  },
];

const PORTFOLIO_SCENARIOS: readonly PortfolioScenarioSpec[] = [
  { id: "UNCAPPED", label: "Uncapped (no portfolio limits)", options: {} },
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
    id: "COMBO_CONSERVATIVE",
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
    id: "COMBO_BALANCED",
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

function loadSymbolData(
  discovered: DiscoveredCachedSymbol
): readonly LoadedPairData[] {
  const c15m = readValidatedCacheArray(
    discovered.files.tf15m,
    isCachedCandleRecord,
    200
  );
  const c1h = readValidatedCacheArray(
    discovered.files.tf1h,
    isCachedCandleRecord,
    200
  );
  const c4h = readValidatedCacheArray(
    discovered.files.tf4h,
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

  if (!c15m || !c1h || !c4h || !h4 || !h1d || !funding) {
    throw new Error(`Invalid/corrupt cached files for ${discovered.symbol}`);
  }

  return [
    {
      symbol: discovered.symbol,
      tf: "15m",
      candles: c15m,
      htfSeries: [
        { htf: "4h", candles: h4 },
        { htf: "1d", candles: h1d },
      ],
      fundingRates: funding,
    },
    {
      symbol: discovered.symbol,
      tf: "1h",
      candles: c1h,
      htfSeries: [
        { htf: "4h", candles: h4 },
        { htf: "1d", candles: h1d },
      ],
      fundingRates: funding,
    },
    {
      symbol: discovered.symbol,
      tf: "4h",
      candles: c4h,
      htfSeries: [{ htf: "1d", candles: h1d }],
      fundingRates: funding,
    },
  ];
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

function buildCandidateParams(
  baseConfig: EngineConfig,
  symbol: string,
  cand: ShowdownCandidate,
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

function runPortfolioSuite(
  taggedOos: readonly TaggedSetup[],
  pairLookup: ReadonlyMap<string, LoadedPairData>,
  btcCandlesByTimeframe: Readonly<Record<string, readonly Candle[]>>
): readonly {
  readonly spec: PortfolioScenarioSpec;
  readonly result: PortfolioRiskSimulationResult;
}[] {
  const inputs: PortfolioRiskTradeInput[] = [];
  for (const t of taggedOos) {
    const pair = pairLookup.get(`${t.symbol}:${t.tf}`);
    if (!pair) continue;
    inputs.push({
      symbol: t.symbol,
      timeframe: t.tf,
      setup: t.setup,
      candles: pair.candles,
      fundingRates: pair.fundingRates,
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
      btcCandlesByTimeframe,
    }),
  }));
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
      `Found ${String(discovered.length)} valid cached symbol(s) in ${cacheDir}, below --min-symbols=${String(cli.minSymbols)}. Run scripts/fetch-backtest-universe.ts first.`
    );
  }

  const profile = getStrategyProfile("quality93b");
  const baseConfig = profile.config;
  const configHash = computeConfigHash(baseConfig);
  const commitHash = getCommitHash();
  const nyResolver = createIntlNyTimeResolver();

  const symbols = discovered.map((d) => d.symbol);
  console.log(
    `[showdown] Discovered ${String(discovered.length)} cached symbols: ${symbols.join(", ")}`
  );

  const pairs: LoadedPairData[] = [];
  const fundingBySymbol = new Map<string, readonly HistoricalFundingRate[]>();
  const pairLookup = new Map<string, LoadedPairData>();
  const btcCandlesByTf: Record<string, readonly Candle[]> = {};

  for (const symInfo of discovered) {
    const loaded = loadSymbolData(symInfo);
    for (const p of loaded) {
      pairs.push(p);
      pairLookup.set(`${p.symbol}:${p.tf}`, p);
      fundingBySymbol.set(p.symbol, p.fundingRates);
      if (p.symbol === "BTCUSDT") {
        btcCandlesByTf[p.tf] = p.candles;
      }
    }
  }

  const buckets = new Map<string, CandidateMutableBuckets>();
  for (const c of SHOWDOWN_CANDIDATES) {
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
    `[showdown] Running rolling walk-forward (${String(SHOWDOWN_CANDIDATES.length)} finalists x ${String(pairs.length)} pairs x up to ${String(WINDOW_COUNT)} windows)...`
  );

  for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
    const pair = pairs[pIdx];
    if (!pair) continue;
    const slices = getRollingWindowSlices(pair.candles);
    for (const slice of slices) {
      const trainCtx = prepareBacktestContext(
        slice.trainSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries,
        { fundingRates: pair.fundingRates }
      );
      const testCtx = prepareBacktestContext(
        slice.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries,
        { fundingRates: pair.fundingRates }
      );

      for (const cand of SHOWDOWN_CANDIDATES) {
        const b = buckets.get(cand.id);
        if (!b) continue;
        const params = buildCandidateParams(
          baseConfig,
          pair.symbol,
          cand,
          pair.fundingRates,
          1
        );

        const trainRaw = evaluateBacktestParams(trainCtx, params);
        const trainSetups = cand.weekdayOnlyNy
          ? filterWeekdayNySetups(trainRaw.setups)
          : trainRaw.setups;
        for (const st of trainSetups) {
          b.trainTagged.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
        }
        const trainSliceM = evaluateSetupsMetrics(trainSetups, {
          symbol: pair.symbol,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: pair.fundingRates,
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
          b.oosTagged.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
        }
        const testSliceM = evaluateSetupsMetrics(testSetups, {
          symbol: pair.symbol,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: pair.fundingRates,
        }).metrics;
        b.oosTotalWindows += 1;
        if (testSliceM.totalTrades > 0 && testSliceM.expectancy > 0) {
          b.oosPosWindows += 1;
        }
      }
    }
    if ((pIdx + 1) % 6 === 0 || pIdx === pairs.length - 1) {
      console.log(
        `[showdown] Processed ${String(pIdx + 1)}/${String(pairs.length)} symbol-timeframe series...`
      );
    }
  }

  const baseBucket = buckets.get("BASE");
  if (!baseBucket) throw new Error("Missing BASE bucket");
  const baseOos = finalizeBucket(
    baseBucket.oosTagged,
    baseBucket.oosPosWindows,
    baseBucket.oosTotalWindows,
    fundingBySymbol
  );
  const baseOosBySym = new Map<string, BacktestMetrics>();
  for (const sym of symbols) {
    baseOosBySym.set(
      sym,
      evaluateTaggedMetrics(
        baseOos.tagged.filter((t) => t.symbol === sym),
        fundingBySymbol,
        1
      )
    );
  }

  const evaluations: CandidateEvaluation[] = SHOWDOWN_CANDIDATES.map((cand) => {
    const b = buckets.get(cand.id);
    if (!b) throw new Error(`Missing bucket for ${cand.id}`);
    const train = finalizeBucket(
      b.trainTagged,
      b.trainPosWindows,
      b.trainTotalWindows,
      fundingBySymbol
    );
    const oos =
      cand.id === "BASE"
        ? baseOos
        : finalizeBucket(
            b.oosTagged,
            b.oosPosWindows,
            b.oosTotalWindows,
            fundingBySymbol
          );

    const oosBySymbol = new Map<string, BacktestMetrics>();
    let symbolsImproved = 0;
    for (const sym of symbols) {
      const m =
        cand.id === "BASE"
          ? (baseOosBySym.get(sym) ??
            evaluateTaggedMetrics([], fundingBySymbol, 1))
          : evaluateTaggedMetrics(
              oos.tagged.filter((t) => t.symbol === sym),
              fundingBySymbol,
              1
            );
      oosBySymbol.set(sym, m);
      const bm = baseOosBySym.get(sym);
      if (cand.id !== "BASE" && bm && m.expectancy > bm.expectancy) {
        symbolsImproved += 1;
      }
    }

    const oosByTimeframe = new Map<Timeframe, BacktestMetrics>();
    for (const tf of PRIMARY_UNIVERSE_TFS) {
      oosByTimeframe.set(
        tf,
        evaluateTaggedMetrics(
          oos.tagged.filter((t) => t.tf === tf),
          fundingBySymbol,
          1
        )
      );
    }

    const rule5 =
      cand.id === "BASE"
        ? {
            beatsOosExpectancy: false,
            positiveOosExpectancy: false,
            positiveStress15xExpectancy: false,
            meetsMinTrades: oos.metrics.totalTrades >= 100,
            improvesMajoritySymbols: false,
            majorityThreshold: Math.floor(symbols.length / 2) + 1,
            passed: false,
            verdict: "REJECT" as const,
          }
        : evaluateRule5Verdict({
            baseOosExpectancy: baseOos.metrics.expectancy,
            candidateOosExpectancy: oos.metrics.expectancy,
            candidateStress15xExpectancy: oos.stressMetrics.expectancy,
            candidateOosTrades: oos.metrics.totalTrades,
            symbolsImproved,
            totalSymbols: symbols.length,
            minPooledTrades: 100,
          });

    return {
      candidate: cand,
      train,
      oos,
      oosBySymbol,
      oosByTimeframe,
      symbolsImproved,
      rule5,
    };
  });

  const baseEval = evaluations.find((e) => e.candidate.id === "BASE");
  if (!baseEval) throw new Error("Missing BASE evaluation");

  const adopters = evaluations
    .filter((e) => e.candidate.id !== "BASE" && e.rule5.passed)
    .sort((a, b) => b.oos.metrics.expectancy - a.oos.metrics.expectancy);
  const topNonBase = [...evaluations]
    .filter((e) => e.candidate.id !== "BASE")
    .sort((a, b) => b.oos.metrics.expectancy - a.oos.metrics.expectancy)[0];
  const topWinner = adopters[0] ?? topNonBase ?? baseEval;
  const hasRule5Winner = adopters.length > 0;

  console.log(
    `[showdown] Top candidate: ${topWinner.candidate.id} (OOS Exp ${fmtR(topWinner.oos.metrics.expectancy)}, Rule5=${topWinner.rule5.verdict}, Symbols=${String(topWinner.symbolsImproved)}/${String(symbols.length)})`
  );

  // Portfolio risk simulation on BASE and Top Winner
  const basePortfolio = runPortfolioSuite(
    baseEval.oos.tagged,
    pairLookup,
    btcCandlesByTf
  );
  const winnerPortfolio =
    topWinner.candidate.id === "BASE"
      ? basePortfolio
      : runPortfolioSuite(topWinner.oos.tagged, pairLookup, btcCandlesByTf);

  // Write comprehensive markdown report
  const reportDate = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# Phase 2 Final Universe Showdown (${String(symbols.length)} Symbols)`,
    ``,
    `- **Date:** ${reportDate}`,
    `- **Commit:** \`${commitHash}\``,
    `- **Base Profile:** \`quality93b\` (\`${configHash}\`)`,
    `- **Universe (${String(symbols.length)} symbols):** ${symbols.join(", ")}`,
    `- **Series & Windows:** ${String(pairs.length)} symbol × timeframe series (\`15m\`, \`1h\`, \`4h\`), 6 sliding windows (40% train / 10% OOS step = ${String(baseEval.oos.totalWindows)} OOS slices)`,
    `- **Realism:** \`0.04%\` fee/side, \`0.01%\` major / \`0.03%\` alt slippage, \`2x\` stop slippage, gap-through stops, historical 8h funding rates, and \`1.5x\` cost stress`,
    ``,
    `## 1. Cached Dataset Coverage`,
    ``,
    `| Symbol | Candles/TF | 15m Start..End | 4h Start..End | Funding Prints |`,
    `|---|---:|---|---|---:|`,
  ];

  for (const symInfo of discovered) {
    const p15 = pairLookup.get(`${symInfo.symbol}:15m`);
    const p4h = pairLookup.get(`${symInfo.symbol}:4h`);
    const r15 =
      p15 && p15.candles.length > 0
        ? `${fmtDate(p15.candles[0]?.time ?? 0)}..${fmtDate(p15.candles[p15.candles.length - 1]?.time ?? 0)}`
        : "n/a";
    const r4 =
      p4h && p4h.candles.length > 0
        ? `${fmtDate(p4h.candles[0]?.time ?? 0)}..${fmtDate(p4h.candles[p4h.candles.length - 1]?.time ?? 0)}`
        : "n/a";
    lines.push(
      `| ${symInfo.symbol} | ${String(symInfo.primaryCandleCount)} | ${r15} | ${r4} | ${String(p4h?.fundingRates.length ?? 0)} |`
    );
  }

  lines.push(
    ``,
    `## 2. Pre-Registered Candidate Showdown (Train vs Held-Out OOS)`,
    ``,
    `> Strict majority threshold for Rule 5 across **${String(symbols.length)}** symbols: **>= ${String(baseEval.rule5.majorityThreshold)}/${String(symbols.length)}** symbols improved, OOS trades \`>= 100\`, \`OOS Exp > 0\`, \`1.5x Stress > 0\`, and pooled OOS net expectancy strictly above \`BASE\`.`,
    ``,
    `| Candidate | Description | Train Trades | Train WR | Train Exp | Train PF | OOS Trades | OOS WR | OOS Exp | OOS PF | OOS Max DD | 1.5x Stress | Pos OOS Win | Symbols Imp | Verdict |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`
  );

  for (const ev of evaluations) {
    const tr = ev.train.metrics;
    const oos = ev.oos.metrics;
    const st = ev.oos.stressMetrics;
    const symImpStr =
      ev.candidate.id === "BASE"
        ? "—"
        : `${String(ev.symbolsImproved)}/${String(symbols.length)}`;
    const verdictStr =
      ev.candidate.id === "BASE" ? "BASELINE" : ev.rule5.verdict;
    lines.push(
      `| \`${ev.candidate.id}\` | ${ev.candidate.label} | ${String(tr.totalTrades)} | ${fmtPct(tr.winRate)} | ${fmtR(tr.expectancy)} | ${formatProfitFactor(tr.profitFactor, tr.totalTrades)} | ${String(oos.totalTrades)} | ${fmtPct(oos.winRate)} | ${fmtR(oos.expectancy)} | ${formatProfitFactor(oos.profitFactor, oos.totalTrades)} | ${oos.maxDrawdown.toFixed(2)}R | ${fmtR(st.expectancy)} | ${String(ev.oos.positiveWindows)}/${String(ev.oos.totalWindows)} | ${symImpStr} | **${verdictStr}** |`
    );
  }

  lines.push(
    ``,
    `## 3. Per-Timeframe OOS Breakdown (\`15m\` / \`1h\` / \`4h\`)`,
    ``,
    `| Candidate | 15m Trades | 15m Exp | 15m PF | 1h Trades | 1h Exp | 1h PF | 4h Trades | 4h Exp | 4h PF |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|`
  );

  for (const ev of evaluations) {
    const m15 = ev.oosByTimeframe.get("15m");
    const m1h = ev.oosByTimeframe.get("1h");
    const m4h = ev.oosByTimeframe.get("4h");
    if (!m15 || !m1h || !m4h) continue;
    lines.push(
      `| \`${ev.candidate.id}\` | ${String(m15.totalTrades)} | ${fmtR(m15.expectancy)} | ${formatProfitFactor(m15.profitFactor, m15.totalTrades)} | ${String(m1h.totalTrades)} | ${fmtR(m1h.expectancy)} | ${formatProfitFactor(m1h.profitFactor, m1h.totalTrades)} | ${String(m4h.totalTrades)} | ${fmtR(m4h.expectancy)} | ${formatProfitFactor(m4h.profitFactor, m4h.totalTrades)} |`
    );
  }

  lines.push(
    ``,
    `## 4. Per-Symbol OOS Comparison (\`${topWinner.candidate.id}\` vs \`BASE\`)`,
    ``,
    hasRule5Winner
      ? `Comparing top Rule-5-passing candidate **\`${topWinner.candidate.id}\`** (${topWinner.candidate.label}) against \`BASE\`:`
      : `No candidate passed all Rule 5 criteria on this dataset; showing top OOS candidate **\`${topWinner.candidate.id}\`** against \`BASE\`:`,
    ``,
    `| Symbol | Base Trades | Base WR | Base Exp | Base PF | ${topWinner.candidate.id} Trades | ${topWinner.candidate.id} WR | ${topWinner.candidate.id} Exp | ${topWinner.candidate.id} PF | Delta Exp | Improved? |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|`
  );

  for (const sym of symbols) {
    const bm = baseEval.oosBySymbol.get(sym);
    const wm = topWinner.oosBySymbol.get(sym);
    if (!bm || !wm) continue;
    const delta = wm.expectancy - bm.expectancy;
    const imp = wm.expectancy > bm.expectancy;
    lines.push(
      `| ${sym} | ${String(bm.totalTrades)} | ${fmtPct(bm.winRate)} | ${fmtR(bm.expectancy)} | ${formatProfitFactor(bm.profitFactor, bm.totalTrades)} | ${String(wm.totalTrades)} | ${fmtPct(wm.winRate)} | ${fmtR(wm.expectancy)} | ${formatProfitFactor(wm.profitFactor, wm.totalTrades)} | ${fmtR(delta)} | ${imp ? "Yes" : "No"} |`
    );
  }

  lines.push(
    ``,
    `## 5. Multi-Symbol Portfolio Risk Simulation (H19 on OOS Setups)`,
    ``,
    `Evaluated chronologically across all ${String(symbols.length)} symbols with 30d causal BTC log-return correlation (\`corr > 0.8\`), UTC daily realized loss limit, and max open trade slots:`,
    ``,
    `| Strategy | Portfolio Rule | Accepted | Rejected | Win Rate | Net Exp | Total R | Max DD | Return/MaxDD | Sharpe |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|---:|`
  );

  for (const row of basePortfolio) {
    const m = row.result.metrics;
    lines.push(
      `| \`BASE\` | ${row.spec.label} | ${String(row.result.accepted.length)} | ${String(row.result.rejected.length)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${fmtR(m.totalR)} | ${m.maxDrawdown.toFixed(2)}R | ${row.result.returnOverMaxDd.toFixed(2)} | ${row.result.sharpeRatio.toFixed(2)} |`
    );
  }
  if (topWinner.candidate.id !== "BASE") {
    for (const row of winnerPortfolio) {
      const m = row.result.metrics;
      lines.push(
        `| \`${topWinner.candidate.id}\` | ${row.spec.label} | ${String(row.result.accepted.length)} | ${String(row.result.rejected.length)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${fmtR(m.totalR)} | ${m.maxDrawdown.toFixed(2)}R | ${row.result.returnOverMaxDd.toFixed(2)} | ${row.result.sharpeRatio.toFixed(2)} |`
      );
    }
  }

  lines.push(
    ``,
    `## 6. Final Verdict Summary`,
    ``,
    adopters.length > 0
      ? `- **Rule-5 Passing Candidates (${String(adopters.length)}):** ${adopters.map((a) => `\`${a.candidate.id}\` (OOS ${fmtR(a.oos.metrics.expectancy)}, ${String(a.oos.metrics.totalTrades)} trades, ${String(a.symbolsImproved)}/${String(symbols.length)} symbols)`).join("; ")}.`
      : `- **Rule-5 Passing Candidates:** None on this ${String(symbols.length)}-symbol snapshot.`,
    `- **Top Ranked Candidate:** \`${topWinner.candidate.id}\` — ${topWinner.candidate.label} (**${topWinner.rule5.verdict}**).`,
    `- **Profile Integrity:** All default \`EngineConfig\` fields and existing strategy profiles remain unchanged pending explicit adoption decision.`
  );

  const reportPath = path.join(
    rootDir,
    "docs",
    "reports",
    "phase2-universe-showdown.md"
  );
  fs.writeFileSync(reportPath, lines.join("\n") + "\n", "utf8");
  console.log(`[showdown] Wrote ${reportPath}`);

  // Append idempotent summary to docs/reports/hypotheses.md
  const hypPath = path.join(rootDir, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.readFileSync(hypPath, "utf8");
  const marker = "## Phase 2 Final Universe Showdown";
  const markerIdx = existingHyp.indexOf(marker);
  const cleanPrefix =
    markerIdx >= 0
      ? existingHyp.slice(0, markerIdx).trimEnd()
      : existingHyp.trimEnd();

  const summaryEntry = [
    ``,
    ``,
    `## Phase 2 Final Universe Showdown (${String(symbols.length)} Symbols)`,
    ``,
    `- **Date:** ${reportDate} (Commit \`${commitHash}\`)`,
    `- **Universe Evaluated:** ${symbols.join(", ")} across \`15m\`, \`1h\`, \`4h\` (${String(baseEval.oos.totalWindows)} OOS slices per candidate)`,
    `- **Baseline (\`quality93b\`):** OOS Exp \`${fmtR(baseEval.oos.metrics.expectancy)}\` (${String(baseEval.oos.metrics.totalTrades)} trades, PF ${formatProfitFactor(baseEval.oos.metrics.profitFactor, baseEval.oos.metrics.totalTrades)}, Max DD ${baseEval.oos.metrics.maxDrawdown.toFixed(2)}R)`,
    `- **Top Candidate (\`${topWinner.candidate.id}\` — ${topWinner.candidate.label}):** OOS Exp \`${fmtR(topWinner.oos.metrics.expectancy)}\` (${String(topWinner.oos.metrics.totalTrades)} trades, PF ${formatProfitFactor(topWinner.oos.metrics.profitFactor, topWinner.oos.metrics.totalTrades)}, 1.5x Stress \`${fmtR(topWinner.oos.stressMetrics.expectancy)}\`, Symbols Improved: ${String(topWinner.symbolsImproved)}/${String(symbols.length)}, Verdict: **${topWinner.rule5.verdict}**)`,
    `- **Detailed Breakdown:** See [phase2-universe-showdown.md](./phase2-universe-showdown.md).`,
    ``,
  ].join("\n");

  fs.writeFileSync(hypPath, cleanPrefix + summaryEntry, "utf8");
  console.log(`[showdown] Updated ${hypPath}`);
}

main();
