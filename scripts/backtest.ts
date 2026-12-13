import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import {
  aggregateMatrixRows,
  computeConfigHash,
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_HTF_MAPPING,
  DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  evaluateSetupsMetrics,
  evaluateWalkForwardComparisonMatrix,
  getStrategyProfile,
  isStrategyProfileName,
  isTimeframe,
  runBacktest,
  TIMEFRAME_SECONDS,
  type BacktestMetrics,
  type BacktestParams,
  type Candle,
  type EngineConfig,
  type HtfCandleSeriesInput,
  type MatrixComparisonRow,
  type StrategyProfileName,
  type Timeframe,
  type TradeSetup,
} from "../packages/engine/src/index.js";

const BINANCE_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines";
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

function readCachedCandles(cachePath: string): Candle[] | null {
  try {
    if (!fs.existsSync(cachePath)) return null;
    const raw = fs.readFileSync(cachePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed as Candle[];
  } catch {
    return null;
  }
}

function writeCachedCandles(cachePath: string, candles: readonly Candle[]): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(candles));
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
    const cached = readCachedCandles(cachePath);
    if (cached && cached.length >= Math.min(targetCount, 200)) {
      return { candles: cached, fromCache: true };
    }
  }
  const candles = await fetchPaginatedKlines(symbol, tf, targetCount);
  writeCachedCandles(cachePath, candles);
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
    const cached = readCachedCandles(cachePath);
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
  writeCachedCandles(cachePath, candles);
  return { candles, fromCache: false };
}

function configToBacktestParams(cfg: EngineConfig): BacktestParams {
  return {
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
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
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

function fmtPf(pf: number): string {
  if (!Number.isFinite(pf)) return "∞";
  return pf.toFixed(2);
}

function fmtR(r: number): string {
  return r >= 0 ? `+${r.toFixed(2)}R` : `${r.toFixed(2)}R`;
}

interface FullPairRow {
  readonly symbol: string;
  readonly tf: Timeframe;
  readonly candleCount: number;
  readonly startSec: number | undefined;
  readonly endSec: number | undefined;
  readonly htfLabel: string;
  readonly metrics: BacktestMetrics;
  readonly setups: readonly TradeSetup[];
}

function poolMetrics(rows: readonly FullPairRow[]): BacktestMetrics {
  const allSetups = rows.flatMap((r) => r.setups);
  return evaluateSetupsMetrics(allSetups, {
    feeRatePerSide: DEFAULT_FEE_RATE_PER_SIDE,
    slippageRatePerSide: DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  }).metrics;
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const repoRoot = path.resolve(import.meta.dirname, "..");
  const cacheDir = path.join(repoRoot, ".cache", "backtest");
  const profileSpec = getStrategyProfile(opts.profile);
  const configHash = computeConfigHash(profileSpec.config);
  const commitHash = getGitCommitHash(repoRoot);
  const params = configToBacktestParams(profileSpec.config);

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

  for (const symbol of opts.symbols) {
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

      const fullRun = runBacktest(
        candles,
        params,
        profileSpec.config,
        undefined,
        htfSeries
      );
      fullRows.push({
        symbol,
        tf,
        candleCount: candles.length,
        startSec: firstSec,
        endSec: lastSec,
        htfLabel: htfLabels.length > 0 ? htfLabels.join(", ") : "none",
        metrics: fullRun.metrics,
        setups: fullRun.setups,
      });

      const wf = evaluateWalkForwardComparisonMatrix(
        symbol,
        tf,
        candles,
        htfSeries,
        [{ label: profileSpec.label, params }],
        profileSpec.config
      );
      wfRows.push(...wf);
    }
  }

  const pooledFull = poolMetrics(fullRows);
  const pooledWf = aggregateMatrixRows(wfRows)[0];

  const roundTripPct =
    2 * (DEFAULT_FEE_RATE_PER_SIDE + DEFAULT_SLIPPAGE_RATE_PER_SIDE) * 100;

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
    `- **Assumed Costs:** ${(DEFAULT_FEE_RATE_PER_SIDE * 100).toFixed(2)}% fee/side + ${(DEFAULT_SLIPPAGE_RATE_PER_SIDE * 100).toFixed(2)}% slippage/side (${roundTripPct.toFixed(2)}% round-trip deducted in R)`,
    "",
    "## Data Ranges",
    "",
    "| Symbol | TF | Candles | Start (UTC) | End (UTC) | HTF Series |",
    "| --- | --- | ---: | --- | --- | --- |",
  ];

  for (const r of fullRows) {
    lines.push(
      `| ${r.symbol} | ${r.tf} | ${String(r.candleCount)} | ${fmtUtc(r.startSec)} | ${fmtUtc(r.endSec)} | ${r.htfLabel} |`
    );
  }

  lines.push(
    "",
    "## Full-History Backtest Metrics (Net After Costs)",
    "",
    "| Symbol | TF | Trades | Wins | Losses | Win Rate | Total R | Avg R | Profit Factor | Max DD | Expectancy |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
  );

  for (const r of fullRows) {
    const m = r.metrics;
    lines.push(
      `| ${r.symbol} | ${r.tf} | ${String(m.totalTrades)} | ${String(m.wins)} | ${String(m.losses)} | ${fmtPct(m.winRate)} | ${fmtR(m.totalR)} | ${fmtR(m.avgR)} | ${fmtPf(m.profitFactor)} | ${m.maxDrawdown.toFixed(2)}R | ${fmtR(m.expectancy)} |`
    );
  }

  lines.push(
    `| **POOLED** | **ALL** | **${String(pooledFull.totalTrades)}** | **${String(pooledFull.wins)}** | **${String(pooledFull.losses)}** | **${fmtPct(pooledFull.winRate)}** | **${fmtR(pooledFull.totalR)}** | **${fmtR(pooledFull.avgR)}** | **${fmtPf(pooledFull.profitFactor)}** | **${pooledFull.maxDrawdown.toFixed(2)}R** | **${fmtR(pooledFull.expectancy)}** |`
  );

  lines.push(
    "",
    "## Walk-Forward Validation (70% Train / 30% Out-of-Sample Test)",
    "",
    "| Symbol | TF | Train Trades | Train WR | Train Total R | Train Avg R | Train PF | Test Trades | Test WR | Test Total R | Test Avg R | Test PF | Test Pass |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  );

  for (const r of wfRows) {
    lines.push(
      `| ${r.symbol} | ${r.timeframe} | ${String(r.train.totalTrades)} | ${fmtPct(r.train.winRate)} | ${fmtR(r.train.totalR)} | ${fmtR(r.train.avgR)} | ${fmtPf(r.train.profitFactor)} | ${String(r.test.totalTrades)} | ${fmtPct(r.test.winRate)} | ${fmtR(r.test.totalR)} | ${fmtR(r.test.avgR)} | ${fmtPf(r.test.profitFactor)} | ${r.remainsProfitable ? "YES" : "NO"} |`
    );
  }

  if (pooledWf) {
    const pass =
      pooledWf.testTrades > 0 &&
      pooledWf.testProfitFactor > 1 &&
      pooledWf.testAvgR > 0;
    lines.push(
      `| **POOLED** | **ALL** | **${String(pooledWf.trainTrades)}** | **${fmtPct(pooledWf.trainWinRate)}** | **${fmtR(pooledWf.trainTotalR)}** | **${fmtR(pooledWf.trainAvgR)}** | **${fmtPf(pooledWf.trainProfitFactor)}** | **${String(pooledWf.testTrades)}** | **${fmtPct(pooledWf.testWinRate)}** | **${fmtR(pooledWf.testTotalR)}** | **${fmtR(pooledWf.testAvgR)}** | **${fmtPf(pooledWf.testProfitFactor)}** | **${pass ? "YES" : "NO"}** |`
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
