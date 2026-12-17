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
  type TradeSetupFamily,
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

interface FamilySpec {
  readonly id: string;
  readonly hypothesis: string;
  readonly label: string;
  readonly families: readonly TradeSetupFamily[];
}

interface TaggedSetup {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly setup: TradeSetup;
}

interface EvaluatedVariant {
  readonly spec: FamilySpec;
  readonly trainMetricsFunding: BacktestMetrics;
  readonly trainPosWindows: number;
  readonly trainTotalWindows: number;
  readonly oosBase: BacktestMetrics;
  readonly oosFunding: BacktestMetrics;
  readonly oosStressFunding: BacktestMetrics;
  readonly oosPosWindows: number;
  readonly oosTotalWindows: number;
  readonly oosDaysTotal: number;
  readonly oosDaysPerSymbol: ReadonlyMap<string, number>;
  readonly perSymbolOos: ReadonlyMap<string, BacktestMetrics>;
  readonly perPairOos: readonly {
    readonly symbol: string;
    readonly tf: Timeframe;
    readonly metrics: BacktestMetrics;
    readonly days: number;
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

function buildSpecs(): readonly FamilySpec[] {
  return [
    {
      id: "BASE_POI",
      hypothesis: "Baseline",
      label: "`poi_rejection` alone (`quality93b` default)",
      families: ["poi_rejection"],
    },
    {
      id: "SOLO_H15_PB",
      hypothesis: "H15 Solo",
      label: "`trend_pullback` alone (H15)",
      families: ["trend_pullback"],
    },
    {
      id: "SOLO_H16_BR",
      hypothesis: "H16 Solo",
      label: "`breakout_retest` alone (H16)",
      families: ["breakout_retest"],
    },
    {
      id: "ADD_H15_PB",
      hypothesis: "H15 Additive",
      label: "`poi_rejection` + `trend_pullback`",
      families: ["poi_rejection", "trend_pullback"],
    },
    {
      id: "ADD_H16_BR",
      hypothesis: "H16 Additive",
      label: "`poi_rejection` + `breakout_retest`",
      families: ["poi_rejection", "breakout_retest"],
    },
    {
      id: "COMBINED_ALL",
      hypothesis: "H15 + H16 Combined",
      label: "`poi_rejection` + `trend_pullback` + `breakout_retest`",
      families: ["poi_rejection", "trend_pullback", "breakout_retest"],
    },
  ];
}

function buildParams(
  baseConfig: EngineConfig,
  symbol: string,
  spec: FamilySpec,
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
    families: spec.families,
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

function evaluateAllVariants(
  pairs: readonly LoadedPairData[],
  specs: readonly FamilySpec[],
  baseConfig: EngineConfig,
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>
): EvaluatedVariant[] {
  const nyResolver = createIntlNyTimeResolver();
  const trainTaggedBySpec = new Map<string, TaggedSetup[]>();
  const oosTaggedBySpec = new Map<string, TaggedSetup[]>();
  const trainPosBySpec = new Map<string, number>();
  const trainTotBySpec = new Map<string, number>();
  const oosPosBySpec = new Map<string, number>();
  const oosTotBySpec = new Map<string, number>();
  const pairSetupsBySpec = new Map<string, Map<string, TradeSetup[]>>();
  const pairPosBySpec = new Map<string, Map<string, number>>();
  const pairTotBySpec = new Map<string, Map<string, number>>();
  const pairDaysMap = new Map<string, number>();
  const symbolDaysMap = new Map<string, number>();
  let totalOosDays = 0;

  for (const spec of specs) {
    trainTaggedBySpec.set(spec.id, []);
    oosTaggedBySpec.set(spec.id, []);
    trainPosBySpec.set(spec.id, 0);
    trainTotBySpec.set(spec.id, 0);
    oosPosBySpec.set(spec.id, 0);
    oosTotBySpec.set(spec.id, 0);
    pairSetupsBySpec.set(spec.id, new Map());
    pairPosBySpec.set(spec.id, new Map());
    pairTotBySpec.set(spec.id, new Map());
  }

  for (const pair of pairs) {
    const slices = getRollingWindowSlices(pair.candles);
    const pairKey = `${pair.symbol}_${pair.tf}`;
    for (const s of slices) {
      const firstT = s.testSlice[0]?.time ?? 0;
      const lastT = s.testSlice[s.testSlice.length - 1]?.time ?? firstT;
      const spanDays = Math.max(0, (lastT - firstT) / 86400);
      totalOosDays += spanDays;
      pairDaysMap.set(pairKey, (pairDaysMap.get(pairKey) ?? 0) + spanDays);
      symbolDaysMap.set(
        pair.symbol,
        (symbolDaysMap.get(pair.symbol) ?? 0) + spanDays
      );

      const trainCtx = prepareBacktestContext(
        s.trainSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );
      const testCtx = prepareBacktestContext(
        s.testSlice,
        baseConfig,
        nyResolver,
        pair.htfSeries
      );

      for (const spec of specs) {
        const bp = buildParams(
          baseConfig,
          pair.symbol,
          spec,
          true,
          1,
          pair.fundingRates
        );
        const trainRes = evaluateBacktestParams(trainCtx, bp);
        const testRes = evaluateBacktestParams(testCtx, bp);

        const trArr = trainTaggedBySpec.get(spec.id);
        if (trArr) {
          for (const st of trainRes.setups) {
            trArr.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
          }
        }
        const teArr = oosTaggedBySpec.get(spec.id);
        const pMap = pairSetupsBySpec.get(spec.id);
        const pSetups = pMap?.get(pairKey) ?? [];
        for (const st of testRes.setups) {
          if (teArr) teArr.push({ symbol: pair.symbol, tf: pair.tf, setup: st });
          pSetups.push(st);
        }
        pMap?.set(pairKey, pSetups);

        trainTotBySpec.set(spec.id, (trainTotBySpec.get(spec.id) ?? 0) + 1);
        if (
          trainRes.metrics.totalTrades > 0 &&
          trainRes.metrics.expectancy > 0
        ) {
          trainPosBySpec.set(spec.id, (trainPosBySpec.get(spec.id) ?? 0) + 1);
        }

        oosTotBySpec.set(spec.id, (oosTotBySpec.get(spec.id) ?? 0) + 1);
        const pmTot = pairTotBySpec.get(spec.id);
        pmTot?.set(pairKey, (pmTot.get(pairKey) ?? 0) + 1);
        if (testRes.metrics.totalTrades > 0 && testRes.metrics.expectancy > 0) {
          oosPosBySpec.set(spec.id, (oosPosBySpec.get(spec.id) ?? 0) + 1);
          const pmPos = pairPosBySpec.get(spec.id);
          pmPos?.set(pairKey, (pmPos.get(pairKey) ?? 0) + 1);
        }
      }
    }
  }

  return specs.map((spec) => {
    const trainTagged = trainTaggedBySpec.get(spec.id) ?? [];
    const oosTagged = oosTaggedBySpec.get(spec.id) ?? [];
    const trainMetricsFunding = evaluateTaggedMetrics(
      trainTagged,
      fundingBySymbol,
      true,
      1
    );
    const oosBase = evaluateTaggedMetrics(oosTagged, fundingBySymbol, false, 1);
    const oosFunding = evaluateTaggedMetrics(oosTagged, fundingBySymbol, true, 1);
    const oosStressFunding = evaluateTaggedMetrics(
      oosTagged,
      fundingBySymbol,
      true,
      1.5
    );

    const perSymbolOos = new Map<string, BacktestMetrics>();
    const oosTradesPerSymbol: Record<string, number> = {};
    const oosTotalRPerSymbol: Record<string, number> = {};
    for (const sym of SYMBOLS) {
      const symTagged = oosTagged.filter((t) => t.symbol === sym);
      const m = evaluateTaggedMetrics(symTagged, fundingBySymbol, true, 1);
      perSymbolOos.set(sym, m);
      oosTradesPerSymbol[sym] = m.totalTrades;
      oosTotalRPerSymbol[sym] = m.totalR;
    }

    const perPairOos: {
      readonly symbol: string;
      readonly tf: Timeframe;
      readonly metrics: BacktestMetrics;
      readonly days: number;
      readonly positiveWindows: number;
      readonly totalWindows: number;
    }[] = [];

    for (const sym of SYMBOLS) {
      for (const tf of TIMEFRAMES) {
        const key = `${sym}_${tf}`;
        const pSetups = pairSetupsBySpec.get(spec.id)?.get(key) ?? [];
        const pMetrics = evaluateSetupsMetrics(pSetups, {
          symbol: sym,
          feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
          slippageRatePerSide: getDefaultSlippageForSymbol(sym),
          stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
          costMultiplier: 1,
          fundingCostEnabled: true,
          fundingRates: fundingBySymbol.get(sym) ?? [],
        }).metrics;
        perPairOos.push({
          symbol: sym,
          tf,
          metrics: pMetrics,
          days: pairDaysMap.get(key) ?? 0,
          positiveWindows: pairPosBySpec.get(spec.id)?.get(key) ?? 0,
          totalWindows: pairTotBySpec.get(spec.id)?.get(key) ?? 0,
        });
      }
    }

    const oosPosWindows = oosPosBySpec.get(spec.id) ?? 0;
    const oosTotalWindows = oosTotBySpec.get(spec.id) ?? 0;
    const criteria = evaluateProposalCriteria({
      pooledOosMetrics: oosFunding,
      stressedOosMetrics: oosStressFunding,
      oosTradesPerSymbol,
      oosTotalRPerSymbol,
      positiveWindows: oosPosWindows,
      totalWindows: oosTotalWindows,
    });

    return {
      spec,
      trainMetricsFunding,
      trainPosWindows: trainPosBySpec.get(spec.id) ?? 0,
      trainTotalWindows: trainTotBySpec.get(spec.id) ?? 0,
      oosBase,
      oosFunding,
      oosStressFunding,
      oosPosWindows,
      oosTotalWindows,
      oosDaysTotal: totalOosDays,
      oosDaysPerSymbol: symbolDaysMap,
      perSymbolOos,
      perPairOos,
      criteria,
    };
  });
}

function checkRule5(
  baseline: EvaluatedVariant,
  candidate: EvaluatedVariant
): {
  readonly expImproves: boolean;
  readonly tradesGte100: boolean;
  readonly symbolsImproved: number;
  readonly adopted: boolean;
} {
  const expImproves =
    candidate.oosFunding.expectancy > baseline.oosFunding.expectancy;
  const tradesGte100 = candidate.oosFunding.totalTrades >= 100;
  let symbolsImproved = 0;
  for (const sym of SYMBOLS) {
    const bw = baseline.perSymbolOos.get(sym)?.expectancy ?? 0;
    const cw = candidate.perSymbolOos.get(sym)?.expectancy ?? 0;
    if (cw > bw) symbolsImproved += 1;
  }
  const adopted = expImproves && tradesGte100 && symbolsImproved > SYMBOLS.length / 2;
  return { expImproves, tradesGte100, symbolsImproved, adopted };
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

  const specs = buildSpecs();
  console.log(
    `[h15-h16] Evaluating ${String(specs.length)} setup-family variants on 72 Train + 72 OOS rolling slices...`
  );
  const results = evaluateAllVariants(pairs, specs, baseConfig, fundingBySymbol);

  const byId = new Map(results.map((r) => [r.spec.id, r]));
  const baseRes = byId.get("BASE_POI");
  const soloPb = byId.get("SOLO_H15_PB");
  const soloBr = byId.get("SOLO_H16_BR");
  const addPb = byId.get("ADD_H15_PB");
  const addBr = byId.get("ADD_H16_BR");
  const combinedRes = byId.get("COMBINED_ALL");
  if (!baseRes || !soloPb || !soloBr || !addPb || !addBr || !combinedRes) {
    throw new Error("Missing expected family evaluation results");
  }

  const addPbRule5 = checkRule5(baseRes, addPb);
  const addBrRule5 = checkRule5(baseRes, addBr);
  const combinedRule5 = checkRule5(baseRes, combinedRes);

  const reportLines: string[] = [
    "# Hypotheses H15 & H16: Independent Setup Families (`trend_pullback` & `breakout_retest`) — Rolling Walk-Forward Report",
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Anchor Profile (Unmodified):** \`${profile.name}\` (${profile.label}, Config Hash: \`${configHash}\`)`,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Dataset:** Cached ${String(TARGET_CANDLES)} candles per series (BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT x 15m, 1h, 4h = 12 series)`,
    `- **Split Protocol:** 6 sliding rolling windows per series (40% Train / disjoint 10% OOS Test = 72 Train slices, 72 OOS slices)`,
    `- **Cost Model:** 0.04% fee/side; 0.01% major / 0.03% alt slippage; 2x stop slippage; gap-through stop fills; historical Binance USDT-M funding; +50% cost stress (1.5x)`,
    `- **Variants Evaluated:** **${String(specs.length)}** (Baseline \`poi_rejection\`, H15 solo \`trend_pullback\`, H16 solo \`breakout_retest\`, H15 additive, H16 additive, all 3 combined)`,
    "",
    "## 1. Rolling Train Summary (72 Train Slices · Pooled + Funding)",
    "",
    "| ID | Description | Train Trades | Win Rate | Train Net Exp | Train PF | Train Max DD | Pos Train Slices | Total Train R | Meets >=100 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];

  for (const r of results) {
    const m = r.trainMetricsFunding;
    reportLines.push(
      `| \`${r.spec.id}\` | ${r.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${String(r.trainPosWindows)}/${String(r.trainTotalWindows)} | ${fmtR(m.totalR)} | ${m.totalTrades >= MIN_TRAIN_TRADES ? "YES" : "NO"} |`
    );
  }

  reportLines.push(
    "",
    "## 2. Out-of-Sample Summary: Solo Families & Combined (72 Held-Out Test Slices · + Funding)",
    "",
    "| ID | Role | OOS Trades | Win Rate | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R | OOS 1.5x Stress Exp / PF | Pos OOS Slices |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |"
  );

  for (const r of results) {
    const m = r.oosFunding;
    const sm = r.oosStressFunding;
    reportLines.push(
      `| \`${r.spec.id}\` | ${r.spec.label} | ${String(m.totalTrades)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.totalR)} | ${fmtR(sm.expectancy)} / PF ${formatProfitFactor(sm.profitFactor, sm.totalTrades)} | ${String(r.oosPosWindows)}/${String(r.oosTotalWindows)} |`
    );
  }

  reportLines.push(
    "",
    "### Combined Run Per-Family Attribution (`BacktestMetrics.byFamily` on `COMBINED_ALL` OOS)",
    "",
    "| Family (`byFamily`) | OOS Trades | Win Rate | Net Exp | Profit Factor | Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const fam of ["poi_rejection", "trend_pullback", "breakout_retest"] as const) {
    const fm = combinedRes.oosFunding.byFamily[fam];
    reportLines.push(
      `| \`${fam}\` | ${String(fm.trades)} | ${fmtPct(fm.winRate)} | ${fmtR(fm.avgR)} | ${formatProfitFactor(fm.profitFactor, fm.trades)} | ${fmtR(fm.totalR)} |`
    );
  }

  reportLines.push(
    "",
    "## 3. Trades Per Day Per Symbol: BEFORE (`BASE_POI`) vs AFTER (`COMBINED_ALL`)",
    "",
    "Computed over each symbol's summed OOS rolling test slice duration (across `15m`, `1h`, and `4h`; 15m/1h/4h bars sum disjoint/overlapping test windows uniformly across both runs).",
    "",
    "| Symbol | OOS Span (Slice-Days) | BEFORE Trades | BEFORE Trades/Day | AFTER Trades | AFTER Trades/Day | Delta Trades/Day |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const sym of SYMBOLS) {
    const days = baseRes.oosDaysPerSymbol.get(sym) ?? 1;
    const beforeTrades = baseRes.perSymbolOos.get(sym)?.totalTrades ?? 0;
    const afterTrades = combinedRes.perSymbolOos.get(sym)?.totalTrades ?? 0;
    const beforeTpd = beforeTrades / Math.max(days, 1e-6);
    const afterTpd = afterTrades / Math.max(days, 1e-6);
    const deltaTpd = afterTpd - beforeTpd;
    reportLines.push(
      `| ${sym} | ${days.toFixed(1)} | ${String(beforeTrades)} | ${beforeTpd.toFixed(3)} | ${String(afterTrades)} | ${afterTpd.toFixed(3)} | ${deltaTpd >= 0 ? "+" : ""}${deltaTpd.toFixed(3)} |`
    );
  }

  reportLines.push(
    "",
    "## 4. Per-Symbol OOS Breakdown: Each Solo Family vs Combined",
    "",
    "| Symbol | `poi_rejection` Solo (Trades / Exp / PF / R) | `trend_pullback` Solo (Trades / Exp / PF / R) | `breakout_retest` Solo (Trades / Exp / PF / R) | `COMBINED_ALL` (Trades / Exp / PF / R) |",
    "| --- | --- | --- | --- | --- |"
  );
  for (const sym of SYMBOLS) {
    const fmtCell = (m: BacktestMetrics | undefined) =>
      m
        ? `${String(m.totalTrades)} / ${fmtR(m.expectancy)} / PF ${formatProfitFactor(m.profitFactor, m.totalTrades)} / ${fmtR(m.totalR)}`
        : "0 / +0.00R / 0.00 / +0.00R";
    reportLines.push(
      `| ${sym} | ${fmtCell(baseRes.perSymbolOos.get(sym))} | ${fmtCell(soloPb.perSymbolOos.get(sym))} | ${fmtCell(soloBr.perSymbolOos.get(sym))} | ${fmtCell(combinedRes.perSymbolOos.get(sym))} |`
    );
  }

  reportLines.push(
    "",
    "## 5. Rule 5 Adoption Verdicts & Section 4.5 Proposal Criteria",
    "",
    "| Hypothesis / Variant | OOS Exp Delta vs Base | OOS Trades (>=100) | Symbols Improved (>2/4) | Verdict |",
    "| --- | --- | ---: | ---: | --- |",
    `| H15 Additive (\`ADD_H15_PB\`) | ${fmtR(addPb.oosFunding.expectancy - baseRes.oosFunding.expectancy)} (${fmtR(baseRes.oosFunding.expectancy)} -> ${fmtR(addPb.oosFunding.expectancy)}) | ${String(addPb.oosFunding.totalTrades)} | ${String(addPbRule5.symbolsImproved)}/4 | **${addPbRule5.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** |`,
    `| H16 Additive (\`ADD_H16_BR\`) | ${fmtR(addBr.oosFunding.expectancy - baseRes.oosFunding.expectancy)} (${fmtR(baseRes.oosFunding.expectancy)} -> ${fmtR(addBr.oosFunding.expectancy)}) | ${String(addBr.oosFunding.totalTrades)} | ${String(addBrRule5.symbolsImproved)}/4 | **${addBrRule5.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** |`,
    `| H15 + H16 Combined (\`COMBINED_ALL\`) | ${fmtR(combinedRes.oosFunding.expectancy - baseRes.oosFunding.expectancy)} (${fmtR(baseRes.oosFunding.expectancy)} -> ${fmtR(combinedRes.oosFunding.expectancy)}) | ${String(combinedRes.oosFunding.totalTrades)} | ${String(combinedRule5.symbolsImproved)}/4 | **${combinedRule5.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** |`,
    "",
    "### Section 4.5 Proposal Criteria — `COMBINED_ALL` (Rolling OOS + Funding)",
    "",
    "| Criterion | Proposal Threshold | Actual | Status |",
    "| --- | --- | --- | --- |"
  );
  for (const c of combinedRes.criteria) {
    reportLines.push(
      `| ${c.criterion} | ${c.threshold} | ${c.actual} | **${c.passed ? "PASS" : "FAIL"}** |`
    );
  }

  const reportPath = path.join(
    repoRoot,
    "docs",
    "reports",
    "h15-h16-setup-families.md"
  );
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, reportLines.join("\n") + "\n", "utf8");

  // Update docs/reports/hypotheses.md preserving H14 and appending/replacing H15 & H16
  const hypPath = path.join(repoRoot, "docs", "reports", "hypotheses.md");
  const existingHyp = fs.existsSync(hypPath)
    ? fs.readFileSync(hypPath, "utf8")
    : "# Hypothesis Evaluation Log\n\n";
  const markerH15 = "## H15 — Independent Family:";
  const idxH15 = existingHyp.indexOf(markerH15);
  const cleanedPrefix = (idxH15 >= 0 ? existingHyp.slice(0, idxH15) : existingHyp).trimEnd();

  const h15Reason = [
    !addPbRule5.expImproves ? "OOS expectancy did not beat baseline" : "",
    !addPbRule5.tradesGte100 ? "OOS trades < 100" : "",
    addPbRule5.symbolsImproved <= 2 ? `improved in only ${String(addPbRule5.symbolsImproved)}/4 symbols` : "",
  ]
    .filter((x) => x.length > 0)
    .join("; ");

  const h16Reason = [
    !addBrRule5.expImproves ? "OOS expectancy did not beat baseline" : "",
    !addBrRule5.tradesGte100 ? "OOS trades < 100" : "",
    addBrRule5.symbolsImproved <= 2 ? `improved in only ${String(addBrRule5.symbolsImproved)}/4 symbols` : "",
  ]
    .filter((x) => x.length > 0)
    .join("; ");

  const h15h16Entries = [
    "",
    "## H15 — Independent Family: Trend Pullback (`setupFamilies: [\"trend_pullback\"]`)",
    "",
    `- **Date:** ${new Date().toISOString().slice(0, 10)} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Adding a dedicated post-BOS HTF-aligned pullback setup family entering at unmitigated OBs, FVGs, or `0.618–0.786` OTE zones (without requiring a liquidity sweep) increases trade frequency while maintaining or improving out-of-sample expectancy.",
    "- **Parameter Grid:** `setupFamilies`: `[\"poi_rejection\"]` (baseline), `[\"trend_pullback\"]` (solo H15), `[\"poi_rejection\", \"trend_pullback\"]` (additive H15), plus cross-family combination `[\"poi_rejection\", \"trend_pullback\", \"breakout_retest\"]`.",
    "- **Number of Variants Tried:** **6** total family configurations evaluated (2 H15-specific + baseline + 2 H16 + combined).",
    `- **Baseline (\`quality93b\`, \`poi_rejection\`):** Train Exp \`${fmtR(baseRes.trainMetricsFunding.expectancy)}\` (${String(baseRes.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseRes.oosFunding.expectancy)}\` (${String(baseRes.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseRes.oosFunding.profitFactor, baseRes.oosFunding.totalTrades)}, Total ${fmtR(baseRes.oosFunding.totalR)})`,
    `- **H15 Solo (\`trend_pullback\`):** Train Exp \`${fmtR(soloPb.trainMetricsFunding.expectancy)}\` (${String(soloPb.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(soloPb.oosFunding.expectancy)}\` (${String(soloPb.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(soloPb.oosFunding.profitFactor, soloPb.oosFunding.totalTrades)}, Total ${fmtR(soloPb.oosFunding.totalR)})`,
    `- **H15 Additive (\`poi_rejection\` + \`trend_pullback\`):** Train Exp \`${fmtR(addPb.trainMetricsFunding.expectancy)}\` (${String(addPb.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(addPb.oosFunding.expectancy)}\` (${String(addPb.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(addPb.oosFunding.profitFactor, addPb.oosFunding.totalTrades)}, Total ${fmtR(addPb.oosFunding.totalR)}, Symbols Improved: ${String(addPbRule5.symbolsImproved)}/4)`,
    `- **Verdict:** **${addPbRule5.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h15Reason || "passed all Rule 5 criteria"}). Default \`setupFamilies\` stays \`["poi_rejection"]\`.`,
    "- **Detailed Breakdown:** See [h15-h16-setup-families.md](./h15-h16-setup-families.md).",
    "",
    "## H16 — Independent Family: S/R Breakout & Retest (`setupFamilies: [\"breakout_retest\"]`)",
    "",
    `- **Date:** ${new Date().toISOString().slice(0, 10)} (Commit \`${commitHash}\`)`,
    "- **Hypothesis:** Detecting decisive closes beyond major S/R zones (`0.35 * ATR`) followed by clean retest confirmation candles into the flipped zone captures momentum continuations missed by POI-rejection mean reversion, lifting trades/day and OOS expectancy.",
    "- **Parameter Grid:** `setupFamilies`: `[\"poi_rejection\"]` (baseline), `[\"breakout_retest\"]` (solo H16), `[\"poi_rejection\", \"breakout_retest\"]` (additive H16), plus cross-family combination `[\"poi_rejection\", \"trend_pullback\", \"breakout_retest\"]`.",
    "- **Number of Variants Tried:** **6** total family configurations evaluated.",
    `- **Baseline (\`quality93b\`, \`poi_rejection\`):** Train Exp \`${fmtR(baseRes.trainMetricsFunding.expectancy)}\` (${String(baseRes.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(baseRes.oosFunding.expectancy)}\` (${String(baseRes.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(baseRes.oosFunding.profitFactor, baseRes.oosFunding.totalTrades)}, Total ${fmtR(baseRes.oosFunding.totalR)})`,
    `- **H16 Solo (\`breakout_retest\`):** Train Exp \`${fmtR(soloBr.trainMetricsFunding.expectancy)}\` (${String(soloBr.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(soloBr.oosFunding.expectancy)}\` (${String(soloBr.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(soloBr.oosFunding.profitFactor, soloBr.oosFunding.totalTrades)}, Total ${fmtR(soloBr.oosFunding.totalR)})`,
    `- **H16 Additive (\`poi_rejection\` + \`breakout_retest\`):** Train Exp \`${fmtR(addBr.trainMetricsFunding.expectancy)}\` (${String(addBr.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(addBr.oosFunding.expectancy)}\` (${String(addBr.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(addBr.oosFunding.profitFactor, addBr.oosFunding.totalTrades)}, Total ${fmtR(addBr.oosFunding.totalR)}, Symbols Improved: ${String(addBrRule5.symbolsImproved)}/4)`,
    `- **Combined All 3 Families:** Train Exp \`${fmtR(combinedRes.trainMetricsFunding.expectancy)}\` (${String(combinedRes.trainMetricsFunding.totalTrades)} trades) | OOS Exp \`${fmtR(combinedRes.oosFunding.expectancy)}\` (${String(combinedRes.oosFunding.totalTrades)} trades, PF ${formatProfitFactor(combinedRes.oosFunding.profitFactor, combinedRes.oosFunding.totalTrades)}, Total ${fmtR(combinedRes.oosFunding.totalR)}, Symbols Improved: ${String(combinedRule5.symbolsImproved)}/4)`,
    `- **Verdict:** **${addBrRule5.adopted ? "ADOPT" : "REJECT — KEEP OFF"}** (${h16Reason || "passed all Rule 5 criteria"}). Default \`setupFamilies\` stays \`["poi_rejection"]\`.`,
    "- **Detailed Breakdown:** See [h15-h16-setup-families.md](./h15-h16-setup-families.md).",
    "",
  ];

  fs.writeFileSync(hypPath, cleanedPrefix + "\n" + h15h16Entries.join("\n"), "utf8");

  console.log(`[h15-h16] Wrote ${path.relative(repoRoot, reportPath)}`);
  console.log(
    `[h15-h16] Base OOS=${fmtR(baseRes.oosFunding.expectancy)} (${String(baseRes.oosFunding.totalTrades)}) | H15 Solo=${fmtR(soloPb.oosFunding.expectancy)} (${String(soloPb.oosFunding.totalTrades)}) | H16 Solo=${fmtR(soloBr.oosFunding.expectancy)} (${String(soloBr.oosFunding.totalTrades)}) | Combined=${fmtR(combinedRes.oosFunding.expectancy)} (${String(combinedRes.oosFunding.totalTrades)})`
  );
  console.log(
    `[h15-h16] Verdicts: H15=${addPbRule5.adopted ? "ADOPT" : "REJECT"} (${String(addPbRule5.symbolsImproved)}/4) | H16=${addBrRule5.adopted ? "ADOPT" : "REJECT"} (${String(addBrRule5.symbolsImproved)}/4) | Combined=${combinedRule5.adopted ? "ADOPT" : "REJECT"} (${String(combinedRule5.symbolsImproved)}/4)`
  );
}

main();
