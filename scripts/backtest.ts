import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE,
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_HTF_MAPPING,
  DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
  TIMEFRAME_SECONDS,
  aggregateMatrixRows,
  computeConfigHash,
  evaluateProposalCriteria,
  evaluateRollingWalkForward,
  evaluateSetupsMetrics,
  evaluateWalkForwardComparisonMatrix,
  formatProfitFactor,
  getDefaultSlippageForSymbol,
  getStrategyProfile,
  isStrategyProfileName,
  isTimeframe,
  runBacktest,
  type BacktestCostOptions,
  type BacktestMetrics,
  type BacktestParams,
  type Candle,
  type EngineConfig,
  type HistoricalFundingRate,
  type HtfCandleSeriesInput,
  type MatrixComparisonRow,
  type RollingWalkForwardResult,
  type StrategyProfileName,
  type Timeframe,
  type TradeSetup,
} from "../packages/engine/src/index.js";

const BINANCE_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines";
const BINANCE_FAPI_FUNDING = "https://fapi.binance.com/fapi/v1/fundingRate";
const MAX_BATCH = 1500;

interface CliOptions {
  readonly profile: StrategyProfileName;
  readonly symbols: readonly string[];
  readonly timeframes: readonly Timeframe[];
  readonly candles: number;
  readonly noCache: boolean;
  readonly tag: string | null;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let profile: StrategyProfileName = "quality93b";
  let symbolsRaw = "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT";
  let tfsRaw = "15m,1h,4h";
  let candles = 20_000;
  let noCache = false;
  let tag: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-cache") {
      noCache = true;
      continue;
    }
    const next = argv[i + 1];
    if (arg === "--profile" && next) {
      if (!isStrategyProfileName(next)) {
        throw new Error(
          `Unknown profile "${next}". Expected "default" or "quality93b".`
        );
      }
      profile = next;
      i += 1;
    } else if (arg === "--symbols" && next) {
      symbolsRaw = next;
      i += 1;
    } else if (arg === "--tfs" && next) {
      tfsRaw = next;
      i += 1;
    } else if (arg === "--candles" && next) {
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed < 200) {
        throw new Error(`Invalid --candles value: "${next}" (expected >= 200)`);
      }
      candles = Math.floor(parsed);
      i += 1;
    } else if (arg === "--tag" && next) {
      const cleaned = next.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
      tag = cleaned.length > 0 ? cleaned : null;
      i += 1;
    }
  }

  const symbols = symbolsRaw
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-Z0-9]{4,20}$/.test(s));
  const timeframes = tfsRaw
    .split(",")
    .map((t) => t.trim())
    .filter((t): t is Timeframe => isTimeframe(t));

  if (symbols.length === 0) {
    throw new Error("No valid symbols provided.");
  }
  if (timeframes.length === 0) {
    throw new Error("No valid timeframes provided.");
  }

  return { profile, symbols, timeframes, candles, noCache, tag };
}

function parseBinanceKlines(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) {
    throw new Error("Unexpected Binance klines payload (expected array)");
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const out: Candle[] = [];

  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const openTimeMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    const closeTimeMs = Number(row[6]);
    const takerBuyRaw = row.length >= 10 ? Number(row[9]) : Number.NaN;

    if (
      !Number.isFinite(openTimeMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume) ||
      !Number.isFinite(closeTimeMs)
    ) {
      continue;
    }

    // Strict no-look-ahead: exclude currently forming kline.
    if (closeTimeMs > nowSec * 1000) continue;

    out.push({
      time: Math.floor(openTimeMs / 1000),
      open,
      high,
      low,
      close,
      volume,
      ...(Number.isFinite(takerBuyRaw) && takerBuyRaw >= 0
        ? { takerBuyVolume: takerBuyRaw }
        : {}),
    });
  }
  return out;
}

function parseBinanceFunding(raw: unknown): HistoricalFundingRate[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoricalFundingRate[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const r = item as Record<string, unknown>;
    const fundingTimeMs = Number(r["fundingTime"]);
    const fundingRate = Number(r["fundingRate"]);
    if (!Number.isFinite(fundingTimeMs) || !Number.isFinite(fundingRate)) {
      continue;
    }
    out.push({
      fundingTime: Math.floor(fundingTimeMs / 1000),
      fundingRate,
    });
  }
  out.sort((a, b) => a.fundingTime - b.fundingTime);
  return out;
}

async function fetchPaginatedKlines(
  symbol: string,
  interval: Timeframe,
  targetCount: number,
  startTimeMs?: number,
  endTimeMs?: number
): Promise<Candle[]> {
  const byTime = new Map<number, Candle>();
  let cursorEndMs = endTimeMs;
  const maxRequests = Math.ceil(targetCount / MAX_BATCH) + 5;

  for (let req = 0; req < maxRequests; req++) {
    const remaining = targetCount - byTime.size;
    if (remaining <= 0) break;

    const batchLimit =
      startTimeMs !== undefined ? MAX_BATCH : Math.min(MAX_BATCH, remaining);
    const params = new URLSearchParams({
      symbol,
      interval,
      limit: String(batchLimit),
    });
    if (cursorEndMs !== undefined) {
      params.set("endTime", String(Math.floor(cursorEndMs)));
    }
    if (startTimeMs !== undefined && cursorEndMs === undefined) {
      params.set("startTime", String(Math.floor(startTimeMs)));
    }

    const url = `${BINANCE_FAPI_KLINES}?${params.toString()}`;
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(
        `Binance klines error ${String(res.status)} for ${symbol} ${interval}`
      );
    }
    const payload: unknown = await res.json();
    const rawCount = Array.isArray(payload) ? payload.length : 0;
    const batch = parseBinanceKlines(payload);
    if (batch.length === 0) break;

    let earliestSec = Infinity;
    for (const c of batch) {
      if (startTimeMs !== undefined && c.time * 1000 < startTimeMs) continue;
      if (endTimeMs !== undefined && c.time * 1000 > endTimeMs) continue;
      byTime.set(c.time, c);
      if (c.time < earliestSec) earliestSec = c.time;
    }

    if (!Number.isFinite(earliestSec)) break;
    if (startTimeMs !== undefined && earliestSec * 1000 <= startTimeMs) break;
    if (rawCount < batchLimit) break;

    cursorEndMs = earliestSec * 1000 - 1;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

async function fetchPaginatedFunding(
  symbol: string,
  startTimeMs: number,
  endTimeMs: number
): Promise<HistoricalFundingRate[]> {
  const byTime = new Map<number, HistoricalFundingRate>();
  let cursorStartMs = Math.max(0, Math.floor(startTimeMs));
  const safeEndMs = Math.floor(endTimeMs);

  for (let req = 0; req < 12; req++) {
    const params = new URLSearchParams({
      symbol,
      startTime: String(cursorStartMs),
      endTime: String(safeEndMs),
      limit: "1000",
    });
    const url = `${BINANCE_FAPI_FUNDING}?${params.toString()}`;
    const res = await fetch(url);
    if (!res.ok) break;
    const payload: unknown = await res.json();
    const batch = parseBinanceFunding(payload);
    if (batch.length === 0) break;

    let latestMs = 0;
    for (const f of batch) {
      const ms = f.fundingTime * 1000;
      if (ms > safeEndMs) continue;
      byTime.set(f.fundingTime, f);
      if (ms > latestMs) latestMs = ms;
    }
    if (batch.length < 1000 || latestMs <= cursorStartMs) break;
    cursorStartMs = latestMs + 1;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return [...byTime.values()].sort((a, b) => a.fundingTime - b.fundingTime);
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

function isCachedFundingRate(v: unknown): v is HistoricalFundingRate {
  return (
    isRecordValue(v) &&
    typeof v["fundingTime"] === "number" &&
    typeof v["fundingRate"] === "number"
  );
}

function readJsonArray<T>(
  cachePath: string,
  guard: (v: unknown) => v is T
): T[] | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed.every(guard) ? parsed : null;
  } catch {
    return null;
  }
}

function writeJsonCache(cachePath: string, data: readonly unknown[]): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(data));
}

async function loadPrimaryCandles(
  cacheDir: string,
  symbol: string,
  tf: Timeframe,
  targetCount: number,
  noCache: boolean
): Promise<{ candles: Candle[]; fromCache: boolean }> {
  const cachePath = path.join(
    cacheDir,
    `${symbol}_${tf}_${String(targetCount)}.json`
  );
  if (!noCache) {
    const cached = readJsonArray(cachePath, isCachedCandle);
    if (cached && cached.length >= Math.min(targetCount, 200)) {
      return { candles: cached, fromCache: true };
    }
  }
  const candles = await fetchPaginatedKlines(symbol, tf, targetCount);
  writeJsonCache(cachePath, candles);
  return { candles, fromCache: false };
}

async function loadHtfCandles(
  cacheDir: string,
  symbol: string,
  htf: Timeframe,
  requiredStartMs: number,
  requiredEndMs: number,
  noCache: boolean
): Promise<{ candles: Candle[]; fromCache: boolean }> {
  const cachePath = path.join(cacheDir, `${symbol}_${htf}_htf.json`);
  const toleranceMs = TIMEFRAME_SECONDS[htf] * 2000;
  if (!noCache) {
    const cached = readJsonArray(cachePath, isCachedCandle);
    if (cached && cached.length > 0) {
      const firstMs = (cached[0]?.time ?? Infinity) * 1000;
      const lastMs = (cached[cached.length - 1]?.time ?? -Infinity) * 1000;
      if (
        firstMs <= requiredStartMs + toleranceMs &&
        lastMs >= requiredEndMs - toleranceMs
      ) {
        return { candles: cached, fromCache: true };
      }
    }
  }
  const candles = await fetchPaginatedKlines(
    symbol,
    htf,
    5000,
    requiredStartMs,
    requiredEndMs
  );
  writeJsonCache(cachePath, candles);
  return { candles, fromCache: false };
}

async function loadSymbolFunding(
  cacheDir: string,
  symbol: string,
  requiredStartMs: number,
  requiredEndMs: number,
  noCache: boolean
): Promise<HistoricalFundingRate[]> {
  const cachePath = path.join(cacheDir, `${symbol}_funding.json`);
  const toleranceMs = 48 * 3600 * 1000;
  if (!noCache) {
    const cached = readJsonArray(cachePath, isCachedFundingRate);
    if (cached && cached.length > 0) {
      const firstMs = (cached[0]?.fundingTime ?? Infinity) * 1000;
      const lastMs = (cached[cached.length - 1]?.fundingTime ?? -Infinity) * 1000;
      if (
        firstMs <= requiredStartMs + toleranceMs &&
        lastMs >= requiredEndMs - toleranceMs
      ) {
        return cached;
      }
    }
  }
  const rates = await fetchPaginatedFunding(symbol, requiredStartMs, requiredEndMs);
  writeJsonCache(cachePath, rates);
  return rates;
}

function configToBacktestParams(
  cfg: EngineConfig,
  symbol?: string,
  fundingRates?: readonly HistoricalFundingRate[],
  fundingCostEnabled = false
): BacktestParams {
  return {
    ...(symbol !== undefined ? { symbol } : {}),
    strictMode: cfg.setupStrictMode,
    exitMode: cfg.setupExitMode,
    triggerLookbackBars: cfg.triggerLookbackBars,
    htfMode: cfg.setupHtfMode,
    minRr: cfg.setupMinRr,
    entryMode: cfg.setupEntryMode,
    slAtrBuffer: cfg.setupSlAtrBuffer,
    maxRiskAtr: cfg.setupMaxRiskAtr,
    minRiskPct: cfg.setupMinRiskPct,
    minScore: cfg.setupMinScore,
    requireRejectionBody: cfg.setupRequireRejectionBody,
    requireKillZone: false,
    dcaEnabled: cfg.setupDcaEnabled,
    shockGuard: cfg.setupShockGuard,
    useHybridConfluence: cfg.setupUseHybridConfluence,
    twoZoneSplit: cfg.setupTwoZoneSplit,
    fvgMaxMitigationPct: cfg.setupFvgMaxMitigationPct,
    tpTradeThroughAtr: cfg.setupTpTradeThroughAtr,
    tpTradeThroughTick: cfg.setupTpTradeThroughTick,
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier: 1,
    fundingCostEnabled,
    ...(fundingRates !== undefined ? { fundingRates } : {}),
  };
}

function getGitCommitHash(repoRoot: string): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    const status = execFileSync("git", ["status", "--porcelain"], {
      cwd: repoRoot,
      encoding: "utf8",
    }).trim();
    return status.length > 0 ? `${sha} (dirty)` : sha;
  } catch {
    return "unknown";
  }
}

function fmtUtc(sec: number | undefined): string {
  if (sec === undefined || !Number.isFinite(sec)) return "N/A";
  return new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function fmtPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function fmtR(r: number): string {
  return r >= 0 ? `+${r.toFixed(2)}R` : `${r.toFixed(2)}R`;
}

interface AnnotatedSetup {
  readonly setup: TradeSetup;
  readonly symbol: string;
}

interface FullPairRow {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candleCount: number;
  readonly startSec: number | undefined;
  readonly endSec: number | undefined;
  readonly htfLabel: string;
  readonly fundingCount: number;
  readonly metrics: BacktestMetrics;
  readonly setups: readonly TradeSetup[];
  readonly rolling: RollingWalkForwardResult | null;
}

function evaluatePooledAnnotated(
  items: readonly AnnotatedSetup[],
  fundingBySymbol: ReadonlyMap<string, readonly HistoricalFundingRate[]>,
  opts: {
    readonly costMultiplier: number;
    readonly fundingCostEnabled: boolean;
  }
): BacktestMetrics {
  const symbolBySetupRef = new Map<TradeSetup, string>();
  const setups: TradeSetup[] = [];
  for (const item of items) {
    symbolBySetupRef.set(item.setup, item.symbol);
    setups.push(item.setup);
  }
  return evaluateSetupsMetrics(setups, {
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
    costMultiplier: opts.costMultiplier,
    fundingCostEnabled: opts.fundingCostEnabled,
    resolveSetupCosts: (s): BacktestCostOptions => {
      const sym = symbolBySetupRef.get(s);
      return {
        symbol: sym,
        slippageRatePerSide: getDefaultSlippageForSymbol(sym),
        fundingRates: sym ? fundingBySymbol.get(sym) : undefined,
      };
    },
  }).metrics;
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const cacheDir = path.join(repoRoot, ".cache", "backtest");
  const profileSpec = getStrategyProfile(opts.profile);
  const configHash = computeConfigHash(profileSpec.config);
  const commitHash = getGitCommitHash(repoRoot);

  const dateIso = new Date().toISOString().slice(0, 10);
  const reportsDir = path.join(repoRoot, "docs", "reports");
  const baseName = opts.tag
    ? `${dateIso}-${opts.profile}-${opts.tag}`
    : `${dateIso}-${opts.profile}`;
  let reportFileName = `${baseName}.md`;
  let suffix = 2;
  while (fs.existsSync(path.join(reportsDir, reportFileName))) {
    reportFileName = `${baseName}-${String(suffix)}.md`;
    suffix += 1;
  }
  const reportRelPath = path.join("docs", "reports", reportFileName);
  const reportAbsPath = path.join(repoRoot, reportRelPath);

  console.log(
    `[backtest] profile=${opts.profile} hash=${configHash} symbols=${opts.symbols.join(",")} tfs=${opts.timeframes.join(",")} candles=${String(opts.candles)}`
  );

  const fullRows: FullPairRow[] = [];
  const wfRows: MatrixComparisonRow[] = [];
  const fundingBySymbol = new Map<string, HistoricalFundingRate[]>();
  const allFullAnnotated: AnnotatedSetup[] = [];
  const allRollingOosAnnotated: AnnotatedSetup[] = [];
  const oosTradesPerSymbol: Record<string, number> = {};
  const oosSetupsPerSymbol = new Map<string, TradeSetup[]>();

  for (const symbol of opts.symbols) {
    oosTradesPerSymbol[symbol] = 0;
    oosSetupsPerSymbol.set(symbol, []);

    const pairData: {
      tf: Timeframe;
      candles: Candle[];
      firstSec: number;
      lastSec: number;
      htfSeries: HtfCandleSeriesInput[];
      htfLabels: string[];
    }[] = [];

    let minStartMs = Infinity;
    let maxEndMs = -Infinity;

    for (const tf of opts.timeframes) {
      const { candles, fromCache } = await loadPrimaryCandles(
        cacheDir,
        symbol,
        tf,
        opts.candles,
        opts.noCache
      );
      const firstSec = candles[0]?.time;
      const lastSec = candles[candles.length - 1]?.time;
      console.log(
        `  [${symbol} ${tf}] loaded ${String(candles.length)} candles (${fromCache ? "cache" : "binance"}): ${fmtUtc(firstSec)} -> ${fmtUtc(lastSec)}`
      );

      if (candles.length < 40 || firstSec === undefined || lastSec === undefined) {
        continue;
      }

      if (firstSec * 1000 < minStartMs) minStartMs = firstSec * 1000;
      if (lastSec * 1000 > maxEndMs) maxEndMs = lastSec * 1000;

      const htfSeries: HtfCandleSeriesInput[] = [];
      const htfLabels: string[] = [];
      for (const htf of DEFAULT_HTF_MAPPING[tf]) {
        const warmupMs = TIMEFRAME_SECONDS[htf] * 100 * 1000;
        const requiredStartMs = Math.max(0, firstSec * 1000 - warmupMs);
        const requiredEndMs = lastSec * 1000 + TIMEFRAME_SECONDS[tf] * 1000;
        const loaded = await loadHtfCandles(
          cacheDir,
          symbol,
          htf,
          requiredStartMs,
          requiredEndMs,
          opts.noCache
        );
        htfSeries.push({ htf, candles: loaded.candles });
        htfLabels.push(`${htf}(${String(loaded.candles.length)})`);
      }

      pairData.push({ tf, candles, firstSec, lastSec, htfSeries, htfLabels });
    }

    const fundingRates =
      Number.isFinite(minStartMs) && Number.isFinite(maxEndMs)
        ? await loadSymbolFunding(
            cacheDir,
            symbol,
            minStartMs,
            maxEndMs + 86_400_000,
            opts.noCache
          )
        : [];
    fundingBySymbol.set(symbol, fundingRates);

    for (const p of pairData) {
      const pairParams = configToBacktestParams(
        profileSpec.config,
        symbol,
        fundingRates,
        false
      );

      const fullRun = runBacktest(
        p.candles,
        pairParams,
        profileSpec.config,
        undefined,
        p.htfSeries
      );

      const rolling = evaluateRollingWalkForward(p.candles, {
        symbol,
        profile: opts.profile,
        baseConfig: profileSpec.config,
        htfSeries: p.htfSeries,
        baselineParams: pairParams,
        windowCount: 6,
        minTrainTrades: 100,
        minTestTrades: 50,
        fundingRates,
      });

      fullRows.push({
        symbol,
        tf: p.tf,
        candleCount: p.candles.length,
        startSec: p.firstSec,
        endSec: p.lastSec,
        htfLabel: p.htfLabels.length > 0 ? p.htfLabels.join(", ") : "none",
        fundingCount: fundingRates.length,
        metrics: fullRun.metrics,
        setups: fullRun.setups,
        rolling,
      });

      for (const s of fullRun.setups) {
        allFullAnnotated.push({ setup: s, symbol });
      }
      if (rolling) {
        const symSetups = oosSetupsPerSymbol.get(symbol) ?? [];
        for (const s of rolling.pooledOosSetups) {
          allRollingOosAnnotated.push({ setup: s, symbol });
          symSetups.push(s);
        }
        oosTradesPerSymbol[symbol] =
          (oosTradesPerSymbol[symbol] ?? 0) +
          rolling.pooledOosMetrics.totalTrades;
      }

      const wf = evaluateWalkForwardComparisonMatrix(
        symbol,
        p.tf,
        p.candles,
        p.htfSeries,
        [{ label: profileSpec.label, params: pairParams }],
        profileSpec.config,
        undefined,
        { fundingRates }
      );
      wfRows.push(...wf);
    }
  }

  const pooledFullBase = evaluatePooledAnnotated(
    allFullAnnotated,
    fundingBySymbol,
    { costMultiplier: 1, fundingCostEnabled: false }
  );
  const pooledFullFunding = evaluatePooledAnnotated(
    allFullAnnotated,
    fundingBySymbol,
    { costMultiplier: 1, fundingCostEnabled: true }
  );
  const pooledFullStress = evaluatePooledAnnotated(
    allFullAnnotated,
    fundingBySymbol,
    { costMultiplier: 1.5, fundingCostEnabled: false }
  );
  const pooledFullStressFunding = evaluatePooledAnnotated(
    allFullAnnotated,
    fundingBySymbol,
    { costMultiplier: 1.5, fundingCostEnabled: true }
  );

  const pooledRollingOosBase = evaluatePooledAnnotated(
    allRollingOosAnnotated,
    fundingBySymbol,
    { costMultiplier: 1, fundingCostEnabled: false }
  );
  const pooledRollingOosFunding = evaluatePooledAnnotated(
    allRollingOosAnnotated,
    fundingBySymbol,
    { costMultiplier: 1, fundingCostEnabled: true }
  );
  const pooledRollingOosStress = evaluatePooledAnnotated(
    allRollingOosAnnotated,
    fundingBySymbol,
    { costMultiplier: 1.5, fundingCostEnabled: false }
  );
  const pooledRollingOosStressFunding = evaluatePooledAnnotated(
    allRollingOosAnnotated,
    fundingBySymbol,
    { costMultiplier: 1.5, fundingCostEnabled: true }
  );

  const oosTotalRPerSymbol: Record<string, number> = {};
  for (const symbol of opts.symbols) {
    const symSetups = oosSetupsPerSymbol.get(symbol) ?? [];
    const symFunding = fundingBySymbol.get(symbol) ?? [];
    const symMetrics = evaluateSetupsMetrics(symSetups, {
      symbol,
      feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
      slippageRatePerSide: getDefaultSlippageForSymbol(symbol),
      stopSlippageMultiplier: DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
      costMultiplier: 1,
      fundingCostEnabled: true,
      fundingRates: symFunding,
    }).metrics;
    oosTotalRPerSymbol[symbol] = symMetrics.totalR;
  }

  let totalRollingWindows = 0;
  let positiveRollingWindows = 0;
  for (const r of fullRows) {
    if (r.rolling) {
      totalRollingWindows += r.rolling.totalWindows;
      positiveRollingWindows += r.rolling.positiveWindows;
    }
  }

  const criteriaChecks = evaluateProposalCriteria({
    pooledOosMetrics: pooledRollingOosFunding,
    stressedOosMetrics: pooledRollingOosStressFunding,
    oosTradesPerSymbol,
    oosTotalRPerSymbol,
    positiveWindows: positiveRollingWindows,
    totalWindows: totalRollingWindows,
  });

  const pooledWf = aggregateMatrixRows(wfRows)[0];

  const lines: string[] = [
    `# Baseline Backtest Report — \`${opts.profile}\``,
    "",
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Profile:** \`${profileSpec.name}\` (${profileSpec.label})`,
    `- **Config Hash (SHA-256):** \`${configHash}\``,
    `- **Git Commit:** \`${commitHash}\``,
    `- **Symbols:** ${opts.symbols.join(", ")}`,
    `- **Timeframes:** ${opts.timeframes.join(", ")}`,
    `- **Target Candles / Pair:** ${String(opts.candles)}`,
    `- **Execution Realism:** Stops gapped through at open fill at worse of \`stopLoss\` and \`candle.open\`; TP trade-through pad \`${String(profileSpec.config.setupTpTradeThroughAtr)} ATR\` (\`0\` = touch fill); open TP1 runners kept separate from closed wins.`,
    `- **Cost Model:** ${(DEFAULT_FEE_RATE_PER_SIDE * 100).toFixed(2)}% fee/side; ${(DEFAULT_SLIPPAGE_RATE_PER_SIDE * 100).toFixed(2)}% major (BTC/ETH) / ${(DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE * 100).toFixed(2)}% alt slippage; ${String(DEFAULT_STOP_SLIPPAGE_MULTIPLIER)}x slippage on stop exits; historical Binance USDT-M funding evaluated alongside base costs and 1.5x cost stress.`,
    "",
    "## Data Ranges",
    "",
    "| Symbol | TF | Candles | Start (UTC) | End (UTC) | HTF Series | Funding Pts |",
    "| --- | --- | ---: | --- | --- | --- | ---: |",
  ];

  for (const r of fullRows) {
    lines.push(
      `| ${r.symbol} | ${r.tf} | ${String(r.candleCount)} | ${fmtUtc(r.startSec)} | ${fmtUtc(r.endSec)} | ${r.htfLabel} | ${String(r.fundingCount)} |`
    );
  }

  lines.push(
    "",
    "## Full-History Backtest Metrics (Base Symbol-Class & Stop Costs)",
    "",
    "| Symbol | TF | Closed | W / L | Open TP1 | Win Rate | Net Exp | Profit Factor | Max DD | Avg Win / Loss | Lose Streak | Top-5 Share | Total R |",
    "| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |"
  );

  for (const r of fullRows) {
    const m = r.metrics;
    lines.push(
      `| ${r.symbol} | ${r.tf} | ${String(m.totalTrades)} | ${String(m.wins)}/${String(m.losses)} | ${String(m.openTp1Runners)} | ${fmtPct(m.winRate)} | ${fmtR(m.expectancy)} | ${formatProfitFactor(m.profitFactor, m.totalTrades)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.avgWinR)} / ${fmtR(m.avgLossR)} | ${String(m.longestLosingStreak)} | ${fmtPct(m.top5ShareOfProfit)} | ${fmtR(m.totalR)} |`
    );
  }

  lines.push(
    `| **POOLED** | **ALL** | **${String(pooledFullBase.totalTrades)}** | **${String(pooledFullBase.wins)}/${String(pooledFullBase.losses)}** | **${String(pooledFullBase.openTp1Runners)}** | **${fmtPct(pooledFullBase.winRate)}** | **${fmtR(pooledFullBase.expectancy)}** | **${formatProfitFactor(pooledFullBase.profitFactor, pooledFullBase.totalTrades)}** | **${pooledFullBase.maxDrawdown.toFixed(2)}R** | **${fmtR(pooledFullBase.avgWinR)} / ${fmtR(pooledFullBase.avgLossR)}** | **${String(pooledFullBase.longestLosingStreak)}** | **${fmtPct(pooledFullBase.top5ShareOfProfit)}** | **${fmtR(pooledFullBase.totalR)}** |`
  );

  lines.push(
    "",
    "## Cost Stress & Historical Funding Sensitivity (Pooled)",
    "",
    "| Scope | Scenario | Trades | Win Rate | Net Exp | Profit Factor | Max DD | Total R |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| Full History | Base Costs (1.0x, No Funding) | ${String(pooledFullBase.totalTrades)} | ${fmtPct(pooledFullBase.winRate)} | ${fmtR(pooledFullBase.expectancy)} | ${formatProfitFactor(pooledFullBase.profitFactor, pooledFullBase.totalTrades)} | ${pooledFullBase.maxDrawdown.toFixed(2)}R | ${fmtR(pooledFullBase.totalR)} |`,
    `| Full History | + Historical Funding (1.0x) | ${String(pooledFullFunding.totalTrades)} | ${fmtPct(pooledFullFunding.winRate)} | ${fmtR(pooledFullFunding.expectancy)} | ${formatProfitFactor(pooledFullFunding.profitFactor, pooledFullFunding.totalTrades)} | ${pooledFullFunding.maxDrawdown.toFixed(2)}R | ${fmtR(pooledFullFunding.totalR)} |`,
    `| Full History | Cost Stress 1.5x (No Funding) | ${String(pooledFullStress.totalTrades)} | ${fmtPct(pooledFullStress.winRate)} | ${fmtR(pooledFullStress.expectancy)} | ${formatProfitFactor(pooledFullStress.profitFactor, pooledFullStress.totalTrades)} | ${pooledFullStress.maxDrawdown.toFixed(2)}R | ${fmtR(pooledFullStress.totalR)} |`,
    `| Full History | Cost Stress 1.5x + Funding | ${String(pooledFullStressFunding.totalTrades)} | ${fmtPct(pooledFullStressFunding.winRate)} | ${fmtR(pooledFullStressFunding.expectancy)} | ${formatProfitFactor(pooledFullStressFunding.profitFactor, pooledFullStressFunding.totalTrades)} | ${pooledFullStressFunding.maxDrawdown.toFixed(2)}R | ${fmtR(pooledFullStressFunding.totalR)} |`,
    `| Rolling OOS (6W) | Base Costs (1.0x, No Funding) | ${String(pooledRollingOosBase.totalTrades)} | ${fmtPct(pooledRollingOosBase.winRate)} | ${fmtR(pooledRollingOosBase.expectancy)} | ${formatProfitFactor(pooledRollingOosBase.profitFactor, pooledRollingOosBase.totalTrades)} | ${pooledRollingOosBase.maxDrawdown.toFixed(2)}R | ${fmtR(pooledRollingOosBase.totalR)} |`,
    `| Rolling OOS (6W) | + Historical Funding (1.0x) | ${String(pooledRollingOosFunding.totalTrades)} | ${fmtPct(pooledRollingOosFunding.winRate)} | ${fmtR(pooledRollingOosFunding.expectancy)} | ${formatProfitFactor(pooledRollingOosFunding.profitFactor, pooledRollingOosFunding.totalTrades)} | ${pooledRollingOosFunding.maxDrawdown.toFixed(2)}R | ${fmtR(pooledRollingOosFunding.totalR)} |`,
    `| Rolling OOS (6W) | Cost Stress 1.5x (No Funding) | ${String(pooledRollingOosStress.totalTrades)} | ${fmtPct(pooledRollingOosStress.winRate)} | ${fmtR(pooledRollingOosStress.expectancy)} | ${formatProfitFactor(pooledRollingOosStress.profitFactor, pooledRollingOosStress.totalTrades)} | ${pooledRollingOosStress.maxDrawdown.toFixed(2)}R | ${fmtR(pooledRollingOosStress.totalR)} |`,
    `| Rolling OOS (6W) | Cost Stress 1.5x + Funding | ${String(pooledRollingOosStressFunding.totalTrades)} | ${fmtPct(pooledRollingOosStressFunding.winRate)} | ${fmtR(pooledRollingOosStressFunding.expectancy)} | ${formatProfitFactor(pooledRollingOosStressFunding.profitFactor, pooledRollingOosStressFunding.totalTrades)} | ${pooledRollingOosStressFunding.maxDrawdown.toFixed(2)}R | ${fmtR(pooledRollingOosStressFunding.totalR)} |`
  );

  lines.push(
    "",
    "## Direction Breakdown (Full-History Pooled + Historical Funding)",
    "",
    "| Direction | Trades | Wins | Losses | Win Rate | Net Exp | Profit Factor | Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const dir of ["long", "short"] as const) {
    const d = pooledFullFunding.byDirection[dir];
    lines.push(
      `| ${dir.toUpperCase()} | ${String(d.trades)} | ${String(d.wins)} | ${String(d.losses)} | ${fmtPct(d.winRate)} | ${fmtR(d.avgR)} | ${formatProfitFactor(d.profitFactor, d.trades)} | ${fmtR(d.totalR)} |`
    );
  }

  lines.push(
    "",
    "## Rolling Walk-Forward (6 Sliding Windows per Pair · 40% Train / Disjoint 10% OOS Test Slices)",
    "",
    "| Symbol | TF | Pos Windows | Train Trades (Sum) | OOS Trades | OOS WR | OOS Net Exp | OOS PF | OOS Max DD | OOS Total R |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of fullRows) {
    if (!r.rolling) continue;
    const trainSum = r.rolling.windows.reduce(
      (acc, w) => acc + w.trainMetrics.totalTrades,
      0
    );
    const oos = r.rolling.pooledOosMetrics;
    lines.push(
      `| ${r.symbol} | ${r.tf} | ${String(r.rolling.positiveWindows)}/${String(r.rolling.totalWindows)} (${fmtPct(r.rolling.positiveWindowPct)}) | ${String(trainSum)} | ${String(oos.totalTrades)} | ${fmtPct(oos.winRate)} | ${fmtR(oos.expectancy)} | ${formatProfitFactor(oos.profitFactor, oos.totalTrades)} | ${oos.maxDrawdown.toFixed(2)}R | ${fmtR(oos.totalR)} |`
    );
  }
  lines.push(
    `| **POOLED (No Funding)** | **ALL** | **${String(positiveRollingWindows)}/${String(totalRollingWindows)} (${totalRollingWindows > 0 ? fmtPct(positiveRollingWindows / totalRollingWindows) : "0.0%"})** | — | **${String(pooledRollingOosBase.totalTrades)}** | **${fmtPct(pooledRollingOosBase.winRate)}** | **${fmtR(pooledRollingOosBase.expectancy)}** | **${formatProfitFactor(pooledRollingOosBase.profitFactor, pooledRollingOosBase.totalTrades)}** | **${pooledRollingOosBase.maxDrawdown.toFixed(2)}R** | **${fmtR(pooledRollingOosBase.totalR)}** |`
  );

  lines.push(
    "",
    "## Single 70% Train / 30% Test Split (For Continuity Comparison)",
    "",
    "| Symbol | TF | Train Trades | Train WR | Train Net Exp | Train PF | Test Trades | Test WR | Test Net Exp | Test PF | Test Pass (>=50 trades) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  );

  for (const r of wfRows) {
    lines.push(
      `| ${r.symbol} | ${r.timeframe} | ${String(r.train.totalTrades)} | ${fmtPct(r.train.winRate)} | ${fmtR(r.train.expectancy)} | ${formatProfitFactor(r.train.profitFactor, r.train.totalTrades)} | ${String(r.test.totalTrades)} | ${fmtPct(r.test.winRate)} | ${fmtR(r.test.expectancy)} | ${formatProfitFactor(r.test.profitFactor, r.test.totalTrades)} | ${r.remainsProfitable ? "YES" : "NO"} |`
    );
  }
  if (pooledWf) {
    const pfPass =
      pooledWf.testProfitFactor === null || pooledWf.testProfitFactor > 1;
    const pass =
      pooledWf.testTrades >= 50 && pfPass && pooledWf.testAvgR > 0;
    lines.push(
      `| **POOLED** | **ALL** | **${String(pooledWf.trainTrades)}** | **${fmtPct(pooledWf.trainWinRate)}** | **${fmtR(pooledWf.trainAvgR)}** | **${formatProfitFactor(pooledWf.trainProfitFactor, pooledWf.trainTrades)}** | **${String(pooledWf.testTrades)}** | **${fmtPct(pooledWf.testWinRate)}** | **${fmtR(pooledWf.testAvgR)}** | **${formatProfitFactor(pooledWf.testProfitFactor, pooledWf.testTrades)}** | **${pass ? "YES" : "NO"}** |`
    );
  }

  lines.push(
    "",
    "## Per-Month Results (Full-History Pooled + Historical Funding)",
    "",
    "| Month (UTC) | Trades | Wins | Losses | Win Rate | Net Exp | Profit Factor | Max DD | Total R |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );
  for (const mRow of pooledFullFunding.byMonth) {
    lines.push(
      `| ${mRow.month} | ${String(mRow.trades)} | ${String(mRow.wins)} | ${String(mRow.losses)} | ${fmtPct(mRow.winRate)} | ${fmtR(mRow.avgR)} | ${formatProfitFactor(mRow.profitFactor, mRow.trades)} | ${mRow.maxDrawdown.toFixed(2)}R | ${fmtR(mRow.totalR)} |`
    );
  }

  lines.push(
    "",
    "## Section 4.5 Proposal Criteria Pass/Fail (Evaluated on Rolling OOS + Funding)",
    "",
    "| Criterion | Proposal Threshold | Actual | Status |",
    "| --- | --- | --- | --- |"
  );
  for (const check of criteriaChecks) {
    lines.push(
      `| ${check.criterion} | ${check.threshold} | ${check.actual} | **${check.passed ? "PASS" : "FAIL"}** |`
    );
  }

  lines.push(
    "",
    "## Profile Strategy Parameters",
    "",
    "```json",
    JSON.stringify(
      {
        setupStrictMode: profileSpec.config.setupStrictMode,
        setupExitMode: profileSpec.config.setupExitMode,
        triggerLookbackBars: profileSpec.config.triggerLookbackBars,
        setupHtfMode: profileSpec.config.setupHtfMode,
        setupEntryMode: profileSpec.config.setupEntryMode,
        setupMinRr: profileSpec.config.setupMinRr,
        setupSlAtrBuffer: profileSpec.config.setupSlAtrBuffer,
        setupMaxRiskAtr: profileSpec.config.setupMaxRiskAtr,
        setupMinRiskPct: profileSpec.config.setupMinRiskPct,
        setupMinScore: profileSpec.config.setupMinScore,
        setupRequireRejectionBody: profileSpec.config.setupRequireRejectionBody,
        setupDcaEnabled: profileSpec.config.setupDcaEnabled,
        setupShockGuard: profileSpec.config.setupShockGuard,
        setupUseHybridConfluence: profileSpec.config.setupUseHybridConfluence,
        setupTwoZoneSplit: profileSpec.config.setupTwoZoneSplit,
        setupFvgMaxMitigationPct: profileSpec.config.setupFvgMaxMitigationPct,
        setupTpTradeThroughAtr: profileSpec.config.setupTpTradeThroughAtr,
        setupTpTradeThroughTick: profileSpec.config.setupTpTradeThroughTick,
        setupMaxConcurrentTrades: profileSpec.config.setupMaxConcurrentTrades,
        obUseWick: profileSpec.config.obUseWick,
        obInvalidateMode: profileSpec.config.obInvalidateMode,
      },
      null,
      2
    ),
    "```",
    ""
  );

  fs.mkdirSync(path.dirname(reportAbsPath), { recursive: true });
  fs.writeFileSync(reportAbsPath, lines.join("\n"), "utf8");
  console.log(`[backtest] wrote report to ${reportRelPath}`);
}

main().catch((err: unknown) => {
  console.error("[backtest] failed:", err);
  process.exitCode = 1;
});
