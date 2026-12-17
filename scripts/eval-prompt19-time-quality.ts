import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TIMEFRAME_SECONDS,
  computeConfigHash,
  createIntlNyTimeResolver,
  evaluateBacktestParams,
  evaluateSetupsMetrics,
  formatProfitFactor,
  getDefaultSlippageForSymbol,
  getStrategyProfile,
  prepareBacktestContext,
  resolveHtfTimeframes,
  validateCandleSeriesQuality,
  type BacktestMetrics,
  type BacktestParams,
  type Candle,
  type CandleQualityReport,
  type EngineConfig,
  type HistoricalFundingRate,
  type HtfCandleSeriesInput,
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

interface AuditRow {
  readonly label: string;
  readonly report: CandleQualityReport;
}

interface TaggedSetup {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly setup: TradeSetup;
}

interface H20Spec {
  readonly id: string;
  readonly label: string;
  readonly shockBlackoutAtrMult: number;
  readonly shockBlackoutBars: number;
  readonly requireKillZone: boolean;
  readonly weekdayOnlyNy?: boolean;
}

interface H20TrainSummary {
  readonly spec: H20Spec;
  readonly trainFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
  readonly taggedTrain: readonly TaggedSetup[];
}

interface H20OosEvaluation {
  readonly spec: H20Spec;
  readonly trainSummary: H20TrainSummary;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly perSymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly taggedOos: readonly TaggedSetup[];
}

const SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"] as const;
const TIMEFRAMES: readonly Timeframe[] = ["15m", "1h", "4h"];
const TARGET_CANDLES = 20000;
const WINDOW_COUNT = 6;
const TRAIN_FRAC = 0.4;
const TEST_FRAC = 0.1;
const MIN_TRAIN_TRADES = DEFAULT_MIN_TRAIN_TRADES;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

const nyHourWeekdayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

function getNyHourAndWeekday(utcSeconds: number): {
  readonly nyHour: number;
  readonly weekday: string;
} {
  const parts = nyHourWeekdayFmt.formatToParts(new Date(utcSeconds * 1000));
  let hourStr = "0";
  let weekday = "Mon";
  for (const p of parts) {
    if (p.type === "hour") hourStr = p.value;
    else if (p.type === "weekday") weekday = p.value;
  }
  const nyHour = Number(hourStr) % 24;
  return { nyHour, weekday };
}

function getNySessionBucket(nyHour: number): string {
  if (nyHour >= 2 && nyHour < 7) return "London Pre-NY (02-06 ET)";
  if (nyHour >= 7 && nyHour < 12) return "NY AM & Lon Close (07-11 ET)";
  if (nyHour >= 12 && nyHour < 18) return "NY PM (12-17 ET)";
  return "Asia / Rollover (18-01 ET)";
}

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

function buildGrid(): readonly H20Spec[] {
  const specs: H20Spec[] = [
    {
      id: "BASE",
      label: "Baseline (`quality93b`, off)",
      shockBlackoutAtrMult: 0,
      shockBlackoutBars: 0,
      requireKillZone: false,
    },
  ];
  for (const mult of [2.5, 3.0, 3.5]) {
    for (const bars of [2, 4]) {
      specs.push({
        id: `H20_SB_${String(Math.round(mult * 10))}_${String(bars)}`,
        label: `shockBlackout=${mult.toFixed(1)}x ATR x ${String(bars)} bars`,
        shockBlackoutAtrMult: mult,
        shockBlackoutBars: bars,
        requireKillZone: false,
      });
    }
  }
  specs.push({
    id: "H20_KILLZONE",
    label: "requireKillZone=true (NY/London KZ)",
    shockBlackoutAtrMult: 0,
    shockBlackoutBars: 0,
    requireKillZone: true,
  });
  specs.push({
    id: "H20_WEEKDAY",
    label: "Weekday-only (Mon-Fri NY)",
    shockBlackoutAtrMult: 0,
    shockBlackoutBars: 0,
    requireKillZone: false,
    weekdayOnlyNy: true,
  });
  return specs;
}

function buildParams(
  baseConfig: EngineConfig,
  symbol: string,
  spec: H20Spec,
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
    requireKillZone: spec.requireKillZone,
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
    partial1rBe: baseConfig.setupPartial1rBe,
    trailStructureAfterTp1: baseConfig.setupTrailStructureAfterTp1,
    timeStopBars: baseConfig.setupTimeStopBars,
    shockBlackoutAtrMult: spec.shockBlackoutAtrMult,
    shockBlackoutBars: spec.shockBlackoutBars,
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier,
    fundingCostEnabled,
    fundingRates,
  };
}

function filterSetupsForSpec(
  setups: readonly TradeSetup[],
  spec: H20Spec
): readonly TradeSetup[] {
  if (!spec.weekdayOnlyNy) return setups;
  return setups.filter((s) => {
    const { weekday } = getNyHourAndWeekday(s.formedAt);
    return weekday !== "Sat" && weekday !== "Sun";
  });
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
  specs: readonly H20Spec[],
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): H20TrainSummary[] {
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
        const filtered = filterSetupsForSpec(res.setups, spec);
        const list = setupsBySpec.get(spec.id);
        if (list) {
          for (const st of filtered) {
            list.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
          }
        }
        const sliceMetrics = evaluateSetupsMetrics(filtered, {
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

function evaluateOosForSpec(
  pairs: readonly LoadedPairData[],
  trainSummary: H20TrainSummary,
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): H20OosEvaluation {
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
        buildParams(baseConfig, pair.symbol, spec, true, 1, pair.fundingRates)
      );
      const filtered = filterSetupsForSpec(res.setups, spec);
      for (const st of filtered) {
        allTagged.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
      }
      const wm = evaluateSetupsMetrics(filtered, {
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

function summarizeBucketTable(
  buckets: readonly { readonly key: string; readonly tagged: readonly TaggedSetup[] }[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): {
  readonly key: string;
  readonly metrics: BacktestMetrics;
}[] {
  return buckets.map((b) => ({
    key: b.key,
    metrics: evaluateTaggedMetrics(b.tagged, fundingBySymbol, true, 1),
  }));
}

function groupByTimeBuckets(
  tagged: readonly TaggedSetup[]
): {
  readonly byHour: ReadonlyMap<number, TaggedSetup[]>;
  readonly bySession: ReadonlyMap<string, TaggedSetup[]>;
  readonly byKillZone: ReadonlyMap<string, TaggedSetup[]>;
  readonly byWeekday: ReadonlyMap<string, TaggedSetup[]>;
} {
  const byHour = new Map<number, TaggedSetup[]>();
  const bySession = new Map<string, TaggedSetup[]>();
  const byKillZone = new Map<string, TaggedSetup[]>();
  const byWeekday = new Map<string, TaggedSetup[]>();

  for (let h = 0; h < 24; h++) byHour.set(h, []);
  for (const w of WEEKDAYS) byWeekday.set(w, []);
  for (const k of ["In Kill Zone", "Outside Kill Zone"]) byKillZone.set(k, []);
  for (const s of [
    "Asia / Rollover (18-01 ET)",
    "London Pre-NY (02-06 ET)",
    "NY AM & Lon Close (07-11 ET)",
    "NY PM (12-17 ET)",
  ]) {
    bySession.set(s, []);
  }

  for (const t of tagged) {
    const { nyHour, weekday } = getNyHourAndWeekday(t.setup.formedAt);
    byHour.get(nyHour)?.push(t);
    bySession.get(getNySessionBucket(nyHour))?.push(t);
    byKillZone
      .get(t.setup.inKillZone ? "In Kill Zone" : "Outside Kill Zone")
      ?.push(t);
    byWeekday.get(weekday)?.push(t);
  }

  return { byHour, bySession, byKillZone, byWeekday };
}

function checkRule5(
  baseOos: H20OosEvaluation,
  candOos: H20OosEvaluation
): {
  readonly expImproves: boolean;
  readonly tradesStayGte100: boolean;
  readonly symbolsImproved: number;
  readonly majorityImproved: boolean;
  readonly adopted: boolean;
  readonly reason: string;
} {
  const expImproves =
    candOos.oosFunding.expectancy > baseOos.oosFunding.expectancy;
  const tradesStayGte100 = candOos.oosFunding.totalTrades >= 100;
  let symbolsImproved = 0;
  for (const sym of SYMBOLS) {
    const b = baseOos.perSymbol.get(sym)?.expectancy ?? 0;
    const c = candOos.perSymbol.get(sym)?.expectancy ?? 0;
    if (c > b) symbolsImproved += 1;
  }
  const majorityImproved = symbolsImproved > SYMBOLS.length / 2;
  const adopted = expImproves && tradesStayGte100 && majorityImproved;
  const reason =
    [
      !expImproves ? "OOS expectancy did not beat baseline" : "",
      !tradesStayGte100
        ? `OOS trades < 100 (${String(candOos.oosFunding.totalTrades)})`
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
  const auditRows: AuditRow[] = [];

  for (const sym of SYMBOLS) {
    for (const tf of TIMEFRAMES) {
      const pair = loadCachedPair(cacheDir, sym, tf);
      pairs.push(pair);
      if (!fundingBySymbol.has(sym)) {
        fundingBySymbol.set(sym, pair.fundingRates);
      }
      auditRows.push({
        label: `${sym} ${tf}`,
        report: validateCandleSeriesQuality(pair.candles, {
          expectedStepSec: TIMEFRAME_SECONDS[tf],
          minCandles: 500,
        }),
      });
    }
    for (const htf of ["4h", "1d"] as const) {
      const htfCandles = readCachedArray(
        path.join(cacheDir, `${sym}_${htf}_htf.json`),
        isCachedCandle
      );
      auditRows.push({
        label: `${sym} ${htf} (HTF)`,
        report: validateCandleSeriesQuality(htfCandles, {
          expectedStepSec: TIMEFRAME_SECONDS[htf],
          minCandles: 500,
        }),
      });
    }
  }

  const grid = buildGrid();
  console.log(
    `[p19] Evaluating ${String(grid.length)} H20 variants (1 BASE + 6 shock blackout + KZ + weekday) on 72 TRAIN slices...`
  );
  const trainSummaries = evaluateTrainGrid(
    pairs,
    grid,
    baseConfig,
    fundingBySymbol
  );
  const baseTrain = trainSummaries.find((s) => s.spec.id === "BASE");
  if (!baseTrain) throw new Error("Missing BASE train summary");

  const rankedTrain = trainSummaries
    .filter((s) => s.spec.id !== "BASE")
    .sort((a, b) => {
      const aOk = a.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
      const bOk = b.trainFunding.totalTrades >= MIN_TRAIN_TRADES ? 1 : 0;
      if (aOk !== bOk) return bOk - aOk;
      return b.trainFunding.expectancy - a.trainFunding.expectancy;
    });
  const winnerTrain = rankedTrain[0];
  if (!winnerTrain) throw new Error("Missing H20 train winner");

  console.log(
    `[p19] Train Winner: ${winnerTrain.spec.id} (Exp=${fmtR(winnerTrain.trainFunding.expectancy)}, Trades=${String(winnerTrain.trainFunding.totalTrades)})`
  );
  console.log(
    "[p19] Evaluating Baseline + H20 variants ONCE on held-out 72 OOS slices..."
  );

  const oosEvalList = [
    baseTrain,
    winnerTrain,
    ...trainSummaries.filter(
      (s) =>
        s.spec.id !== "BASE" &&
        s.spec.id !== winnerTrain.spec.id &&
        (s.spec.id === "H20_KILLZONE" ||
          s.spec.id === "H20_WEEKDAY" ||
          s.spec.id.startsWith("H20_SB_"))
    ),
  ];
  const oosResults = oosEvalList.map((ts) =>
    evaluateOosForSpec(pairs, ts, baseConfig, fundingBySymbol)
  );
  const baseOos = oosResults[0];
  const winnerOos = oosResults[1];
  if (!baseOos || !winnerOos) throw new Error("Missing OOS result");

  const winnerVerdict = checkRule5(baseOos, winnerOos);

  // Time-of-day / Session / Weekday breakdowns on Baseline Train & OOS
  const trainBuckets = groupByTimeBuckets(baseTrain.taggedTrain);
  const oosBuckets = groupByTimeBuckets(baseOos.taggedOos);

  const reportLines: string[] = [
    "# Prompt 19: Kline Data Quality Audit, Shock/News Blackouts & NY Time Expectancy (`H20`) — Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config Hash: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT × 15m, 1h, 4h = 12 series + 8 HTF caches)`,
    "- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train / 72 OOS slices)",
    "- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)",
    `- **H20 Verdict (Train Winner \`${winnerTrain.spec.id}\`):** **${winnerVerdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${winnerVerdict.reason})`,
    "",
    "## 1. Kline Data Quality Audit (`validateCandleSeriesQuality`)",
    "",
    "| Dataset | Candles | Gaps | Max Gap (Bars) | Duplicates | Non-Monotonic | Zero-Vol Bars | Max Flat Run | Status |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];

  for (const row of auditRows) {
    const r = row.report;
    reportLines.push(
      `| ${row.label} | ${String(r.candleCount)} | ${String(r.gapCount)} | ${String(r.maxGapBars)} | ${String(r.duplicateCount)} | ${String(r.nonMonotonicCount)} | ${String(r.zeroVolumeCount)} | ${String(r.maxConsecutiveFlatBars)} | ${r.valid ? "PASS" : `FAIL (${r.issues.join(", ")})`} |`
    );
  }

  reportLines.push(
    "",
    "## 2. NY Hour (`00–23 America/New_York`, DST-Aware) Expectancy (`quality93b`)",
    "",
    "| NY Hour (ET) | Train Trades | Train WR | Train Net Exp | Train PF | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  const trainHourSummary = summarizeBucketTable(
    [...trainBuckets.byHour.entries()].map(([h, list]) => ({
      key: `${String(h).padStart(2, "0")}:00 ET`,
      tagged: list,
    })),
    fundingBySymbol
  );
  const oosHourSummary = summarizeBucketTable(
    [...oosBuckets.byHour.entries()].map(([h, list]) => ({
      key: `${String(h).padStart(2, "0")}:00 ET`,
      tagged: list,
    })),
    fundingBySymbol
  );
  for (let h = 0; h < 24; h++) {
    const tm = trainHourSummary[h]?.metrics;
    const om = oosHourSummary[h]?.metrics;
    if (!tm || !om) continue;
    reportLines.push(
      `| ${String(h).padStart(2, "0")}:00 ET | ${String(tm.totalTrades)} | ${fmtPct(tm.winRate)} | ${fmtR(tm.expectancy)} | ${formatProfitFactor(tm.profitFactor, tm.totalTrades)} | ${String(om.totalTrades)} | ${fmtPct(om.winRate)} | ${fmtR(om.expectancy)} | ${formatProfitFactor(om.profitFactor, om.totalTrades)} | ${fmtR(om.totalR)} |`
    );
  }

  reportLines.push(
    "",
    "## 3. Trading Session & Kill-Zone Verification (`quality93b`)",
    "",
    "| Session / Kill-Zone Bucket | Train Trades | Train WR | Train Net Exp | Train PF | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  const sessionKeys = [
    ...trainBuckets.bySession.keys(),
    ...trainBuckets.byKillZone.keys(),
  ];
  for (const key of sessionKeys) {
    const trList =
      trainBuckets.bySession.get(key) ?? trainBuckets.byKillZone.get(key) ?? [];
    const ooList =
      oosBuckets.bySession.get(key) ?? oosBuckets.byKillZone.get(key) ?? [];
    const tm = evaluateTaggedMetrics(trList, fundingBySymbol, true, 1);
    const om = evaluateTaggedMetrics(ooList, fundingBySymbol, true, 1);
    reportLines.push(
      `| ${key} | ${String(tm.totalTrades)} | ${fmtPct(tm.winRate)} | ${fmtR(tm.expectancy)} | ${formatProfitFactor(tm.profitFactor, tm.totalTrades)} | ${String(om.totalTrades)} | ${fmtPct(om.winRate)} | ${fmtR(om.expectancy)} | ${formatProfitFactor(om.profitFactor, om.totalTrades)} | ${fmtR(om.totalR)} |`
    );
  }

  reportLines.push(
    "",
    "## 4. Day-of-Week (`Mon–Sun`, NY Time) Expectancy (`quality93b`)",
    "",
    "| Day (ET) | Train Trades | Train WR | Train Net Exp | Train PF | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const day of WEEKDAYS) {
    const tm = evaluateTaggedMetrics(
      trainBuckets.byWeekday.get(day) ?? [],
      fundingBySymbol,
      true,
      1
    );
    const om = evaluateTaggedMetrics(
      oosBuckets.byWeekday.get(day) ?? [],
      fundingBySymbol,
      true,
      1
    );
    reportLines.push(
      `| ${day} | ${String(tm.totalTrades)} | ${fmtPct(tm.winRate)} | ${fmtR(tm.expectancy)} | ${formatProfitFactor(tm.profitFactor, tm.totalTrades)} | ${String(om.totalTrades)} | ${fmtPct(om.winRate)} | ${fmtR(om.expectancy)} | ${formatProfitFactor(om.profitFactor, om.totalTrades)} | ${fmtR(om.totalR)} |`
    );
  }

  reportLines.push(
    "",
    "## 5. Hypothesis H20: Shock Blackout & Time-Filter Evaluation",
    "",
    "### 5A. Train-Only Selection Table (72 Rolling Train Slices · + Funding)",
    "",
    "| Rank | ID | Variant | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Slices | Status |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  );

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
            ? "Evaluated"
            : `<${String(MIN_TRAIN_TRADES)} trades`;
    reportLines.push(
      `| ${String(i + 1)} | \`${s.spec.id}\` | ${s.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(s.trainPosWindows)}/${String(s.trainTotalWindows)} | ${tag} |`
    );
  });

  reportLines.push(
    "",
    "### 5B. Held-Out OOS Comparison (72 Test Slices · + Funding)",
    "",
    "| ID | Variant | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | 1.5x Stress Exp / PF | Sym Improved | Rule 5 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |"
  );

  for (const r of oosResults) {
    const m = r.oosFunding;
    const sm = r.oosStressFunding;
    const v = r.spec.id === "BASE" ? null : checkRule5(baseOos, r);
    reportLines.push(
      `| \`${r.spec.id}\` | ${r.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} | ${fmtR(sm.expectancy)} / PF ${formatProfitFactor(sm.profitFactor, sm.totalTrades)} | ${v ? `${String(v.symbolsImproved)}/4` : "—"} | ${v ? (v.adopted ? "**ADOPT**" : "REJECT") : "BASE"} |`
    );
  }

  reportLines.push(
    "",
    "### 5C. Per-Symbol OOS Comparison (`BASE` vs `" + winnerTrain.spec.id + "`)",
    "",
    "| Symbol | Baseline (Trades / Exp / PF / R) | Winner (Trades / Exp / PF / R) | Delta Exp | Improved? |",
    "| --- | --- | --- | ---: | --- |"
  );
  for (const sym of SYMBOLS) {
    const bm = baseOos.perSymbol.get(sym);
    const wm = winnerOos.perSymbol.get(sym);
    const bExp = bm?.expectancy ?? 0;
    const wExp = wm?.expectancy ?? 0;
    const fmtCell = (m: BacktestMetrics | undefined) =>
      m
        ? `${String(m.totalTrades)} / ${fmtR(m.expectancy)} / PF ${formatProfitFactor(m.profitFactor, m.totalTrades)} / ${fmtR(m.totalR)}`
        : "0 / +0.00R / 0.00 / +0.00R";
    reportLines.push(
      `| ${sym} | ${fmtCell(bm)} | ${fmtCell(wm)} | ${fmtR(wExp - bExp)} | ${wExp > bExp ? "YES" : "NO"} |`
    );
  }

  reportLines.push(
    "",
    `### Rule 5 Verdict (\`${winnerTrain.spec.id}\`): **${winnerVerdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${winnerVerdict.reason})`,
    ""
  );

  const reportPath = path.join(
    repoRoot,
    "docs",
    "reports",
    "prompt19-data-quality-time.md"
  );
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, reportLines.join("\n"), "utf8");

  // Append/update H20 in docs/reports/hypotheses.md idempotently
  const hypPath = path.join(repoRoot, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.existsSync(hypPath)
    ? fs.readFileSync(hypPath, "utf8")
    : "# Hypothesis Evaluation Log\n\n";
  const markerH20 = "## H20 — Shock Blackout & NY Session/Day Timing";
  const idxH20 = existingHyp.indexOf(markerH20);
  const cleanedPrefix = (
    idxH20 >= 0 ? existingHyp.slice(0, idxH20) : existingHyp
  ).trimEnd();
  const dateStr = new Date().toISOString().slice(0, 10);

  const h20Block = [
    "",
    "## H20 — Shock Blackout & NY Session/Day Timing (`setupShockBlackoutAtrMult`, `setupShockBlackoutBars`, Kill-Zone / Weekday)",
    "",
    `- **Date:** ${dateStr} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Suppressing new entries during ATR-scaled shock candle blackouts (`setupShockBlackoutAtrMult` × `setupShockBlackoutBars`) or restricting entries to NY/London kill zones or weekdays (`Mon–Fri ET`) avoids high-whipsaw volatility spikes and improves OOS net expectancy.",
    "- **Parameter Grid:** `setupShockBlackoutAtrMult` ∈ `{2.5, 3.0, 3.5}` × `setupShockBlackoutBars` ∈ `{2, 4}`, plus `requireKillZone=true` and `weekdayOnlyNy=true`, vs `BASE (off)`.",
    `- **Number of Variants Tried:** **${String(grid.length)}** (1 baseline + 6 shock blackout + 2 session/day filters).`,
    `- **Baseline (\`quality93b\`, \`off\`):** Train Exp \`${fmtR(baseTrain.trainFunding.expectancy)}\` (${String(baseTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Total ${fmtR(baseOos.oosFunding.totalR)})`,
    `- **Best Train-Selected Variant (\`${winnerTrain.spec.id}\` — ${winnerTrain.spec.label}):** Train Exp \`${fmtR(winnerTrain.trainFunding.expectancy)}\` (${String(winnerTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(winnerOos.oosFunding.expectancy)}\` (${String(winnerOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(winnerOos.oosFunding.profitFactor, winnerOos.oosFunding.totalTrades)}, Max DD ${winnerOos.oosFunding.maxDrawdown.toFixed(2)}R, 1.5x Stress ${fmtR(winnerOos.oosStressFunding.expectancy)}, Symbols Improved: ${String(winnerVerdict.symbolsImproved)}/4)`,
    `- **Verdict:** **${winnerVerdict.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${winnerVerdict.reason}). Defaults remain OFF/0 (\`setupShockBlackoutAtrMult: 0\`, \`setupShockBlackoutBars: 0\`, \`newsBlackoutWindowsUtc: []\`, \`newsBlackoutMinutes: 0\`).`,
    "- **Detailed Breakdown:** See [prompt19-data-quality-time.md](./prompt19-data-quality-time.md).",
    "",
  ];

  fs.writeFileSync(hypPath, cleanedPrefix + "\n" + h20Block.join("\n"), "utf8");

  console.log(`[p19] Wrote ${path.relative(repoRoot, reportPath)}`);
  console.log(
    `[H20] Verdict=${winnerVerdict.adopted ? "ADOPT" : "REJECT"} | Base=${fmtR(baseOos.oosFunding.expectancy)}(${String(baseOos.oosFunding.totalTrades)}) | Winner=${winnerTrain.spec.id} OOS=${fmtR(winnerOos.oosFunding.expectancy)}(${String(winnerOos.oosFunding.totalTrades)}) | Sym=${String(winnerVerdict.symbolsImproved)}/4`
  );
}

main();
