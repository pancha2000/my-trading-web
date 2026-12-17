import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

interface VolumeSpec {
  readonly id: string;
  readonly group: "base" | "h10" | "h11";
  readonly label: string;
  readonly minRelVolume: number;
  readonly vpConfluence: boolean;
  readonly vpConfluenceScore: number;
  readonly avoidLowVolumeNodeTp: boolean;
}

interface TaggedSetup {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly setup: TradeSetup;
}

interface TrainSummary {
  readonly spec: VolumeSpec;
  readonly trainBase: BacktestMetrics;
  readonly trainFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
}

interface OosEvaluation {
  readonly spec: VolumeSpec;
  readonly trainSummary: TrainSummary;
  readonly oosBase: BacktestMetrics;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly oosDaysPerSymbol: ReadonlyMap<string, number>;
  readonly perSymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly taggedOos: readonly TaggedSetup[];
  readonly criteria: readonly ProposalCriterionCheck[];
}

interface Rule5Verdict {
  readonly expImproves: boolean;
  readonly tradesStayGte100: boolean;
  readonly symbolsImproved: number;
  readonly majorityImproved: boolean;
  readonly adopted: boolean;
  readonly reason: string;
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

function buildGrid(): readonly VolumeSpec[] {
  const specs: VolumeSpec[] = [
    {
      id: "BASE",
      group: "base",
      label: "Baseline (`quality93b`, off)",
      minRelVolume: 0,
      vpConfluence: false,
      vpConfluenceScore: 0,
      avoidLowVolumeNodeTp: false,
    },
  ];

  for (const rv of [1.0, 1.2, 1.5, 1.8]) {
    specs.push({
      id: `H10_RV${String(Math.round(rv * 10))}`,
      group: "h10",
      label: `minRelVolume=${rv.toFixed(1)}`,
      minRelVolume: rv,
      vpConfluence: false,
      vpConfluenceScore: 0,
      avoidLowVolumeNodeTp: false,
    });
  }

  for (const avoidHvn of [false, true]) {
    for (const vpScore of [0, 10, 15, 20]) {
      const vpConf = vpScore > 0;
      if (!vpConf && !avoidHvn) continue;
      const id =
        vpConf && avoidHvn
          ? `H11_BOTH_C${String(vpScore)}`
          : vpConf
            ? `H11_VP_C${String(vpScore)}`
            : "H11_AVOID_HVN";
      specs.push({
        id,
        group: "h11",
        label: `vpConf=${String(vpConf)} (+${String(vpScore)}), avoidHvnWall=${String(avoidHvn)}`,
        minRelVolume: 0,
        vpConfluence: vpConf,
        vpConfluenceScore: vpScore,
        avoidLowVolumeNodeTp: avoidHvn,
      });
    }
  }

  return specs;
}

function buildParams(
  baseConfig: EngineConfig,
  symbol: string,
  spec: VolumeSpec,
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
    minRelVolume: spec.minRelVolume,
    vpConfluence: spec.vpConfluence,
    vpConfluenceScore: spec.vpConfluenceScore,
    avoidLowVolumeNodeTp: spec.avoidLowVolumeNodeTp,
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

function evaluateTrainGrid(
  pairs: readonly LoadedPairData[],
  specs: readonly VolumeSpec[],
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
            list.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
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
  const oosDaysPerSymbol = new Map<string, number>();

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    for (const s of slices) {
      const firstT = s.testSlice[0]?.time ?? 0;
      const lastT = s.testSlice[s.testSlice.length - 1]?.time ?? firstT;
      const spanDays = Math.max(0, (lastT - firstT) / 86400);
      oosDaysPerSymbol.set(
        pair.symbol,
        (oosDaysPerSymbol.get(pair.symbol) ?? 0) + spanDays
      );

      const ctx = prepareBacktestContext(
        s.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      const res = evaluateBacktestParams(
        ctx,
        buildParams(baseConfig, pair.symbol, spec, true, 1, pair.fundingRates)
      );
      for (const st of res.setups) {
        allTagged.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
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
  const oosTradesPerSymbol: Record<string, number> = {};
  const oosTotalRPerSymbol: Record<string, number> = {};
  for (const sym of SYMBOLS) {
    const symTagged = allTagged.filter((t) => t.symbol === sym);
    const m = evaluateTaggedMetrics(symTagged, fundingBySymbol, true, 1);
    perSymbol.set(sym, m);
    oosTradesPerSymbol[sym] = m.totalTrades;
    oosTotalRPerSymbol[sym] = m.totalR;
  }

  const oosBase = evaluateTaggedMetrics(allTagged, fundingBySymbol, false, 1);
  const oosFunding = evaluateTaggedMetrics(allTagged, fundingBySymbol, true, 1);
  const oosStressFunding = evaluateTaggedMetrics(
    allTagged,
    fundingBySymbol,
    true,
    1.5
  );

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
    oosDaysPerSymbol,
    perSymbol,
    taggedOos: allTagged,
    criteria,
  };
}

function selectGroupTrainWinner(
  summaries: readonly TrainSummary[],
  group: "h10" | "h11"
): TrainSummary {
  const pool = summaries.filter((s) => s.spec.group === group);
  const withMin = pool.filter(
    (s) => s.trainFunding.totalTrades >= MIN_TRAIN_TRADES
  );
  const candidates =
    withMin.length > 0
      ? withMin
      : pool.filter((s) => s.trainFunding.totalTrades > 0);
  const sorted = [...(candidates.length > 0 ? candidates : pool)].sort(
    (a, b) => b.trainFunding.expectancy - a.trainFunding.expectancy
  );
  const picked = sorted[0];
  if (!picked) {
    throw new Error(`No train candidates for group ${group}`);
  }
  return picked;
}

function computeRule5Verdict(
  baseOos: OosEvaluation,
  winnerOos: OosEvaluation
): Rule5Verdict {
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
  const reason =
    [
      !expImproves ? "OOS expectancy did not beat baseline" : "",
      !tradesStayGte100
        ? `OOS trades < 100 (${String(winnerOos.oosFunding.totalTrades)})`
        : "",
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

function pushGroupTrainTable(
  lines: string[],
  title: string,
  summaries: readonly TrainSummary[],
  baseline: TrainSummary,
  winnerId: string
): void {
  const sorted = [...summaries].sort((a, b) => {
    const aOk = a.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
    const bOk = b.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
    if (aOk !== bOk) return bOk - aOk;
    return b.trainFunding.expectancy - a.trainFunding.expectancy;
  });

  lines.push(
    "",
    title,
    "",
    "| Rank | ID | Parameters | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  );
  sorted.forEach((s, i) => {
    const m = s.trainFunding;
    const tag =
      s.spec.id === "BASE"
        ? "BASELINE"
        : s.spec.id === winnerId
          ? "**TRAIN WINNER**"
          : m.totalTrades >= MIN_TRAIN_TRADES
            ? m.expectancy > baseline.trainFunding.expectancy
              ? "Qualifies (>Base)"
              : "Below Base"
            : `Rejected (<${String(MIN_TRAIN_TRADES)} trades)`;
    lines.push(
      `| ${String(i + 1)} | \`${s.spec.id}\` | ${s.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(s.trainPosWindows)}/${String(s.trainTotalWindows)} | ${fmtR(m.totalR)} | ${tag} |`
    );
  });
}

function pushPerSymbolAndVerdict(
  lines: string[],
  heading: string,
  baseOos: OosEvaluation,
  winnerOos: OosEvaluation,
  verdict: Rule5Verdict
): void {
  lines.push(
    "",
    heading,
    "",
    "| Symbol | Baseline (Trades / Exp / PF / R) | Winner (Trades / Exp / PF / R) | Delta Exp | Improved? |",
    "| --- | --- | --- | ---: | --- |"
  );
  for (const sym of SYMBOLS) {
    const bm = baseOos.perSymbol.get(sym);
    const wm = winnerOos.perSymbol.get(sym);
    const bExp = bm?.expectancy ?? 0;
    const wExp = wm?.expectancy ?? 0;
    const imp = wExp > bExp;
    const fmtCell = (m: BacktestMetrics | undefined) =>
      m
        ? `${String(m.totalTrades)} / ${fmtR(m.expectancy)} / PF ${formatProfitFactor(m.profitFactor, m.totalTrades)} / ${fmtR(m.totalR)}`
        : "0 / +0.00R / 0.00 / +0.00R";
    lines.push(
      `| ${sym} | ${fmtCell(bm)} | ${fmtCell(wm)} | ${fmtR(wExp - bExp)} | ${imp ? "YES" : "NO"} |`
    );
  }

  lines.push(
    "",
    `#### Rule 5 Adoption Gate — \`${winnerOos.spec.id}\` (**${verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}**)`,
    "",
    "| Check | Threshold | Actual | Status |",
    "| --- | --- | --- | --- |",
    `| Pooled OOS net expectancy improves | > ${fmtR(baseOos.oosFunding.expectancy)} | ${fmtR(winnerOos.oosFunding.expectancy)} | **${verdict.expImproves ? "PASS" : "FAIL"}** |`,
    `| Pooled OOS trade count | >= 100 | ${String(winnerOos.oosFunding.totalTrades)} | **${verdict.tradesStayGte100 ? "PASS" : "FAIL"}** |`,
    `| Improves in majority of symbols | >= 3 / 4 symbols | ${String(verdict.symbolsImproved)} / 4 | **${verdict.majorityImproved ? "PASS" : "FAIL"}** |`
  );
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
  const h10Specs = grid.filter((s) => s.group === "h10");
  const h11Specs = grid.filter((s) => s.group === "h11");

  console.log(
    `[h10-h11] Evaluating ${String(grid.length)} variants (1 BASE + ${String(h10Specs.length)} H10 + ${String(h11Specs.length)} H11) on 72 rolling TRAIN slices...`
  );
  const trainSummaries = evaluateTrainGrid(
    pairs,
    grid,
    baseConfig,
    fundingBySymbol
  );

  const baselineTrain = trainSummaries.find((s) => s.spec.id === "BASE");
  if (!baselineTrain) throw new Error("Missing baseline train summary");

  const h10WinnerTrain = selectGroupTrainWinner(trainSummaries, "h10");
  const h11WinnerTrain = selectGroupTrainWinner(trainSummaries, "h11");

  console.log(
    `[h10] Train Winner: ${h10WinnerTrain.spec.id} (Train Exp=${fmtR(h10WinnerTrain.trainFunding.expectancy)}, Trades=${String(h10WinnerTrain.trainFunding.totalTrades)})`
  );
  console.log(
    `[h11] Train Winner: ${h11WinnerTrain.spec.id} (Train Exp=${fmtR(h11WinnerTrain.trainFunding.expectancy)}, Trades=${String(h11WinnerTrain.trainFunding.totalTrades)})`
  );

  const refAvoidTrain = trainSummaries.find(
    (s) => s.spec.id === "H11_AVOID_HVN"
  );
  const refVpTrain = trainSummaries.find((s) => s.spec.id === "H11_VP_C10");

  const oosQueue: TrainSummary[] = [
    baselineTrain,
    h10WinnerTrain,
    h11WinnerTrain,
  ];
  for (const ref of [refVpTrain, refAvoidTrain]) {
    if (ref && !oosQueue.some((x) => x.spec.id === ref.spec.id)) {
      oosQueue.push(ref);
    }
  }

  console.log(
    "[h10-h11] Evaluating Baseline + H10/H11 Train-selected winners ONCE on held-out OOS slices..."
  );
  const oosResults = oosQueue.map((t) =>
    evaluateOosForSpec(pairs, t, baseConfig, fundingBySymbol)
  );
  const byId = new Map<string, OosEvaluation>(
    oosResults.map((r) => [r.spec.id, r])
  );
  const baseOos = byId.get("BASE");
  const h10WinnerOos = byId.get(h10WinnerTrain.spec.id);
  const h11WinnerOos = byId.get(h11WinnerTrain.spec.id);
  if (!baseOos || !h10WinnerOos || !h11WinnerOos) {
    throw new Error("Missing OOS evaluation result");
  }

  const h10Verdict = computeRule5Verdict(baseOos, h10WinnerOos);
  const h11Verdict = computeRule5Verdict(baseOos, h11WinnerOos);

  const reportLines: string[] = [
    "# Hypotheses H10 & H11: Relative Volume Gate & Causal Volume Profile Inputs — Rolling Walk-Forward Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config Hash: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)`,
    `- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)`,
    `- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)`,
    `- **Grid Sizes:** **${String(h10Specs.length + 1)}** for H10 (1 base + 4 \`setupMinRelVolume\` values \`{1.0, 1.2, 1.5, 1.8}\`); **${String(h11Specs.length + 1)}** for H11 (1 base + 7 combinations of \`setupVpConfluence\`/\`Score\` ∈ \`{0, 10, 15, 20}\` × \`setupAvoidLowVolumeNodeTp\` ∈ \`{false, true}\`)`,
    `- **H10 Verdict:** **${h10Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (Train Winner \`${h10WinnerTrain.spec.id}\`: OOS Exp ${fmtR(baseOos.oosFunding.expectancy)} -> ${fmtR(h10WinnerOos.oosFunding.expectancy)}, Trades ${String(h10WinnerOos.oosFunding.totalTrades)}, Symbols ${String(h10Verdict.symbolsImproved)}/4)`,
    `- **H11 Verdict:** **${h11Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (Train Winner \`${h11WinnerTrain.spec.id}\`: OOS Exp ${fmtR(baseOos.oosFunding.expectancy)} -> ${fmtR(h11WinnerOos.oosFunding.expectancy)}, Trades ${String(h11WinnerOos.oosFunding.totalTrades)}, Symbols ${String(h11Verdict.symbolsImproved)}/4)`,
  ];

  pushGroupTrainTable(
    reportLines,
    "## 1A. H10 Train-Only Grid Results (`setupMinRelVolume` · 72 Rolling Train Slices)",
    [baselineTrain, ...trainSummaries.filter((s) => s.spec.group === "h10")],
    baselineTrain,
    h10WinnerTrain.spec.id
  );

  pushGroupTrainTable(
    reportLines,
    "## 1B. H11 Train-Only Grid Results (`setupVpConfluence` & `setupAvoidLowVolumeNodeTp` · 72 Rolling Train Slices)",
    [baselineTrain, ...trainSummaries.filter((s) => s.spec.group === "h11")],
    baselineTrain,
    h11WinnerTrain.spec.id
  );

  reportLines.push(
    "",
    "## 2. Out-of-Sample Summary (72 Held-Out Test Slices · + Funding)",
    "",
    "| ID | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Windows |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |"
  );

  for (const res of oosResults) {
    const m = res.oosFunding;
    const sm = res.oosStressFunding;
    const role =
      res.spec.id === "BASE"
        ? "Baseline (`off`)"
        : res.spec.id === h10WinnerTrain.spec.id
          ? "H10 Train Winner"
          : res.spec.id === h11WinnerTrain.spec.id
            ? "H11 Train Winner"
            : "H11 Reference";
    reportLines.push(
      `| \`${res.spec.id}\` | ${role} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} | ${fmtR(sm.expectancy)} / PF ${formatProfitFactor(sm.profitFactor, sm.totalTrades)} | ${String(res.positiveWindows)}/${String(res.totalWindows)} |`
    );
  }

  pushPerSymbolAndVerdict(
    reportLines,
    `## 3A. H10 Per-Symbol OOS Breakdown (\`BASE\` vs \`${h10WinnerTrain.spec.id}\`)`,
    baseOos,
    h10WinnerOos,
    h10Verdict
  );

  pushPerSymbolAndVerdict(
    reportLines,
    `## 3B. H11 Per-Symbol OOS Breakdown (\`BASE\` vs \`${h11WinnerTrain.spec.id}\`)`,
    baseOos,
    h11WinnerOos,
    h11Verdict
  );

  for (const [tag, evalObj] of [
    ["H10", h10WinnerOos],
    ["H11", h11WinnerOos],
  ] as const) {
    reportLines.push(
      "",
      `### Section 4.5 Proposal Criteria — ${tag} Train Winner (\`${evalObj.spec.id}\`)`,
      "",
      "| Criterion | Proposal Threshold | Actual | Status |",
      "| --- | --- | --- | --- |"
    );
    for (const c of evalObj.criteria) {
      reportLines.push(
        `| ${c.criterion} | ${c.threshold} | ${c.actual} | **${c.passed ? "PASS" : "FAIL"}** |`
      );
    }
  }

  const reportPath = path.join(repoRoot, "docs", "reports", "h10-h11-volume.md");
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, reportLines.join("\n") + "\n", "utf8");

  const hypPath = path.join(repoRoot, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.existsSync(hypPath)
    ? fs.readFileSync(hypPath, "utf8")
    : "# Hypothesis Evaluation Log\n\n";
  const markerH10 = "## H10 — Relative Volume Gate";
  const idxH10 = existingHyp.indexOf(markerH10);
  const cleanedPrefix = (
    idxH10 >= 0 ? existingHyp.slice(0, idxH10) : existingHyp
  ).trimEnd();
  const dateStr = new Date().toISOString().slice(0, 10);

  const newBlocks = [
    "",
    "## H10 — Relative Volume Gate (`setupMinRelVolume`)",
    "",
    `- **Date:** ${dateStr} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Requiring rejection/trigger candle volume at `formedAt` to satisfy `>= setupMinRelVolume * SMA(20)` (computed strictly from the 20 closed bars ending at `formedAt`) filters low-conviction drift touches and improves out-of-sample net expectancy.",
    "- **Parameter Grid:** `setupMinRelVolume` ∈ `{0 (base), 1.0, 1.2, 1.5, 1.8}`.",
    `- **Number of Variants Tried:** **${String(h10Specs.length + 1)}** (1 baseline + ${String(h10Specs.length)} relative-volume thresholds).`,
    `- **Baseline (\`quality93b\`, \`0\`):** Train Exp \`${fmtR(baselineTrain.trainFunding.expectancy)}\` (${String(baselineTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Total ${fmtR(baseOos.oosFunding.totalR)})`,
    `- **Best Train-Selected Variant (\`${h10WinnerTrain.spec.id}\` — ${h10WinnerTrain.spec.label}):** Train Exp \`${fmtR(h10WinnerTrain.trainFunding.expectancy)}\` (${String(h10WinnerTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(h10WinnerOos.oosFunding.expectancy)}\` (${String(h10WinnerOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(h10WinnerOos.oosFunding.profitFactor, h10WinnerOos.oosFunding.totalTrades)}, Total ${fmtR(h10WinnerOos.oosFunding.totalR)}, Max DD ${h10WinnerOos.oosFunding.maxDrawdown.toFixed(2)}R, 1.5x Stress ${fmtR(h10WinnerOos.oosStressFunding.expectancy)}, Symbols Improved: ${String(h10Verdict.symbolsImproved)}/4)`,
    `- **Verdict:** **${h10Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h10Verdict.reason}). Default stays \`setupMinRelVolume: 0\`.`,
    "- **Detailed Breakdown:** See [h10-h11-volume.md](./h10-h11-volume.md).",
    "",
    "## H11 — Causal Volume Profile Confluence & Intervening HVN Wall Avoidance (`setupVpConfluence` & `setupAvoidLowVolumeNodeTp`)",
    "",
    `- **Date:** ${dateStr} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Computing causal Volume Profile strictly up to `formedAt` to award POC/HVN POI overlap confluence (`setupVpConfluence` / `setupVpConfluenceScore`) and capping/rejecting TP1 targets placed past strong intervening HVN walls (`setupAvoidLowVolumeNodeTp`) avoids trapped TP targets and improves OOS net expectancy.",
    "- **Parameter Grid:** `setupVpConfluence` ∈ `{false, true}` (`setupVpConfluenceScore` ∈ `{0, 10, 15, 20}`) × `setupAvoidLowVolumeNodeTp` ∈ `{false, true}`.",
    `- **Number of Variants Tried:** **${String(h11Specs.length + 1)}** (1 baseline + ${String(h11Specs.length)} VP/HVN combinations).`,
    `- **Baseline (\`quality93b\`, \`off\`):** Train Exp \`${fmtR(baselineTrain.trainFunding.expectancy)}\` (${String(baselineTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Total ${fmtR(baseOos.oosFunding.totalR)})`,
    `- **Best Train-Selected Variant (\`${h11WinnerTrain.spec.id}\` — ${h11WinnerTrain.spec.label}):** Train Exp \`${fmtR(h11WinnerTrain.trainFunding.expectancy)}\` (${String(h11WinnerTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(h11WinnerOos.oosFunding.expectancy)}\` (${String(h11WinnerOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(h11WinnerOos.oosFunding.profitFactor, h11WinnerOos.oosFunding.totalTrades)}, Total ${fmtR(h11WinnerOos.oosFunding.totalR)}, Max DD ${h11WinnerOos.oosFunding.maxDrawdown.toFixed(2)}R, 1.5x Stress ${fmtR(h11WinnerOos.oosStressFunding.expectancy)}, Symbols Improved: ${String(h11Verdict.symbolsImproved)}/4)`,
    `- **Verdict:** **${h11Verdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h11Verdict.reason}). Defaults stay \`setupVpConfluence: false\`, \`setupVpConfluenceScore: 0\`, \`setupAvoidLowVolumeNodeTp: false\`.`,
    "- **Detailed Breakdown:** See [h10-h11-volume.md](./h10-h11-volume.md).",
    "",
  ];

  fs.writeFileSync(hypPath, cleanedPrefix + "\n" + newBlocks.join("\n"), "utf8");

  console.log(`[h10-h11] Wrote ${path.relative(repoRoot, reportPath)}`);
  console.log(
    `[h10] Verdict=${h10Verdict.adopted ? "ADOPT" : "REJECT"} | Base=${fmtR(baseOos.oosFunding.expectancy)} (${String(baseOos.oosFunding.totalTrades)}) | Winner=${h10WinnerTrain.spec.id} OOS=${fmtR(h10WinnerOos.oosFunding.expectancy)} (${String(h10WinnerOos.oosFunding.totalTrades)}) | Sym=${String(h10Verdict.symbolsImproved)}/4`
  );
  console.log(
    `[h11] Verdict=${h11Verdict.adopted ? "ADOPT" : "REJECT"} | Base=${fmtR(baseOos.oosFunding.expectancy)} (${String(baseOos.oosFunding.totalTrades)}) | Winner=${h11WinnerTrain.spec.id} OOS=${fmtR(h11WinnerOos.oosFunding.expectancy)} (${String(h11WinnerOos.oosFunding.totalTrades)}) | Sym=${String(h11Verdict.symbolsImproved)}/4`
  );
}

main();
