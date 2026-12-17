import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifySetupGrade,
  computeConfigHash,
  createIntlNyTimeResolver,
  evaluateBacktestParams,
  evaluateSetupsMetrics,
  formatProfitFactor,
  getDefaultSlippageForSymbol,
  getStrategyProfile,
  prepareBacktestContext,
  resolveHtfTimeframes,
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
  type SetupGrade,
  type Timeframe,
  type TradeSetup,
} from "../packages/engine/src/index.js";
import {
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_MIN_TRAIN_TRADES,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
} from "../packages/engine/src/backtest.js";

interface LoadedPairData {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candles: readonly Candle[];
  readonly htfSeries: readonly HtfCandleSeriesInput[];
  readonly fundingRates: readonly HistoricalFundingRate[];
}

interface TaggedSetup {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly windowIdx: number;
  readonly candles: readonly Candle[];
  readonly setup: TradeSetup;
}

interface H18Spec {
  readonly id: string;
  readonly label: string;
  readonly partial1rBe: boolean;
  readonly trailStructureAfterTp1: boolean;
  readonly timeStopBars: number;
}

interface H18TrainSummary {
  readonly spec: H18Spec;
  readonly trainFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
  readonly taggedTrain: readonly TaggedSetup[];
}

interface H18OosEvaluation {
  readonly spec: H18Spec;
  readonly trainSummary: H18TrainSummary;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly perSymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly taggedOos: readonly TaggedSetup[];
}

interface H19RuleSpec {
  readonly id: string;
  readonly label: string;
  readonly options: Omit<
    PortfolioRiskOptions,
    "btcCandles" | "btcCandlesByTimeframe"
  >;
}

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"] as const;
const TIMEFRAMES: readonly Timeframe[] = ["15m", "1h", "4h"];
const TARGET_CANDLES = 20000;
const WINDOW_COUNT = 6;
const TRAIN_FRAC = 0.4;
const TEST_FRAC = 0.1;
const MIN_TRAIN_TRADES = DEFAULT_MIN_TRAIN_TRADES;

function isRecordValue(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isCachedCandle(v: unknown): v is Candle {
  return (
    isRecordValue(v) &&
    typeof v["time"] === "number" &&
    typeof v["close"] === "number"
  );
}

function isCachedFunding(v: unknown): v is HistoricalFundingRate {
  return (
    isRecordValue(v) &&
    typeof v["fundingTime"] === "number" &&
    typeof v["fundingRate"] === "number"
  );
}

function readCachedArray<T>(
  filePath: string,
  guard: (v: unknown) => v is T
): T[] {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing cached dataset file: ${filePath}`);
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!Array.isArray(parsed) || !parsed.every(guard)) {
    throw new Error(`Invalid cached JSON array in ${filePath}`);
  }
  return parsed;
}

function loadCachedPair(
  cacheDir: string,
  symbol: string,
  tf: Timeframe
): LoadedPairData {
  const candles = readCachedArray(
    path.join(cacheDir, `${symbol}_${tf}_${String(TARGET_CANDLES)}.json`),
    isCachedCandle
  );
  const htfs = resolveHtfTimeframes(tf, {
    enabled: true,
    mode: "auto",
    htf1: null,
    htf2: null,
  });
  const htfSeries: HtfCandleSeriesInput[] = htfs.map((htf) => ({
    htf,
    candles: readCachedArray(
      path.join(cacheDir, `${symbol}_${htf}_htf.json`),
      isCachedCandle
    ),
  }));
  const fundingRates = readCachedArray(
    path.join(cacheDir, `${symbol}_funding.json`),
    isCachedFunding
  );
  return { symbol, tf, candles, htfSeries, fundingRates };
}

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
  return `${sign}${v.toFixed(2)}R`;
}

function fmtRatio(v: number): string {
  if (!Number.isFinite(v)) return v > 0 ? "Inf" : "0.00";
  return v.toFixed(2);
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

function buildH18Grid(): readonly H18Spec[] {
  return [
    {
      id: "BASE",
      label: "Baseline (`quality93b`, H18 exits off)",
      partial1rBe: false,
      trailStructureAfterTp1: false,
      timeStopBars: 0,
    },
    {
      id: "H18_PARTIAL_1R_BE",
      label: "setupPartial1rBe=true (50% @ +1R -> BE)",
      partial1rBe: true,
      trailStructureAfterTp1: false,
      timeStopBars: 0,
    },
    {
      id: "H18_TRAIL_TP1",
      label: "setupTrailStructureAfterTp1=true (50% @ TP1 + swing trail)",
      partial1rBe: false,
      trailStructureAfterTp1: true,
      timeStopBars: 0,
    },
    {
      id: "H18_TIME_STOP_12",
      label: "setupTimeStopBars=12 (exit if < +0.5R after 12 bars)",
      partial1rBe: false,
      trailStructureAfterTp1: false,
      timeStopBars: 12,
    },
    {
      id: "H18_TIME_STOP_24",
      label: "setupTimeStopBars=24 (exit if < +0.5R after 24 bars)",
      partial1rBe: false,
      trailStructureAfterTp1: false,
      timeStopBars: 24,
    },
    {
      id: "H18_TIME_STOP_36",
      label: "setupTimeStopBars=36 (exit if < +0.5R after 36 bars)",
      partial1rBe: false,
      trailStructureAfterTp1: false,
      timeStopBars: 36,
    },
  ];
}

function buildH19Grid(): readonly H19RuleSpec[] {
  return [
    {
      id: "H19_BASE",
      label: "No Portfolio Caps (off)",
      options: {},
    },
    {
      id: "H19_MAX_OPEN_2",
      label: "maxSimultaneousOpenTrades=2",
      options: { maxSimultaneousOpenTrades: 2 },
    },
    {
      id: "H19_MAX_OPEN_3",
      label: "maxSimultaneousOpenTrades=3",
      options: { maxSimultaneousOpenTrades: 3 },
    },
    {
      id: "H19_MAX_OPEN_4",
      label: "maxSimultaneousOpenTrades=4",
      options: { maxSimultaneousOpenTrades: 4 },
    },
    {
      id: "H19_CORR_1",
      label: "maxCorrelatedSameDirTrades=1 (>0.8 30d BTC corr)",
      options: { maxCorrelatedSameDirTrades: 1, correlationThreshold: 0.8 },
    },
    {
      id: "H19_CORR_2",
      label: "maxCorrelatedSameDirTrades=2 (>0.8 30d BTC corr)",
      options: { maxCorrelatedSameDirTrades: 2, correlationThreshold: 0.8 },
    },
    {
      id: "H19_DAILY_LOSS_2",
      label: "dailyLossLimitR=-2R",
      options: { dailyLossLimitR: -2 },
    },
    {
      id: "H19_DAILY_LOSS_3",
      label: "dailyLossLimitR=-3R",
      options: { dailyLossLimitR: -3 },
    },
    {
      id: "H19_COMBO",
      label: "maxOpen=3 + maxCorrSameDir=2 + dailyLoss=-2R",
      options: {
        maxSimultaneousOpenTrades: 3,
        maxCorrelatedSameDirTrades: 2,
        correlationThreshold: 0.8,
        dailyLossLimitR: -2,
      },
    },
  ];
}

function buildParamsForH18(
  baseConfig: EngineConfig,
  symbol: string,
  spec: H18Spec,
  fundingCostEnabled: boolean,
  costMultiplier: number,
  fundingRates: readonly HistoricalFundingRate[]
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
    requireKillZone: baseConfig.setupRequireKillZone,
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
    minRelVolume: baseConfig.setupMinRelVolume,
    vpConfluence: baseConfig.setupVpConfluence,
    vpConfluenceScore: baseConfig.setupVpConfluenceScore,
    avoidLowVolumeNodeTp: baseConfig.setupAvoidLowVolumeNodeTp,
    partial1rBe: spec.partial1rBe,
    trailStructureAfterTp1: spec.trailStructureAfterTp1,
    timeStopBars: spec.timeStopBars,
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier,
    fundingCostEnabled,
    fundingRates,
  };
}

function evaluateTaggedMetrics(
  tagged: readonly TaggedSetup[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>,
  fundingCostEnabled: boolean,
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
          fundingCostEnabled,
          fundingRates: fundingBySymbol.get(sym) ?? [],
        };
      },
    }
  ).metrics;
}

function evaluateH18TrainGrid(
  pairs: readonly LoadedPairData[],
  specs: readonly H18Spec[],
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): H18TrainSummary[] {
  const nyResolver = createIntlNyTimeResolver();
  const setupsBySpec = new Map<string, TaggedSetup[]>();
  const posWinBySpec = new Map<string, number>();
  const totalWinBySpec = new Map<string, number>();

  for (const spec of specs) {
    setupsBySpec.set(spec.id, []);
    posWinBySpec.set(spec.id, 0);
    totalWinBySpec.set(spec.id, 0);
  }

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    for (const slice of slices) {
      const ctx = prepareBacktestContext(
        slice.trainSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      for (const spec of specs) {
        const res = evaluateBacktestParams(
          ctx,
          buildParamsForH18(
            baseConfig,
            pair.symbol,
            spec,
            false,
            1,
            pair.fundingRates
          )
        );
        const list = setupsBySpec.get(spec.id);
        if (list) {
          for (const st of res.setups) {
            list.push({
              symbol: pair.symbol,
              tf: pair.tf,
              windowIdx: slice.windowIdx,
              candles: pair.candles,
              setup: st,
            });
          }
        }
        const sliceMetrics = evaluateSetupsMetrics(res.setups, {
          symbol: pair.symbol,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: pair.fundingRates,
        }).metrics;
        totalWinBySpec.set(spec.id, (totalWinBySpec.get(spec.id) ?? 0) + 1);
        if (sliceMetrics.totalTrades > 0 && sliceMetrics.expectancy > 0) {
          posWinBySpec.set(spec.id, (posWinBySpec.get(spec.id) ?? 0) + 1);
        }
      }
    }
  }

  return specs.map((spec) => {
    const tagged = setupsBySpec.get(spec.id) ?? [];
    return {
      spec,
      trainFunding: evaluateTaggedMetrics(tagged, fundingBySymbol, true, 1),
      trainPosWindows: posWinBySpec.get(spec.id) ?? 0,
      trainTotalWindows: totalWinBySpec.get(spec.id) ?? 0,
      taggedTrain: tagged,
    };
  });
}

function evaluateH18Oos(
  pairs: readonly LoadedPairData[],
  trainSummary: H18TrainSummary,
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): H18OosEvaluation {
  const { spec } = trainSummary;
  const nyResolver = createIntlNyTimeResolver();
  const allTagged: TaggedSetup[] = [];
  let positiveWindows = 0;
  let totalWindows = 0;

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    for (const s of slices) {
      const ctx = prepareBacktestContext(
        s.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      const res = evaluateBacktestParams(
        ctx,
        buildParamsForH18(
          baseConfig,
          pair.symbol,
          spec,
          true,
          1,
          pair.fundingRates
        )
      );
      for (const st of res.setups) {
        allTagged.push({
          symbol: pair.symbol,
          tf: pair.tf,
          windowIdx: s.windowIdx,
          candles: pair.candles,
          setup: st,
        });
      }
      const wm = evaluateSetupsMetrics(res.setups, {
        symbol: pair.symbol,
        feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
        slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
        stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
        costMultiplier: 1,
        fundingCostEnabled: true,
        fundingRates: pair.fundingRates,
      }).metrics;
      totalWindows += 1;
      if (wm.totalTrades > 0 && wm.expectancy > 0) {
        positiveWindows += 1;
      }
    }
  }

  const perSymbol = new Map<string, BacktestMetrics>();
  for (const sym of SYMBOLS) {
    const symTagged = allTagged.filter((t) => t.symbol === sym);
    perSymbol.set(sym, evaluateTaggedMetrics(symTagged, fundingBySymbol, true, 1));
  }

  return {
    spec,
    trainSummary,
    oosFunding: evaluateTaggedMetrics(allTagged, fundingBySymbol, true, 1),
    oosStressFunding: evaluateTaggedMetrics(allTagged, fundingBySymbol, true, 1.5),
    positiveWindows,
    totalWindows,
    perSymbol,
    taggedOos: allTagged,
  };
}

function toPortfolioInputs(
  tagged: readonly TaggedSetup[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): PortfolioRiskTradeInput[] {
  return tagged.map((t) => ({
    symbol: t.symbol,
    timeframe: t.tf,
    setup: t.setup,
    candles: t.candles,
    fundingRates: fundingBySymbol.get(t.symbol) ?? [],
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: getDefaultSlippageForSymbol(t.symbol),
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier: 1,
    fundingCostEnabled: true,
  }));
}

function checkRule5(
  baseExp: number,
  candExp: number,
  candTrades: number,
  basePerSym: ReadonlyMap<string, BacktestMetrics>,
  candPerSym: ReadonlyMap<string, BacktestMetrics>
): {
  readonly expImproves: boolean;
  readonly tradesStayGte100: boolean;
  readonly symbolsImproved: number;
  readonly majorityImproved: boolean;
  readonly adopted: boolean;
  readonly reason: string;
} {
  const expImproves = candExp > baseExp;
  const tradesStayGte100 = candTrades >= 100;
  let symbolsImproved = 0;
  for (const sym of SYMBOLS) {
    const b = basePerSym.get(sym)?.expectancy ?? 0;
    const c = candPerSym.get(sym)?.expectancy ?? 0;
    if (c > b) symbolsImproved += 1;
  }
  const majorityImproved = symbolsImproved > SYMBOLS.length / 2;
  const adopted = expImproves && tradesStayGte100 && majorityImproved;
  const reason =
    [
      !expImproves ? "OOS expectancy did not beat baseline" : "",
      !tradesStayGte100 ? `OOS trades < 100 (${String(candTrades)})` : "",
      !majorityImproved
        ? `improved in only ${String(symbolsImproved)}/${String(SYMBOLS.length)} symbols`
        : "",
    ]
      .filter((x) => x.length > 0)
      .join("; ") || "passed all Rule 5 criteria";

  return {
    expImproves,
    tradesStayGte100,
    symbolsImproved,
    majorityImproved,
    adopted,
    reason,
  };
}

function main(): void {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "..");
  const cacheDir = path.join(repoRoot, ".cache", "backtest");
  const profile = getStrategyProfile("quality93b");
  const baseConfig = profile.config;
  const configHash = computeConfigHash(baseConfig);
  const commitHash = getCommitHash();

  const pairs: LoadedPairData[] = [];
  const fundingBySymbol = new Map<string, readonly HistoricalFundingRate[]>();
  const btcCandlesByTf: Record<string, readonly Candle[]> = {};
  for (const sym of SYMBOLS) {
    for (const tf of TIMEFRAMES) {
      const pair = loadCachedPair(cacheDir, sym, tf);
      pairs.push(pair);
      if (!fundingBySymbol.has(sym)) {
        fundingBySymbol.set(sym, pair.fundingRates);
      }
      if (sym === "BTCUSDT") {
        btcCandlesByTf[tf] = pair.candles;
      }
    }
  }

  const h18Specs = buildH18Grid();
  console.log(
    `[p17] Evaluating ${String(h18Specs.length)} H18 variants on 72 rolling TRAIN slices...`
  );
  const h18TrainSummaries = evaluateH18TrainGrid(
    pairs,
    h18Specs,
    baseConfig,
    fundingBySymbol
  );

  const baseTrain = h18TrainSummaries.find((s) => s.spec.id === "BASE");
  if (!baseTrain) throw new Error("Missing BASE train summary");

  const h18TrainNonBase = h18TrainSummaries
    .filter((s) => s.spec.id !== "BASE")
    .sort((a, b) => {
      const aOk = a.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
      const bOk = b.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
      if (aOk !== bOk) return bOk - aOk;
      return b.trainFunding.expectancy - a.trainFunding.expectancy;
    });
  const h18WinnerTrain = h18TrainNonBase[0];
  if (!h18WinnerTrain) throw new Error("Missing H18 train winner");

  console.log(
    `[p17] H18 Train Winner: ${h18WinnerTrain.spec.id} (Exp=${fmtR(h18WinnerTrain.trainFunding.expectancy)}, Trades=${String(h18WinnerTrain.trainFunding.totalTrades)})`
  );
  console.log(
    "[p17] Evaluating Baseline + every H18 exit variant on held-out 72 OOS slices..."
  );

  const h18OosResults = h18TrainSummaries.map((ts) =>
    evaluateH18Oos(pairs, ts, baseConfig, fundingBySymbol)
  );
  const h18OosById = new Map<string, H18OosEvaluation>(
    h18OosResults.map((r) => [r.spec.id, r])
  );
  const baseOos = h18OosById.get("BASE");
  const h18WinnerOos = h18OosById.get(h18WinnerTrain.spec.id);
  if (!baseOos || !h18WinnerOos) throw new Error("Missing OOS evaluation");

  // H17: Grade Separation Analysis + A+-only filter check against Baseline
  const aPlusOnlyTagged = baseOos.taggedOos.filter(
    (t) => classifySetupGrade(t.setup) === "A+"
  );
  const aPlusPerSym = new Map<string, BacktestMetrics>();
  for (const sym of SYMBOLS) {
    aPlusPerSym.set(
      sym,
      evaluateTaggedMetrics(
        aPlusOnlyTagged.filter((t) => t.symbol === sym),
        fundingBySymbol,
        true,
        1
      )
    );
  }
  const aPlusOosMetrics = evaluateTaggedMetrics(
    aPlusOnlyTagged,
    fundingBySymbol,
    true,
    1
  );
  const h17Verdict = checkRule5(
    baseOos.oosFunding.expectancy,
    aPlusOosMetrics.expectancy,
    aPlusOosMetrics.totalTrades,
    baseOos.perSymbol,
    aPlusPerSym
  );

  // H18 Rule 5 Verdict for Train Winner
  const h18WinnerVerdict = checkRule5(
    baseOos.oosFunding.expectancy,
    h18WinnerOos.oosFunding.expectancy,
    h18WinnerOos.oosFunding.totalTrades,
    baseOos.perSymbol,
    h18WinnerOos.perSymbol
  );

  // H19 Portfolio Risk Rules: Train selection per window, then OOS simulation across pooled OOS trades
  const h19Specs = buildH19Grid();
  const h19TrainStats = h19Specs.map((spec) => {
    const windowMetrics: PortfolioRiskSimulationResult[] = [];
    for (let w = 1; w <= WINDOW_COUNT; w++) {
      const wTrades = toPortfolioInputs(
        baseTrain.taggedTrain.filter((t) => t.windowIdx === w),
        fundingBySymbol
      );
      windowMetrics.push(
        simulatePortfolioRisk(wTrades, {
          ...spec.options,
          btcCandlesByTimeframe: btcCandlesByTf,
        })
      );
    }
    const pooledAccepted = windowMetrics.flatMap((wm) =>
      wm.accepted.map((a) => a.setup)
    );
    const setupSymMap = new Map<TradeSetup, string>();
    for (const t of baseTrain.taggedTrain) {
      setupSymMap.set(t.setup, t.symbol);
    }
    const m = evaluateSetupsMetrics(pooledAccepted, {
      resolveSetupCosts: (s) => {
        const sym = setupSymMap.get(s) ?? "BTCUSDT";
        return {
          symbol: sym,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(sym),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: fundingBySymbol.get(sym) ?? [],
        };
      },
    }).metrics;
    const avgReturnOverDd =
      m.maxDrawdown > 0 ? m.totalR / m.maxDrawdown : m.totalR > 0 ? Infinity : 0;
    return { spec, metrics: m, returnOverMaxDd: avgReturnOverDd };
  });

  const h19TrainWinner =
    h19TrainStats
      .filter((r) => r.spec.id !== "H19_BASE" && r.metrics.totalTrades >= MIN_TRAIN_TRADES)
      .sort((a, b) => {
        if (Math.abs(b.metrics.expectancy - a.metrics.expectancy) > 1e-9) {
          return b.metrics.expectancy - a.metrics.expectancy;
        }
        return b.returnOverMaxDd - a.returnOverMaxDd;
      })[0] ?? h19TrainStats[0];
  if (!h19TrainWinner) throw new Error("Missing H19 winner");

  const oosPortfolioInputs = toPortfolioInputs(baseOos.taggedOos, fundingBySymbol);
  const h19OosResults = h19Specs.map((spec) => ({
    spec,
    sim: simulatePortfolioRisk(oosPortfolioInputs, {
      ...spec.options,
      btcCandlesByTimeframe: btcCandlesByTf,
    }),
  }));
  const h19BaseOos = h19OosResults.find((r) => r.spec.id === "H19_BASE");
  const h19WinnerOos = h19OosResults.find(
    (r) => r.spec.id === h19TrainWinner.spec.id
  );
  if (!h19BaseOos || !h19WinnerOos) throw new Error("Missing H19 OOS result");

  const h19WinnerPerSym = new Map<string, BacktestMetrics>();
  const h19BasePerSym = new Map<string, BacktestMetrics>();
  for (const sym of SYMBOLS) {
    const baseSymSetups = h19BaseOos.sim.accepted
      .filter((t) => t.symbol === sym)
      .map((t) => t.setup);
    h19BasePerSym.set(
      sym,
      evaluateSetupsMetrics(baseSymSetups, {
        symbol: sym,
        feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
        slippageRatePerSide: getDefaultSlippageForSymbol(sym),
        stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
        costMultiplier: 1,
        fundingCostEnabled: true,
        fundingRates: fundingBySymbol.get(sym) ?? [],
      }).metrics
    );
    const winSymSetups = h19WinnerOos.sim.accepted
      .filter((t) => t.symbol === sym)
      .map((t) => t.setup);
    h19WinnerPerSym.set(
      sym,
      evaluateSetupsMetrics(winSymSetups, {
        symbol: sym,
        feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
        slippageRatePerSide: getDefaultSlippageForSymbol(sym),
        stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
        costMultiplier: 1,
        fundingCostEnabled: true,
        fundingRates: fundingBySymbol.get(sym) ?? [],
      }).metrics
    );
  }
  const h19Verdict = checkRule5(
    h19BaseOos.sim.metrics.expectancy,
    h19WinnerOos.sim.metrics.expectancy,
    h19WinnerOos.sim.metrics.totalTrades,
    h19BasePerSym,
    h19WinnerPerSym
  );

  // Write report markdown
  const reportLines: string[] = [
    "# Prompt 17: Setup Grades (`H17`), Causal Exit Options (`H18`), and Portfolio Risk Controls (`H19`) — Rolling Walk-Forward Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config Hash: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT × 15m, 1h, 4h = 12 series)`,
    "- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train / 72 OOS slices)",
    "- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)",
    "",
    "## 1. Hypothesis H17 — Setup Grades (`A+` / `A` / `B`) Separation Verification",
    "",
    "Causal classifier `classifySetupGrade` uses only attributes fixed at `formedAt` (`score`, `htfAligned`, `regimeState`, `family`). Below is the grade breakdown across `quality93b` Train and held-out OOS trades:",
    "",
    "### H17 Per-Grade Separation Table (OOS + Funding)",
    "",
    "| Grade | Split | Count | Win Rate | Avg / Net Exp | Profit Factor | Total R |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const grade of ["A+", "A", "B"] as const satisfies readonly SetupGrade[]) {
    const gmOos = baseOos.oosFunding.byGrade[grade];
    reportLines.push(
      `| ${grade === "B" ? "B (lower confidence)" : grade} | OOS Test | ${String(gmOos.count)} | ${fmtPct(gmOos.winRate)} | ${fmtR(gmOos.netExpectancy)} | ${formatProfitFactor(gmOos.profitFactor, gmOos.count)} | ${fmtR(gmOos.totalR)} |`
    );
  }
  for (const grade of ["A+", "A", "B"] as const satisfies readonly SetupGrade[]) {
    const gmTr = baseTrain.trainFunding.byGrade[grade];
    reportLines.push(
      `| ${grade === "B" ? "B (lower confidence)" : grade} | Train | ${String(gmTr.count)} | ${fmtPct(gmTr.winRate)} | ${fmtR(gmTr.netExpectancy)} | ${formatProfitFactor(gmTr.profitFactor, gmTr.count)} | ${fmtR(gmTr.totalR)} |`
    );
  }

  reportLines.push(
    "",
    `- **H17 Filter Verdict (Restricting to \`A+\` only vs All Grades \`BASE\`):** OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades) -> \`${fmtR(aPlusOosMetrics.expectancy)}\` (${String(aPlusOosMetrics.totalTrades)} trades), Symbols Improved: \`${String(h17Verdict.symbolsImproved)}/4\` -> **${h17Verdict.adopted ? "ADOPT A+ FILTER" : "KEEP AS DISPLAY GRADE ONLY (Rule 5 REJECT for hard filter)"}** (${h17Verdict.reason}).`,
    "",
    "## 2. Hypothesis H18 — Causal Exit Options Comparison (All Default OFF)",
    "",
    "### H18A. Train-Only Selection Table (72 Rolling Train Slices · + Funding)",
    "",
    "| Rank | ID | Exit Option | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Slices | Total R | Status |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  );

  const sortedH18Train = [...h18TrainSummaries].sort(
    (a, b) => b.trainFunding.expectancy - a.trainFunding.expectancy
  );
  sortedH18Train.forEach((s, idx) => {
    const m = s.trainFunding;
    const tag =
      s.spec.id === "BASE"
        ? "BASELINE"
        : s.spec.id === h18WinnerTrain.spec.id
          ? "**TRAIN WINNER**"
          : m.totalTrades >= MIN_TRAIN_TRADES
            ? "Evaluated"
            : `<${String(MIN_TRAIN_TRADES)} trades`;
    reportLines.push(
      `| ${String(idx + 1)} | \`${s.spec.id}\` | ${s.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(s.trainPosWindows)}/${String(s.trainTotalWindows)} | ${fmtR(m.totalR)} | ${tag} |`
    );
  });

  reportLines.push(
    "",
    "### H18B. Individual Held-Out OOS Comparison (72 Test Slices · + Funding)",
    "",
    "| ID | Exit Option | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | 1.5x Stress Exp / PF | Pos Windows | Sym Improved | Rule 5 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- |"
  );

  for (const r of h18OosResults) {
    const m = r.oosFunding;
    const sm = r.oosStressFunding;
    const v =
      r.spec.id === "BASE"
        ? null
        : checkRule5(
            baseOos.oosFunding.expectancy,
            m.expectancy,
            m.totalTrades,
            baseOos.perSymbol,
            r.perSymbol
          );
    reportLines.push(
      `| \`${r.spec.id}\` | ${r.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} | ${fmtR(sm.expectancy)} / PF ${formatProfitFactor(sm.profitFactor, sm.totalTrades)} | ${String(r.positiveWindows)}/${String(r.totalWindows)} | ${v ? `${String(v.symbolsImproved)}/4` : "—"} | ${v ? (v.adopted ? "**ADOPT**" : "REJECT") : "BASE"} |`
    );
  }

  reportLines.push(
    "",
    `- **H18 Verdict (Train Winner \`${h18WinnerTrain.spec.id}\`):** **${h18WinnerVerdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h18WinnerVerdict.reason}).`,
    "",
    "## 3. Hypothesis H19 — Portfolio Risk Controls (`simulatePortfolioRisk`)",
    "",
    "### H19A. Train-Only Portfolio Simulation Summary (Per-Window Causal Settlement)",
    "",
    "| ID | Rule | Train Trades | Win Rate | Train Net Exp | Train Total R | Train Max DD | Return/MaxDD | Status |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  );

  for (const tr of h19TrainStats) {
    const m = tr.metrics;
    const tag =
      tr.spec.id === "H19_BASE"
        ? "BASELINE"
        : tr.spec.id === h19TrainWinner.spec.id
          ? "**TRAIN WINNER**"
          : "Evaluated";
    reportLines.push(
      `| \`${tr.spec.id}\` | ${tr.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${fmtR(m.totalR)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtRatio(tr.returnOverMaxDd)} | ${tag} |`
    );
  }

  reportLines.push(
    "",
    "### H19B. Held-Out OOS Portfolio Risk Comparison (Chronological Multi-Symbol Timeline)",
    "",
    "| ID | Rule | Accepted | Rejected (Open / Corr / Daily) | Win Rate | OOS Net Exp | OOS Total R | OOS Max DD | Return/MaxDD | Daily Sharpe |",
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of h19OosResults) {
    const m = r.sim.metrics;
    const rejOpen = r.sim.rejected.filter((x) => x.reason === "max_open").length;
    const rejCorr = r.sim.rejected.filter(
      (x) => x.reason === "correlated_same_dir"
    ).length;
    const rejDaily = r.sim.rejected.filter(
      (x) => x.reason === "daily_loss_limit"
    ).length;
    reportLines.push(
      `| \`${r.spec.id}\` | ${r.spec.label} | ${String(m.totalTrades)} | ${String(r.sim.rejected.length)} (${String(rejOpen)}/${String(rejCorr)}/${String(rejDaily)}) | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${fmtR(m.totalR)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtRatio(r.sim.returnOverMaxDd)} | ${r.sim.sharpeRatio.toFixed(2)} |`
    );
  }

  reportLines.push(
    "",
    "#### H19 Per-Symbol OOS Breakdown (`H19_BASE` vs `" + h19TrainWinner.spec.id + "`)",
    "",
    "| Symbol | Before (Trades / Exp / R) | After (Trades / Exp / R) | Delta Exp | Improved? |",
    "| --- | --- | --- | ---: | --- |"
  );
  for (const sym of SYMBOLS) {
    const bm = h19BasePerSym.get(sym);
    const wm = h19WinnerPerSym.get(sym);
    const bExp = bm?.expectancy ?? 0;
    const wExp = wm?.expectancy ?? 0;
    const fmtCell = (m: BacktestMetrics | undefined) =>
      m
        ? `${String(m.totalTrades)} / ${fmtR(m.expectancy)} / ${fmtR(m.totalR)}`
        : "0 / +0.00R / +0.00R";
    reportLines.push(
      `| ${sym} | ${fmtCell(bm)} | ${fmtCell(wm)} | ${fmtR(wExp - bExp)} | ${wExp > bExp ? "YES" : "NO"} |`
    );
  }

  reportLines.push(
    "",
    `- **H19 Rule 5 Adoption Gate (\`${h19TrainWinner.spec.id}\`):** **${h19Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (OOS Exp: ${fmtR(h19BaseOos.sim.metrics.expectancy)} -> ${fmtR(h19WinnerOos.sim.metrics.expectancy)}, OOS Trades: ${String(h19WinnerOos.sim.metrics.totalTrades)}, Max DD: ${h19BaseOos.sim.metrics.maxDrawdown.toFixed(2)}R -> ${h19WinnerOos.sim.metrics.maxDrawdown.toFixed(2)}R, Symbols Improved: ${String(h19Verdict.symbolsImproved)}/4; ${h19Verdict.reason}).`,
    ""
  );

  const reportPath = path.join(
    repoRoot,
    "docs",
    "reports",
    "prompt17-grades-exits-risk.md"
  );
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, reportLines.join("\n"), "utf8");

  // Update docs/reports/hypotheses.md idempotently
  const hypPath = path.join(repoRoot, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.existsSync(hypPath)
    ? fs.readFileSync(hypPath, "utf8")
    : "# Hypothesis Evaluation Log\n\n";
  const markerH17 = "## H17 — Causal Setup Grades";
  const idxH17 = existingHyp.indexOf(markerH17);
  const cleanedPrefix = (
    idxH17 >= 0 ? existingHyp.slice(0, idxH17) : existingHyp
  ).trimEnd();
  const dateStr = new Date().toISOString().slice(0, 10);

  const gradeAPlus = baseOos.oosFunding.byGrade["A+"];
  const gradeA = baseOos.oosFunding.byGrade.A;
  const gradeB = baseOos.oosFunding.byGrade.B;

  const h17to19Blocks = [
    "",
    "## H17 — Causal Setup Grades (`A+` / `A` / `B` via `classifySetupGrade`)",
    "",
    `- **Date:** ${dateStr} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Classifying setups causally at `formedAt` into `A+` (score >= 80, HTF aligned, non-ranging `poi_rejection`), `A` (solid HTF-aligned or high-score setup), and `B` (`lower confidence`) cleanly separates OOS winners from losers and could improve OOS expectancy if used to restrict entries to `A+` only.",
    "- **Parameter Grid:** Display/Diagnostic grades `A+`, `A`, `B` evaluated across all `quality93b` trades + hard filter check `A+ only` vs `BASE (all grades)`.",
    "- **Number of Variants Tried:** **2** (`BASE` all grades vs `A+` filter, plus 3-tier grade separation breakdown).",
    `- **Per-Grade OOS Separation:** \`A+\`: ${String(gradeAPlus.count)} trades (${fmtPct(gradeAPlus.winRate)} WR, ${fmtR(gradeAPlus.netExpectancy)} Exp, PF ${formatProfitFactor(gradeAPlus.profitFactor, gradeAPlus.count)}) | \`A\`: ${String(gradeA.count)} trades (${fmtPct(gradeA.winRate)} WR, ${fmtR(gradeA.netExpectancy)} Exp, PF ${formatProfitFactor(gradeA.profitFactor, gradeA.count)}) | \`B\`: ${String(gradeB.count)} trades (${fmtPct(gradeB.winRate)} WR, ${fmtR(gradeB.netExpectancy)} Exp, PF ${formatProfitFactor(gradeB.profitFactor, gradeB.count)})`,
    `- **Verdict:** Grade classification UI/metrics **ENABLED** (pure diagnostic badge/stats without altering setup behavior); hard \`A+\`-only filter **${h17Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h17Verdict.reason}).`,
    "- **Detailed Breakdown:** See [prompt17-grades-exits-risk.md](./prompt17-grades-exits-risk.md).",
    "",
    "## H18 — Causal Exit Options (`setupPartial1rBe`, `setupTrailStructureAfterTp1`, `setupTimeStopBars`)",
    "",
    `- **Date:** ${dateStr} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Adding conservative break-even partials at `+1R` (`setupPartial1rBe`), post-TP1 causal swing trailing (`setupTrailStructureAfterTp1`), or bar-count time stops for stagnant trades (`setupTimeStopBars`) improves OOS expectancy or drawdown over `quality93b`.",
    "- **Parameter Grid:** `BASE (off)`, `setupPartial1rBe=true`, `setupTrailStructureAfterTp1=true`, and `setupTimeStopBars` ∈ `{12, 24, 36}`.",
    `- **Number of Variants Tried:** **${String(h18Specs.length)}** (1 baseline + 5 causal exit options).`,
    `- **Baseline (\`quality93b\`, \`off\`):** Train Exp \`${fmtR(baseTrain.trainFunding.expectancy)}\` (${String(baseTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Total ${fmtR(baseOos.oosFunding.totalR)})`,
    `- **Best Train-Selected Variant (\`${h18WinnerTrain.spec.id}\` — ${h18WinnerTrain.spec.label}):** Train Exp \`${fmtR(h18WinnerTrain.trainFunding.expectancy)}\` (${String(h18WinnerTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(h18WinnerOos.oosFunding.expectancy)}\` (${String(h18WinnerOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(h18WinnerOos.oosFunding.profitFactor, h18WinnerOos.oosFunding.totalTrades)}, Max DD ${h18WinnerOos.oosFunding.maxDrawdown.toFixed(2)}R, Symbols Improved: ${String(h18WinnerVerdict.symbolsImproved)}/4)`,
    `- **Verdict:** **${h18WinnerVerdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h18WinnerVerdict.reason}). All H18 exit options remain OFF by default.`,
    "- **Detailed Breakdown:** See [prompt17-grades-exits-risk.md](./prompt17-grades-exits-risk.md).",
    "",
    "## H19 — Portfolio Risk Controls (`simulatePortfolioRisk`)",
    "",
    `- **Date:** ${dateStr} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Enforcing chronological portfolio caps across pooled symbols (`maxSimultaneousOpenTrades`, causal 30d BTC-correlated same-dir cap `maxCorrelatedSameDirTrades`, and UTC-day realized loss cutoff `dailyLossLimitR`) reduces pooled Max Drawdown and improves risk-adjusted OOS expectancy.",
    "- **Parameter Grid:** `maxSimultaneousOpenTrades` ∈ `{0, 2, 3, 4}`, `maxCorrelatedSameDirTrades` ∈ `{0, 1, 2}` (`30d corr > 0.8`), `dailyLossLimitR` ∈ `{0, -2R, -3R}`, plus combined rule `maxOpen=3 + maxCorrSameDir=2 + dailyLoss=-2R`.",
    `- **Number of Variants Tried:** **${String(h19Specs.length)}** (1 uncapped baseline + 8 portfolio risk rules).`,
    `- **Uncapped Baseline (\`H19_BASE\`):** OOS Exp \`${fmtR(h19BaseOos.sim.metrics.expectancy)}\` (${String(h19BaseOos.sim.metrics.totalTrades)} trades, Total ${fmtR(h19BaseOos.sim.metrics.totalR)}, Max DD ${h19BaseOos.sim.metrics.maxDrawdown.toFixed(2)}R, Return/DD ${fmtRatio(h19BaseOos.sim.returnOverMaxDd)}, Sharpe ${h19BaseOos.sim.sharpeRatio.toFixed(2)})`,
    `- **Best Train-Selected Variant (\`${h19TrainWinner.spec.id}\` — ${h19TrainWinner.spec.label}):** OOS Exp \`${fmtR(h19WinnerOos.sim.metrics.expectancy)}\` (${String(h19WinnerOos.sim.metrics.totalTrades)} trades, Total ${fmtR(h19WinnerOos.sim.metrics.totalR)}, Max DD ${h19WinnerOos.sim.metrics.maxDrawdown.toFixed(2)}R, Return/DD ${fmtRatio(h19WinnerOos.sim.returnOverMaxDd)}, Sharpe ${h19WinnerOos.sim.sharpeRatio.toFixed(2)}, Symbols Improved: ${String(h19Verdict.symbolsImproved)}/4)`,
    `- **Verdict:** **${h19Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h19Verdict.reason}). All portfolio risk limits remain OFF by default.`,
    "- **Detailed Breakdown:** See [prompt17-grades-exits-risk.md](./prompt17-grades-exits-risk.md).",
    "",
  ];

  fs.writeFileSync(hypPath, cleanedPrefix + "\n" + h17to19Blocks.join("\n"), "utf8");

  console.log(`[p17] Wrote ${path.relative(repoRoot, reportPath)}`);
  console.log(
    `[H17] OOS A+=${fmtR(gradeAPlus.netExpectancy)}(${String(gradeAPlus.count)}) A=${fmtR(gradeA.netExpectancy)}(${String(gradeA.count)}) B=${fmtR(gradeB.netExpectancy)}(${String(gradeB.count)})`
  );
  console.log(
    `[H18] Verdict=${h18WinnerVerdict.adopted ? "ADOPT" : "REJECT"} | Winner=${h18WinnerTrain.spec.id} OOS=${fmtR(h18WinnerOos.oosFunding.expectancy)}(${String(h18WinnerOos.oosFunding.totalTrades)}) | Sym=${String(h18WinnerVerdict.symbolsImproved)}/4`
  );
  console.log(
    `[H19] Verdict=${h19Verdict.adopted ? "ADOPT" : "REJECT"} | Winner=${h19TrainWinner.spec.id} OOS=${fmtR(h19WinnerOos.sim.metrics.expectancy)}(${String(h19WinnerOos.sim.metrics.totalTrades)}) DD=${h19WinnerOos.sim.metrics.maxDrawdown.toFixed(2)}R | Sym=${String(h19Verdict.symbolsImproved)}/4`
  );
}

main();
