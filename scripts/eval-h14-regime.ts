import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyMarketRegimeAt,
  computeAdxSeries,
  computeConfigHash,
  createIntlNyTimeResolver,
  evaluateBacktestParams,
  evaluateProposalCriteria,
  evaluateSetupsMetrics,
  formatProfitFactor,
  getDefaultSlippageForSymbol,
  getStrategyProfile,
  prepareBacktestContext,
  resolveHtfTimeframes,
  type BacktestMetrics,
  type BacktestParams,
  type Candle,
  type EngineConfig,
  type HistoricalFundingRate,
  type HtfCandleSeriesInput,
  type MarketRegimeState,
  type PreparedBacktestContext,
  type ProposalCriterionCheck,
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

interface RegimeSpec {
  readonly id: string;
  readonly label: string;
  readonly mode: "off" | "trend_only" | "range_only" | "adaptive";
  readonly adxPeriod: number;
  readonly adxMin: number;
  readonly atrWindow: number;
  readonly atrMinPct: number;
}

interface TaggedSetup {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly setup: TradeSetup;
  readonly regime: MarketRegimeState;
}

interface TrainSummary {
  readonly spec: RegimeSpec;
  readonly trainBase: BacktestMetrics;
  readonly trainFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
}

interface OosEvaluation {
  readonly spec: RegimeSpec;
  readonly trainSummary: TrainSummary;
  readonly oosBase: BacktestMetrics;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly taggedOos: readonly TaggedSetup[];
  readonly perSymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly perPair: readonly {
    readonly symbol: string;
    readonly tf: Timeframe;
    readonly metrics: BacktestMetrics;
    readonly positiveWindows: number;
    readonly totalWindows: number;
  }[];
  readonly criteria: readonly ProposalCriterionCheck[];
}

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"] as const;
const TIMEFRAMES: readonly Timeframe[] = ["15m", "1h", "4h"];
const TARGET_CANDLES = 20000;
const WINDOW_COUNT = 6;
const TRAIN_FRAC = 0.4;
const TEST_FRAC = 0.1;
const MIN_TRAIN_TRADES = DEFAULT_MIN_TRAIN_TRADES; // 100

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

function buildGrid(): readonly RegimeSpec[] {
  const specs: RegimeSpec[] = [
    {
      id: "BASE",
      label: "Baseline (`quality93b`, regimeFilter=off)",
      mode: "off",
      adxPeriod: 14,
      adxMin: 20,
      atrWindow: 100,
      atrMinPct: 0,
    },
  ];

  for (const adxMin of [18, 20, 25]) {
    for (const atrMinPct of [0, 0.25, 0.5]) {
      specs.push({
        id: `H14_TREND_ADX${String(adxMin)}_ATR${String(Math.round(atrMinPct * 100))}`,
        label: `trend_only (ADX>=${String(adxMin)}, ATR%tile>=${String(atrMinPct)})`,
        mode: "trend_only",
        adxPeriod: 14,
        adxMin,
        atrWindow: 100,
        atrMinPct,
      });
    }
  }

  for (const adxMin of [20, 25]) {
    specs.push({
      id: `H14_RANGE_ADX${String(adxMin)}_ATR0`,
      label: `range_only (ADX<${String(adxMin)} or ranging HTF)`,
      mode: "range_only",
      adxPeriod: 14,
      adxMin,
      atrWindow: 100,
      atrMinPct: 0,
    });
  }

  for (const adxMin of [20, 25]) {
    for (const atrMinPct of [0, 0.25]) {
      specs.push({
        id: `H14_ADAPT_ADX${String(adxMin)}_ATR${String(Math.round(atrMinPct * 100))}`,
        label: `adaptive (ADX>=${String(adxMin)}, ATR%tile>=${String(atrMinPct)})`,
        mode: "adaptive",
        adxPeriod: 14,
        adxMin,
        atrWindow: 100,
        atrMinPct,
      });
    }
  }

  return specs;
}

function buildParams(
  baseConfig: EngineConfig,
  symbol: string,
  spec: RegimeSpec,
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
    regimeFilter: spec.mode,
    regimeAdxPeriod: spec.adxPeriod,
    regimeAdxMin: spec.adxMin,
    regimeAtrWindow: spec.atrWindow,
    regimeAtrMinPct: spec.atrMinPct,
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier,
    fundingCostEnabled,
    fundingRates,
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

function classifySetupRegimeFromContext(
  ctx: PreparedBacktestContext,
  adxSeries: readonly number[],
  setup: TradeSetup,
  adxPeriod: number,
  adxMin: number,
  atrWindow: number,
  atrMinPct: number
): MarketRegimeState {
  if (setup.regimeState) return setup.regimeState;
  const overlays = ctx.htfInputs
    .filter(
      (
        o
      ): o is { readonly htf: Timeframe; readonly rawAnalysis: NonNullable<typeof o.rawAnalysis> } =>
        o.rawAnalysis !== null
    )
    .map((o) => ({ htf: o.htf, rawAnalysis: o.rawAnalysis }));
  return classifyMarketRegimeAt({
    candles: ctx.inputs.candles,
    atr: ctx.inputs.atr,
    index: setup.formIndex,
    adxSeries,
    activeHtfOverlays: overlays,
    ltfLabels: ctx.inputs.structureLabels,
    ltfMajorBreaks: ctx.inputs.majorBreaks,
    config: { adxPeriod, adxMin, atrWindow, atrMinPct },
  }).state;
}

function evaluateTrainGrid(
  pairs: readonly LoadedPairData[],
  specs: readonly RegimeSpec[],
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): TrainSummary[] {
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
          buildParams(baseConfig, pair.symbol, spec, false, 1, pair.fundingRates)
        );
        const list = setupsBySpec.get(spec.id);
        if (list) {
          for (const st of res.setups) {
            list.push({
              symbol: pair.symbol,
              tf: pair.tf,
              setup: st,
              regime: st.regimeState ?? "trending",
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
      trainBase: evaluateTaggedMetrics(tagged, fundingBySymbol, false, 1),
      trainFunding: evaluateTaggedMetrics(tagged, fundingBySymbol, true, 1),
      trainPosWindows: posWinBySpec.get(spec.id) ?? 0,
      trainTotalWindows: totalWinBySpec.get(spec.id) ?? 0,
    };
  });
}

function evaluateOosForSpec(
  pairs: readonly LoadedPairData[],
  trainSummary: TrainSummary,
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): OosEvaluation {
  const { spec } = trainSummary;
  const nyResolver = createIntlNyTimeResolver();
  const allTagged: TaggedSetup[] = [];
  let positiveWindows = 0;
  let totalWindows = 0;
  const perPair: {
    readonly symbol: string;
    readonly tf: Timeframe;
    readonly metrics: BacktestMetrics;
    readonly positiveWindows: number;
    readonly totalWindows: number;
  }[] = [];

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    const pairSetups: TradeSetup[] = [];
    let pairPos = 0;
    let pairTotal = 0;

    for (const s of slices) {
      const ctx = prepareBacktestContext(
        s.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      const adxSeries = computeAdxSeries(s.testSlice, spec.adxPeriod);
      const res = evaluateBacktestParams(
        ctx,
        buildParams(baseConfig, pair.symbol, spec, true, 1, pair.fundingRates)
      );
      for (const st of res.setups) {
        pairSetups.push(st);
        const regime = classifySetupRegimeFromContext(
          ctx,
          adxSeries,
          st,
          spec.adxPeriod,
          spec.adxMin,
          spec.atrWindow,
          spec.atrMinPct
        );
        allTagged.push({
          symbol: pair.symbol,
          tf: pair.tf,
          setup: st,
          regime,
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
      pairTotal += 1;
      if (wm.totalTrades > 0 && wm.expectancy > 0) {
        positiveWindows += 1;
        pairPos += 1;
      }
    }

    const pairMetrics = evaluateSetupsMetrics(pairSetups, {
      symbol: pair.symbol,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
      stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
      costMultiplier: 1,
      fundingCostEnabled: true,
      fundingRates: pair.fundingRates,
    }).metrics;
    perPair.push({
      symbol: pair.symbol,
      tf: pair.tf,
      metrics: pairMetrics,
      positiveWindows: pairPos,
      totalWindows: pairTotal,
    });
  }

  const perSymbol = new Map<string, BacktestMetrics>();
  const symbolR = new Map<string, number>();
  for (const sym of SYMBOLS) {
    const symTagged = allTagged.filter((t) => t.symbol === sym);
    const m = evaluateTaggedMetrics(symTagged, fundingBySymbol, true, 1);
    perSymbol.set(sym, m);
    symbolR.set(sym, m.totalR);
  }

  const oosBase = evaluateTaggedMetrics(allTagged, fundingBySymbol, false, 1);
  const oosFunding = evaluateTaggedMetrics(allTagged, fundingBySymbol, true, 1);
  const oosStressFunding = evaluateTaggedMetrics(
    allTagged,
    fundingBySymbol,
    true,
    1.5
  );

  const oosTradesPerSymbol: Record<string, number> = {};
  const oosTotalRPerSymbol: Record<string, number> = {};
  for (const sym of SYMBOLS) {
    oosTradesPerSymbol[sym] = perSymbol.get(sym)?.totalTrades ?? 0;
    oosTotalRPerSymbol[sym] = symbolR.get(sym) ?? 0;
  }

  const criteria = evaluateProposalCriteria({
    pooledOosMetrics: oosFunding,
    stressedOosMetrics: oosStressFunding,
    oosTradesPerSymbol,
    oosTotalRPerSymbol,
    positiveWindows,
    totalWindows,
  });

  return {
    spec,
    trainSummary,
    oosBase,
    oosFunding,
    oosStressFunding,
    positiveWindows,
    totalWindows,
    taggedOos: allTagged,
    perSymbol,
    perPair,
    criteria,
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
  for (const sym of SYMBOLS) {
    for (const tf of TIMEFRAMES) {
      const pair = loadCachedPair(cacheDir, sym, tf);
      pairs.push(pair);
      if (!fundingBySymbol.has(sym)) {
        fundingBySymbol.set(sym, pair.fundingRates);
      }
    }
  }

  const grid = buildGrid();
  console.log(
    `[h14] Evaluating ${String(grid.length)} variants strictly on 72 rolling TRAIN slices...`
  );
  const trainSummaries = evaluateTrainGrid(
    pairs,
    grid,
    baseConfig,
    fundingBySymbol
  );

  const baselineTrain = trainSummaries.find((s) => s.spec.id === "BASE");
  if (!baselineTrain) throw new Error("Missing baseline train summary");

  const trainRanked = trainSummaries
    .filter(
      (s) => s.spec.id !== "BASE" && s.trainFunding.totalTrades >= MIN_TRAIN_TRADES
    )
    .sort((a, b) => b.trainFunding.expectancy - a.trainFunding.expectancy);

  const winnerTrain = trainRanked[0];
  if (!winnerTrain) {
    throw new Error("No H14 variant reached >= 100 train trades");
  }

  // Also keep best per-mode on train for regime diagnostic comparison without OOS selection bias
  const bestTrendTrain = trainRanked.find((s) => s.spec.mode === "trend_only");
  const bestAdaptTrain = trainRanked.find((s) => s.spec.mode === "adaptive");
  const bestRangeTrain = trainSummaries
    .filter((s) => s.spec.mode === "range_only")
    .sort((a, b) => b.trainFunding.expectancy - a.trainFunding.expectancy)[0];

  const evalList: TrainSummary[] = [baselineTrain, winnerTrain];
  for (const extra of [bestTrendTrain, bestAdaptTrain, bestRangeTrain]) {
    if (extra && !evalList.some((x) => x.spec.id === extra.spec.id)) {
      evalList.push(extra);
    }
  }

  console.log(
    `[h14] Train-selected winner: ${winnerTrain.spec.id} (Train Exp=${fmtR(winnerTrain.trainFunding.expectancy)}, Trades=${String(winnerTrain.trainFunding.totalTrades)})`
  );
  console.log("[h14] Evaluating Baseline + Train-selected candidates ONCE on held-out OOS slices...");

  const oosResults = evalList.map((t) =>
    evaluateOosForSpec(pairs, t, baseConfig, fundingBySymbol)
  );
  const baseOos = oosResults[0];
  const winnerOos = oosResults[1];
  if (!baseOos || !winnerOos) throw new Error("Missing OOS evaluation");

  // Rule 5 Checks on Train-selected Winner vs Baseline:
  const expImproves =
    winnerOos.oosFunding.expectancy > baseOos.oosFunding.expectancy;
  const tradesStayGte100 = winnerOos.oosFunding.totalTrades >= 100;
  let symbolsImproved = 0;
  for (const sym of SYMBOLS) {
    const bw = baseOos.perSymbol.get(sym)?.expectancy ?? 0;
    const ww = winnerOos.perSymbol.get(sym)?.expectancy ?? 0;
    if (ww > bw) symbolsImproved += 1;
  }
  const majorityImproved = symbolsImproved > SYMBOLS.length / 2;
  const adopted = expImproves && tradesStayGte100 && majorityImproved;

  // Build regime-split breakdown for Baseline and Winner
  const regimeSplitRow = (label: string, ev: OosEvaluation, state: MarketRegimeState) => {
    const sub = ev.taggedOos.filter((t) => t.regime === state);
    const m = evaluateTaggedMetrics(sub, fundingBySymbol, true, 1);
    return `| ${label} | ${state} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${fmtR(m.totalR)} |`;
  };

  const monthMapBase = new Map(baseOos.oosFunding.byMonth.map((r) => [r.month, r]));
  const monthMapWin = new Map(winnerOos.oosFunding.byMonth.map((r) => [r.month, r]));
  const allMonths = Array.from(
    new Set([...monthMapBase.keys(), ...monthMapWin.keys()])
  ).sort();

  const reportLines: string[] = [
    "# Hypothesis H14: Market Regime Filter — Rolling Walk-Forward Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config Hash: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series; only 4 symbols cached locally)`,
    `- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)`,
    `- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)`,
    `- **Grid Size:** **${String(grid.length)}** variants (1 baseline \`off\` + 15 H14 variants across \`trend_only\`, \`range_only\`, \`adaptive\`, ADX min \`[18, 20, 25]\`, ATR percentile min \`[0, 0.25, 0.50]\`)`,
    `- **Verdict:** **${adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (OOS Exp: ${fmtR(baseOos.oosFunding.expectancy)} -> ${fmtR(winnerOos.oosFunding.expectancy)}, OOS Trades: ${String(winnerOos.oosFunding.totalTrades)}, Symbols Improved: ${String(symbolsImproved)}/${String(SYMBOLS.length)})`,
    "",
    "## 1. Train-Only Grid Results (72 Rolling Train Slices · Pooled)",
    "",
    "| Rank | ID | Mode / Thresholds | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];

  const sortedTrain = [...trainSummaries].sort((a, b) => {
    const aOk = a.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
    const bOk = b.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
    if (aOk !== bOk) return bOk - aOk;
    return b.trainFunding.expectancy - a.trainFunding.expectancy;
  });

  sortedTrain.forEach((s, i) => {
    const m = s.trainFunding;
    const tag =
      s.spec.id === "BASE"
        ? "BASELINE"
        : s.spec.id === winnerTrain.spec.id
          ? "**TRAIN WINNER**"
          : m.totalTrades >= MIN_TRAIN_TRADES
            ? m.expectancy > baselineTrain.trainFunding.expectancy
              ? "Qualifies (>Base)"
              : "Below Base"
            : `Rejected (<${String(MIN_TRAIN_TRADES)} trades)`;
    reportLines.push(
      `| ${String(i + 1)} | \`${s.spec.id}\` | ${s.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(s.trainPosWindows)}/${String(s.trainTotalWindows)} | ${fmtR(m.totalR)} | ${tag} |`
    );
  });

  reportLines.push(
    "",
    "## 2. Out-of-Sample Summary (72 Held-Out Test Slices · + Funding)",
    "",
    "| Variant | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Windows |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |"
  );

  for (const res of oosResults) {
    const m = res.oosFunding;
    const sm = res.oosStressFunding;
    const role =
      res.spec.id === "BASE"
        ? "Baseline (`off`)"
        : res.spec.id === winnerTrain.spec.id
          ? "Train-Selected Winner"
          : `Best ${res.spec.mode} (Train)`;
    reportLines.push(
      `| \`${res.spec.id}\` | ${role} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} | ${fmtR(sm.expectancy)} / PF ${formatProfitFactor(sm.profitFactor, sm.totalTrades)} | ${String(res.positiveWindows)}/${String(res.totalWindows)} |`
    );
  }

  reportLines.push(
    "",
    "## 3. Regime-Split OOS Breakdown (Causal Regime at `formedAt`)",
    "",
    "Causal market regime evaluated at each setup's `formedAt` using ADX(14), ATR(100) percentile, and causal HTF structure state.",
    "",
    "| Variant | Regime | OOS Trades | Win Rate | Net Exp | Profit Factor | Total R |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const res of oosResults) {
    reportLines.push(regimeSplitRow(`\`${res.spec.id}\``, res, "trending"));
    reportLines.push(regimeSplitRow(`\`${res.spec.id}\``, res, "ranging"));
  }

  reportLines.push(
    "",
    "## 4. Per-Symbol OOS Comparison (Baseline vs Train Winner)",
    "",
    "| Symbol | Baseline Trades | Baseline Net Exp | Winner Trades | Winner Net Exp | Delta Exp | Improved? |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |"
  );
  for (const sym of SYMBOLS) {
    const bm = baseOos.perSymbol.get(sym);
    const wm = winnerOos.perSymbol.get(sym);
    const bExp = bm?.expectancy ?? 0;
    const wExp = wm?.expectancy ?? 0;
    const delta = wExp - bExp;
    const imp = wExp > bExp;
    reportLines.push(
      `| ${sym} | ${String(bm?.totalTrades ?? 0)} | ${fmtR(bExp)} | ${String(wm?.totalTrades ?? 0)} | ${fmtR(wExp)} | ${fmtR(delta)} | ${imp ? "YES" : "NO"} |`
    );
  }

  reportLines.push(
    "",
    "## 5. Month-by-Month OOS Breakdown (`BASE` vs Train Winner)",
    "",
    `| Month (UTC) | \`BASE\` Trades | \`BASE\` WR | \`BASE\` Net Exp | \`BASE\` Total R | \`${winnerTrain.spec.id}\` Trades | \`${winnerTrain.spec.id}\` WR | \`${winnerTrain.spec.id}\` Net Exp | \`${winnerTrain.spec.id}\` Total R |`,
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const month of allMonths) {
    const bm = monthMapBase.get(month);
    const wm = monthMapWin.get(month);
    reportLines.push(
      `| ${month} | ${String(bm?.trades ?? 0)} | ${fmtPct(bm?.winRate ?? 0)} | ${fmtR(bm?.avgR ?? 0)} | ${fmtR(bm?.totalR ?? 0)} | ${String(wm?.trades ?? 0)} | ${fmtPct(wm?.winRate ?? 0)} | ${fmtR(wm?.avgR ?? 0)} | ${fmtR(wm?.totalR ?? 0)} |`
    );
  }

  reportLines.push(
    "",
    "## 6. Adoption Gate (Rule 5 Verification)",
    "",
    "| Check | Threshold | Actual | Status |",
    "| --- | --- | --- | --- |",
    `| Pooled OOS net expectancy improves | > ${fmtR(baseOos.oosFunding.expectancy)} | ${fmtR(winnerOos.oosFunding.expectancy)} | **${expImproves ? "PASS" : "FAIL"}** |`,
    `| Pooled OOS trade count | >= 100 | ${String(winnerOos.oosFunding.totalTrades)} | **${tradesStayGte100 ? "PASS" : "FAIL"}** |`,
    `| Improves in majority of symbols | >= 3 / 4 symbols | ${String(symbolsImproved)} / 4 | **${majorityImproved ? "PASS" : "FAIL"}** |`,
    "",
    "### Section 4.5 Proposal Criteria — Train Winner (`" + winnerTrain.spec.id + "`)",
    "",
    "| Criterion | Proposal Threshold | Actual | Status |",
    "| --- | --- | --- | --- |"
  );
  for (const c of winnerOos.criteria) {
    reportLines.push(
      `| ${c.criterion} | ${c.threshold} | ${c.actual} | **${c.passed ? "PASS" : "FAIL"}** |`
    );
  }

  const h14Path = path.join(repoRoot, "docs", "reports", "h14-regime-filter.md");
  fs.mkdirSync(path.dirname(h14Path), { recursive: true });
  fs.writeFileSync(h14Path, reportLines.join("\n") + "\n", "utf8");

  const hypLines: string[] = [
    "# Hypothesis Evaluation Log",
    "",
    "Scientific log of optional `EngineConfig` strategy hypotheses evaluated under identical rolling walk-forward and cost/funding realism rules. Rules remain **OFF (`default`)** unless pooled out-of-sample net expectancy improves, pooled OOS closed trades remain `>= 100`, and expectancy improves across a majority of tested symbols.",
    "",
    "## H14 — Market Regime Filter (`setupRegimeFilter`)",
    "",
    `- **Date:** ${new Date().toISOString().slice(0, 10)} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Classifying market regime strictly from closed data at `formedAt` (Wilder ADX(14), ATR(100) normalized volatility percentile, and causal HTF structure labels/breaks) can avoid low-conviction chop or tighten ranging requirements, improving out-of-sample net expectancy.",
    "- **Parameter Grid:**",
    "  - `setupRegimeFilter`: `\"off\"` (baseline), `\"trend_only\"`, `\"range_only\"`, `\"adaptive\"`",
    "  - `setupRegimeAdxPeriod`: `14`",
    "  - `setupRegimeAdxMin`: `[18, 20, 25]`",
    "  - `setupRegimeAtrWindow`: `100`",
    "  - `setupRegimeAtrMinPct`: `[0, 0.25, 0.50]` (for `trend_only`); `[0, 0.25]` (for `adaptive`); `0` (for `range_only`)",
    `- **Number of Variants Tried:** **${String(grid.length)}** (1 baseline + 15 H14 variants)`,
    "- **Dataset & Protocol:** Pooled BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT across `15m`, `1h`, `4h` (20,000 candles/series; 12 series; 6 rolling windows = 72 Train / 72 OOS slices) with 0.04% fees/side, 0.01% major / 0.03% alt slippage, 2x stop slippage, gap-through stops, and historical Binance USDT-M funding.",
    `- **Baseline (\`quality93b\`, \`off\`):** Train Expectancy \`${fmtR(baselineTrain.trainFunding.expectancy)}\` (${String(baselineTrain.trainFunding.totalTrades)} trades) | OOS Expectancy \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Total ${fmtR(baseOos.oosFunding.totalR)})`,
    `- **Best Train-Selected Variant (\`${winnerTrain.spec.id}\` — ${winnerTrain.spec.label}):** Train Expectancy \`${fmtR(winnerTrain.trainFunding.expectancy)}\` (${String(winnerTrain.trainFunding.totalTrades)} trades) | OOS Expectancy \`${fmtR(winnerOos.oosFunding.expectancy)}\` (${String(winnerOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(winnerOos.oosFunding.profitFactor, winnerOos.oosFunding.totalTrades)}, Total ${fmtR(winnerOos.oosFunding.totalR)}, 1.5x Stress ${fmtR(winnerOos.oosStressFunding.expectancy)})`,
    `- **Symbol Breadth:** Improved in **${String(symbolsImproved)}/${String(SYMBOLS.length)}** symbols (${SYMBOLS.map((s) => `${s}: ${fmtR(baseOos.perSymbol.get(s)?.expectancy ?? 0)} -> ${fmtR(winnerOos.perSymbol.get(s)?.expectancy ?? 0)}`).join("; ")})`,
    `- **Verdict:** **${adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${!expImproves ? "OOS expectancy did not beat baseline; " : ""}${!tradesStayGte100 ? "OOS trades < 100; " : ""}${!majorityImproved ? "did not improve majority of symbols" : "passed breadth"}). Default \`setupRegimeFilter\` remains \`"off"\` across all profiles.`,
    `- **Detailed Breakdown:** See [h14-regime-filter.md](./h14-regime-filter.md).`,
    "",
  ];

  const hypPath = path.join(repoRoot, "docs", "reports", "hypotheses.md");
  fs.writeFileSync(hypPath, hypLines.join("\n"), "utf8");

  console.log(`[h14] Wrote ${path.relative(repoRoot, h14Path)}`);
  console.log(`[h14] Wrote ${path.relative(repoRoot, hypPath)}`);
  console.log(
    `[h14] Verdict=${adopted ? "ADOPT" : "REJECT"} | Base OOS=${fmtR(baseOos.oosFunding.expectancy)} (${String(baseOos.oosFunding.totalTrades)}) | Winner OOS=${fmtR(winnerOos.oosFunding.expectancy)} (${String(winnerOos.oosFunding.totalTrades)}) | Sym=${String(symbolsImproved)}/4`
  );
}

main();
