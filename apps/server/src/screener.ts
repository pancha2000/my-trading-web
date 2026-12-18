import {
  formatTradeSignalMessage,
  isStrategyProfileName,
  isTimestampInKillZone,
  validateCandleSeriesQuality,
  watchPlanToInspectEntry,
  type DailyBtcBiasResult,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
  type ScenarioMapResult,
  type StrategyProfileName,
  type TradeSetupFamily,
  type TrendDirection,
} from "@trading-app/engine";
import {
  BINANCE_FAPI_BASE,
  parseBookTickers,
  parsePremiumIndexAll,
  parseTickers24h,
  type BookTickerRow,
  type PremiumIndexRow,
  type Ticker24hRow,
} from "./binance.js";
import { TtlCache } from "./cache.js";
import type { CpuWorkerTask } from "./cpuWorker.js";
import { filterClosedCandles } from "./closedCandles.js";
import type { FetchSeriesFn } from "./dailyBias.js";
import {
  computeCoinDetailPure,
  computeScreenerCoinRowPure,
  type CoinDetailComputed,
  type ScannerBucket,
  type ScreenerCoinRow,
} from "./screenerAnalysis.js";
import type { DerivativesSnapshot } from "./types.js";
import { parseWatchlistSymbols } from "./watchlist.js";

export type { ScannerBucket, ScreenerCoinRow };

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const STAGE1_TTL_MS = 120_000;
const STAGE2_TTL_MS = 180_000;
const DETAIL_TTL_MS = 60_000;
const DEFAULT_TOP_VOLUME_COUNT = 25;
const DEFAULT_MIN_VOLUME_USD = 20_000_000;
const DEFAULT_TOP_MOVER_COUNT = 20;
const DEFAULT_MIN_MOVER_VOLUME_USD = 10_000_000;
const DEFAULT_MAX_SCAN_SYMBOLS = 55;

const NON_CRYPTO_BASES = new Set<string>([
  "XAU",
  "XAG",
  "WTI",
  "BRENT",
  "NG",
  "QQQ",
  "SPY",
  "IWM",
  "DIA",
  "TQQQ",
  "SQQQ",
  "SOXL",
  "SOXS",
  "NVDA",
  "AAPL",
  "MSFT",
  "AMZN",
  "GOOG",
  "GOOGL",
  "META",
  "TSLA",
  "NFLX",
  "AMD",
  "INTC",
  "AVGO",
  "ARM",
  "MU",
  "PLTR",
  "COIN",
  "MSTR",
  "HOOD",
  "ORCL",
  "CRM",
  "SKHYNIX",
  "SNDK",
  "SPCX",
  "SPX",
  "NDX",
  "DJI",
  "EUR",
  "GBP",
  "JPY",
  "AUD",
  "CAD",
  "CHF",
  "DXY",
  "TRADFI",
]);

/**
 * Returns true only for native crypto USDT-M perpetual symbols (excludes TradFi stocks, ETFs, commodities, FX).
 */
export function isCryptoPerpSymbol(symbol: string): boolean {
  const clean = symbol.trim().toUpperCase();
  if (!clean.endsWith("USDT") || !SYMBOL_RE.test(clean)) return false;
  const base = clean.slice(0, -4);
  if (base.length === 0) return false;
  return !NON_CRYPTO_BASES.has(base);
}

export interface BtcIntradayWarning {
  readonly active: boolean;
  readonly btcLivePrice: number;
  readonly intradayMovePct: number;
  readonly btc24hPct: number;
  readonly message: string | null;
}

export interface UniverseBucketCounts {
  readonly volume: number;
  readonly mover: number;
  readonly watchlist: number;
  readonly volumeQualified: number;
  readonly moverQualified: number;
  readonly watchlistMatched: number;
  readonly deduplicatedTotal: number;
  readonly cappedTotal: number;
}

export interface UniverseSelectionItem {
  readonly ticker: Ticker24hRow;
  readonly bucket: ScannerBucket;
  readonly buckets: readonly ScannerBucket[];
}

export interface UniverseQualityRejection {
  readonly symbol: string;
  readonly reason: string;
}

export interface UniverseSelectionResult {
  readonly selected: readonly UniverseSelectionItem[];
  readonly eligibleCount: number;
  readonly bucketCounts: UniverseBucketCounts;
  readonly skippedQuality?: readonly UniverseQualityRejection[];
}

export interface UniverseSelectorOptions {
  readonly cryptoOnly?: boolean;
  readonly topVolumeCount?: number;
  readonly minVolumeUsd?: number;
  readonly topMoverCount?: number;
  readonly minMoverVolumeUsd?: number;
  readonly maxAbsChangePct?: number;
  readonly watchlistSymbols?: readonly string[];
  readonly maxTotal?: number;
  readonly tradingSymbols?: ReadonlySet<string>;
  readonly bookTickers?: ReadonlyMap<string, BookTickerRow>;
  readonly maxSpreadPct?: number;
}

function readEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(raw)));
}

function readEnvFloat(name: string, fallback: number, min: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(min, raw);
}

/**
 * Selects a bounded, deduplicated scan universe from a single 24h ticker snapshot:
 * - Bucket C (Pinned Watchlist): always included first regardless of volume/mover rank
 * - Bucket A (Top Volume): top N USDT perps by quoteVolume above minVolumeUsd ($20M default)
 * - Bucket B (Top Movers): top M USDT perps by volatility/change above minMoverVolumeUsd ($10M default)
 */
export function selectScannerUniverse(
  tickers: readonly Ticker24hRow[],
  options: UniverseSelectorOptions = {}
): UniverseSelectionResult {
  const cryptoOnly = options.cryptoOnly ?? true;
  const topVolumeCount = Math.max(
    0,
    Math.min(
      50,
      Math.floor(
        options.topVolumeCount ??
          readEnvInt("SCANNER_TOP_VOLUME", DEFAULT_TOP_VOLUME_COUNT, 1, 50)
      )
    )
  );
  const minVolumeUsd = Math.max(
    0,
    options.minVolumeUsd ??
      readEnvFloat("SCANNER_MIN_VOLUME_USD", DEFAULT_MIN_VOLUME_USD, 0)
  );
  const topMoverCount = Math.max(
    0,
    Math.min(
      50,
      Math.floor(
        options.topMoverCount ??
          readEnvInt("SCANNER_TOP_MOVERS", DEFAULT_TOP_MOVER_COUNT, 0, 50)
      )
    )
  );
  const minMoverVolumeUsd = Math.max(
    0,
    options.minMoverVolumeUsd ??
      readEnvFloat("SCANNER_MIN_MOVER_VOLUME_USD", DEFAULT_MIN_MOVER_VOLUME_USD, 0)
  );
  const maxAbsChangePct = Math.max(5, options.maxAbsChangePct ?? 35);
  const maxSpreadPct = Math.max(0.05, options.maxSpreadPct ?? 0.5);
  const maxTotal = Math.max(
    1,
    Math.min(
      80,
      Math.floor(
        options.maxTotal ??
          readEnvInt("SCANNER_MAX_SYMBOLS", DEFAULT_MAX_SCAN_SYMBOLS, 1, 80)
      )
    )
  );

  const normalizedWatchlist = parseWatchlistSymbols(options.watchlistSymbols ?? []);
  const watchlistSet = new Set<string>(normalizedWatchlist);
  const tradingSymbols =
    options.tradingSymbols && options.tradingSymbols.size > 0
      ? options.tradingSymbols
      : null;
  const bookTickers = options.bookTickers;
  const skippedQuality: UniverseQualityRejection[] = [];

  const validTickers = tickers.filter((t) => {
    if (!t.symbol.endsWith("USDT") || !SYMBOL_RE.test(t.symbol)) return false;
    if (cryptoOnly && !isCryptoPerpSymbol(t.symbol)) return false;
    if (tradingSymbols && !tradingSymbols.has(t.symbol)) {
      skippedQuality.push({ symbol: t.symbol, reason: "not_trading_status" });
      return false;
    }
    if (
      t.lastPrice <= 0 ||
      !Number.isFinite(t.quoteVolume) ||
      t.quoteVolume <= 0 ||
      t.highPrice <= 0 ||
      t.lowPrice <= 0 ||
      t.highPrice <= t.lowPrice
    ) {
      skippedQuality.push({ symbol: t.symbol, reason: "halted_or_flat_24h" });
      return false;
    }
    if (bookTickers) {
      const bt = bookTickers.get(t.symbol);
      if (bt && bt.bidPrice > 0 && bt.askPrice >= bt.bidPrice) {
        const mid = (bt.bidPrice + bt.askPrice) / 2;
        const spreadPct = mid > 0 ? ((bt.askPrice - bt.bidPrice) / mid) * 100 : 0;
        if (spreadPct > maxSpreadPct) {
          skippedQuality.push({
            symbol: t.symbol,
            reason: `extreme_spread(${spreadPct.toFixed(2)}%)`,
          });
          return false;
        }
      }
    }
    return true;
  });

  const tickerMap = new Map<string, Ticker24hRow>();
  for (const t of validTickers) {
    tickerMap.set(t.symbol, t);
  }

  interface MutablePick {
    readonly ticker: Ticker24hRow;
    readonly bucket: ScannerBucket;
    readonly buckets: ScannerBucket[];
  }
  const pickedMap = new Map<string, MutablePick>();
  const addOrTag = (ticker: Ticker24hRow, bucket: ScannerBucket): void => {
    const existing = pickedMap.get(ticker.symbol);
    if (existing) {
      if (!existing.buckets.includes(bucket)) {
        existing.buckets.push(bucket);
      }
      return;
    }
    pickedMap.set(ticker.symbol, {
      ticker,
      bucket,
      buckets: [bucket],
    });
  };

  // Bucket C: Pinned Watchlist (always included regardless of volume/change rank)
  let watchlistMatched = 0;
  for (const sym of normalizedWatchlist) {
    const t = tickerMap.get(sym);
    if (!t) continue;
    watchlistMatched += 1;
    addOrTag(t, "watchlist");
  }

  // Bucket A: Top Volume (sorted by 24h quoteVolume descending)
  const volumeEligible = validTickers.filter(
    (t) =>
      t.quoteVolume >= minVolumeUsd &&
      Math.abs(t.priceChangePercent) <= maxAbsChangePct
  );
  volumeEligible.sort((a, b) => b.quoteVolume - a.quoteVolume);
  const volumePicks = volumeEligible.slice(0, topVolumeCount);
  for (const t of volumePicks) {
    addOrTag(t, "volume");
  }

  // Bucket B: Top Movers / Volatility (intraday range % & |priceChangePercent| above liquidity floor)
  const moverScore = (t: Ticker24hRow): number => {
    const rangePct =
      t.lastPrice > 0 ? ((t.highPrice - t.lowPrice) / t.lastPrice) * 100 : 0;
    return Math.max(rangePct, Math.abs(t.priceChangePercent));
  };
  const moverEligible = validTickers.filter(
    (t) =>
      t.quoteVolume >= minMoverVolumeUsd &&
      Math.abs(t.priceChangePercent) <= maxAbsChangePct &&
      moverScore(t) >= 1.5
  );
  moverEligible.sort((a, b) => {
    const diff = moverScore(b) - moverScore(a);
    if (Math.abs(diff) > 1e-6) return diff;
    return b.quoteVolume - a.quoteVolume;
  });
  const moverPicks = moverEligible.slice(0, topMoverCount);
  for (const t of moverPicks) {
    addOrTag(t, "mover");
  }

  const allDeduplicated = [...pickedMap.values()];
  const capped = allDeduplicated.slice(0, maxTotal);

  let finalVolume = 0;
  let finalMover = 0;
  let finalWatchlist = 0;
  for (const item of capped) {
    if (item.bucket === "watchlist") finalWatchlist += 1;
    else if (item.bucket === "volume") finalVolume += 1;
    else finalMover += 1;
  }

  const eligibleUnion = new Set<string>();
  for (const t of volumeEligible) eligibleUnion.add(t.symbol);
  for (const t of moverEligible) eligibleUnion.add(t.symbol);
  for (const sym of watchlistSet) {
    if (tickerMap.has(sym)) eligibleUnion.add(sym);
  }

  return {
    selected: capped,
    eligibleCount: eligibleUnion.size,
    bucketCounts: {
      volume: finalVolume,
      mover: finalMover,
      watchlist: finalWatchlist,
      volumeQualified: volumePicks.length,
      moverQualified: moverPicks.length,
      watchlistMatched,
      deduplicatedTotal: allDeduplicated.length,
      cappedTotal: capped.length,
    },
    ...(skippedQuality.length > 0 ? { skippedQuality } : {}),
  };
}

/**
 * Parses `NEWS_BLACKOUT_WINDOWS_UTC` (comma-separated ISO timestamps or Unix seconds)
 * and `NEWS_BLACKOUT_MINUTES` from environment/input. Both default to OFF (`[]`, `0`).
 */
export function parseNewsBlackoutEnv(
  rawWindows = process.env["NEWS_BLACKOUT_WINDOWS_UTC"] ?? "",
  rawMinutes = process.env["NEWS_BLACKOUT_MINUTES"] ?? ""
): {
  readonly newsBlackoutWindowsUtc: readonly number[];
  readonly newsBlackoutMinutes: number;
} {
  const windows: number[] = [];
  for (const token of rawWindows.split(",")) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        windows.push(n > 10_000_000_000 ? Math.floor(n / 1000) : Math.floor(n));
      }
      continue;
    }
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms) && ms > 0) {
      windows.push(Math.floor(ms / 1000));
    }
  }
  const minsNum = Number(rawMinutes);
  const newsBlackoutMinutes =
    Number.isFinite(minsNum) && minsNum > 0 ? Math.floor(minsNum) : 0;
  return { newsBlackoutWindowsUtc: windows, newsBlackoutMinutes };
}

export interface ScanCycleLog {
  readonly event: "scan_cycle";
  readonly profile: StrategyProfileName;
  readonly bucketCounts: UniverseBucketCounts;
  readonly scannedCount: number;
  readonly rowsProduced: number;
  readonly failedCount: number;
  readonly skippedQualityCount?: number;
  readonly skippedQuality?: readonly UniverseQualityRejection[];
  readonly liveSetupsDetected: number;
  readonly watchPlansDetected: number;
  readonly durationMs: number;
}

export interface ScreenerResponse {
  readonly profile: StrategyProfileName;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarning: BtcIntradayWarning;
  readonly coins: readonly ScreenerCoinRow[];
  readonly universeSize: number;
  readonly scannedCount: number;
  readonly bucketCounts: UniverseBucketCounts;
  readonly familyCounts?: Readonly<Record<TradeSetupFamily, number>>;
  readonly watchlist: readonly string[];
  readonly fetchedAt: number;
}

export interface ScannerCoinDetailResponse {
  readonly profile: StrategyProfileName;
  readonly symbol: string;
  readonly lastPrice: number;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarning: BtcIntradayWarning;
  readonly derivatives: DerivativesSnapshot | null;
  readonly mtfTrends: {
    readonly d1: TrendDirection;
    readonly h4: TrendDirection;
    readonly h1: TrendDirection;
    readonly m15: TrendDirection;
  };
  readonly liveEntries: readonly MtfLiveEntry[];
  readonly watchPlans: readonly PreEntryWatchPlan[];
  readonly scenarioMap: ScenarioMapResult;
  readonly aiSnapshot: string;
  readonly familyCounts?: Readonly<Record<TradeSetupFamily, number>>;
  readonly fetchedAt: number;
}

interface Stage1Bundle {
  readonly tickers: readonly Ticker24hRow[];
  readonly premiumMap: ReadonlyMap<string, PremiumIndexRow>;
  readonly bookTickerMap: ReadonlyMap<string, BookTickerRow>;
  readonly tradingSymbols: ReadonlySet<string> | null;
  readonly btcLivePrice: number | null;
  readonly btcChange24h: number;
}

interface ScreenerServiceDeps {
  readonly fetcher: (url: string) => Promise<{
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
  }>;
  readonly fetchSeries: FetchSeriesFn;
  readonly getDailyBtcBias: (forceRefresh?: boolean) => Promise<DailyBtcBiasResult>;
  readonly getDerivatives: (symbol: string) => Promise<DerivativesSnapshot>;
  readonly getWatchlistSymbols?: () => readonly string[];
  readonly getTradingSymbols?: () => Promise<ReadonlySet<string>>;
  readonly minHistoryCandles?: number;
  readonly maxSpreadPct?: number;
  readonly concurrency?: number;
  readonly onScanLog?: (log: ScanCycleLog) => void;
  readonly now: () => number;
  readonly runCpuTask?: <T>(task: CpuWorkerTask) => Promise<T>;
}

function buildBtcIntradayWarning(
  dailyBtcBias: DailyBtcBiasResult,
  btcLivePrice: number | null,
  btc24hPct: number
): BtcIntradayWarning {
  const live = btcLivePrice ?? dailyBtcBias.btcPrice;
  const intradayMovePct =
    dailyBtcBias.btcPrice > 0 && live > 0
      ? Number(
          (((live - dailyBtcBias.btcPrice) / dailyBtcBias.btcPrice) * 100).toFixed(2)
        )
      : 0;
  const chg24h = Number(btc24hPct.toFixed(2));

  let active = false;
  let message: string | null = null;

  if (
    dailyBtcBias.bias === "SELL" &&
    (intradayMovePct >= 3.0 || chg24h >= 4.0)
  ) {
    active = true;
    message = `Intraday BTC Reversal Caution: BTC jumped ${intradayMovePct >= 0 ? "+" : ""}${intradayMovePct.toFixed(1)}% (24h ${chg24h >= 0 ? "+" : ""}${chg24h.toFixed(1)}%) against SELL daily bias — tighten shorts / half risk.`;
  } else if (
    dailyBtcBias.bias === "BUY" &&
    (intradayMovePct <= -3.0 || chg24h <= -4.0)
  ) {
    active = true;
    message = `Intraday BTC Reversal Caution: BTC dropped ${intradayMovePct.toFixed(1)}% (24h ${chg24h.toFixed(1)}%) against BUY daily bias — tighten longs / half risk.`;
  }

  return {
    active,
    btcLivePrice: live,
    intradayMovePct,
    btc24hPct: chg24h,
    message,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createScreenerService(deps: ScreenerServiceDeps) {
  const stage1Cache = new TtlCache<Stage1Bundle>({ maxEntries: 4, now: deps.now });
  const stage2Cache = new TtlCache<ScreenerResponse>({ maxEntries: 6, now: deps.now });
  const detailCache = new TtlCache<ScannerCoinDetailResponse>({
    maxEntries: 15,
    now: deps.now,
  });

  const inFlightStage1 = new Map<string, Promise<Stage1Bundle>>();
  const inFlightStage2 = new Map<string, Promise<ScreenerResponse>>();
  const inFlightDetail = new Map<string, Promise<ScannerCoinDetailResponse>>();

  async function fetchStage1(forceRefresh = false): Promise<Stage1Bundle> {
    const key = "stage1";
    if (!forceRefresh) {
      const cached = stage1Cache.get(key);
      if (cached) return cached;
    }

    let pending = inFlightStage1.get(key);
    if (!pending) {
      pending = (async () => {
        const [tickerResp, premResp, bookResp, tradingSymbols] = await Promise.all([
          deps.fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/ticker/24hr`),
          deps.fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/premiumIndex`),
          deps
            .fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/ticker/bookTicker`)
            .catch(() => null),
          deps.getTradingSymbols ? deps.getTradingSymbols().catch(() => null) : Promise.resolve(null),
        ]);
        if (!tickerResp.ok) {
          throw new Error(`Upstream ticker/24hr failed: ${String(tickerResp.status)}`);
        }
        const tickers = parseTickers24h(await tickerResp.json());
        const premiumRows = premResp.ok
          ? parsePremiumIndexAll(await premResp.json())
          : [];
        const premiumMap = new Map<string, PremiumIndexRow>();
        for (const row of premiumRows) {
          premiumMap.set(row.symbol, row);
        }
        const bookRows =
          bookResp && bookResp.ok ? parseBookTickers(await bookResp.json()) : [];
        const bookTickerMap = new Map<string, BookTickerRow>();
        for (const row of bookRows) {
          bookTickerMap.set(row.symbol, row);
        }
        const btcTicker = tickers.find((t) => t.symbol === "BTCUSDT");
        const btcLivePrice = btcTicker ? btcTicker.lastPrice : null;
        const btcChange24h = btcTicker?.priceChangePercent ?? 0;

        const bundle: Stage1Bundle = {
          tickers,
          premiumMap,
          bookTickerMap,
          tradingSymbols:
            tradingSymbols && tradingSymbols.size > 0 ? tradingSymbols : null,
          btcLivePrice,
          btcChange24h,
        };
        stage1Cache.set(key, bundle, STAGE1_TTL_MS);
        return bundle;
      })().finally(() => {
        inFlightStage1.delete(key);
      });
      inFlightStage1.set(key, pending);
    }

    return pending;
  }

  async function scanMarket(options: {
    readonly profile?: StrategyProfileName;
    readonly minVolumeUsd?: number;
    readonly minMoverVolumeUsd?: number;
    readonly topVolumeCount?: number;
    readonly topMoverCount?: number;
    readonly limit?: number;
    readonly watchlistSymbols?: readonly string[];
    readonly cryptoOnly?: boolean;
    readonly forceRefresh?: boolean;
  } = {}): Promise<ScreenerResponse> {
    const startMs = deps.now();
    const profile: StrategyProfileName = options.profile ?? "quality93b";
    const minVolumeUsd = Math.max(
      1_000_000,
      options.minVolumeUsd ??
        readEnvFloat("SCANNER_MIN_VOLUME_USD", DEFAULT_MIN_VOLUME_USD, 1_000_000)
    );
    const minMoverVolumeUsd = Math.max(
      1_000_000,
      options.minMoverVolumeUsd ??
        readEnvFloat(
          "SCANNER_MIN_MOVER_VOLUME_USD",
          DEFAULT_MIN_MOVER_VOLUME_USD,
          1_000_000
        )
    );
    const maxTotal = Math.max(
      1,
      Math.min(
        80,
        Math.floor(
          options.limit ??
            readEnvInt("SCANNER_MAX_SYMBOLS", DEFAULT_MAX_SCAN_SYMBOLS, 1, 80)
        )
      )
    );
    const watchlist = parseWatchlistSymbols(
      options.watchlistSymbols ??
        deps.getWatchlistSymbols?.() ??
        process.env["SCANNER_WATCHLIST"]
    );
    const cryptoOnly = options.cryptoOnly ?? true;
    const cacheKey = `${profile}:${String(cryptoOnly)}:${String(minVolumeUsd)}:${String(minMoverVolumeUsd)}:${String(maxTotal)}:${watchlist.join(",")}`;

    if (!options.forceRefresh) {
      const cached = stage2Cache.get(cacheKey);
      if (cached) return cached;
    }

    let pending = inFlightStage2.get(cacheKey);
    if (!pending || options.forceRefresh) {
      pending = (async () => {
        const [stage1, dailyBtcBias] = await Promise.all([
          fetchStage1(options.forceRefresh),
          deps.getDailyBtcBias(false),
        ]);

        const btcIntradayWarning = buildBtcIntradayWarning(
          dailyBtcBias,
          stage1.btcLivePrice,
          stage1.btcChange24h
        );

        const universe = selectScannerUniverse(stage1.tickers, {
          cryptoOnly,
          minVolumeUsd,
          minMoverVolumeUsd,
          topVolumeCount: options.topVolumeCount,
          topMoverCount: options.topMoverCount,
          watchlistSymbols: watchlist,
          maxTotal,
          ...(stage1.tradingSymbols
            ? { tradingSymbols: stage1.tradingSymbols }
            : {}),
          ...(stage1.bookTickerMap.size > 0
            ? { bookTickers: stage1.bookTickerMap }
            : {}),
          ...(deps.maxSpreadPct !== undefined
            ? { maxSpreadPct: deps.maxSpreadPct }
            : {}),
        });

        const selected = universe.selected;
        const rows: ScreenerCoinRow[] = [];
        const skippedQuality: UniverseQualityRejection[] = [
          ...(universe.skippedQuality ?? []),
        ];
        let failedCount = 0;
        const minHistoryCandles = Math.max(
          20,
          Math.floor(
            deps.minHistoryCandles ??
              readEnvInt("SCANNER_MIN_HISTORY_CANDLES", 500, 20, 1500)
          )
        );

        // Bounded concurrency (default 1 = sequential with 150ms stagger for 1GB-RAM Oracle VPS)
        const concurrency = Math.max(
          1,
          Math.min(
            3,
            Math.floor(
              deps.concurrency ??
                readEnvInt("SCANNER_CONCURRENCY", 1, 1, 3)
            )
          )
        );
        let cursor = 0;
        const workerCount = Math.min(concurrency, Math.max(1, selected.length));

        const processOne = async (idx: number): Promise<void> => {
          if (idx > 0 && concurrency === 1) await sleep(150);
          else if (idx >= workerCount) await sleep(100);
          const pick = selected[idx];
          if (!pick) return;
          const ticker = pick.ticker;
          try {
            const nowMs = deps.now();
            const [d1Raw, h4Raw, h1Raw] = await Promise.all([
              deps.fetchSeries(ticker.symbol, "1d", 250),
              deps.fetchSeries(ticker.symbol, "4h", 600),
              deps.fetchSeries(ticker.symbol, "1h", 300).catch(() => []),
            ]);
            const d1Candles = filterClosedCandles(d1Raw, "1d", nowMs);
            const h4Candles = filterClosedCandles(h4Raw, "4h", nowMs);
            const h1Candles = filterClosedCandles(h1Raw, "1h", nowMs);
            const h4Quality = validateCandleSeriesQuality(h4Candles, {
              expectedStepSec: 14400,
              minCandles: minHistoryCandles,
            });
            const d1Quality = validateCandleSeriesQuality(d1Candles, {
              expectedStepSec: 86400,
              minCandles: 30,
            });
            if (!h4Quality.valid || !d1Quality.valid) {
              const reason = [
                ...h4Quality.issues.map((x) => `4h:${x}`),
                ...d1Quality.issues.map((x) => `1d:${x}`),
              ].join(",");
              skippedQuality.push({
                symbol: ticker.symbol,
                reason: reason || "kline_quality_failed",
              });
              return;
            }
            const prem = stage1.premiumMap.get(ticker.symbol);
            const fundingRate = prem?.fundingRate ?? 0;

            const coinInput = {
              profile,
              symbol: ticker.symbol,
              bucket: pick.bucket,
              buckets: pick.buckets,
              lastPrice: ticker.lastPrice,
              priceChangePercent: ticker.priceChangePercent,
              quoteVolume: ticker.quoteVolume,
              highPrice: ticker.highPrice,
              lowPrice: ticker.lowPrice,
              btcChange24h: stage1.btcChange24h,
              fundingRate,
              d1Candles,
              h4Candles,
              h1Candles,
              dailyBtcBias,
              nowMs,
            };

            const row = deps.runCpuTask
              ? await deps.runCpuTask<ScreenerCoinRow>({
                  type: "screenerCoin",
                  input: coinInput,
                })
              : computeScreenerCoinRowPure(coinInput);

            rows.push(row);
          } catch (err) {
            // Propagate worker pool backpressure/timeouts; skip transient per-coin errors
            if (
              err instanceof Error &&
              "statusCode" in err &&
              typeof err.statusCode === "number"
            ) {
              throw err;
            }
            failedCount += 1;
          }
        };

        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < selected.length) {
              const myIdx = cursor;
              cursor += 1;
              await processOne(myIdx);
            }
          })
        );

        rows.sort((a, b) => {
          if (a.hasLiveSetup !== b.hasLiveSetup) {
            return a.hasLiveSetup ? -1 : 1;
          }
          const aNearWatch =
            a.watchPlanCount > 0 && (a.nearestWatchDistancePct ?? Infinity) <= 2.0;
          const bNearWatch =
            b.watchPlanCount > 0 && (b.nearestWatchDistancePct ?? Infinity) <= 2.0;
          if (aNearWatch !== bNearWatch) {
            return aNearWatch ? -1 : 1;
          }
          if (a.bucket === "watchlist" && b.bucket !== "watchlist") return -1;
          if (b.bucket === "watchlist" && a.bucket !== "watchlist") return 1;
          return b.screenerScore - a.screenerScore;
        });

        const liveSetupsDetected = rows.filter((r) => r.hasLiveSetup).length;
        const watchPlansDetected = rows.reduce((sum, r) => sum + r.watchPlanCount, 0);
        const familyCounts: Record<TradeSetupFamily, number> = {
          poi_rejection: 0,
          trend_pullback: 0,
          breakout_retest: 0,
        };
        for (const r of rows) {
          if (r.hasLiveSetup) {
            const fam = r.bestSetupFamily ?? "poi_rejection";
            familyCounts[fam] += 1;
          }
        }
        const endMs = deps.now();

        const logEntry: ScanCycleLog = {
          event: "scan_cycle",
          profile,
          bucketCounts: universe.bucketCounts,
          scannedCount: selected.length,
          rowsProduced: rows.length,
          failedCount,
          ...(skippedQuality.length > 0
            ? {
                skippedQualityCount: skippedQuality.length,
                skippedQuality: skippedQuality.slice(0, 10),
              }
            : {}),
          liveSetupsDetected,
          watchPlansDetected,
          durationMs: Math.max(0, endMs - startMs),
        };
        if (deps.onScanLog) {
          deps.onScanLog(logEntry);
        } else if (!process.env["VITEST"] && process.env["NODE_ENV"] !== "test") {
          console.info("[scanner-cycle]", JSON.stringify(logEntry));
        }

        const response: ScreenerResponse = {
          profile,
          dailyBtcBias,
          btcIntradayWarning,
          coins: rows,
          universeSize: universe.eligibleCount,
          scannedCount: selected.length,
          bucketCounts: universe.bucketCounts,
          familyCounts,
          watchlist,
          fetchedAt: endMs,
        };
        stage2Cache.set(cacheKey, response, STAGE2_TTL_MS);
        return response;
      })().finally(() => {
        inFlightStage2.delete(cacheKey);
      });
      inFlightStage2.set(cacheKey, pending);
    }

    return pending;
  }

  async function getCoinDetail(
    symbol: string,
    forceRefresh = false,
    profile: StrategyProfileName = "quality93b"
  ): Promise<ScannerCoinDetailResponse> {
    const cleanSymbol = symbol.trim().toUpperCase();
    const detailCacheKey = `${cleanSymbol}:${profile}`;
    if (!forceRefresh) {
      const cached = detailCache.get(detailCacheKey);
      if (cached) return cached;
    }

    let pending = inFlightDetail.get(detailCacheKey);
    if (!pending || forceRefresh) {
      pending = (async () => {
        const nowMs = deps.now();
        const [
          d1Raw,
          h4Raw,
          h1Raw,
          m15Raw,
          w1Raw,
          m1Raw,
          derivatives,
          dailyBtcBias,
          stage1,
        ] = await Promise.all([
          deps.fetchSeries(cleanSymbol, "1d", 250),
          deps.fetchSeries(cleanSymbol, "4h", 300),
          deps.fetchSeries(cleanSymbol, "1h", 300),
          deps.fetchSeries(cleanSymbol, "15m", 350),
          deps.fetchSeries(cleanSymbol, "1w", 60).catch(() => []),
          deps.fetchSeries(cleanSymbol, "1M", 24).catch(() => []),
          deps.getDerivatives(cleanSymbol).catch(() => null),
          deps.getDailyBtcBias(false),
          fetchStage1(false).catch(() => null),
        ]);

        const btcIntradayWarning = buildBtcIntradayWarning(
          dailyBtcBias,
          stage1?.btcLivePrice ?? null,
          stage1?.btcChange24h ?? 0
        );

        const d1Candles = filterClosedCandles(d1Raw, "1d", nowMs);
        const h4Candles = filterClosedCandles(h4Raw, "4h", nowMs);
        const h1Candles = filterClosedCandles(h1Raw, "1h", nowMs);
        const m15Candles = filterClosedCandles(m15Raw, "15m", nowMs);
        const w1Candles = filterClosedCandles(w1Raw, "1w", nowMs);
        const m1Candles = filterClosedCandles(m1Raw, "1M", nowMs);

        const tickerLivePrice = stage1?.tickers.find(
          (t) => t.symbol === cleanSymbol
        )?.lastPrice;

        const detailInput = {
          profile,
          symbol: cleanSymbol,
          d1Candles,
          h4Candles,
          h1Candles,
          m15Candles,
          w1Candles,
          m1Candles,
          derivatives,
          dailyBtcBias,
          nowMs,
          ...(tickerLivePrice !== undefined && tickerLivePrice > 0
            ? { currentPrice: tickerLivePrice }
            : {}),
        };

        const computed = deps.runCpuTask
          ? await deps.runCpuTask<CoinDetailComputed>({
              type: "coinDetail",
              input: detailInput,
            })
          : computeCoinDetailPure(detailInput);

        const response: ScannerCoinDetailResponse = {
          profile,
          symbol: cleanSymbol,
          lastPrice: computed.lastPrice,
          dailyBtcBias,
          btcIntradayWarning,
          derivatives,
          mtfTrends: computed.mtfTrends,
          liveEntries: computed.liveEntries,
          watchPlans: computed.watchPlans,
          scenarioMap: computed.scenarioMap,
          aiSnapshot: computed.aiSnapshot,
          fetchedAt: deps.now(),
        };
        detailCache.set(detailCacheKey, response, DETAIL_TTL_MS);
        return response;
      })().finally(() => {
        inFlightDetail.delete(detailCacheKey);
      });
      inFlightDetail.set(detailCacheKey, pending);
    }

    return pending;
  }

  return {
    scanMarket,
    getCoinDetail,
    invalidateStage2Cache: () => {
      stage2Cache.clear();
    },
  };
}

/**
 * Evaluates A+ candidates for automated 0-4/day bot signal publishing.
 */
export interface APlusSignalCandidate {
  readonly symbol: string;
  readonly entry: MtfLiveEntry;
  readonly distancePct?: number;
  readonly currentPrice?: number;
}

export const ALERT_MAX_AGE_BARS_DEFAULT: Readonly<Record<string, number>> = {
  "15m": 8, // 2h
  "1h": 6, // 6h
  "4h": 4, // 16h
  "1d": 2, // 48h
};

const TF_SECONDS_MAP: Readonly<Record<string, number>> = {
  "1m": 60,
  "3m": 180,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1h": 3600,
  "2h": 7200,
  "4h": 14400,
  "6h": 21600,
  "8h": 28800,
  "12h": 43200,
  "1d": 86400,
};

function getMaxSetupAgeSeconds(timeframe: string): number {
  const envKey = `ALERT_MAX_AGE_BARS_${timeframe.toUpperCase()}`;
  const envBars = Number(process.env[envKey]);
  const defaultBars = ALERT_MAX_AGE_BARS_DEFAULT[timeframe] ?? 4;
  const maxBars =
    Number.isFinite(envBars) && envBars > 0 ? envBars : defaultBars;
  const tfSec = TF_SECONDS_MAP[timeframe] ?? 3600;
  return maxBars * tfSec;
}

export interface GateRejectionSummary {
  readonly symbol: string;
  readonly timeframe: string;
  readonly category: string;
  readonly direction: string;
  readonly score: number;
  readonly rr: number;
  readonly riskTier: string;
  readonly reasons: readonly string[];
}

function isAlignedWithDailyBias(
  direction: "long" | "short",
  bias: DailyBtcBiasResult["bias"]
): boolean {
  return (
    (bias === "BUY" && direction === "long") ||
    (bias === "SELL" && direction === "short")
  );
}

export function isWatchPlanAlertAllowed(override?: boolean): boolean {
  if (override !== undefined) return override;
  return process.env["ALERT_ALLOW_WATCH_PLANS"]?.trim().toLowerCase() === "true";
}

export function resolveAlertTimeframes(
  override?: readonly string[]
): string[] {
  if (override !== undefined) {
    const cleaned = override.map((s) => s.trim()).filter((s) => s.length > 0);
    return cleaned.length > 0 ? cleaned : ["1h"];
  }
  const envVal = process.env["ALERT_TIMEFRAMES"]?.trim();
  if (envVal) {
    const parsed = envVal
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (parsed.length > 0) return parsed;
  }
  return ["1h"];
}

export function isAlertKillZoneRequired(override?: boolean): boolean {
  if (override !== undefined) return override;
  const envVal = process.env["ALERT_REQUIRE_KILLZONE"]?.trim().toLowerCase();
  if (envVal === "false" || envVal === "0") return false;
  return true;
}

export function resolveAlertMaxOpenTrades(override?: number): number {
  if (override !== undefined && Number.isFinite(override)) {
    return Math.max(0, Math.floor(override));
  }
  const envVal = process.env["ALERT_MAX_OPEN_TRADES"];
  if (envVal !== undefined && envVal.trim() !== "") {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed);
    }
  }
  return 3;
}

export function resolveAlertDailyLossLimitR(override?: number): number {
  if (override !== undefined && Number.isFinite(override)) {
    return Math.max(0, override);
  }
  const envVal = process.env["ALERT_DAILY_LOSS_LIMIT_R"];
  if (envVal !== undefined && envVal.trim() !== "") {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return 2;
}

export function isAutoPaperTrackEnabled(override?: boolean): boolean {
  if (override !== undefined) return override;
  const envVal = process.env["ALERT_AUTO_PAPER_TRACK"]?.trim().toLowerCase();
  if (envVal === "false" || envVal === "0") return false;
  return true;
}

export function resolveAutoScannerProfile(
  override?: StrategyProfileName
): StrategyProfileName {
  if (override && isStrategyProfileName(override)) return override;
  const envProfile = process.env["SCANNER_AUTO_PROFILE"]?.trim();
  if (isStrategyProfileName(envProfile)) return envProfile;
  if (isAlertKillZoneRequired() && resolveAlertTimeframes().includes("1h")) {
    return "quality1hKillzone";
  }
  return "quality93b";
}

function getAPlusRejectionReasons(
  candidate: APlusSignalCandidate,
  dailyBtcBias?: DailyBtcBiasResult,
  nowSec?: number,
  allowWatchPlansOverride?: boolean,
  allowedTimeframesOverride?: readonly string[],
  requireKillZoneOverride?: boolean
): string[] {
  const { entry } = candidate;
  const reasons: string[] = [];

  const isWatchPlan =
    entry.category === "Watch Plan" ||
    entry.setup.id.startsWith("watch:") ||
    entry.id.startsWith("watch:");
  if (isWatchPlan && !isWatchPlanAlertAllowed(allowWatchPlansOverride)) {
    reasons.push("watch_plan_disabled_for_auto_alert");
  }

  const allowedTfs = new Set(resolveAlertTimeframes(allowedTimeframesOverride));
  if (!allowedTfs.has(entry.sourceTf)) {
    reasons.push("timeframe_not_enabled");
  }

  const requireKz = isAlertKillZoneRequired(requireKillZoneOverride);
  if (requireKz && entry.category !== "Watch Plan") {
    const kz = isTimestampInKillZone(entry.setup.formedAt);
    if (!kz.inKillZone) {
      reasons.push("outside_kill_zone");
    }
  }

  if (
    nowSec !== undefined &&
    entry.category !== "Watch Plan" &&
    Number.isFinite(entry.setup.formedAt) &&
    entry.setup.formedAt > 0
  ) {
    const maxAgeSec = getMaxSetupAgeSeconds(entry.sourceTf);
    if (nowSec - entry.setup.formedAt > maxAgeSec) {
      reasons.push("stale_setup");
    }
  }

  if (
    candidate.currentPrice !== undefined &&
    Number.isFinite(candidate.currentPrice) &&
    candidate.currentPrice > 0
  ) {
    const hitAlready =
      entry.setup.direction === "long"
        ? candidate.currentPrice <= entry.setup.stopLoss ||
          candidate.currentPrice >= entry.setup.tp1
        : candidate.currentPrice >= entry.setup.stopLoss ||
          candidate.currentPrice <= entry.setup.tp1;
    if (hitAlready) {
      reasons.push("already_hit_sl_or_tp1");
    }
  }

  if ((entry.sourceTf === "4h" || entry.sourceTf === "1h") && entry.setup.entry > 0) {
    const slDistPct =
      Math.abs(entry.setup.entry - entry.setup.stopLoss) / entry.setup.entry;
    const cleanSym = candidate.symbol.trim().toUpperCase();
    const isMajor = cleanSym === "BTCUSDT" || cleanSym === "ETHUSDT";
    const minSlDist =
      entry.sourceTf === "4h"
        ? isMajor
          ? 0.006
          : 0.01
        : isMajor
          ? 0.005
          : 0.008;
    if (!Number.isFinite(slDistPct) || slDistPct < minSlDist) {
      reasons.push("sl_too_tight");
    }
  }

  if (entry.riskTier === "full") {
    if (entry.riskMultiplier !== 1) {
      reasons.push(`riskTier=full(multiplier=${String(entry.riskMultiplier)})`);
    }
  } else {
    if (!dailyBtcBias || dailyBtcBias.bias === "RANGING") {
      reasons.push("riskTier=half(biasRanging)");
    } else if (!isAlignedWithDailyBias(entry.setup.direction, dailyBtcBias.bias)) {
      reasons.push("riskTier=half(counterTrend)");
    }
  }

  if (entry.setup.score < 80) {
    reasons.push("score<80");
  }

  if (entry.setup.rewardRisk < 2.2) {
    reasons.push(`rr<2.2(${entry.setup.rewardRisk.toFixed(2)})`);
  }
  if (entry.category === "Watch Plan") {
    const dist = candidate.distancePct ?? 99;
    if (dist > 1.0) {
      reasons.push(`distance>1.0%(${dist.toFixed(2)}%)`);
    }
  } else if (
    entry.chaseStatus !== "fresh" &&
    entry.chaseStatus !== "active_near_entry"
  ) {
    reasons.push(`chase=${entry.chaseStatus}`);
  }
  return reasons;
}

export function diagnoseAPlusRejections(
  candidates: readonly APlusSignalCandidate[],
  dailyBtcBiasOrLimit?: DailyBtcBiasResult | number,
  maybeLimit = 3,
  nowSec?: number,
  allowWatchPlans?: boolean,
  allowedTimeframes?: readonly string[],
  requireKillZone?: boolean
): GateRejectionSummary[] {
  const dailyBtcBias =
    typeof dailyBtcBiasOrLimit === "number" ? undefined : dailyBtcBiasOrLimit;
  const limit =
    typeof dailyBtcBiasOrLimit === "number" ? dailyBtcBiasOrLimit : maybeLimit;

  const sorted = [...candidates].sort((a, b) => {
    if (b.entry.setup.score !== a.entry.setup.score) {
      return b.entry.setup.score - a.entry.setup.score;
    }
    return b.entry.setup.rewardRisk - a.entry.setup.rewardRisk;
  });

  const bestPerSymbol = new Map<string, GateRejectionSummary>();
  for (const c of sorted) {
    const reasons = getAPlusRejectionReasons(
      c,
      dailyBtcBias,
      nowSec,
      allowWatchPlans,
      allowedTimeframes,
      requireKillZone
    );
    if (reasons.length === 0 || bestPerSymbol.has(c.symbol)) continue;
    bestPerSymbol.set(c.symbol, {
      symbol: c.symbol,
      timeframe: c.entry.sourceTf,
      category: c.entry.category,
      direction: c.entry.setup.direction,
      score: c.entry.setup.score,
      rr: Number(c.entry.setup.rewardRisk.toFixed(2)),
      riskTier: c.entry.riskTier,
      reasons,
    });
    if (bestPerSymbol.size >= limit) break;
  }

  return [...bestPerSymbol.values()];
}

export function rankAPlusAutoSignals(input: {
  readonly candidates: readonly APlusSignalCandidate[];
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarningActive: boolean;
  readonly dailySignalCount: number;
  readonly maxDailySignals: number;
  readonly nowSec?: number;
  readonly allowWatchPlans?: boolean;
  readonly allowedTimeframes?: readonly string[];
  readonly requireKillZone?: boolean;
}): APlusSignalCandidate[] {
  if (input.dailySignalCount >= input.maxDailySignals) return [];
  if (input.dailyBtcBias.bias === "RANGING") return [];
  if (input.btcIntradayWarningActive) return [];

  const eligible = input.candidates.filter(
    (c) =>
      getAPlusRejectionReasons(
        c,
        input.dailyBtcBias,
        input.nowSec,
        input.allowWatchPlans,
        input.allowedTimeframes,
        input.requireKillZone
      ).length === 0
  );

  eligible.sort((a, b) => {
    const aTierRank = a.entry.riskTier === "full" ? 1 : 0;
    const bTierRank = b.entry.riskTier === "full" ? 1 : 0;
    if (bTierRank !== aTierRank) {
      return bTierRank - aTierRank;
    }
    if (b.entry.setup.score !== a.entry.setup.score) {
      return b.entry.setup.score - a.entry.setup.score;
    }
    return b.entry.setup.rewardRisk - a.entry.setup.rewardRisk;
  });

  return eligible;
}

export function evaluateAPlusAutoSignals(input: {
  readonly candidates: readonly APlusSignalCandidate[];
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarningActive: boolean;
  readonly dailySignalCount: number;
  readonly maxDailySignals: number;
  readonly allowWatchPlans?: boolean;
  readonly allowedTimeframes?: readonly string[];
  readonly requireKillZone?: boolean;
}): APlusSignalCandidate | null {
  return rankAPlusAutoSignals(input)[0] ?? null;
}

export interface AlertCycleLog {
  readonly event: "alert_cycle";
  readonly profile?: StrategyProfileName;
  readonly dayKey: string;
  readonly bias: string;
  readonly btcIntradayWarning: boolean;
  readonly bucketCounts: UniverseBucketCounts;
  readonly scannedCount: number;
  readonly liveCoinsCount: number;
  readonly nearWatchCoinsCount: number;
  readonly evaluatedSymbols: readonly string[];
  readonly candidateCount: number;
  readonly dailySignalCount: number;
  readonly maxDailySignals: number;
  readonly openPaperTrades?: number;
  readonly dailyRealizedR?: number;
  readonly autoPaperTracked?: boolean;
  readonly outcome: "emitted" | "deduped" | "skipped";
  readonly reason: string;
  readonly dedupeKey?: string;
  readonly dedupedCandidates?: number;
  readonly gateRejections?: readonly GateRejectionSummary[];
  readonly emittedSymbol?: string;
  readonly emittedDirection?: string;
  readonly emittedScore?: number;
  readonly emittedRiskTier?: string;
}

export async function runAutoScanAlertCycle(input: {
  readonly scanRes: ScreenerResponse;
  readonly getCoinDetail: (symbol: string) => Promise<ScannerCoinDetailResponse>;
  readonly countDailySignals: (dayKey: string) => number;
  readonly maxDailySignals: number;
  readonly hasEventByDedupeKey?: (dedupeKey: string) => boolean;
  readonly hasRecentSymbolDirectionSignal?: (
    symbol: string,
    direction: "long" | "short"
  ) => boolean;
  readonly countOpenPaperTrades?: () => number;
  readonly getDailyClosedRealizedR?: (dayKey: string) => number;
  readonly maxOpenTrades?: number;
  readonly dailyLossLimitR?: number;
  readonly autoPaperTrack?: boolean;
  readonly trackPaperTrade?: (args: {
    readonly symbol: string;
    readonly entry: MtfLiveEntry;
    readonly currentPrice?: number;
    readonly dedupeKey: string;
    readonly profile: StrategyProfileName;
  }) => unknown;
  readonly nowMs?: number;
  readonly allowWatchPlans?: boolean;
  readonly allowedTimeframes?: readonly string[];
  readonly requireKillZone?: boolean;
  readonly publishEvent: (ev: {
    readonly dedupeKey: string;
    readonly eventType: "signal" | "daily_bias";
    readonly symbol: string;
    readonly severity: "info" | "warn" | "danger";
    readonly textMessage: string;
    readonly payload: unknown;
  }) => unknown;
  readonly onAlertLog?: (log: AlertCycleLog) => void;
}): Promise<AlertCycleLog> {
  const { scanRes } = input;
  const bias = scanRes.dailyBtcBias;

  input.publishEvent({
    dedupeKey: `bias:${bias.dayKey}`,
    eventType: "daily_bias",
    symbol: "BTCUSDT",
    severity: "info",
    textMessage: [
      `🧭 *DAILY BTC BIAS (${bias.dayKey} UTC): ${bias.bias}*`,
      `BTC: $${String(bias.btcPrice)} | 1D: ${bias.d1Trend} | 4h: ${bias.h4Trend}`,
      bias.reasons.join(" · "),
    ]
      .filter((l) => l.length > 0)
      .join("\n"),
    payload: bias,
  });

  const liveCoinsCount = scanRes.coins.filter((c) => c.hasLiveSetup).length;
  const nearWatchCoinsCount = scanRes.coins.filter(
    (c) => c.watchPlanCount > 0 && (c.nearestWatchDistancePct ?? 99) <= 1.0
  ).length;
  const dailySignalCount = input.countDailySignals(bias.dayKey);
  const maxOpenTrades = resolveAlertMaxOpenTrades(input.maxOpenTrades);
  const dailyLossLimitR = resolveAlertDailyLossLimitR(input.dailyLossLimitR);
  const openPaperTrades = input.countOpenPaperTrades?.();
  const dailyRealizedR = input.getDailyClosedRealizedR?.(bias.dayKey);

  const emitLog = (
    partial: Pick<
      AlertCycleLog,
      | "outcome"
      | "reason"
      | "evaluatedSymbols"
      | "candidateCount"
      | "dedupeKey"
      | "dedupedCandidates"
      | "gateRejections"
      | "emittedSymbol"
      | "emittedDirection"
      | "emittedScore"
      | "emittedRiskTier"
      | "autoPaperTracked"
    >
  ): AlertCycleLog => {
    const entry: AlertCycleLog = {
      event: "alert_cycle",
      profile: scanRes.profile,
      dayKey: bias.dayKey,
      bias: bias.bias,
      btcIntradayWarning: scanRes.btcIntradayWarning.active,
      bucketCounts: scanRes.bucketCounts,
      scannedCount: scanRes.scannedCount,
      liveCoinsCount,
      nearWatchCoinsCount,
      evaluatedSymbols: partial.evaluatedSymbols,
      candidateCount: partial.candidateCount,
      dailySignalCount,
      maxDailySignals: input.maxDailySignals,
      ...(openPaperTrades !== undefined ? { openPaperTrades } : {}),
      ...(dailyRealizedR !== undefined ? { dailyRealizedR } : {}),
      ...(partial.autoPaperTracked !== undefined
        ? { autoPaperTracked: partial.autoPaperTracked }
        : {}),
      outcome: partial.outcome,
      reason: partial.reason,
      ...(partial.dedupeKey ? { dedupeKey: partial.dedupeKey } : {}),
      ...(partial.dedupedCandidates !== undefined
        ? { dedupedCandidates: partial.dedupedCandidates }
        : {}),
      ...(partial.gateRejections && partial.gateRejections.length > 0
        ? { gateRejections: partial.gateRejections }
        : {}),
      ...(partial.emittedSymbol ? { emittedSymbol: partial.emittedSymbol } : {}),
      ...(partial.emittedDirection
        ? { emittedDirection: partial.emittedDirection }
        : {}),
      ...(partial.emittedScore !== undefined
        ? { emittedScore: partial.emittedScore }
        : {}),
      ...(partial.emittedRiskTier
        ? { emittedRiskTier: partial.emittedRiskTier }
        : {}),
    };
    if (input.onAlertLog) {
      input.onAlertLog(entry);
    } else if (!process.env["VITEST"] && process.env["NODE_ENV"] !== "test") {
      console.info("[scanner-alert]", JSON.stringify(entry));
    }
    return entry;
  };

  if (dailySignalCount >= input.maxDailySignals) {
    return emitLog({
      outcome: "skipped",
      reason: "daily_limit_reached",
      evaluatedSymbols: [],
      candidateCount: 0,
    });
  }
  if (
    maxOpenTrades > 0 &&
    openPaperTrades !== undefined &&
    openPaperTrades >= maxOpenTrades
  ) {
    return emitLog({
      outcome: "skipped",
      reason: "max_open_trades_reached",
      evaluatedSymbols: [],
      candidateCount: 0,
    });
  }
  if (
    dailyLossLimitR > 0 &&
    dailyRealizedR !== undefined &&
    dailyRealizedR <= -dailyLossLimitR + 1e-9
  ) {
    return emitLog({
      outcome: "skipped",
      reason: "daily_loss_limit_reached",
      evaluatedSymbols: [],
      candidateCount: 0,
    });
  }
  if (bias.bias === "RANGING") {
    return emitLog({
      outcome: "skipped",
      reason: "btc_bias_ranging",
      evaluatedSymbols: [],
      candidateCount: 0,
    });
  }
  if (scanRes.btcIntradayWarning.active) {
    return emitLog({
      outcome: "skipped",
      reason: "btc_intraday_warning",
      evaluatedSymbols: [],
      candidateCount: 0,
    });
  }

  const topCoins = scanRes.coins
    .filter(
      (c) =>
        c.hasLiveSetup ||
        (c.watchPlanCount > 0 && (c.nearestWatchDistancePct ?? 99) <= 1.0)
    )
    .slice(0, 5);

  if (topCoins.length === 0) {
    return emitLog({
      outcome: "skipped",
      reason: "no_live_or_watch_coins",
      evaluatedSymbols: [],
      candidateCount: 0,
    });
  }

  const candidates: APlusSignalCandidate[] = [];
  const evaluatedSymbols: string[] = [];

  for (const c of topCoins) {
    evaluatedSymbols.push(c.symbol);
    try {
      const detail = await input.getCoinDetail(c.symbol);
      const currentPrice =
        Number.isFinite(detail.lastPrice) && detail.lastPrice > 0
          ? detail.lastPrice
          : undefined;
      for (const entry of detail.liveEntries) {
        candidates.push({ symbol: c.symbol, entry, currentPrice });
      }
      for (const wp of detail.watchPlans) {
        if (wp.distancePct <= 1.0) {
          candidates.push({
            symbol: c.symbol,
            entry: watchPlanToInspectEntry(wp),
            distancePct: wp.distancePct,
            currentPrice,
          });
        }
      }
    } catch {
      // Skip transient coin fetch failures
    }
  }

  const refNowMs =
    input.nowMs ??
    (scanRes.fetchedAt > 0 ? scanRes.fetchedAt : Date.now());
  const nowSec = Math.floor(refNowMs / 1000);
  const allowWatchPlans = isWatchPlanAlertAllowed(input.allowWatchPlans);
  const allowedTimeframes = resolveAlertTimeframes(input.allowedTimeframes);
  const requireKillZone = isAlertKillZoneRequired(input.requireKillZone);

  const ranked = rankAPlusAutoSignals({
    candidates,
    dailyBtcBias: bias,
    btcIntradayWarningActive: scanRes.btcIntradayWarning.active,
    dailySignalCount,
    maxDailySignals: input.maxDailySignals,
    nowSec,
    allowWatchPlans,
    allowedTimeframes,
    requireKillZone,
  });

  if (ranked.length === 0) {
    const gateRejections =
      candidates.length > 0
        ? diagnoseAPlusRejections(
            candidates,
            bias,
            3,
            nowSec,
            allowWatchPlans,
            allowedTimeframes,
            requireKillZone
          )
        : undefined;
    return emitLog({
      outcome: "skipped",
      reason:
        candidates.length === 0
          ? "no_entries_on_coin_detail"
          : "failed_aplus_quality_gate",
      evaluatedSymbols,
      candidateCount: candidates.length,
      ...(gateRejections ? { gateRejections } : {}),
    });
  }

  let dedupedCount = 0;
  let cooldownCount = 0;
  let lastDedupeKey: string | undefined;

  for (const winner of ranked) {
    const canonicalSetupId = winner.entry.setup.id || winner.entry.id;
    const dedupeKey = `signal:${winner.symbol}:${winner.entry.setup.direction}:${winner.entry.sourceTf}:${canonicalSetupId}`;
    lastDedupeKey = dedupeKey;

    if (input.hasEventByDedupeKey?.(dedupeKey)) {
      dedupedCount += 1;
      continue;
    }

    if (
      input.hasRecentSymbolDirectionSignal?.(
        winner.symbol,
        winner.entry.setup.direction
      )
    ) {
      cooldownCount += 1;
      continue;
    }

    const winnerRiskMultiplier: 1 | 0.5 =
      winner.entry.riskTier === "half" ? 0.5 : winner.entry.riskMultiplier;
    const isKz =
      requireKillZone ||
      scanRes.profile === "quality1hKillzone" ||
      isTimestampInKillZone(winner.entry.setup.formedAt).inKillZone;
    const formatted = formatTradeSignalMessage({
      symbol: winner.symbol,
      direction: winner.entry.setup.direction,
      entry1: winner.entry.setup.entry,
      entryMode: winner.entry.setup.status === "active" ? "market" : "limit",
      zone2Entry: winner.entry.setup.zone2Entry ?? null,
      stopLoss: winner.entry.setup.stopLoss,
      tp1: winner.entry.setup.tp1,
      tp2: winner.entry.setup.tp2,
      riskTier: winner.entry.riskTier,
      riskMultiplier: winnerRiskMultiplier,
      category: winner.entry.category,
      tradeId: winner.entry.setup.id,
      timeframe: winner.entry.sourceTf,
      ...(isKz ? { profileTag: "KZ" } : {}),
      score: winner.entry.setup.score,
      warnings: winner.entry.warnings,
    });
    const published = input.publishEvent({
      dedupeKey,
      eventType: "signal",
      symbol: winner.symbol,
      severity: "info",
      textMessage: formatted.text,
      payload: {
        symbol: winner.symbol,
        entry: winner.entry,
        formatted,
      },
    });

    if (published) {
      let autoPaperTracked: boolean | undefined;
      if (isAutoPaperTrackEnabled(input.autoPaperTrack) && input.trackPaperTrade) {
        try {
          input.trackPaperTrade({
            symbol: winner.symbol,
            entry: winner.entry,
            currentPrice: winner.currentPrice,
            dedupeKey,
            profile: scanRes.profile,
          });
          autoPaperTracked = true;
        } catch (err) {
          autoPaperTracked = false;
          console.error("[scanner-alert] Auto paper tracking failed:", err);
        }
      }
      return emitLog({
        outcome: "emitted",
        reason: dedupedCount > 0 ? "published_after_dedupe" : "published",
        evaluatedSymbols,
        candidateCount: candidates.length,
        ...(dedupedCount > 0 ? { dedupedCandidates: dedupedCount } : {}),
        ...(autoPaperTracked !== undefined ? { autoPaperTracked } : {}),
        dedupeKey,
        emittedSymbol: winner.symbol,
        emittedDirection: winner.entry.setup.direction,
        emittedScore: winner.entry.setup.score,
        emittedRiskTier: winner.entry.riskTier,
      });
    }

    dedupedCount += 1;
  }

  const rankedSet = new Set(ranked);
  const remainingRejected = candidates.filter((c) => !rankedSet.has(c));
  const gateRejections =
    remainingRejected.length > 0
      ? diagnoseAPlusRejections(
          remainingRejected,
          bias,
          3,
          nowSec,
          allowWatchPlans,
          allowedTimeframes,
          requireKillZone
        )
      : undefined;

  if (cooldownCount > 0 && dedupedCount === 0) {
    return emitLog({
      outcome: "skipped",
      reason: "symbol_direction_cooldown",
      evaluatedSymbols,
      candidateCount: candidates.length,
      ...(lastDedupeKey ? { dedupeKey: lastDedupeKey } : {}),
      ...(gateRejections && gateRejections.length > 0 ? { gateRejections } : {}),
    });
  }

  return emitLog({
    outcome: "deduped",
    reason: "already_sent_today",
    evaluatedSymbols,
    candidateCount: candidates.length,
    dedupedCandidates: dedupedCount,
    ...(lastDedupeKey ? { dedupeKey: lastDedupeKey } : {}),
    ...(gateRejections && gateRejections.length > 0 ? { gateRejections } : {}),
  });
}

/**
 * Starts a non-blocking 15m candle-close pre-warm loop for the sequential market scanner.
 */
export function startScannerPrewarmScheduler(
  screener: ReturnType<typeof createScreenerService>,
  now: () => number = () => Date.now(),
  onScanComplete?: (res: ScreenerResponse) => Promise<void> | void
): () => void {
  const STEP_15M_MS = 15 * 60_000;
  let lastWarmedBucket = -1;
  let running = false;

  const tick = () => {
    if (running) return;
    const nowMs = now();
    const bucket = Math.floor(nowMs / STEP_15M_MS);
    const msIntoBucket = nowMs % STEP_15M_MS;
    if (msIntoBucket < 5000 || bucket === lastWarmedBucket) return;

    lastWarmedBucket = bucket;
    running = true;
    const profile = resolveAutoScannerProfile();
    void screener
      .scanMarket({
        profile,
        cryptoOnly: true,
        forceRefresh: true,
      })
      .then((res) => onScanComplete?.(res))
      .catch(() => {
        // Non-fatal: retries on next interval or client request
      })
      .finally(() => {
        running = false;
      });
  };

  const handle = setInterval(tick, 60_000);
  handle.unref();

  return () => {
    clearInterval(handle);
  };
}
