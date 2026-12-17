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
  type TradePoiKind,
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

interface IfvgSpec {
  readonly id: string;
  readonly label: string;
  readonly useIfvgPoi: boolean;
  readonly ifvgConfluenceScore: number;
}

interface TaggedSetup {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly setup: TradeSetup;
}

interface TrainSummary {
  readonly spec: IfvgSpec;
  readonly trainBase: BacktestMetrics;
  readonly trainFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
}

interface OosEvaluation {
  readonly spec: IfvgSpec;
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

function buildGrid(): readonly IfvgSpec[] {
  const specs: IfvgSpec[] = [];
  for (const useIfvgPoi of [false, true]) {
    for (const ifvgConfluenceScore of [0, 10, 15, 20]) {
      const id =
        !useIfvgPoi && ifvgConfluenceScore === 0
          ? "BASE"
          : `H9_${useIfvgPoi ? "POI" : "NOPOI"}_CONF${String(ifvgConfluenceScore)}`;
      const label =
        id === "BASE"
          ? "Baseline (`quality93b`, useIfvgPoi=false, confScore=0)"
          : `useIfvgPoi=${String(useIfvgPoi)}, confScore=+${String(ifvgConfluenceScore)}`;
      specs.push({ id, label, useIfvgPoi, ifvgConfluenceScore });
    }
  }
  return specs;
}

function buildParams(
  baseConfig: EngineConfig,
  symbol: string,
  spec: IfvgSpec,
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
    useIfvgPoi: spec.useIfvgPoi,
    ifvgConfluenceScore: spec.ifvgConfluenceScore,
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
  specs: readonly IfvgSpec[],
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
    `[h9] Evaluating ${String(grid.length)} IFVG variants strictly on 72 rolling TRAIN slices...`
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
    throw new Error("No H9 variant reached >= 100 train trades");
  }

  const poiOnlyTrain = trainSummaries.find((s) => s.spec.id === "H9_POI_CONF0");
  const evalList: TrainSummary[] = [baselineTrain, winnerTrain];
  if (poiOnlyTrain && poiOnlyTrain.spec.id !== winnerTrain.spec.id) {
    evalList.push(poiOnlyTrain);
  }

  console.log(
    `[h9] Train-selected winner: ${winnerTrain.spec.id} (Train Exp=${fmtR(winnerTrain.trainFunding.expectancy)}, Trades=${String(winnerTrain.trainFunding.totalTrades)})`
  );
  console.log(
    "[h9] Evaluating Baseline + Train-selected winner ONCE on held-out OOS slices..."
  );

  const oosResults = evalList.map((t) =>
    evaluateOosForSpec(pairs, t, baseConfig, fundingBySymbol)
  );
  const baseOos = oosResults[0];
  const winnerOos = oosResults[1];
  if (!baseOos || !winnerOos) throw new Error("Missing OOS evaluation");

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

  const reportLines: string[] = [
    "# Hypothesis H9: IFVG as POI / Confluence (`setupUseIfvgPoi` & `setupIfvgConfluenceScore`) — Rolling Walk-Forward Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config Hash: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)`,
    `- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)`,
    `- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)`,
    `- **Grid Size:** **${String(grid.length)}** combinations (\`setupUseIfvgPoi\` ∈ \`{false, true}\` × \`setupIfvgConfluenceScore\` ∈ \`{0, 10, 15, 20}\`)`,
    `- **Verdict:** **${adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (OOS Exp: ${fmtR(baseOos.oosFunding.expectancy)} -> ${fmtR(winnerOos.oosFunding.expectancy)}, OOS Trades: ${String(winnerOos.oosFunding.totalTrades)}, Symbols Improved: ${String(symbolsImproved)}/${String(SYMBOLS.length)})`,
    "",
    "## 1. Train-Only Grid Results (72 Rolling Train Slices · Pooled + Funding)",
    "",
    "| Rank | ID | Parameters | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Status |",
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
    "| ID | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Windows |",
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
          : "IFVG POI Alone Ref";
    reportLines.push(
      `| \`${res.spec.id}\` | ${role} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} | ${fmtR(sm.expectancy)} / PF ${formatProfitFactor(sm.profitFactor, sm.totalTrades)} | ${String(res.positiveWindows)}/${String(res.totalWindows)} |`
    );
  }

  reportLines.push(
    "",
    "## 3. POI Kind Breakdown on Train-Selected Winner (OOS + Funding)",
    "",
    "| `poiKind` | OOS Trades | Win Rate | Net Exp | Profit Factor | Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const kind of ["ob", "breaker", "fvg", "ifvg"] as const satisfies readonly TradePoiKind[]) {
    const sub = winnerOos.taggedOos.filter((t) => t.setup.poiKind === kind);
    const km = evaluateTaggedMetrics(sub, fundingBySymbol, true, 1);
    reportLines.push(
      `| \`${kind}\` | ${String(km.totalTrades)} | ${fmtPct(km.winRate)} | ${fmtR(km.expectancy)} | ${formatProfitFactor(km.profitFactor, km.totalTrades)} | ${fmtR(km.totalR)} |`
    );
  }

  reportLines.push(
    "",
    "## 4. Trades Per Day Per Symbol: BEFORE (`BASE`) vs AFTER (`" + winnerTrain.spec.id + "`)",
    "",
    "| Symbol | OOS Span (Slice-Days) | BEFORE Trades | BEFORE Trades/Day | AFTER Trades | AFTER Trades/Day | Delta Trades/Day |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const sym of SYMBOLS) {
    const days = Math.max(baseOos.oosDaysPerSymbol.get(sym) ?? 1, 1e-6);
    const beforeT = baseOos.perSymbol.get(sym)?.totalTrades ?? 0;
    const afterT = winnerOos.perSymbol.get(sym)?.totalTrades ?? 0;
    const beforeTpd = beforeT / days;
    const afterTpd = afterT / days;
    const delta = afterTpd - beforeTpd;
    reportLines.push(
      `| ${sym} | ${days.toFixed(1)} | ${String(beforeT)} | ${beforeTpd.toFixed(3)} | ${String(afterT)} | ${afterTpd.toFixed(3)} | ${delta >= 0 ? "+" : ""}${delta.toFixed(3)} |`
    );
  }

  reportLines.push(
    "",
    "## 5. Per-Symbol OOS Comparison (`BASE` vs Train Winner)",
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
    reportLines.push(
      `| ${sym} | ${fmtCell(bm)} | ${fmtCell(wm)} | ${fmtR(wExp - bExp)} | ${imp ? "YES" : "NO"} |`
    );
  }

  reportLines.push(
    "",
    "## 6. Rule 5 Adoption Gate & Section 4.5 Proposal Criteria",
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

  const reportPath = path.join(repoRoot, "docs", "reports", "h9-ifvg.md");
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, reportLines.join("\n") + "\n", "utf8");

  const hypPath = path.join(repoRoot, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.existsSync(hypPath)
    ? fs.readFileSync(hypPath, "utf8")
    : "# Hypothesis Evaluation Log\n\n";
  const markerH9 = "## H9 — IFVG as POI / Confluence";
  const idxH9 = existingHyp.indexOf(markerH9);
  const cleanedPrefix = (idxH9 >= 0 ? existingHyp.slice(0, idxH9) : existingHyp).trimEnd();

  const h9Reason = [
    !expImproves ? "OOS expectancy did not beat baseline" : "",
    !tradesStayGte100 ? "OOS trades < 100" : "",
    !majorityImproved ? `improved in only ${String(symbolsImproved)}/4 symbols` : "",
  ]
    .filter((x) => x.length > 0)
    .join("; ");

  const h9Block = [
    "",
    "## H9 — IFVG as POI / Confluence (`setupUseIfvgPoi` & `setupIfvgConfluenceScore`)",
    "",
    `- **Date:** ${new Date().toISOString().slice(0, 10)} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Allowing causally inverted FVGs (IFVGs) to act as unmitigated POIs (`setupUseIfvgPoi`) and/or awarding bonus confluence score when an active IFVG overlaps an existing setup's POI/rejection zone (`setupIfvgConfluenceScore`) captures high-probability flip zones and improves OOS expectancy.",
    "- **Parameter Grid:** `setupUseIfvgPoi` ∈ `{false, true}` × `setupIfvgConfluenceScore` ∈ `{0, 10, 15, 20}` (all honoring causal `setupFvgMaxMitigationPct` and `setupPoiMaxAgeBars`).",
    `- **Number of Variants Tried:** **${String(grid.length)}** (1 baseline + 7 IFVG combinations).`,
    `- **Baseline (\`quality93b\`, \`off\`):** Train Exp \`${fmtR(baselineTrain.trainFunding.expectancy)}\` (${String(baselineTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Total ${fmtR(baseOos.oosFunding.totalR)})`,
    `- **Best Train-Selected Variant (\`${winnerTrain.spec.id}\` — ${winnerTrain.spec.label}):** Train Exp \`${fmtR(winnerTrain.trainFunding.expectancy)}\` (${String(winnerTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(winnerOos.oosFunding.expectancy)}\` (${String(winnerOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(winnerOos.oosFunding.profitFactor, winnerOos.oosFunding.totalTrades)}, Total ${fmtR(winnerOos.oosFunding.totalR)}, 1.5x Stress ${fmtR(winnerOos.oosStressFunding.expectancy)}, Symbols Improved: ${String(symbolsImproved)}/4)`,
    `- **Verdict:** **${adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h9Reason || "passed all Rule 5 criteria"}). Defaults stay \`setupUseIfvgPoi: false\`, \`setupIfvgConfluenceScore: 0\`.`,
    "- **Detailed Breakdown:** See [h9-ifvg.md](./h9-ifvg.md).",
    "",
  ];

  fs.writeFileSync(hypPath, cleanedPrefix + "\n" + h9Block.join("\n"), "utf8");

  console.log(`[h9] Wrote ${path.relative(repoRoot, reportPath)}`);
  console.log(
    `[h9] Verdict=${adopted ? "ADOPT" : "REJECT"} | Base OOS=${fmtR(baseOos.oosFunding.expectancy)} (${String(baseOos.oosFunding.totalTrades)}) | Winner=${winnerTrain.spec.id} OOS=${fmtR(winnerOos.oosFunding.expectancy)} (${String(winnerOos.oosFunding.totalTrades)}) | Sym=${String(symbolsImproved)}/4`
  );
}

main();
