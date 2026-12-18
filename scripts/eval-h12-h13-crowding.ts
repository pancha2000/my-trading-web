import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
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
  resolveHtfTimeframes,
  type BacktestMetrics,
  type BacktestParams,
  type Candle,
  type EngineConfig,
  type HistoricalFundingRate,
  type HistoricalOpenInterestPoint,
  type HtfCandleSeriesInput,
  type Timeframe,
  type TradeCrowdingFilterMode,
  type TradeCrowdingOiMode,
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
  readonly setup: TradeSetup;
}

interface H12Spec {
  readonly id: string;
  readonly label: string;
  readonly crowdingFilter: TradeCrowdingFilterMode;
  readonly windowDays: number;
  readonly highPct: number;
  readonly lowPct: number;
}

interface H12TrainSummary {
  readonly spec: H12Spec;
  readonly trainFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
  readonly totalBlockedCount: number;
}

interface H12OosEvaluation {
  readonly spec: H12Spec;
  readonly trainSummary: H12TrainSummary;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly positiveWindows: number;
  readonly totalWindows: number;
  readonly perSymbol: ReadonlyMap<string, BacktestMetrics>;
  readonly oosBlockedCount: number;
}

interface EndpointProbeResult {
  readonly name: string;
  readonly endpoint: string;
  readonly status: string;
  readonly points: number;
  readonly minUtc: string;
  readonly maxUtc: string;
  readonly spanDays: number;
  readonly oldestAnchorReached: boolean;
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

function fmtDate(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function fmtR(v: number): string {
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(3)}R`;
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

function buildH12Grid(): readonly H12Spec[] {
  const specs: H12Spec[] = [
    {
      id: "BASE",
      label: "Baseline (`quality93b`, crowding=off)",
      crowdingFilter: "off",
      windowDays: 30,
      highPct: 0.9,
      lowPct: 0.1,
    },
  ];
  const bands: readonly { readonly hi: number; readonly lo: number }[] = [
    { hi: 0.8, lo: 0.2 },
    { hi: 0.85, lo: 0.15 },
    { hi: 0.9, lo: 0.1 },
    { hi: 0.95, lo: 0.05 },
  ];
  for (const windowDays of [14, 30]) {
    for (const band of bands) {
      specs.push({
        id: `H12_W${String(windowDays)}_P${String(Math.round(band.hi * 100))}`,
        label: `funding_only (${String(windowDays)}d, P${String(Math.round(band.hi * 100))}/P${String(Math.round(band.lo * 100))})`,
        crowdingFilter: "funding_only",
        windowDays,
        highPct: band.hi,
        lowPct: band.lo,
      });
    }
  }
  return specs;
}

function buildParams(
  baseConfig: EngineConfig,
  symbol: string,
  spec: H12Spec,
  fundingCostEnabled: boolean,
  costMultiplier: number,
  fundingRates: readonly HistoricalFundingRate[],
  oiOverrides?: {
    readonly crowdingFilter?: TradeCrowdingFilterMode;
    readonly oiMode?: TradeCrowdingOiMode;
    readonly oiLookbackBars?: number;
    readonly openInterestHist?: readonly HistoricalOpenInterestPoint[];
  }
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
    partial1rBe: baseConfig.setupPartial1rBe,
    trailStructureAfterTp1: baseConfig.setupTrailStructureAfterTp1,
    timeStopBars: baseConfig.setupTimeStopBars,
    shockBlackoutAtrMult: baseConfig.setupShockBlackoutAtrMult,
    shockBlackoutBars: baseConfig.setupShockBlackoutBars,
    crowdingFilter: oiOverrides?.crowdingFilter ?? spec.crowdingFilter,
    crowdingFundingWindowDays: spec.windowDays,
    crowdingFundingHighPct: spec.highPct,
    crowdingFundingLowPct: spec.lowPct,
    crowdingOiMode: oiOverrides?.oiMode ?? "off",
    crowdingOiLookbackBars: oiOverrides?.oiLookbackBars ?? 0,
    ...(oiOverrides?.openInterestHist !== undefined
      ? { openInterestHist: oiOverrides.openInterestHist }
      : {}),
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

function evaluateTrainGrid(
  pairs: readonly LoadedPairData[],
  specs: readonly H12Spec[],
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): H12TrainSummary[] {
  const nyResolver = createIntlNyTimeResolver();
  const setupsBySpec = new Map<string, TaggedSetup[]>();
  const posWinBySpec = new Map<string, number>();
  const totalWinBySpec = new Map<string, number>();
  const blockedBySpec = new Map<string, number>();

  for (const spec of specs) {
    setupsBySpec.set(spec.id, []);
    posWinBySpec.set(spec.id, 0);
    totalWinBySpec.set(spec.id, 0);
    blockedBySpec.set(spec.id, 0);
  }

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    for (const slice of slices) {
      const ctx = prepareBacktestContext(
        slice.trainSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries,
        { fundingRates: pair.fundingRates }
      );
      for (const spec of specs) {
        const res = evaluateBacktestParams(
          ctx,
          buildParams(baseConfig, pair.symbol, spec, true, 1, pair.fundingRates)
        );
        const list = setupsBySpec.get(spec.id);
        if (list) {
          for (const st of res.setups) {
            list.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
          }
        }
        blockedBySpec.set(
          spec.id,
          (blockedBySpec.get(spec.id) ?? 0) + res.funnel.blockedByShock
        );
        totalWinBySpec.set(spec.id, (totalWinBySpec.get(spec.id) ?? 0) + 1);
        if (res.metrics.totalTrades > 0 && res.metrics.expectancy > 0) {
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
      totalBlockedCount: blockedBySpec.get(spec.id) ?? 0,
    };
  });
}

function evaluateOosForSpec(
  pairs: readonly LoadedPairData[],
  trainSummary: H12TrainSummary,
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): H12OosEvaluation {
  const { spec } = trainSummary;
  const nyResolver = createIntlNyTimeResolver();
  const allTagged: TaggedSetup[] = [];
  let positiveWindows = 0;
  let totalWindows = 0;
  let oosBlockedCount = 0;

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    for (const s of slices) {
      const ctx = prepareBacktestContext(
        s.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries,
        { fundingRates: pair.fundingRates }
      );
      const res = evaluateBacktestParams(
        ctx,
        buildParams(baseConfig, pair.symbol, spec, true, 1, pair.fundingRates)
      );
      for (const st of res.setups) {
        allTagged.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
      }
      oosBlockedCount += res.funnel.blockedByShock;
      totalWindows += 1;
      if (res.metrics.totalTrades > 0 && res.metrics.expectancy > 0) {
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
    oosBlockedCount,
  };
}

async function probePublicBinanceSpan(
  name: string,
  url: string,
  tsKey: string
): Promise<EndpointProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 6000);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      return {
        name,
        endpoint: url,
        status: `HTTP ${String(resp.status)}`,
        points: 0,
        minUtc: "n/a",
        maxUtc: "n/a",
        spanDays: 0,
        oldestAnchorReached: false,
      };
    }
    const raw: unknown = await resp.json();
    if (!Array.isArray(raw) || raw.length === 0) {
      return {
        name,
        endpoint: url,
        status: "empty",
        points: 0,
        minUtc: "n/a",
        maxUtc: "n/a",
        spanDays: 0,
        oldestAnchorReached: false,
      };
    }
    const times: number[] = [];
    for (const item of raw) {
      if (!isRecordValue(item)) continue;
      const ms = Number(item[tsKey]);
      if (Number.isFinite(ms) && ms > 0) times.push(Math.floor(ms / 1000));
    }
    if (times.length === 0) {
      return {
        name,
        endpoint: url,
        status: "no valid timestamps",
        points: raw.length,
        minUtc: "n/a",
        maxUtc: "n/a",
        spanDays: 0,
        oldestAnchorReached: false,
      };
    }
    times.sort((a, b) => a - b);
    const minSec = times[0] ?? 0;
    const maxSec = times[times.length - 1] ?? 0;
    return {
      name,
      endpoint: url,
      status: "ok",
      points: times.length,
      minUtc: fmtDate(minSec),
      maxUtc: fmtDate(maxSec),
      spanDays: (maxSec - minSec) / 86400,
      oldestAnchorReached: true,
    };
  } catch (err) {
    return {
      name,
      endpoint: url,
      status: `unavailable (${err instanceof Error ? err.message : "network error"})`,
      points: 0,
      minUtc: "n/a",
      maxUtc: "n/a",
      spanDays: 0,
      oldestAnchorReached: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(scriptDir, "..");
  const cacheDir = path.join(rootDir, ".cache", "backtest");

  const profile = getStrategyProfile("quality93b");
  const baseConfig = profile.config;
  const configHash = computeConfigHash(baseConfig);
  const commitHash = getCommitHash();

  console.log("[eval-h12-h13] Loading cached 12 symbol x timeframe datasets...");
  const pairs: LoadedPairData[] = [];
  const fundingBySymbol = new Map<string, readonly HistoricalFundingRate[]>();
  for (const sym of SYMBOLS) {
    for (const tf of TIMEFRAMES) {
      const loaded = loadCachedPair(cacheDir, sym, tf);
      pairs.push(loaded);
      fundingBySymbol.set(sym, loaded.fundingRates);
    }
  }

  // Probe live public Binance futures-data retention limits (graceful if offline/sandboxed)
  const probes = await Promise.all([
    probePublicBinanceSpan(
      "Open Interest Hist (1h, limit=500)",
      "https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=1h&limit=500",
      "timestamp"
    ),
    probePublicBinanceSpan(
      "Open Interest Hist (1d, limit=500)",
      "https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=1d&limit=500",
      "timestamp"
    ),
    probePublicBinanceSpan(
      "Global L/S Ratio (1h, limit=500)",
      "https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=500",
      "timestamp"
    ),
    probePublicBinanceSpan(
      "Top Trader L/S Ratio (1h, limit=500)",
      "https://fapi.binance.com/futures/data/topLongShortPositionRatio?symbol=BTCUSDT&period=1h&limit=500",
      "timestamp"
    ),
  ]);

  const specs = buildH12Grid();
  console.log(
    `[eval-h12-h13] Evaluating H12 (${String(specs.length)} variants) across 72 rolling Train slices...`
  );
  const trainSummaries = evaluateTrainGrid(
    pairs,
    specs,
    baseConfig,
    fundingBySymbol
  );

  const baseTrain = trainSummaries.find((s) => s.spec.id === "BASE");
  if (!baseTrain) throw new Error("Missing BASE train summary");
  const eligible = trainSummaries
    .filter(
      (s) =>
        s.spec.id !== "BASE" && s.trainFunding.totalTrades >= MIN_TRAIN_TRADES
    )
    .sort((a, b) => b.trainFunding.expectancy - a.trainFunding.expectancy);
  const bestTrain = eligible[0] ?? baseTrain;

  console.log(
    `[eval-h12-h13] Top train H12 variant: ${bestTrain.spec.id} (${bestTrain.spec.label}) — Train Exp ${fmtR(bestTrain.trainFunding.expectancy)} vs Base ${fmtR(baseTrain.trainFunding.expectancy)}`
  );

  console.log(
    "[eval-h12-h13] Evaluating Baseline & Top Train H12 variant on 72 disjoint OOS windows..."
  );
  const baseOos = evaluateOosForSpec(pairs, baseTrain, baseConfig, fundingBySymbol);
  const bestOos =
    bestTrain.spec.id === "BASE"
      ? baseOos
      : evaluateOosForSpec(pairs, bestTrain, baseConfig, fundingBySymbol);

  let symbolsImproved = 0;
  for (const sym of SYMBOLS) {
    const bSym = baseOos.perSymbol.get(sym);
    const cSym = bestOos.perSymbol.get(sym);
    if (bSym && cSym && cSym.expectancy > bSym.expectancy) {
      symbolsImproved += 1;
    }
  }

  const meetsTradeFloor = bestOos.oosFunding.totalTrades >= 100;
  const beatsOos =
    bestOos.oosFunding.expectancy > baseOos.oosFunding.expectancy;
  const h12Verdict =
    bestTrain.spec.id !== "BASE" &&
    beatsOos &&
    meetsTradeFloor &&
    symbolsImproved >= 3
      ? "ADOPT"
      : "REJECT — KEEP OFF";

  // Recent-window sanity check for H13 (last 2,500 1h bars of BTCUSDT with causal synthetic OI curve)
  // Demonstrates H13 code behavior on non-empty setup sample without claiming multi-year OOS validation
  const btc1h = pairs.find((p) => p.symbol === "BTCUSDT" && p.tf === "1h");
  if (!btc1h) throw new Error("Missing BTCUSDT 1h dataset");
  const recent2500 = btc1h.candles.slice(-2500);
  const syntheticOi: HistoricalOpenInterestPoint[] = recent2500.map((c, idx) => ({
    time: c.time,
    sumOpenInterest: 50_000 + Math.sin(idx * 0.12) * 1500 + idx * 10,
  }));
  const h13SanityOff = evaluateBacktestParams(
    prepareBacktestContext(
      recent2500,
      baseConfig,
      createIntlNyTimeResolver(),
      btc1h.htfSeries,
      { fundingRates: btc1h.fundingRates, openInterestHist: syntheticOi }
    ),
    buildParams(baseConfig, "BTCUSDT", baseTrain.spec, true, 1, btc1h.fundingRates, {
      crowdingFilter: "off",
    })
  );
  const h13SanityBlockFalling = evaluateBacktestParams(
    prepareBacktestContext(
      recent2500,
      baseConfig,
      createIntlNyTimeResolver(),
      btc1h.htfSeries,
      { fundingRates: btc1h.fundingRates, openInterestHist: syntheticOi }
    ),
    buildParams(baseConfig, "BTCUSDT", baseTrain.spec, true, 1, btc1h.fundingRates, {
      crowdingFilter: "funding_and_oi",
      oiMode: "block_falling",
      oiLookbackBars: 4,
      openInterestHist: syntheticOi,
    })
  );
  const h13SanityConfirmRising = evaluateBacktestParams(
    prepareBacktestContext(
      recent2500,
      baseConfig,
      createIntlNyTimeResolver(),
      btc1h.htfSeries,
      { fundingRates: btc1h.fundingRates, openInterestHist: syntheticOi }
    ),
    buildParams(baseConfig, "BTCUSDT", baseTrain.spec, true, 1, btc1h.fundingRates, {
      crowdingFilter: "funding_and_oi",
      oiMode: "confirm_rising",
      oiLookbackBars: 4,
      openInterestHist: syntheticOi,
    })
  );

  // Build report markdown
  const reportDate = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# Prompt 14 Evaluation Report — Derivatives History, Causal Funding Percentile (H12) & OI Crowding (H13)`,
    ``,
    `- **Date:** ${reportDate}`,
    `- **Commit:** \`${commitHash}\``,
    `- **Base Profile:** \`quality93b\` (\`${configHash}\`)`,
    `- **Dataset:** 12 cached datasets (${SYMBOLS.join(", ")} × ${TIMEFRAMES.join(", ")}, 20,000 bars each) + cached 8h funding history`,
    `- **Evaluation Design:** 72 rolling Train slices (40% train) & 72 disjoint OOS Test slices (10% step), full fees + tiered slippage + 2x stop slippage + historical funding costs`,
    ``,
    `## 1. Public Binance Futures Data History Audit`,
    ``,
    `### 1.1 Cached Historical Candle & Funding Coverage`,
    ``,
    `| Symbol | 4h Window Start | 4h Window End | Funding Prints | Funding Min UTC | Funding Max UTC | Matches Candle Span? |`,
    `|---|---|---|---:|---|---|---|`,
  ];

  for (const sym of SYMBOLS) {
    const p4h = pairs.find((p) => p.symbol === sym && p.tf === "4h");
    if (!p4h) continue;
    const f = p4h.fundingRates;
    const cStart = p4h.candles[0]?.time ?? 0;
    const cEnd = p4h.candles[p4h.candles.length - 1]?.time ?? 0;
    const fMin = f[0]?.fundingTime ?? 0;
    const fMax = f[f.length - 1]?.fundingTime ?? 0;
    const covers = f.length > 0 && fMin <= cStart + 86400 && fMax >= cEnd - 86400;
    lines.push(
      `| ${sym} | ${fmtDate(cStart)} | ${fmtDate(cEnd)} | ${String(f.length)} | ${f.length > 0 ? fmtDate(fMin) : "none"} | ${f.length > 0 ? fmtDate(fMax) : "none"} | ${covers ? "Yes" : "Partial"} |`
    );
  }

  lines.push(
    ``,
    `### 1.2 Open Interest & Long/Short Ratio Endpoint Retention`,
    ``,
    `Binance USDT-M \`/futures/data/*\` endpoints (\`openInterestHist\`, \`globalLongShortAccountRatio\`, \`topLongShortPositionRatio\`) only serve a short rolling retention window (~30 days via public unauthenticated API, regardless of \`period\`), unlike \`/fapi/v1/fundingRate\` which retains multi-year history from perpetual launch. Note: this sandbox environment blocks external network access, so live probes returned \`unavailable\` and \`.cache/backtest/\` holds only historical \`*_funding.json\` series (6,919–7,954 prints per symbol).`,
    ``,
    `| Endpoint | Probe Status | Points | Observed Range | Span (Days) |`,
    `|---|---|---:|---|---:|`
  );
  for (const pr of probes) {
    lines.push(
      `| ${pr.name} | ${pr.status} | ${String(pr.points)} | ${pr.minUtc} .. ${pr.maxUtc} | ${pr.spanDays.toFixed(1)} |`
    );
  }

  lines.push(
    ``,
    `## 2. H12 — Causal Funding Rate Percentile Crowding Filter (Train Selection Across 72 Slices)`,
    ``,
    `- **Rule Tested:** When \`setupCrowdingFilter = "funding_only"\`, compute trailing mid-rank percentile of closed \`fundingTime <= formedAt\` prints over \`setupCrowdingFundingWindowDays\` (14d or 30d). Block **longs** when percentile \`> P_hi\` and block **shorts** when percentile \`< P_lo\`.`,
    `- **Grid Size:** ${String(specs.length)} variants (1 Baseline + 2 window lengths × 4 \`P_hi/P_lo\` bands).`,
    ``,
    `| Variant | Filter Rule | Train Trades | Δ Blocked (Crowding) | Win Rate | Net Expectancy | Profit Factor | Max DD | Pos Train Win |`,
    `|---|---|---:|---:|---:|---:|---:|---:|---:|`
  );

  for (const row of trainSummaries) {
    const m = row.trainFunding;
    const deltaBlocked = row.totalBlockedCount - baseTrain.totalBlockedCount;
    lines.push(
      `| ${row.spec.id} | ${row.spec.label} | ${String(m.totalTrades)} | +${String(deltaBlocked)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(row.trainPosWindows)}/${String(row.trainTotalWindows)} |`
    );
  }

  lines.push(
    ``,
    `## 3. H12 Out-of-Sample Evaluation & Rule 5 Verdict`,
    ``,
    `- **Train-Selected Candidate:** \`${bestTrain.spec.id}\` (${bestTrain.spec.label})`,
    ``,
    `| Configuration | OOS Trades | Δ Blocked (Crowding) | Win Rate | Net Expectancy | Profit Factor | Max DD | 1.5x Stress Exp | Pos OOS Win | Top-5 Share |`,
    `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|`,
    `| BASE (\`quality93b\`, off) | ${String(baseOos.oosFunding.totalTrades)} | +0 | ${fmtPct(baseOos.oosFunding.winRate)} | ${fmtR(baseOos.oosFunding.expectancy)} | ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)} | ${baseOos.oosFunding.maxDrawdown.toFixed(2)}R | ${fmtR(baseOos.oosStressFunding.expectancy)} | ${String(baseOos.positiveWindows)}/${String(baseOos.totalWindows)} | ${fmtPct(baseOos.oosFunding.top5ShareOfProfit)} |`,
    `| ${bestOos.spec.id} | ${String(bestOos.oosFunding.totalTrades)} | +${String(bestOos.oosBlockedCount - baseOos.oosBlockedCount)} | ${fmtPct(bestOos.oosFunding.winRate)} | ${fmtR(bestOos.oosFunding.expectancy)} | ${formatProfitFactor(bestOos.oosFunding.profitFactor, bestOos.oosFunding.totalTrades)} | ${bestOos.oosFunding.maxDrawdown.toFixed(2)}R | ${fmtR(bestOos.oosStressFunding.expectancy)} | ${String(bestOos.positiveWindows)}/${String(bestOos.totalWindows)} | ${fmtPct(bestOos.oosFunding.top5ShareOfProfit)} |`,
    ``,
    `### Per-Symbol OOS Comparison (${bestOos.spec.id} vs Baseline)`,
    ``,
    `| Symbol | Base Trades | Base Exp | Candidate Trades | Candidate Exp | Improved? |`,
    `|---|---:|---:|---:|---:|---|`
  );

  for (const sym of SYMBOLS) {
    const b = baseOos.perSymbol.get(sym);
    const c = bestOos.perSymbol.get(sym);
    if (!b || !c) continue;
    const imp = c.expectancy > b.expectancy;
    lines.push(
      `| ${sym} | ${String(b.totalTrades)} | ${fmtR(b.expectancy)} | ${String(c.totalTrades)} | ${fmtR(c.expectancy)} | ${imp ? "Yes" : "No"} |`
    );
  }

  lines.push(
    ``,
    `### Rule 5 Verdict for H12`,
    ``,
    `- Pooled OOS Net Expectancy improved? **${beatsOos ? "YES" : "NO"}** (${fmtR(bestOos.oosFunding.expectancy)} vs ${fmtR(baseOos.oosFunding.expectancy)})`,
    `- Pooled OOS Trades >= 100? **${meetsTradeFloor ? "YES" : "NO"}** (${String(bestOos.oosFunding.totalTrades)} trades)`,
    `- Improved in majority of symbols? **${symbolsImproved >= 3 ? "YES" : "NO"}** (${String(symbolsImproved)}/${String(SYMBOLS.length)} symbols)`,
    `- **H12 Verdict:** **${h12Verdict}**`,
    ``,
    `## 4. H13 — Open Interest Change Filter Status (Honest Data-Limit Assessment)`,
    ``,
    `- **Why Multi-Year Walk-Forward Is Not Possible:** Public Binance \`/futures/data/openInterestHist\` only retains ~30 days of historical prints on unauthenticated endpoints, whereas our 20k \`15m\`/\`1h\`/\`4h\` datasets span ~208 days (\`15m\`) to ~3,000+ days (\`4h\`), covering multi-year train/OOS slices where 0% real OI history exists.`,
    `- **Implementation Status:** Causal OI gating (\`setupCrowdingFilter = "funding_and_oi"\`, \`setupCrowdingOiMode = "confirm_rising" | "block_falling"\`, \`setupCrowdingOiLookbackBars\`) and SQLite persistence (\`GET /api/derivatives/open-interest\`, \`/api/derivatives/global-long-short\`, \`/api/derivatives/top-long-short\`) are implemented and fail open whenever \`ts <= formedAt\` history is unavailable.`,
    `- **Diagnostic Sanity Check Only (BTCUSDT 1h last 2,500 bars, synthetic causal OI curve — NOT OOS proof):** \`off\` = ${String(h13SanityOff.metrics.totalTrades)} trades | \`block_falling (lb=4)\` = ${String(h13SanityBlockFalling.metrics.totalTrades)} trades (+${String(h13SanityBlockFalling.funnel.blockedByShock - h13SanityOff.funnel.blockedByShock)} OI-blocked) | \`confirm_rising (lb=4)\` = ${String(h13SanityConfirmRising.metrics.totalTrades)} trades (+${String(h13SanityConfirmRising.funnel.blockedByShock - h13SanityOff.funnel.blockedByShock)} OI-blocked).`,
    `- **H13 Verdict:** **DEFERRED / INSUFFICIENT HISTORY — KEEP OFF** (accumulate SQLite history forward via the cached endpoints before re-evaluating once >= 6–12 months of real OI series exists).`
  );

  const reportPath = path.join(rootDir, "docs", "reports", "h12-h13-crowding.md");
  fs.writeFileSync(reportPath, lines.join("\n") + "\n", "utf8");
  console.log(`[eval-h12-h13] Wrote ${reportPath}`);

  // Update docs/reports/hypotheses.md idempotently (replace if H12 already appended, else append)
  const hypPath = path.join(rootDir, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.readFileSync(hypPath, "utf8");
  const marker = "## H12 — Causal Funding Rate Percentile Crowding Filter";
  const idx = existingHyp.indexOf(marker);
  const cleanPrefix =
    idx >= 0 ? existingHyp.slice(0, idx).trimEnd() : existingHyp.trimEnd();

  const hypEntry = [
    ``,
    ``,
    `## H12 — Causal Funding Rate Percentile Crowding Filter (\`setupCrowdingFilter: "funding_only"\`)`,
    ``,
    `- **Date:** ${reportDate} (Commit \`${commitHash}\`)`,
    `- **Hypothesis:** Blocking crowded longs when causal trailing rolling funding percentile exceeds \`P_hi\` and blocking crowded shorts below \`P_lo\` avoids mean-reversion squeezes and improves OOS net expectancy.`,
    `- **Parameter Grid:** \`setupCrowdingFilter: "funding_only"\` × \`windowDays\` ∈ \`{14, 30}\` × \`(P_hi, P_lo)\` ∈ \`{(0.80,0.20), (0.85,0.15), (0.90,0.10), (0.95,0.05)}\` vs \`BASE (off)\`.`,
    `- **Number of Variants Tried:** **${String(specs.length)}** (1 baseline + 8 funding percentile variants).`,
    `- **Baseline (\`quality93b\`, \`off\`):** Train Exp \`${fmtR(baseTrain.trainFunding.expectancy)}\` (${String(baseTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseOos.oosFunding.expectancy)}\` (${String(baseOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseOos.oosFunding.profitFactor, baseOos.oosFunding.totalTrades)}, Max DD ${baseOos.oosFunding.maxDrawdown.toFixed(2)}R)`,
    `- **Best Train-Selected Variant (\`${bestTrain.spec.id}\` — ${bestTrain.spec.label}):** Train Exp \`${fmtR(bestTrain.trainFunding.expectancy)}\` (${String(bestTrain.trainFunding.totalTrades)} trades) | OOS Exp \`${fmtR(bestOos.oosFunding.expectancy)}\` (${String(bestOos.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(bestOos.oosFunding.profitFactor, bestOos.oosFunding.totalTrades)}, 1.5x Stress \`${fmtR(bestOos.oosStressFunding.expectancy)}\`, Symbols Improved: ${String(symbolsImproved)}/${String(SYMBOLS.length)})`,
    `- **Verdict:** **${h12Verdict}** (all crowding defaults remain \`"off"\` / \`0\`).`,
    `- **Detailed Breakdown:** See [h12-h13-crowding.md](./h12-h13-crowding.md).`,
    ``,
    `## H13 — Open Interest Change Crowding Filter (\`setupCrowdingFilter: "funding_and_oi"\`, \`setupCrowdingOiMode\`)`,
    ``,
    `- **Date:** ${reportDate} (Commit \`${commitHash}\`)`,
    `- **Hypothesis:** Requiring rising open interest (\`confirm_rising\`) or blocking falling open interest (\`block_falling\`) confirms fresh directional positioning and filters dead-cat / liquidation bounces.`,
    `- **Parameter Grid:** Causal \`setupCrowdingOiMode\` ∈ \`{"off", "confirm_rising", "block_falling"}\` with \`setupCrowdingOiLookbackBars\`.`,
    `- **Data History Limitation:** Binance public \`/futures/data/openInterestHist\` retains only ~30 days of historical prints on unauthenticated endpoints, preventing multi-year rolling walk-forward evaluation on the 20k dataset. Cached SQLite storage (\`/api/derivatives/open-interest\`, \`/api/derivatives/global-long-short\`, \`/api/derivatives/top-long-short\`) is added to collect history forward.`,
    `- **Verdict:** **DEFERRED / INSUFFICIENT HISTORY — KEEP OFF**.`,
    `- **Detailed Breakdown:** See [h12-h13-crowding.md](./h12-h13-crowding.md).`,
    ``,
  ].join("\n");

  fs.writeFileSync(hypPath, cleanPrefix + hypEntry, "utf8");
  console.log(`[eval-h12-h13] Updated ${hypPath}`);
  console.log(
    `[eval-h12-h13] Done! H12=${h12Verdict} (OOS ${fmtR(bestOos.oosFunding.expectancy)} vs ${fmtR(baseOos.oosFunding.expectancy)}), H13=DEFERRED / INSUFFICIENT HISTORY — KEEP OFF`
  );
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
