import {
  PHASE93B_QUALITY_CONFIG,
  TIMEFRAME_SECONDS,
  analyze,
  applyHtfAlignmentToTradeSetups,
  buildScenarioMap,
  detectPreEntryWatchPlans,
  evaluateMtfLiveEntries,
  formatAiSnapshot,
  getCurrentMarketTrend,
  type AnalysisResult,
  type Candle,
  type DailyBtcBiasResult,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
  type ScenarioMapResult,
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
import type { ExtendedTimeframe, FetchSeriesFn } from "./dailyBias.js";
import type { DerivativesSnapshot } from "./types.js";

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

export interface ScreenerCoinRow {
  readonly symbol: string;
  readonly lastPrice: number;
  readonly priceChangePercent: number;
  readonly quoteVolume: number;
  readonly rangePct: number;
  readonly rsVsBtc: number;
  readonly fundingRate: number;
  readonly fundingExtreme: boolean;
  readonly d1Trend: TrendDirection;
  readonly h4Trend: TrendDirection;
  readonly screenerScore: number;
  readonly hasLiveSetup: boolean;
  readonly bestSetupDirection: "long" | "short" | null;
  readonly bestSetupScore: number | null;
  readonly watchPlanCount: number;
  readonly nearestWatchDirection: "long" | "short" | null;
  readonly nearestWatchDistancePct: number | null;
  readonly poiProximityAtr: number | null;
  readonly reasons: readonly string[];
}

export interface ScreenerResponse {
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarning: BtcIntradayWarning;
  readonly coins: readonly ScreenerCoinRow[];
  readonly universeSize: number;
  readonly scannedCount: number;
  readonly fetchedAt: number;
}

export interface ScannerCoinDetailResponse {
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

function computePoiProximityAtr(
  price: number,
  atrVal: number,
  d1: AnalysisResult,
  h4: AnalysisResult
): number | null {
  if (!Number.isFinite(atrVal) || atrVal <= 0 || price <= 0) return null;
  let minDist = Infinity;

  const inspectZones = (a: AnalysisResult) => {
    for (const z of a.srZones) {
      if (z.status !== "active") continue;
      const dist = price < z.low ? z.low - price : price > z.high ? price - z.high : 0;
      if (dist < minDist) minDist = dist;
    }
    for (const ob of [...a.orderBlocks.major, ...a.orderBlocks.internal]) {
      if (ob.status === "invalidated") continue;
      const dist = price < ob.low ? ob.low - price : price > ob.high ? price - ob.high : 0;
      if (dist < minDist) minDist = dist;
    }
    for (const fvg of a.fvgs) {
      if (fvg.status === "filled") continue;
      const dist = price < fvg.low ? fvg.low - price : price > fvg.high ? price - fvg.high : 0;
      if (dist < minDist) minDist = dist;
    }
    if (a.volumeProfile) {
      for (const lv of [a.volumeProfile.poc, a.volumeProfile.vah, a.volumeProfile.val]) {
        const dist = Math.abs(price - lv);
        if (dist < minDist) minDist = dist;
      }
    }
  };

  inspectZones(h4);
  inspectZones(d1);
  if (!Number.isFinite(minDist)) return null;
  return Number((minDist / atrVal).toFixed(2));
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
    readonly minVolumeUsd?: number;
    readonly limit?: number;
    readonly cryptoOnly?: boolean;
    readonly forceRefresh?: boolean;
  } = {}): Promise<ScreenerResponse> {
    const minVolumeUsd = Math.max(
      1_000_000,
      options.minVolumeUsd ?? 50_000_000
    );
    const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 18)));
    const cryptoOnly = options.cryptoOnly ?? true;
    const cacheKey = `${String(cryptoOnly)}:${String(minVolumeUsd)}:${String(limit)}`;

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
            const d1Analysis = analyze(d1Candles, PHASE93B_QUALITY_CONFIG);
            const h4Analysis = analyze(h4Candles, PHASE93B_QUALITY_CONFIG);

            const d1Trend = getCurrentMarketTrend(d1Analysis);
            const h4Trend = getCurrentMarketTrend(h4Analysis);
            const prem = stage1.premiumMap.get(ticker.symbol);
            const fundingRate = prem?.fundingRate ?? 0;
            const fundingExtreme = Math.abs(fundingRate) >= 0.0005;
            const rsVsBtc = ticker.priceChangePercent - stage1.btcChange24h;
            const rangePct =
              ((ticker.highPrice - ticker.lowPrice) / ticker.lastPrice) * 100;
            const lastH4Atr =
              h4Analysis.atr[h4Analysis.atr.length - 1] ?? ticker.lastPrice * 0.02;
            const poiProximityAtr = computePoiProximityAtr(
              ticker.lastPrice,
              lastH4Atr,
              d1Analysis,
              h4Analysis
            );

            let score = 0;
            const reasons: string[] = [];

            // 1. Liquidity
            if (ticker.quoteVolume >= 1_000_000_000) {
              score += 20;
              reasons.push("High Liq ($1B+)");
            } else if (ticker.quoteVolume >= 250_000_000) {
              score += 15;
            } else {
              score += 10;
            }

            // 2. Healthy Volatility
            if (rangePct >= 2 && rangePct <= 12) {
              score += 15;
              reasons.push(`Range ${rangePct.toFixed(1)}%`);
            } else {
              score += 8;
            }

            // 3. Relative Strength/Weakness vs BTC
            const wantedBiasDir =
              dailyBtcBias.bias === "BUY"
                ? "bullish"
                : dailyBtcBias.bias === "SELL"
                  ? "bearish"
                  : "ranging";
            if (
              (wantedBiasDir === "bullish" && rsVsBtc > 0) ||
              (wantedBiasDir === "bearish" && rsVsBtc < 0)
            ) {
              score += 15;
              reasons.push(`RS ${rsVsBtc >= 0 ? "+" : ""}${rsVsBtc.toFixed(1)}%`);
            } else {
              score += 5;
            }

            // 4. HTF Structure Alignment
            if (
              wantedBiasDir !== "ranging" &&
              d1Trend === wantedBiasDir &&
              h4Trend === wantedBiasDir
            ) {
              score += 20;
              reasons.push(`1D+4h ${wantedBiasDir}`);
            } else if (d1Trend === h4Trend && d1Trend !== "ranging") {
              score += 12;
              reasons.push(`1D+4h ${d1Trend}`);
            }

            // 5. HTF POI Proximity
            if (poiProximityAtr !== null && poiProximityAtr <= 1.0) {
              score += 20;
              reasons.push(`At HTF POI (${String(poiProximityAtr)} ATR)`);
            } else if (poiProximityAtr !== null && poiProximityAtr <= 1.5) {
              score += 12;
            }

            // 6. Funding Health
            if (!fundingExtreme) {
              score += 10;
            } else {
              const crowdedWithTrend =
                (fundingRate > 0 && d1Trend === "bullish") ||
                (fundingRate < 0 && d1Trend === "bearish");
              if (crowdedWithTrend) {
                score = Math.max(0, score - 5);
                reasons.push("Crowded funding");
              }
            }

            const live4hSetups = applyHtfAlignmentToTradeSetups(
              h4Analysis.tradeSetups,
              [{ htf: "1d", rawAnalysis: d1Analysis }],
              true,
              "required",
              PHASE93B_QUALITY_CONFIG.setupMinScore
            ).filter((s) => s.status === "active" || s.status === "pending");
            const topSetup = live4hSetups[live4hSetups.length - 1];

            // Pre-Entry Watch Plans reusing d1Analysis & h4Analysis (zero extra API calls)
            const watchPlans = detectPreEntryWatchPlans({
              symbol: ticker.symbol,
              currentPrice: ticker.lastPrice,
              d1Analysis,
              h4Analysis,
              dailyBtcBias,
              derivatives: { fundingRate, fundingExtreme },
              maxPlans: 3,
            });
            const nearestWatch = watchPlans[0];

            rows.push({
              symbol: ticker.symbol,
              lastPrice: ticker.lastPrice,
              priceChangePercent: ticker.priceChangePercent,
              quoteVolume: ticker.quoteVolume,
              rangePct,
              rsVsBtc,
              fundingRate,
              fundingExtreme,
              d1Trend,
              h4Trend,
              screenerScore: Math.min(100, Math.round(score)),
              hasLiveSetup: Boolean(topSetup),
              bestSetupDirection: topSetup ? topSetup.direction : null,
              bestSetupScore: topSetup ? topSetup.score : null,
              watchPlanCount: watchPlans.length,
              nearestWatchDirection: nearestWatch ? nearestWatch.direction : null,
              nearestWatchDistancePct: nearestWatch ? nearestWatch.distancePct : null,
              poiProximityAtr,
              reasons,
            });
          } catch {
            // Skip coin on transient failure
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
    forceRefresh = false
  ): Promise<ScannerCoinDetailResponse> {
    const cleanSymbol = symbol.trim().toUpperCase();
    if (!forceRefresh) {
      const cached = detailCache.get(cleanSymbol);
      if (cached) return cached;
    }

    let pending = inFlightDetail.get(cleanSymbol);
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

        const d1Analysis = analyze(d1Candles, PHASE93B_QUALITY_CONFIG);
        const h4Analysis = analyze(h4Candles, PHASE93B_QUALITY_CONFIG);
        const h1Analysis = analyze(h1Candles, PHASE93B_QUALITY_CONFIG);
        const m15Analysis = analyze(m15Candles, PHASE93B_QUALITY_CONFIG);

        const lastPrice =
          m15Candles[m15Candles.length - 1]?.close ??
          h1Candles[h1Candles.length - 1]?.close ??
          h4Candles[h4Candles.length - 1]?.close ??
          d1Candles[d1Candles.length - 1]?.close ??
          0;

        const mtfTrends = {
          d1: getCurrentMarketTrend(d1Analysis),
          h4: getCurrentMarketTrend(h4Analysis),
          h1: getCurrentMarketTrend(h1Analysis),
          m15: getCurrentMarketTrend(m15Analysis),
        };

        const derivSummary = derivatives
          ? {
              fundingRate: derivatives.fundingRate,
              fundingExtreme: derivatives.fundingExtreme,
              openInterest: derivatives.openInterest,
              oiChange24hPct: derivatives.oiChange24hPct,
            }
          : null;

        const liveEntries = evaluateMtfLiveEntries({
          symbol: cleanSymbol,
          currentPrice: lastPrice,
          d1Analysis,
          h4Analysis,
          h1Analysis,
          m15Analysis,
          dailyBtcBias,
          derivatives: derivSummary,
        });

        const watchPlans = detectPreEntryWatchPlans({
          symbol: cleanSymbol,
          currentPrice: lastPrice,
          d1Analysis,
          h4Analysis,
          dailyBtcBias,
          derivatives: derivSummary,
          maxPlans: 3,
        });

        const lastW1 = w1Candles[w1Candles.length - 1];
        const lastM1 = m1Candles[m1Candles.length - 1];

        const scenarioMap = buildScenarioMap({
          symbol: cleanSymbol,
          currentPrice: lastPrice,
          d1Analysis,
          h4Analysis,
          w1HighLow: lastW1 ? { high: lastW1.high, low: lastW1.low } : null,
          m1HighLow: lastM1 ? { high: lastM1.high, low: lastM1.low } : null,
        });

        const aiSnapshot = formatAiSnapshot({
          symbol: cleanSymbol,
          timeframe: "4h",
          currentPrice: lastPrice,
          dailyBtcBias,
          mtfTrends,
          analysis: h4Analysis,
          derivatives: derivSummary,
          liveEntries,
          watchPlans,
          scenarioMap,
        });

        const response: ScannerCoinDetailResponse = {
          symbol: cleanSymbol,
          lastPrice,
          dailyBtcBias,
          btcIntradayWarning,
          derivatives,
          mtfTrends,
          liveEntries,
          watchPlans,
          scenarioMap,
          aiSnapshot,
          fetchedAt: deps.now(),
        };
        detailCache.set(cleanSymbol, response, DETAIL_TTL_MS);
        return response;
      })().finally(() => {
        inFlightDetail.delete(cleanSymbol);
      });
      inFlightDetail.set(cleanSymbol, pending);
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
