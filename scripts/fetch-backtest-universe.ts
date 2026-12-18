import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  TIMEFRAME_SECONDS,
  validateCandleSeriesQuality,
  type Candle,
  type HistoricalFundingRate,
  type Timeframe,
} from "../packages/engine/src/index.js";
import {
  HTF_UNIVERSE_TFS,
  PRIMARY_UNIVERSE_TFS,
  hasCompleteCachedSymbol,
  isCachedCandleRecord,
  isCachedFundingRecord,
  parseBinanceFundingPayload,
  parseBinanceKlinesPayload,
  parseFetchCliArgs,
  readValidatedCacheArray,
} from "./researchUtils.js";

const BINANCE_FAPI_KLINES = "https://fapi.binance.com/fapi/v1/klines";
const BINANCE_FAPI_FUNDING = "https://fapi.binance.com/fapi/v1/fundingRate";
const MAX_KLINES_BATCH = 1500;
const DEFAULT_PACE_MS = 120;
const SYMBOL_PACE_MS = 350;

interface SymbolFetchSummary {
  readonly symbol: string;
  readonly status: "fetched" | "skipped_cached" | "skipped_max_new" | "failed";
  readonly counts: {
    readonly tf15m: number;
    readonly tf1h: number;
    readonly tf4h: number;
    readonly htf4h: number;
    readonly htf1d: number;
    readonly funding: number;
  };
  readonly qualitySummary: string;
  readonly error?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function writeJsonCache(cachePath: string, data: readonly unknown[]): void {
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const tmpPath = `${cachePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), "utf8");
  fs.renameSync(tmpPath, cachePath);
}

async function fetchJsonWithRetry(
  url: string,
  retries = 4,
  baseDelayMs = 1000
): Promise<unknown> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        return await resp.json();
      }
      const retryable =
        resp.status === 429 ||
        resp.status === 418 ||
        (resp.status >= 500 && resp.status < 600);
      if (!retryable || attempt === retries) {
        throw new Error(`HTTP ${String(resp.status)} for ${url}`);
      }
      const retryAfterHeader = resp.headers.get("retry-after");
      const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : Number.NaN;
      const backoffMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? retryAfterSec * 1000
          : baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      console.warn(
        `[fetch-universe] Rate/transient HTTP ${String(resp.status)}, retrying in ${String(backoffMs)}ms (attempt ${String(attempt + 1)}/${String(retries)})...`
      );
      await sleep(backoffMs);
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === retries) break;
      const backoffMs =
        baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      console.warn(
        `[fetch-universe] Network error (${lastError.message}), retrying in ${String(backoffMs)}ms...`
      );
      await sleep(backoffMs);
    }
  }
  throw lastError ?? new Error(`Failed after retries: ${url}`);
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
  const maxRequests = Math.ceil(targetCount / MAX_KLINES_BATCH) + 5;

  for (let req = 0; req < maxRequests; req++) {
    const remaining = targetCount - byTime.size;
    if (remaining <= 0) break;

    const batchLimit =
      startTimeMs !== undefined
        ? MAX_KLINES_BATCH
        : Math.min(MAX_KLINES_BATCH, remaining);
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
    const payload = await fetchJsonWithRetry(url);
    const rawCount = Array.isArray(payload) ? payload.length : 0;
    const batch = parseBinanceKlinesPayload(payload, Date.now());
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
    await sleep(DEFAULT_PACE_MS);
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

  for (let req = 0; req < 20; req++) {
    const params = new URLSearchParams({
      symbol,
      startTime: String(cursorStartMs),
      endTime: String(safeEndMs),
      limit: "1000",
    });
    const url = `${BINANCE_FAPI_FUNDING}?${params.toString()}`;
    const payload = await fetchJsonWithRetry(url);
    const batch = parseBinanceFundingPayload(payload);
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
    await sleep(DEFAULT_PACE_MS);
  }

  return [...byTime.values()].sort((a, b) => a.fundingTime - b.fundingTime);
}

async function ensurePrimarySeries(
  cacheDir: string,
  symbol: string,
  tf: Timeframe,
  targetCandles: number,
  force: boolean
): Promise<{ readonly candles: Candle[]; readonly fromCache: boolean }> {
  const filePath = path.join(
    cacheDir,
    `${symbol}_${tf}_${String(targetCandles)}.json`
  );
  if (!force) {
    const cached = readValidatedCacheArray(
      filePath,
      isCachedCandleRecord,
      Math.min(targetCandles, 200)
    );
    if (cached) {
      return { candles: cached, fromCache: true };
    }
  }
  const candles = await fetchPaginatedKlines(symbol, tf, targetCandles);
  writeJsonCache(filePath, candles);
  return { candles, fromCache: false };
}

async function ensureHtfSeries(
  cacheDir: string,
  symbol: string,
  htf: Timeframe,
  requiredStartMs: number,
  requiredEndMs: number,
  targetMax: number,
  force: boolean
): Promise<Candle[]> {
  const filePath = path.join(cacheDir, `${symbol}_${htf}_htf.json`);
  const tolMs = TIMEFRAME_SECONDS[htf] * 2000;
  if (!force) {
    const cached = readValidatedCacheArray(filePath, isCachedCandleRecord, 20);
    if (cached && cached.length > 0) {
      const firstMs = (cached[0]?.time ?? Infinity) * 1000;
      const lastMs = (cached[cached.length - 1]?.time ?? -Infinity) * 1000;
      if (
        firstMs <= requiredStartMs + tolMs &&
        lastMs >= requiredEndMs - tolMs
      ) {
        return cached;
      }
    }
  }
  const fetched = await fetchPaginatedKlines(
    symbol,
    htf,
    targetMax,
    requiredStartMs,
    requiredEndMs
  );
  writeJsonCache(filePath, fetched);
  return fetched;
}

async function ensureFundingSeries(
  cacheDir: string,
  symbol: string,
  requiredStartMs: number,
  requiredEndMs: number,
  force: boolean
): Promise<HistoricalFundingRate[]> {
  const filePath = path.join(cacheDir, `${symbol}_funding.json`);
  const tolMs = 72 * 3600 * 1000;
  if (!force) {
    const cached = readValidatedCacheArray(filePath, isCachedFundingRecord, 10);
    if (cached && cached.length > 0) {
      const firstMs = (cached[0]?.fundingTime ?? Infinity) * 1000;
      const lastMs = (cached[cached.length - 1]?.fundingTime ?? -Infinity) * 1000;
      if (
        firstMs <= requiredStartMs + tolMs &&
        lastMs >= requiredEndMs - tolMs
      ) {
        return cached;
      }
    }
  }
  const rates = await fetchPaginatedFunding(symbol, requiredStartMs, requiredEndMs);
  writeJsonCache(filePath, rates);
  return rates;
}

async function main(): Promise<void> {
  const opts = parseFetchCliArgs(process.argv.slice(2));
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const rootDir = path.resolve(scriptDir, "..");
  const cacheDir = opts.cacheDir
    ? path.resolve(opts.cacheDir)
    : path.join(rootDir, ".cache", "backtest");

  fs.mkdirSync(cacheDir, { recursive: true });
  console.log(
    `[fetch-universe] Cache dir: ${cacheDir} | Symbols: ${String(opts.symbols.length)} | Target candles: ${String(opts.candles)} | Force: ${String(opts.force)}${opts.maxNew !== null ? ` | Max new: ${String(opts.maxNew)}` : ""}`
  );

  const summaries: SymbolFetchSummary[] = [];
  let fetchedNewSymbols = 0;

  for (const symbol of opts.symbols) {
    const alreadyComplete =
      !opts.force && hasCompleteCachedSymbol(cacheDir, symbol, opts.candles);

    if (alreadyComplete) {
      const c15 = readValidatedCacheArray(
        path.join(cacheDir, `${symbol}_15m_${String(opts.candles)}.json`),
        isCachedCandleRecord
      );
      const c1h = readValidatedCacheArray(
        path.join(cacheDir, `${symbol}_1h_${String(opts.candles)}.json`),
        isCachedCandleRecord
      );
      const c4h = readValidatedCacheArray(
        path.join(cacheDir, `${symbol}_4h_${String(opts.candles)}.json`),
        isCachedCandleRecord
      );
      const h4 = readValidatedCacheArray(
        path.join(cacheDir, `${symbol}_4h_htf.json`),
        isCachedCandleRecord
      );
      const h1d = readValidatedCacheArray(
        path.join(cacheDir, `${symbol}_1d_htf.json`),
        isCachedCandleRecord
      );
      const fund = readValidatedCacheArray(
        path.join(cacheDir, `${symbol}_funding.json`),
        isCachedFundingRecord
      );

      if (c15 && c1h && c4h && h4 && h1d && fund) {
        console.log(
          `[SKIP] ${symbol} already cached & valid (${String(c15.length)}/${String(c1h.length)}/${String(c4h.length)} bars, ${String(fund.length)} funding)`
        );
        summaries.push({
          symbol,
          status: "skipped_cached",
          counts: {
            tf15m: c15.length,
            tf1h: c1h.length,
            tf4h: c4h.length,
            htf4h: h4.length,
            htf1d: h1d.length,
            funding: fund.length,
          },
          qualitySummary: "cached",
        });
        continue;
      }
    }

    if (opts.maxNew !== null && fetchedNewSymbols >= opts.maxNew) {
      console.log(
        `[LIMIT] Skipping ${symbol} (--max-new=${String(opts.maxNew)} reached)`
      );
      summaries.push({
        symbol,
        status: "skipped_max_new",
        counts: { tf15m: 0, tf1h: 0, tf4h: 0, htf4h: 0, htf1d: 0, funding: 0 },
        qualitySummary: "skipped (--max-new)",
      });
      continue;
    }

    console.log(`[FETCH] ${symbol} starting...`);
    try {
      const primaryByTf = new Map<Timeframe, Candle[]>();
      const qualityNotes: string[] = [];

      for (const tf of PRIMARY_UNIVERSE_TFS) {
        const res = await ensurePrimarySeries(
          cacheDir,
          symbol,
          tf,
          opts.candles,
          opts.force
        );
        primaryByTf.set(tf, res.candles);
        const q = validateCandleSeriesQuality(res.candles, {
          minBars: Math.min(2000, opts.candles),
        });
        if (!q.valid) {
          qualityNotes.push(
            `${tf}:gaps=${String(q.gapCount)},flat=${String(q.haltedOrFlat)},short=${String(q.insufficientHistory)}`
          );
        }
        await sleep(DEFAULT_PACE_MS);
      }

      const c15m = primaryByTf.get("15m") ?? [];
      const c1h = primaryByTf.get("1h") ?? [];
      const c4h = primaryByTf.get("4h") ?? [];

      const ltfStarts = [c15m[0]?.time, c1h[0]?.time].filter(
        (t): t is number => typeof t === "number" && Number.isFinite(t)
      );
      const allStarts = [c15m[0]?.time, c1h[0]?.time, c4h[0]?.time].filter(
        (t): t is number => typeof t === "number" && Number.isFinite(t)
      );
      const allEnds = [
        c15m[c15m.length - 1]?.time,
        c1h[c1h.length - 1]?.time,
        c4h[c4h.length - 1]?.time,
      ].filter((t): t is number => typeof t === "number" && Number.isFinite(t));

      const minLtfStartMs =
        ltfStarts.length > 0
          ? Math.min(...ltfStarts) * 1000 - 20 * 14400 * 1000
          : Date.now() - 365 * 86400 * 1000;
      const minAllStartMs =
        allStarts.length > 0
          ? Math.min(...allStarts) * 1000
          : Date.now() - 365 * 86400 * 1000;
      const maxAllEndMs =
        allEnds.length > 0 ? Math.max(...allEnds) * 1000 : Date.now();

      const htf4h = await ensureHtfSeries(
        cacheDir,
        symbol,
        HTF_UNIVERSE_TFS[0] ?? "4h",
        minLtfStartMs,
        maxAllEndMs,
        8000,
        opts.force
      );
      await sleep(DEFAULT_PACE_MS);

      const htf1d = await ensureHtfSeries(
        cacheDir,
        symbol,
        HTF_UNIVERSE_TFS[1] ?? "1d",
        minAllStartMs - 20 * 86400 * 1000,
        maxAllEndMs,
        5000,
        opts.force
      );
      await sleep(DEFAULT_PACE_MS);

      const funding = await ensureFundingSeries(
        cacheDir,
        symbol,
        minAllStartMs - 30 * 86400 * 1000,
        maxAllEndMs,
        opts.force
      );

      fetchedNewSymbols += 1;
      const qualitySummary =
        qualityNotes.length === 0 ? "PASS" : qualityNotes.join("; ");
      console.log(
        `[DONE] ${symbol}: 15m=${String(c15m.length)} 1h=${String(c1h.length)} 4h=${String(c4h.length)} | 4h_htf=${String(htf4h.length)} 1d_htf=${String(htf1d.length)} | funding=${String(funding.length)} | quality=${qualitySummary}`
      );
      summaries.push({
        symbol,
        status: "fetched",
        counts: {
          tf15m: c15m.length,
          tf1h: c1h.length,
          tf4h: c4h.length,
          htf4h: htf4h.length,
          htf1d: htf1d.length,
          funding: funding.length,
        },
        qualitySummary,
      });

      await sleep(SYMBOL_PACE_MS);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[FAIL] ${symbol}: ${msg}`);
      summaries.push({
        symbol,
        status: "failed",
        counts: { tf15m: 0, tf1h: 0, tf4h: 0, htf4h: 0, htf1d: 0, funding: 0 },
        qualitySummary: "ERROR",
        error: msg,
      });
    }
  }

  console.log("\n=== Fetch Universe Summary ===");
  for (const s of summaries) {
    console.log(
      `${s.symbol.padEnd(10)} | ${s.status.padEnd(15)} | 15m=${String(s.counts.tf15m).padStart(5)} 1h=${String(s.counts.tf1h).padStart(5)} 4h=${String(s.counts.tf4h).padStart(5)} | htf4h=${String(s.counts.htf4h).padStart(4)} htf1d=${String(s.counts.htf1d).padStart(4)} fund=${String(s.counts.funding).padStart(5)} | ${s.qualitySummary}${s.error ? ` (${s.error})` : ""}`
    );
  }
  const failed = summaries.filter((s) => s.status === "failed");
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
