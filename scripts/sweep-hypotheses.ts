import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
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

interface HypothesisSpec {
  readonly id: string;
  readonly group: "Baseline" | "H1" | "H2" | "H3" | "H4" | "H5" | "H6" | "H7" | "H8" | "Combo";
  readonly label: string;
  readonly description: string;
  readonly patch: Partial<BacktestParams>;
}

interface VariantStats {
  readonly spec: HypothesisSpec;
  readonly trainMetricsBase: BacktestMetrics;
  readonly trainMetricsFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
  readonly perPairTrainCount: ReadonlyMap<string, number>;
}

interface OosEvaluatedCandidate {
  readonly spec: HypothesisSpec;
  readonly trainStats: VariantStats;
  readonly fullHistoryFunding: BacktestMetrics;
  readonly oosBase: BacktestMetrics;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly perPairOos: readonly {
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
    throw new Error(
      `Missing cached dataset file: ${filePath}. Run "pnpm backtest --profile quality93b --symbols BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT --tfs 15m,1h,4h --candles 20000" first.`
    );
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

function buildParamsFromSpec(
  baseConfig: EngineConfig,
  symbol: string,
  spec: HypothesisSpec,
  fundingCostEnabled: boolean,
  costMultiplier: number,
  fundingRates: readonly HistoricalFundingRate[]
): BacktestParams {
  return {
    symbol,
    strictMode: spec.patch.strictMode ?? baseConfig.setupStrictMode,
    exitMode: spec.patch.exitMode ?? baseConfig.setupExitMode,
    triggerLookbackBars:
      spec.patch.triggerLookbackBars ?? baseConfig.triggerLookbackBars,
    htfMode: spec.patch.htfMode ?? baseConfig.setupHtfMode,
    minRr: spec.patch.minRr ?? baseConfig.setupMinRr,
    entryMode: spec.patch.entryMode ?? baseConfig.setupEntryMode,
    slAtrBuffer: spec.patch.slAtrBuffer ?? baseConfig.setupSlAtrBuffer,
    maxRiskAtr: spec.patch.maxRiskAtr ?? baseConfig.setupMaxRiskAtr,
    minRiskPct: spec.patch.minRiskPct ?? baseConfig.setupMinRiskPct,
    minScore: spec.patch.minScore ?? baseConfig.setupMinScore,
    requireRejectionBody:
      spec.patch.requireRejectionBody ?? baseConfig.setupRequireRejectionBody,
    requireKillZone:
      spec.patch.requireKillZone ?? baseConfig.setupRequireKillZone,
    dcaEnabled: spec.patch.dcaEnabled ?? baseConfig.setupDcaEnabled,
    maxConcurrentTrades:
      spec.patch.maxConcurrentTrades ?? baseConfig.setupMaxConcurrentTrades,
    shockGuard: spec.patch.shockGuard ?? baseConfig.setupShockGuard,
    useHybridConfluence:
      spec.patch.useHybridConfluence ?? baseConfig.setupUseHybridConfluence,
    twoZoneSplit: spec.patch.twoZoneSplit ?? baseConfig.setupTwoZoneSplit,
    fvgMaxMitigationPct:
      spec.patch.fvgMaxMitigationPct ?? baseConfig.setupFvgMaxMitigationPct,
    tpTradeThroughAtr:
      spec.patch.tpTradeThroughAtr ?? baseConfig.setupTpTradeThroughAtr,
    tpTradeThroughTick:
      spec.patch.tpTradeThroughTick ?? baseConfig.setupTpTradeThroughTick,
    confirmEntryMode:
      spec.patch.confirmEntryMode ?? baseConfig.setupConfirmEntryMode,
    minNetRr: spec.patch.minNetRr ?? baseConfig.setupMinNetRr,
    triggerScope: spec.patch.triggerScope ?? baseConfig.setupTriggerScope,
    minAtrPct: spec.patch.minAtrPct ?? baseConfig.setupMinAtrPct,
    maxAtrPct: spec.patch.maxAtrPct ?? baseConfig.setupMaxAtrPct,
    maxBarRangeAtr:
      spec.patch.maxBarRangeAtr ?? baseConfig.setupMaxBarRangeAtr,
    trailRunnerOnSwing:
      spec.patch.trailRunnerOnSwing ?? baseConfig.setupTrailRunnerOnSwing,
    excludeInternalSwingTargets:
      spec.patch.excludeInternalSwingTargets ??
      baseConfig.setupExcludeInternalSwingTargets,
    htfEmaPeriod: spec.patch.htfEmaPeriod ?? baseConfig.setupHtfEmaPeriod,
    poiMaxAgeBars: spec.patch.poiMaxAgeBars ?? baseConfig.setupPoiMaxAgeBars,
    fvgPoiMinAtr: spec.patch.fvgPoiMinAtr ?? baseConfig.setupFvgPoiMinAtr,
    maxConsecutiveLosses:
      spec.patch.maxConsecutiveLosses ?? baseConfig.setupMaxConsecutiveLosses,
    lossCooldownBars:
      spec.patch.lossCooldownBars ?? baseConfig.setupLossCooldownBars,
    dailyLossLimitR:
      spec.patch.dailyLossLimitR ?? baseConfig.setupDailyLossLimitR,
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

function evaluatePooledSetupsWithSymbolCosts(
  tagged: readonly { readonly symbol: string; readonly setup: TradeSetup }[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>,
  fundingCostEnabled: boolean,
  costMultiplier: number
): BacktestMetrics {
  return evaluateSetupsMetrics(
    tagged.map((t) => t.setup),
    {
      resolveSetupCosts: (setup) => {
        const sym =
          tagged.find((t) => t.setup === setup)?.symbol ?? "BTCUSDT";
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

function buildAblationSpecs(): readonly HypothesisSpec[] {
  return [
    {
      id: "BASE",
      group: "Baseline",
      label: "Baseline (`quality93b`)",
      description:
        "Unmodified `quality93b` (HTF req, score>=60, 0.25 ATR SL, rej body, two-zone split, singleTp)",
      patch: {},
    },
    {
      id: "H1a",
      group: "H1",
      label: "H1a: Engulfing Confirm",
      description: "`setupConfirmEntryMode = \"engulfing\"` inside POI",
      patch: { confirmEntryMode: "engulfing" },
    },
    {
      id: "H1b",
      group: "H1",
      label: "H1b: Micro-BOS Confirm",
      description: "`setupConfirmEntryMode = \"micro_bos\"` inside/leaving POI",
      patch: { confirmEntryMode: "micro_bos" },
    },
    {
      id: "H2a",
      group: "H2",
      label: "H2a: Net RR >= 1.5",
      description: "`setupMinNetRr = 1.5` post-cost RR to TP1 floor",
      patch: { minNetRr: 1.5 },
    },
    {
      id: "H2b",
      group: "H2",
      label: "H2b: Net RR >= 1.8",
      description: "`setupMinNetRr = 1.8` post-cost RR to TP1 floor",
      patch: { minNetRr: 1.8 },
    },
    {
      id: "H3a",
      group: "H3",
      label: "H3a: Kill Zones Only",
      description: "`setupRequireKillZone = true` (London/NY KZ entries only)",
      patch: { requireKillZone: true },
    },
    {
      id: "H3b",
      group: "H3",
      label: "H3b: External Triggers Only",
      description:
        "`setupTriggerScope = \"external\"` (major/liquidity/session sweeps & major CHoCH only)",
      patch: { triggerScope: "external" },
    },
    {
      id: "H4a",
      group: "H4",
      label: "H4a: ATR Volatility Gate",
      description: "`setupMinAtrPct = 0.0025`, `setupMaxBarRangeAtr = 2.5` (skip dead chop & spike bars)",
      patch: { minAtrPct: 0.0025, maxBarRangeAtr: 2.5 },
    },
    {
      id: "H4b",
      group: "H4",
      label: "H4b: Wider SL Buffer (0.4 ATR)",
      description: "`setupSlAtrBuffer = 0.40` (vs 0.25 baseline) to reduce wick stop-outs",
      patch: { slAtrBuffer: 0.4 },
    },
    {
      id: "H5a",
      group: "H5",
      label: "H5a: Structure-BE + Swing Trail",
      description:
        "`setupExitMode = \"structureBe\"`, `setupTrailRunnerOnSwing = true`, `setupExcludeInternalSwingTargets = true`",
      patch: {
        exitMode: "structureBe",
        trailRunnerOnSwing: true,
        excludeInternalSwingTargets: true,
      },
    },
    {
      id: "H5b",
      group: "H5",
      label: "H5b: Partial-BE + Major TP Targets",
      description:
        "`setupExitMode = \"partialBe\"`, `setupExcludeInternalSwingTargets = true`",
      patch: {
        exitMode: "partialBe",
        excludeInternalSwingTargets: true,
      },
    },
    {
      id: "H6",
      group: "H6",
      label: "H6: HTF EMA(20) Slope Align",
      description:
        "`setupHtfEmaPeriod = 20` (require closed HTF close & rising/falling EMA20 alignment)",
      patch: { htfEmaPeriod: 20 },
    },
    {
      id: "H7a",
      group: "H7",
      label: "H7a: Fresh POI <= 120 Bars",
      description: "`setupPoiMaxAgeBars = 120` (skip stale POIs > 120 bars old)",
      patch: { poiMaxAgeBars: 120 },
    },
    {
      id: "H7b",
      group: "H7",
      label: "H7b: POI <= 200 Bars + FVG >= 0.3 ATR",
      description: "`setupPoiMaxAgeBars = 200`, `setupFvgPoiMinAtr = 0.3`",
      patch: { poiMaxAgeBars: 200, fvgPoiMinAtr: 0.3 },
    },
    {
      id: "H8",
      group: "H8",
      label: "H8: Loss Streak & Daily Breaker",
      description:
        "`setupMaxConsecutiveLosses = 2`, `setupLossCooldownBars = 12`, `setupDailyLossLimitR = 2.0`",
      patch: {
        maxConsecutiveLosses: 2,
        lossCooldownBars: 12,
        dailyLossLimitR: 2.0,
      },
    },
    {
      id: "DIAG_MINRISK06",
      group: "H2",
      label: "Diag: Min Risk >= 0.6%",
      description: "`setupMinRiskPct = 0.006` (cap fees <= 0.17R on 0.6% stop width)",
      patch: { minRiskPct: 0.006 },
    },
    {
      id: "DIAG_RELAXSCORE",
      group: "H5",
      label: "Diag: Sample Boost (Score>=0, Rej=false)",
      description:
        "`setupMinScore = 0`, `setupRequireRejectionBody = false` (check sample count vs quality)",
      patch: { minScore: 0, requireRejectionBody: false },
    },
  ];
}

function buildTrainCombinationSpecs(
  ablationStats: readonly VariantStats[]
): HypothesisSpec[] {
  // Rank single non-baseline ablations by train net expectancy (with >= MIN_TRAIN_TRADES)
  const baseExp =
    ablationStats.find((s) => s.spec.id === "BASE")?.trainMetricsFunding
      .expectancy ?? -1;

  const singleWinners = ablationStats
    .filter(
      (s) =>
        s.spec.id !== "BASE" &&
        s.trainMetricsFunding.totalTrades >= MIN_TRAIN_TRADES &&
        s.trainMetricsFunding.expectancy > baseExp
    )
    .sort(
      (a, b) =>
        b.trainMetricsFunding.expectancy - a.trainMetricsFunding.expectancy
    );

  const combos: HypothesisSpec[] = [];
  const seenKey = new Set<string>(
    ablationStats.map((s) => JSON.stringify(s.spec.patch))
  );

  // Form non-redundant pairs of the top 5 train-improving hypotheses + curated 3-way structural bundles
  const topPool = singleWinners.slice(0, 5);
  for (let i = 0; i < topPool.length; i++) {
    for (let j = i + 1; j < topPool.length; j++) {
      const a = topPool[i];
      const b = topPool[j];
      if (!a || !b || a.spec.group === b.spec.group) continue;
      const merged: Partial<BacktestParams> = {
        ...a.spec.patch,
        ...b.spec.patch,
      };
      const key = JSON.stringify(merged);
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      combos.push({
        id: `COMBO_${a.spec.id}_${b.spec.id}`,
        group: "Combo",
        label: `Combo: ${a.spec.id} + ${b.spec.id}`,
        description: `${a.spec.label} + ${b.spec.label}`,
        patch: merged,
      });
    }
  }

  // Also test top 3 merged if >= 3 distinct groups improved on train
  const distinctGroups: VariantStats[] = [];
  const usedGroups = new Set<string>();
  for (const s of singleWinners) {
    if (usedGroups.has(s.spec.group)) continue;
    usedGroups.add(s.spec.group);
    distinctGroups.push(s);
    if (distinctGroups.length >= 3) break;
  }
  if (distinctGroups.length === 3) {
    const merged3: Partial<BacktestParams> = {
      ...distinctGroups[0]?.spec.patch,
      ...distinctGroups[1]?.spec.patch,
      ...distinctGroups[2]?.spec.patch,
    };
    const key = JSON.stringify(merged3);
    if (!seenKey.has(key)) {
      seenKey.add(key);
      combos.push({
        id: `COMBO3_${distinctGroups.map((d) => d.spec.id).join("_")}`,
        group: "Combo",
        label: `Combo3: ${distinctGroups.map((d) => d.spec.id).join(" + ")}`,
        description: distinctGroups.map((d) => d.spec.label).join(" + "),
        patch: merged3,
      });
    }
  }

  return combos;
}

function evaluateSpecsOnTrainSlices(
  pairs: readonly LoadedPairData[],
  specs: readonly HypothesisSpec[],
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): VariantStats[] {
  const nyResolver = createIntlNyTimeResolver();
  const trainSetupsBySpec = new Map<
    string,
    { readonly symbol: string; readonly setup: TradeSetup }[]
  >();
  const posWinBySpec = new Map<string, number>();
  const totalWinBySpec = new Map<string, number>();
  const perPairCountBySpec = new Map<string, Map<string, number>>();

  for (const spec of specs) {
    trainSetupsBySpec.set(spec.id, []);
    posWinBySpec.set(spec.id, 0);
    totalWinBySpec.set(spec.id, 0);
    perPairCountBySpec.set(spec.id, new Map<string, number>());
  }

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    const pairKey = `${pair.symbol} ${pair.tf}`;
    // Prepare each rolling train context ONCE for all specs
    for (const s of slices) {
      const ctx: PreparedBacktestContext = prepareBacktestContext(
        s.trainSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      for (const spec of specs) {
        const bp = buildParamsFromSpec(
          baseConfig,
          pair.symbol,
          spec,
          false,
          1,
          pair.fundingRates
        );
        const res = evaluateBacktestParams(ctx, bp);
        const list = trainSetupsBySpec.get(spec.id);
        if (list) {
          for (const st of res.setups) {
            list.push({ symbol: pair.symbol, setup: st });
          }
        }
        const mFund = evaluateSetupsMetrics(res.setups, {
          symbol: pair.symbol,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: pair.fundingRates,
        }).metrics;

        totalWinBySpec.set(spec.id, (totalWinBySpec.get(spec.id) ?? 0) + 1);
        if (mFund.totalTrades > 0 && mFund.expectancy > 0) {
          posWinBySpec.set(spec.id, (posWinBySpec.get(spec.id) ?? 0) + 1);
        }
        const pm = perPairCountBySpec.get(spec.id);
        if (pm) {
          pm.set(pairKey, (pm.get(pairKey) ?? 0) + mFund.totalTrades);
        }
      }
    }
  }

  return specs.map((spec) => {
    const tagged = trainSetupsBySpec.get(spec.id) ?? [];
    const trainMetricsBase = evaluatePooledSetupsWithSymbolCosts(
      tagged,
      fundingBySymbol,
      false,
      1
    );
    const trainMetricsFunding = evaluatePooledSetupsWithSymbolCosts(
      tagged,
      fundingBySymbol,
      true,
      1
    );
    return {
      spec,
      trainMetricsBase,
      trainMetricsFunding,
      trainPosWindows: posWinBySpec.get(spec.id) ?? 0,
      trainTotalWindows: totalWinBySpec.get(spec.id) ?? 0,
      perPairTrainCount: perPairCountBySpec.get(spec.id) ?? new Map(),
    };
  });
}

function evaluateCandidateOnOosAndFull(
  pairs: readonly LoadedPairData[],
  trainStats: VariantStats,
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): OosEvaluatedCandidate {
  const nyResolver = createIntlNyTimeResolver();
  const fullTagged: { readonly symbol: string; readonly setup: TradeSetup }[] =
    [];
  const oosTagged: { readonly symbol: string; readonly setup: TradeSetup }[] =
    [];
  const oosBySymbol = new Map<string, TradeSetup[]>();
  for (const sym of SYMBOLS) {
    oosBySymbol.set(sym, []);
  }

  const perPairOos: {
    readonly symbol: string;
    readonly tf: Timeframe;
    readonly metrics: BacktestMetrics;
    readonly positiveWindows: number;
    readonly totalWindows: number;
  }[] = [];

  let positiveWindows = 0;
  let totalWindows = 0;

  for (const pair of pairs) {
    const fullCtx = prepareBacktestContext(
      pair.candles,
      baseConfig,
      nyResolver,
      pair.htfSeries
    );
    const bp = buildParamsFromSpec(
      baseConfig,
      pair.symbol,
      trainStats.spec,
      false,
      1,
      pair.fundingRates
    );
    const fullRes = evaluateBacktestParams(fullCtx, bp);
    for (const st of fullRes.setups) {
      fullTagged.push({ symbol: pair.symbol, setup: st });
    }

    const pairOosSetups: TradeSetup[] = [];
    let pairPos = 0;
    let pairTot = 0;

    const slices = getRollingWindowSlices(pair.candles);
    for (const s of slices) {
      const testCtx = prepareBacktestContext(
        s.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      const testRes = evaluateBacktestParams(testCtx, bp);
      pairOosSetups.push(...testRes.setups);
      for (const st of testRes.setups) {
        oosTagged.push({ symbol: pair.symbol, setup: st });
        oosBySymbol.get(pair.symbol)?.push(st);
      }

      const wMetrics = evaluateSetupsMetrics(testRes.setups, {
        symbol: pair.symbol,
        feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
        slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
        stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
        costMultiplier: 1,
        fundingCostEnabled: true,
        fundingRates: pair.fundingRates,
      }).metrics;

      pairTot += 1;
      totalWindows += 1;
      if (
        wMetrics.totalTrades > 0 &&
        wMetrics.expectancy > 0 &&
        (wMetrics.profitFactor === null || wMetrics.profitFactor > 1)
      ) {
        pairPos += 1;
        positiveWindows += 1;
      }
    }

    const pairOosMetrics = evaluateSetupsMetrics(pairOosSetups, {
      symbol: pair.symbol,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: getDefaultSlippageForSymbol(pair.symbol),
      stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
      costMultiplier: 1,
      fundingCostEnabled: true,
      fundingRates: pair.fundingRates,
    }).metrics;

    perPairOos.push({
      symbol: pair.symbol,
      tf: pair.tf,
      metrics: pairOosMetrics,
      positiveWindows: pairPos,
      totalWindows: pairTot,
    });
  }

  const fullHistoryFunding = evaluatePooledSetupsWithSymbolCosts(
    fullTagged,
    fundingBySymbol,
    true,
    1
  );
  const oosBase = evaluatePooledSetupsWithSymbolCosts(
    oosTagged,
    fundingBySymbol,
    false,
    1
  );
  const oosFunding = evaluatePooledSetupsWithSymbolCosts(
    oosTagged,
    fundingBySymbol,
    true,
    1
  );
  const oosStressFunding = evaluatePooledSetupsWithSymbolCosts(
    oosTagged,
    fundingBySymbol,
    true,
    1.5
  );

  const oosTradesPerSymbol: Record<string, number> = {};
  const oosTotalRPerSymbol: Record<string, number> = {};
  for (const sym of SYMBOLS) {
    const symSetups = oosBySymbol.get(sym) ?? [];
    const symMetrics = evaluateSetupsMetrics(symSetups, {
      symbol: sym,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: getDefaultSlippageForSymbol(sym),
      stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
      costMultiplier: 1,
      fundingCostEnabled: true,
      fundingRates: fundingBySymbol.get(sym) ?? [],
    }).metrics;
    oosTradesPerSymbol[sym] = symMetrics.totalTrades;
    oosTotalRPerSymbol[sym] = symMetrics.totalR;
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
    spec: trainStats.spec,
    trainStats,
    fullHistoryFunding,
    oosBase,
    oosFunding,
    oosStressFunding,
    positiveWindows,
    totalWindows,
    perPairOos,
    criteria,
  };
}

function main(): void {
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const cacheDir = path.join(repoRoot, ".cache", "backtest");
  const reportPath = path.join(
    repoRoot,
    "docs",
    "reports",
    "2026-12-13-hypotheses.md"
  );

  const profile = getStrategyProfile("quality93b");
  const baseConfig = profile.config;
  const configHash = computeConfigHash(baseConfig);
  const commitHash = getCommitHash();

  console.log(
    `[sweep] loading cached 20k data (profile=${profile.name}, hash=${configHash})`
  );
  const pairs: LoadedPairData[] = [];
  const fundingBySymbol = new Map<string, readonly HistoricalFundingRate[]>();
  for (const symbol of SYMBOLS) {
    for (const tf of TIMEFRAMES) {
      const loaded = loadCachedPair(cacheDir, symbol, tf);
      pairs.push(loaded);
      if (!fundingBySymbol.has(symbol)) {
        fundingBySymbol.set(symbol, loaded.fundingRates);
      }
    }
  }

  // Stage 1: Train-only single-hypothesis ablations
  const stage1Specs = buildAblationSpecs();
  console.log(
    `[sweep] Stage 1: evaluating ${String(stage1Specs.length)} ablation specs on 72 rolling TRAIN slices ONLY...`
  );
  const stage1Stats = evaluateSpecsOnTrainSlices(
    pairs,
    stage1Specs,
    baseConfig,
    fundingBySymbol
  );

  // Stage 2: Train-only combinations from Stage 1 winners
  const stage2Specs = buildTrainCombinationSpecs(stage1Stats);
  console.log(
    `[sweep] Stage 2: evaluating ${String(stage2Specs.length)} combination specs on 72 rolling TRAIN slices ONLY...`
  );
  const stage2Stats =
    stage2Specs.length > 0
      ? evaluateSpecsOnTrainSlices(
          pairs,
          stage2Specs,
          baseConfig,
          fundingBySymbol
        )
      : [];

  const allTrainStats = [...stage1Stats, ...stage2Stats];
  const rankedQualifyingTrain = allTrainStats
    .filter(
      (s) =>
        s.spec.id !== "BASE" &&
        s.trainMetricsFunding.totalTrades >= MIN_TRAIN_TRADES
    )
    .sort(
      (a, b) =>
        b.trainMetricsFunding.expectancy - a.trainMetricsFunding.expectancy
    );

  const baselineTrain = stage1Stats.find((s) => s.spec.id === "BASE");
  if (!baselineTrain) {
    throw new Error("Missing baseline train result");
  }

  const top1Train = rankedQualifyingTrain[0];
  const top2Train = rankedQualifyingTrain[1];
  const oosCandidates: VariantStats[] = [baselineTrain];
  if (top1Train) oosCandidates.push(top1Train);
  if (top2Train) oosCandidates.push(top2Train);

  console.log(
    `[sweep] Stage 3: evaluating Baseline + Top ${String(oosCandidates.length - 1)} train-selected candidates ONCE on held-out OOS slices...`
  );
  const oosResults: OosEvaluatedCandidate[] = oosCandidates.map((cand) =>
    evaluateCandidateOnOosAndFull(pairs, cand, baseConfig, fundingBySymbol)
  );

  const lines: string[] = [
    "# Hypothesis H1–H8 Ablation & Out-of-Sample Walk-Forward Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config SHA-256: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per pair (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)`,
    `- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 Test slices)`,
    `- **Selection Rule (Zero OOS Peeking):** Candidates ranked strictly on **Pooled Rolling Train (+ Historical Funding)** requiring \`>= ${String(MIN_TRAIN_TRADES)}\` closed train trades, sorted by net expectancy (R). Held-out OOS slices were evaluated **once** only for Baseline + Top 2 train winners.`,
    `- **Total Hypotheses & Combinations Tested (Multiple-Testing Count):** **${String(allTrainStats.length)}** variants (${String(stage1Stats.length)} Stage-1 specs + ${String(stage2Stats.length)} Stage-2 combinations).`,
    `- **Cost Model:** ${(DEFAULT_FEE_RATE_PER_SIDE * 100).toFixed(2)}% fee/side; ${(0.0001 * 100).toFixed(2)}% major / ${(0.0003 * 100).toFixed(2)}% alt slippage; ${String(DEFAULT_STOP_SLIPPAGE_MULTIPLIER)}x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x).`,
    "",
    "## Stage 1 & Stage 2: Train-Only Results (72 Rolling Train Slices · Pooled)",
    "",
    "All variants evaluated on Train slices only before touching OOS. Sorted by Train Net Expectancy (qualifying `>= 100` trades first).",
    "",
    "| Rank | ID | Description | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];

  const sortedDisplay = [...allTrainStats].sort((a, b) => {
    const aOk = a.trainMetricsFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
    const bOk = b.trainMetricsFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
    if (aOk !== bOk) return bOk - aOk;
    return b.trainMetricsFunding.expectancy - a.trainMetricsFunding.expectancy;
  });

  sortedDisplay.forEach((s, idx) => {
    const m = s.trainMetricsFunding;
    const meetsMin = m.totalTrades >= MIN_TRAIN_TRADES;
    const tag =
      s.spec.id === "BASE"
        ? "BASELINE"
        : s.spec.id === top1Train?.spec.id
          ? "**TOP 1 SELECTED**"
          : s.spec.id === top2Train?.spec.id
            ? "**TOP 2 SELECTED**"
            : meetsMin
              ? m.expectancy > baselineTrain.trainMetricsFunding.expectancy
                ? "Qualifies (>Base)"
                : "Below Base"
              : `Rejected (<${String(MIN_TRAIN_TRADES)} trades)`;

    lines.push(
      `| ${String(idx + 1)} | \`${s.spec.id}\` | ${s.spec.description} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(s.trainPosWindows)}/${String(s.trainTotalWindows)} | ${fmtR(m.totalR)} | ${tag} |`
    );
  });

  lines.push(
    "",
    "## Stage 3: Out-of-Sample Evaluation (Baseline vs Top 2 Train-Selected Candidates)",
    "",
    "Evaluated once on the 72 held-out rolling Test slices (plus full-history context).",
    "",
    "| Candidate | Full Hist (1x+Fund) Exp / PF | OOS Base (1x) Trades / Exp / PF | OOS + Funding Trades / WR / Exp / PF / DD / Total R | OOS 1.5x Stress + Fund Exp / PF | Pos OOS Slices | Top-5 OOS Share |",
    "| --- | --- | --- | --- | --- | ---: | ---: |"
  );

  for (const res of oosResults) {
    const full = res.fullHistoryFunding;
    const ob = res.oosBase;
    const of = res.oosFunding;
    const os = res.oosStressFunding;
    const winPct =
      res.totalWindows > 0
        ? fmtPct(res.positiveWindows / res.totalWindows)
        : "0.0%";
    lines.push(
      `| \`${res.spec.id}\` ${res.spec.label} | ${fmtR(full.expectancy)} / PF ${formatProfitFactor(full.profitFactor, full.totalTrades)} | ${String(ob.totalTrades)} / ${fmtR(ob.expectancy)} / PF ${formatProfitFactor(ob.profitFactor, ob.totalTrades)} | ${String(of.totalTrades)} / ${fmtPct(of.winRate)} / ${fmtR(of.expectancy)} / PF ${formatProfitFactor(of.profitFactor, of.totalTrades)} / ${of.maxDrawdown.toFixed(2)}R / ${fmtR(of.totalR)} | ${fmtR(os.expectancy)} / PF ${formatProfitFactor(os.profitFactor, os.totalTrades)} | ${String(res.positiveWindows)}/${String(res.totalWindows)} (${winPct}) | ${fmtPct(of.top5ShareOfProfit)} |`
    );
  }

  for (const res of oosResults) {
    lines.push(
      "",
      `### Detailed OOS Breakdown — \`${res.spec.id}\` (${res.spec.label})`,
      "",
      "| Symbol | TF | OOS Trades | Pos Windows | Win Rate | Net Exp | Profit Factor | Max DD | Total R |",
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    );
    for (const p of res.perPairOos) {
      const m = p.metrics;
      lines.push(
        `| ${p.symbol} | ${p.tf} | ${String(m.totalTrades)} | ${String(p.positiveWindows)}/${String(p.totalWindows)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} |`
      );
    }

    lines.push(
      "",
      `#### Section 4.5 Proposal Criteria Pass/Fail — \`${res.spec.id}\` (Rolling OOS + Funding)`,
      "",
      "| Criterion | Proposal Threshold | Actual | Status |",
      "| --- | --- | --- | --- |"
    );
    for (const check of res.criteria) {
      lines.push(
        `| ${check.criterion} | ${check.threshold} | ${check.actual} | **${check.passed ? "PASS" : "FAIL"}** |`
      );
    }
  }

  lines.push(
    "",
    "## Summary & Multiple-Testing Caveat",
    "",
    `- **Variants Evaluated Before Selecting Top 2:** ${String(allTrainStats.length)} total train configurations.`,
    "- **Important Note:** Existing `" +
      profile.name +
      "` and `default` profiles were NOT modified. Review the train vs out-of-sample deltas and Section 4.5 Pass/Fail tables above before promoting or discarding any hypothesis.",
    ""
  );

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, lines.join("\n"), "utf8");
  console.log(`[sweep] wrote report to ${path.relative(repoRoot, reportPath)}`);
}

main();
