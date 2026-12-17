import type {
  BacktestMetrics,
  BacktestParams,
  BacktestSuiteResult,
  Candle,
  DailyBtcBiasResult,
  JournalStats,
  ManualDrawing,
  ManualDrawingKind,
  ManualDrawingPayload,
  ManualDrawingVisibility,
  MatrixComparisonRow,
  MtfLiveEntry,
  PinnedDirection,
  PinnedItem,
  PinnedItemKind,
  PinnedItemPayload,
  PreEntryWatchPlan,
  ScenarioMapResult,
  SetupGrade,
  StrategyProfileName,
  SymbolClass,
  Timeframe,
  TrackedTrade,
  TrackedTradeMode,
  TrackedTradeSource,
  TradeDirection,
  TradeEntryMode,
  TradeHtfMode,
  TrendDirection,
} from "@trading-app/engine";
import type { SymbolInfo } from "../types.js";

export interface BacktestApiRequest {
  readonly profile?: StrategyProfileName;
  readonly symbol: string;
  readonly interval: Timeframe;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly candleLimit?: number;
  readonly baselineParams?: Partial<BacktestParams>;
  readonly minRrValues?: readonly number[];
  readonly entryModes?: readonly TradeEntryMode[];
  readonly slAtrBuffers?: readonly number[];
  readonly htfModes?: readonly TradeHtfMode[];
  readonly requireKillZoneOptions?: readonly boolean[];
  readonly dcaOptions?: readonly boolean[];
  readonly runWalkForward?: boolean;
  readonly includeFunding?: boolean;
  readonly tpTradeThroughAtr?: number;
  readonly costMultiplier?: number;
}

export interface BacktestCostModelInfo {
  readonly symbolClass: SymbolClass;
  readonly feeRatePerSide: number;
  readonly entrySlippageRate: number;
  readonly stopSlippageMultiplier: number;
  readonly costMultiplier: number;
  readonly fundingCostEnabled: boolean;
  readonly fundingRateCount: number;
}

export interface BacktestApiResponse extends BacktestSuiteResult {
  readonly symbol: string;
  readonly interval: Timeframe;
  readonly stressedMetrics?: BacktestMetrics;
  readonly costModel?: BacktestCostModelInfo;
}

export interface BacktestMatrixApiRequest {
  readonly profile?: StrategyProfileName;
  readonly symbols?: readonly string[];
  readonly timeframes?: readonly Timeframe[];
  readonly candleLimit?: number;
  readonly preset?: "default" | "phase93" | "phase93b";
  readonly includeFunding?: boolean;
  readonly costMultiplier?: number;
}

export interface BacktestMatrixApiResponse {
  readonly profile?: StrategyProfileName;
  readonly feeRatePerSide: number;
  readonly slippageRatePerSide: number;
  readonly altSlippageRatePerSide?: number;
  readonly stopSlippageMultiplier?: number;
  readonly costMultiplier?: number;
  readonly fundingCostEnabled?: boolean;
  readonly rows: readonly MatrixComparisonRow[];
}

export async function fetchSymbols(signal?: AbortSignal): Promise<SymbolInfo[]> {
  const resp = await fetch("/api/symbols", { signal });
  if (!resp.ok) {
    throw new Error(`Failed to load symbols (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { symbols?: SymbolInfo[] };
  return Array.isArray(data.symbols) ? data.symbols : [];
}

export async function fetchKlines(
  symbol: string,
  interval: Timeframe,
  limit = 1500,
  endTimeMs?: number,
  signal?: AbortSignal
): Promise<Candle[]> {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(limit),
  });
  if (endTimeMs !== undefined) {
    params.set("endTime", String(endTimeMs));
  }
  const resp = await fetch(`/api/klines?${params.toString()}`, { signal });
  if (!resp.ok) {
    throw new Error(`Failed to load klines (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { candles?: Candle[] };
  return Array.isArray(data.candles) ? data.candles : [];
}

export async function fetchServerTime(signal?: AbortSignal): Promise<number> {
  const resp = await fetch("/api/time", { signal });
  if (!resp.ok) {
    throw new Error(`Failed to load server time (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { serverTime?: number };
  return typeof data.serverTime === "number" ? data.serverTime : Date.now();
}

export async function runServerBacktest(
  request: BacktestApiRequest,
  signal?: AbortSignal
): Promise<BacktestApiResponse> {
  const resp = await fetch("/api/backtest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(request),
    signal,
  });
  const body = (await resp.json()) as Partial<BacktestApiResponse> & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(body.error ?? `Backtest failed (${String(resp.status)})`);
  }
  return body as BacktestApiResponse;
}

export async function runServerBacktestMatrix(
  request: BacktestMatrixApiRequest = {},
  signal?: AbortSignal
): Promise<BacktestMatrixApiResponse> {
  const resp = await fetch("/api/backtest/matrix", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(request),
    signal,
  });
  const body = (await resp.json()) as Partial<BacktestMatrixApiResponse> & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      body.error ?? `Matrix backtest failed (${String(resp.status)})`
    );
  }
  return body as BacktestMatrixApiResponse;
}

export interface DerivativesSnapshot {
  readonly symbol: string;
  readonly markPrice: number;
  readonly indexPrice: number;
  readonly fundingRate: number;
  readonly nextFundingTime: number;
  readonly fundingExtreme: boolean;
  readonly openInterest: number;
  readonly openInterestValue: number | null;
  readonly oiChange1hPct: number | null;
  readonly oiChange24hPct: number | null;
  readonly fetchedAt: number;
}

export async function fetchDerivatives(
  symbol: string,
  signal?: AbortSignal
): Promise<DerivativesSnapshot> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/derivatives?${params.toString()}`, { signal });
  if (!resp.ok) {
    throw new Error(`Failed to fetch derivatives (${String(resp.status)})`);
  }
  return (await resp.json()) as DerivativesSnapshot;
}

export interface AuthStatusResponse {
  readonly authRequired: boolean;
  readonly authenticated: boolean;
}

export async function fetchAuthStatus(
  signal?: AbortSignal
): Promise<AuthStatusResponse> {
  const resp = await fetch("/api/auth/status", {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch auth status (${String(resp.status)})`);
  }
  return (await resp.json()) as AuthStatusResponse;
}

export async function loginOwner(password: string): Promise<boolean> {
  const resp = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ password }),
  });
  if (!resp.ok) {
    return false;
  }
  const data = (await resp.json()) as { authenticated?: boolean };
  return data.authenticated === true;
}

export async function logoutOwner(): Promise<AuthStatusResponse> {
  const resp = await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
  });
  if (!resp.ok) {
    throw new Error(`Logout failed (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { authenticated?: boolean };
  return {
    authRequired: data.authenticated === false,
    authenticated: data.authenticated === true,
  };
}

export interface PinUpsertInput {
  readonly id: string;
  readonly symbol: string;
  readonly sourceTf: Timeframe;
  readonly kind: PinnedItemKind;
  readonly label: string;
  readonly direction: PinnedDirection;
  readonly payload: PinnedItemPayload;
}

export async function fetchPins(
  symbol: string,
  signal?: AbortSignal
): Promise<PinnedItem[]> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/pins?${params.toString()}`, {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch pins (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { pins?: PinnedItem[] };
  return Array.isArray(data.pins) ? data.pins : [];
}

export async function upsertPin(input: PinUpsertInput): Promise<PinnedItem> {
  const resp = await fetch("/api/pins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = (await resp.json()) as { pin?: PinnedItem; error?: string };
  if (!resp.ok || !data.pin) {
    throw new Error(data.error ?? `Failed to save pin (${String(resp.status)})`);
  }
  return data.pin;
}

export async function deletePinById(id: string): Promise<void> {
  const resp = await fetch(`/api/pins/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!resp.ok && resp.status !== 404) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      data.error ?? `Failed to delete pin (${String(resp.status)})`
    );
  }
}

export async function deletePinsBySymbol(
  symbol: string,
  ids?: readonly string[]
): Promise<number> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/pins?${params.toString()}`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(ids ? { ids } : {}),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    deletedCount?: number;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      data.error ?? `Failed to clear pins (${String(resp.status)})`
    );
  }
  return data.deletedCount ?? 0;
}

export interface DailyBtcBiasResponse {
  readonly today: DailyBtcBiasResult;
  readonly history: readonly DailyBtcBiasResult[];
}

export interface BtcIntradayWarning {
  readonly active: boolean;
  readonly btcLivePrice: number;
  readonly intradayMovePct: number;
  readonly btc24hPct: number;
  readonly message: string | null;
}

export type ScannerBucket = "volume" | "mover" | "watchlist";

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

export interface ScreenerCoinRow {
  readonly symbol: string;
  readonly bucket: ScannerBucket;
  readonly buckets: readonly ScannerBucket[];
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
  readonly profile?: StrategyProfileName;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly btcIntradayWarning: BtcIntradayWarning;
  readonly coins: readonly ScreenerCoinRow[];
  readonly universeSize: number;
  readonly scannedCount: number;
  readonly bucketCounts?: UniverseBucketCounts;
  readonly watchlist?: readonly string[];
  readonly fetchedAt: number;
}

export interface ScannerCoinDetailResponse {
  readonly profile?: StrategyProfileName;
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

export async function fetchDailyBtcBias(
  signal?: AbortSignal
): Promise<DailyBtcBiasResponse> {
  const resp = await fetch("/api/btc-bias", { signal });
  if (!resp.ok) {
    throw new Error(`Failed to fetch BTC bias (${String(resp.status)})`);
  }
  return (await resp.json()) as DailyBtcBiasResponse;
}

export async function refreshDailyBtcBias(): Promise<DailyBtcBiasResponse> {
  const resp = await fetch("/api/btc-bias/refresh", {
    method: "POST",
    credentials: "include",
  });
  const data = (await resp.json().catch(() => ({}))) as DailyBtcBiasResponse & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      data.error ?? `Failed to refresh BTC bias (${String(resp.status)})`
    );
  }
  return data;
}

export async function fetchScanner(
  options: {
    readonly profile?: StrategyProfileName;
    readonly minVolume?: number;
    readonly limit?: number;
    readonly cryptoOnly?: boolean;
    readonly forceRefresh?: boolean;
  } = {},
  signal?: AbortSignal
): Promise<ScreenerResponse> {
  const params = new URLSearchParams();
  if (options.profile !== undefined) {
    params.set("profile", options.profile);
  }
  if (options.minVolume !== undefined) {
    params.set("minVolume", String(options.minVolume));
  }
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  if (options.cryptoOnly !== undefined) {
    params.set("cryptoOnly", String(options.cryptoOnly));
  }
  if (options.forceRefresh) {
    params.set("forceRefresh", "true");
  }
  const query = params.toString();
  const resp = await fetch(`/api/scanner${query ? `?${query}` : ""}`, {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to load scanner (${String(resp.status)})`);
  }
  return (await resp.json()) as ScreenerResponse;
}

export async function fetchScannerWatchlist(
  signal?: AbortSignal
): Promise<readonly string[]> {
  const resp = await fetch("/api/scanner/watchlist", {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to load watchlist (${String(resp.status)})`);
  }
  const body = (await resp.json()) as { readonly symbols?: readonly string[] };
  return body.symbols ?? [];
}

export async function updateScannerWatchlist(
  symbols: readonly string[] | string
): Promise<readonly string[]> {
  const resp = await fetch("/api/scanner/watchlist", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ symbols }),
  });
  const body = (await resp.json().catch(() => ({}))) as {
    readonly symbols?: readonly string[];
    readonly error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      body.error ?? `Failed to update watchlist (${String(resp.status)})`
    );
  }
  return body.symbols ?? [];
}

export async function fetchScannerCoinDetail(
  symbol: string,
  forceRefresh = false,
  signal?: AbortSignal,
  profile?: StrategyProfileName
): Promise<ScannerCoinDetailResponse> {
  const params = new URLSearchParams();
  if (forceRefresh) params.set("forceRefresh", "true");
  if (profile !== undefined) params.set("profile", profile);
  const qs = params.toString();
  const query = qs ? `?${qs}` : "";
  const resp = await fetch(
    `/api/scanner/coin/${encodeURIComponent(symbol)}${query}`,
    { credentials: "include", signal }
  );
  if (!resp.ok) {
    throw new Error(
      `Failed to load scanner detail for ${symbol} (${String(resp.status)})`
    );
  }
  return (await resp.json()) as ScannerCoinDetailResponse;
}

export interface DrawingUpsertInput {
  readonly id: string;
  readonly symbol: string;
  readonly sourceTf: Timeframe;
  readonly kind: ManualDrawingKind;
  readonly color: string;
  readonly label: string;
  readonly locked: boolean;
  readonly visibility: ManualDrawingVisibility;
  readonly payload: ManualDrawingPayload;
}

export async function fetchDrawings(
  symbol: string,
  signal?: AbortSignal
): Promise<ManualDrawing[]> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/drawings?${params.toString()}`, {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch drawings (${String(resp.status)})`);
  }
  const data = (await resp.json()) as { drawings?: ManualDrawing[] };
  return Array.isArray(data.drawings) ? data.drawings : [];
}

export async function saveDrawing(
  input: DrawingUpsertInput
): Promise<ManualDrawing> {
  const resp = await fetch("/api/drawings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    drawing?: ManualDrawing;
    error?: string;
  };
  if (!resp.ok || !data.drawing) {
    throw new Error(
      data.error ?? `Failed to save drawing (${String(resp.status)})`
    );
  }
  return data.drawing;
}

export async function updateDrawing(
  id: string,
  input: DrawingUpsertInput
): Promise<ManualDrawing> {
  const resp = await fetch(`/api/drawings/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    drawing?: ManualDrawing;
    error?: string;
  };
  if (!resp.ok || !data.drawing) {
    throw new Error(
      data.error ?? `Failed to update drawing (${String(resp.status)})`
    );
  }
  return data.drawing;
}

export async function deleteDrawing(id: string): Promise<void> {
  const resp = await fetch(`/api/drawings/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!resp.ok && resp.status !== 404) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      data.error ?? `Failed to delete drawing (${String(resp.status)})`
    );
  }
}

export async function clearDrawings(symbol: string): Promise<number> {
  const params = new URLSearchParams({ symbol });
  const resp = await fetch(`/api/drawings?${params.toString()}`, {
    method: "DELETE",
    credentials: "include",
  });
  const data = (await resp.json().catch(() => ({}))) as {
    deletedCount?: number;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      data.error ?? `Failed to clear drawings (${String(resp.status)})`
    );
  }
  return data.deletedCount ?? 0;
}

export interface TrackTradeInput {
  readonly id?: string;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly source: TrackedTradeSource;
  readonly mode?: TrackedTradeMode;
  readonly direction: TradeDirection;
  readonly status?: "pending" | "active";
  readonly entry1: number;
  readonly zone2Entry?: number | null;
  readonly initialStopLoss: number;
  readonly tp1: number;
  readonly tp2?: number | null;
  readonly riskMultiplier?: 1 | 0.5;
  readonly grade?: SetupGrade;
  readonly notes?: string;
  readonly currentPrice?: number;
  readonly filledAt?: number;
}

export interface TradesListResponse {
  readonly trades: readonly TrackedTrade[];
  readonly stats: JournalStats;
}

export async function fetchTrades(
  signal?: AbortSignal
): Promise<TradesListResponse> {
  const resp = await fetch("/api/trades", {
    credentials: "include",
    signal,
  });
  if (!resp.ok) {
    throw new Error(`Failed to fetch tracked trades (${String(resp.status)})`);
  }
  return (await resp.json()) as TradesListResponse;
}

export async function createTrackedTrade(
  input: TrackTradeInput
): Promise<TrackedTrade> {
  const resp = await fetch("/api/trades", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    trade?: TrackedTrade;
    error?: string;
  };
  if (!resp.ok || !data.trade) {
    throw new Error(
      data.error ?? `Failed to track trade (${String(resp.status)})`
    );
  }
  return data.trade;
}

export async function runTradeAction(
  id: string,
  action: "cancel" | "move_be" | "skip_zone2" | "close_now",
  closePrice?: number
): Promise<TrackedTrade> {
  const resp = await fetch(`/api/trades/${encodeURIComponent(id)}/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({
      action,
      ...(closePrice !== undefined ? { closePrice } : {}),
    }),
  });
  const data = (await resp.json().catch(() => ({}))) as {
    trade?: TrackedTrade;
    error?: string;
  };
  if (!resp.ok || !data.trade) {
    throw new Error(
      data.error ?? `Failed to update trade (${String(resp.status)})`
    );
  }
  return data.trade;
}

export async function evaluateTrackedTrades(): Promise<TradesListResponse> {
  const resp = await fetch("/api/trades/evaluate", {
    method: "POST",
    credentials: "include",
  });
  const data = (await resp.json().catch(() => ({}))) as TradesListResponse & {
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(
      data.error ?? `Failed to evaluate tracked trades (${String(resp.status)})`
    );
  }
  return data;
}

export async function deleteTrackedTrade(id: string): Promise<void> {
  const resp = await fetch(`/api/trades/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!resp.ok && resp.status !== 404) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      data.error ?? `Failed to delete trade (${String(resp.status)})`
    );
  }
}

export interface BotApiKeyMetadata {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
  readonly revokedAt: number | null;
}

export interface CreateBotKeyResponse {
  readonly key: BotApiKeyMetadata;
  readonly plainKey: string;
}

export async function fetchBotKeys(): Promise<readonly BotApiKeyMetadata[]> {
  const resp = await fetch("/api/bot-keys", {
    credentials: "include",
  });
  const data = (await resp.json().catch(() => ({}))) as {
    keys?: readonly BotApiKeyMetadata[];
    error?: string;
  };
  if (!resp.ok || !data.keys) {
    throw new Error(
      data.error ?? `Failed to fetch bot API keys (${String(resp.status)})`
    );
  }
  return data.keys;
}

export async function createBotKey(name: string): Promise<CreateBotKeyResponse> {
  const resp = await fetch("/api/bot-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ name }),
  });
  const data = (await resp.json().catch(() => ({}))) as Partial<CreateBotKeyResponse> & {
    error?: string;
  };
  if (!resp.ok || !data.key || !data.plainKey) {
    throw new Error(
      data.error ?? `Failed to create bot API key (${String(resp.status)})`
    );
  }
  return { key: data.key, plainKey: data.plainKey };
}

export async function revokeBotKey(id: string): Promise<void> {
  const resp = await fetch(`/api/bot-keys/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!resp.ok) {
    const data = (await resp.json().catch(() => ({}))) as { error?: string };
    throw new Error(
      data.error ?? `Failed to revoke bot API key (${String(resp.status)})`
    );
  }
}
