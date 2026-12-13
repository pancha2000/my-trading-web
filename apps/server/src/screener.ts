import {
  TIMEFRAME_SECONDS,
  type Candle,
  type DailyBtcBiasResult,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
  type ScenarioMapResult,
  type StrategyProfileName,
  type TrendDirection,
} from "@trading-app/engine";
import {
  BINANCE_FAPI_BASE,
  parsePremiumIndexAll,
  parseTickers24h,
  type PremiumIndexRow,
  type Ticker24hRow,
} from "./binance.js";
import { TtlCache } from "./cache.js";
import type { CpuWorkerTask } from "./cpuWorker.js";
import type { ExtendedTimeframe, FetchSeriesFn } from "./dailyBias.js";
import {
  computeCoinDetailPure,
  computeScreenerCoinRowPure,
  type CoinDetailComputed,
  type ScreenerCoinRow,
} from "./screenerAnalysis.js";
import type { DerivativesSnapshot } from "./types.js";

export type { ScreenerCoinRow };

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const CORE_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"] as const;
const STAGE1_TTL_MS = 120_000;
const STAGE2_TTL_MS = 180_000;
const DETAIL_TTL_MS = 60_000;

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

export interface ScreenerResponse {
  readonly profile: StrategyProfileName;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarning: BtcIntradayWarning;
  readonly coins: readonly ScreenerCoinRow[];
  readonly universeSize: number;
  readonly scannedCount: number;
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
  readonly fetchedAt: number;
}

interface Stage1Bundle {
  readonly tickers: readonly Ticker24hRow[];
  readonly premiumMap: ReadonlyMap<string, PremiumIndexRow>;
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

function filterClosed(
  candles: readonly Candle[],
  tf: ExtendedTimeframe,
  nowMs: number
): Candle[] {
  if (candles.length <= 1) return [...candles];
  const stepSec =
    tf === "1w" ? 604_800 : tf === "1M" ? 2_592_000 : TIMEFRAME_SECONDS[tf];
  const nowSec = Math.floor(nowMs / 1000);
  const last = candles[candles.length - 1];
  if (last && last.time + stepSec > nowSec) {
    return candles.slice(0, candles.length - 1);
  }
  return [...candles];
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
        const [tickerResp, premResp] = await Promise.all([
          deps.fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/ticker/24hr`),
          deps.fetcher(`${BINANCE_FAPI_BASE}/fapi/v1/premiumIndex`),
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
        const btcTicker = tickers.find((t) => t.symbol === "BTCUSDT");
        const btcLivePrice = btcTicker ? btcTicker.lastPrice : null;
        const btcChange24h = btcTicker?.priceChangePercent ?? 0;

        const bundle: Stage1Bundle = {
          tickers,
          premiumMap,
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
    readonly limit?: number;
    readonly cryptoOnly?: boolean;
    readonly forceRefresh?: boolean;
  } = {}): Promise<ScreenerResponse> {
    const profile: StrategyProfileName = options.profile ?? "quality93b";
    const minVolumeUsd = Math.max(
      1_000_000,
      options.minVolumeUsd ?? 50_000_000
    );
    const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 18)));
    const cryptoOnly = options.cryptoOnly ?? true;
    const cacheKey = `${profile}:${String(cryptoOnly)}:${String(minVolumeUsd)}:${String(limit)}`;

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

        const filtered = stage1.tickers.filter((t) => {
          if (!t.symbol.endsWith("USDT") || !SYMBOL_RE.test(t.symbol)) return false;
          if (cryptoOnly && !isCryptoPerpSymbol(t.symbol)) return false;
          if (t.lastPrice <= 0 || t.quoteVolume < minVolumeUsd) return false;
          const rangePct = (t.highPrice - t.lowPrice) / t.lastPrice;
          if (rangePct < 0.015) return false;
          if (Math.abs(t.priceChangePercent) > 35) return false;
          return true;
        });

        const coreSet = new Set<string>(CORE_SYMBOLS);
        const candidates = [...filtered].sort((a, b) => {
          const aCore = coreSet.has(a.symbol) ? 1 : 0;
          const bCore = coreSet.has(b.symbol) ? 1 : 0;
          if (aCore !== bCore) return bCore - aCore;
          const scoreA =
            a.quoteVolume *
            (1 + Math.abs(a.priceChangePercent - stage1.btcChange24h) / 10);
          const scoreB =
            b.quoteVolume *
            (1 + Math.abs(b.priceChangePercent - stage1.btcChange24h) / 10);
          return scoreB - scoreA;
        });

        const selected = candidates.slice(0, limit);
        const rows: ScreenerCoinRow[] = [];

        // Strictly sequential (concurrency = 1) with 150ms stagger for 1GB-RAM VPS safety
        for (let i = 0; i < selected.length; i += 1) {
          if (i > 0) await sleep(150);
          const ticker = selected[i];
          if (!ticker) continue;
          try {
            const nowMs = deps.now();
            const [d1Raw, h4Raw] = await Promise.all([
              deps.fetchSeries(ticker.symbol, "1d", 200),
              deps.fetchSeries(ticker.symbol, "4h", 250),
            ]);
            const d1Candles = filterClosed(d1Raw, "1d", nowMs);
            const h4Candles = filterClosed(h4Raw, "4h", nowMs);
            const prem = stage1.premiumMap.get(ticker.symbol);
            const fundingRate = prem?.fundingRate ?? 0;

            const coinInput = {
              profile,
              symbol: ticker.symbol,
              lastPrice: ticker.lastPrice,
              priceChangePercent: ticker.priceChangePercent,
              quoteVolume: ticker.quoteVolume,
              highPrice: ticker.highPrice,
              lowPrice: ticker.lowPrice,
              btcChange24h: stage1.btcChange24h,
              fundingRate,
              d1Candles,
              h4Candles,
              dailyBtcBias,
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
          }
        }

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
          return b.screenerScore - a.screenerScore;
        });

        const response: ScreenerResponse = {
          profile,
          dailyBtcBias,
          btcIntradayWarning,
          coins: rows,
          universeSize: filtered.length,
          scannedCount: selected.length,
          fetchedAt: deps.now(),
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

        const d1Candles = filterClosed(d1Raw, "1d", nowMs);
        const h4Candles = filterClosed(h4Raw, "4h", nowMs);
        const h1Candles = filterClosed(h1Raw, "1h", nowMs);
        const m15Candles = filterClosed(m15Raw, "15m", nowMs);
        const w1Candles = filterClosed(w1Raw, "1w", nowMs);
        const m1Candles = filterClosed(m1Raw, "1M", nowMs);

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
  };
}

/**
 * Evaluates A+ candidates for automated 0-4/day bot signal publishing.
 */
export interface APlusSignalCandidate {
  readonly symbol: string;
  readonly entry: MtfLiveEntry;
  readonly distancePct?: number;
}

export function evaluateAPlusAutoSignals(input: {
  readonly candidates: readonly APlusSignalCandidate[];
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarningActive: boolean;
  readonly dailySignalCount: number;
  readonly maxDailySignals: number;
}): APlusSignalCandidate | null {
  if (input.dailySignalCount >= input.maxDailySignals) return null;
  if (input.dailyBtcBias.bias === "RANGING") return null;
  if (input.btcIntradayWarningActive) return null;

  const eligible = input.candidates.filter((c) => {
    const { entry } = c;
    if (entry.riskTier !== "full" || entry.riskMultiplier !== 1) return false;
    if (entry.setup.score < 75) return false;
    if (entry.setup.rewardRisk < 2.2) return false;
    if (entry.category === "Watch Plan") {
      return (c.distancePct ?? 99) <= 1.0;
    }
    return (
      entry.chaseStatus === "fresh" ||
      entry.chaseStatus === "active_near_entry"
    );
  });

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    if (b.entry.setup.score !== a.entry.setup.score) {
      return b.entry.setup.score - a.entry.setup.score;
    }
    return b.entry.setup.rewardRisk - a.entry.setup.rewardRisk;
  });

  return eligible[0] ?? null;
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
    void screener
      .scanMarket({
        minVolumeUsd: 50_000_000,
        limit: 15,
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
