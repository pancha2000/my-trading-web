export const TIMEFRAMES = [
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "8h",
  "12h",
  "1d",
] as const;

export type Timeframe = (typeof TIMEFRAMES)[number];

export const TIMEFRAME_SECONDS: Readonly<Record<Timeframe, number>> = {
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

export function isTimeframe(value: string): value is Timeframe {
  return (TIMEFRAMES as readonly string[]).includes(value);
}

export * from "./types.js";
export { candleTrueRange, computeAtr } from "./atr.js";
export {
  validateCandleSeriesQuality,
  type CandleQualityOptions,
  type CandleQualityReport,
} from "./dataQuality.js";
export {
  classifyMarketRegimeAt,
  computeAdxSeries,
  computeAtrPercentileAt,
  evaluateCausalHtfStructureState,
  type MarketRegimeConfig,
  type MarketRegimeSnapshot,
  type RegimeHtfOverlay,
} from "./regime.js";
export { detectSwings } from "./swings.js";
export { detectMarketStructure, getCurrentMarketTrend } from "./structure.js";
export { detectStructureBreaks, selectStructureBreaks } from "./bosChoch.js";
export { detectFvgs, selectFvgs } from "./fvg.js";
export { detectIfvgs, selectIfvgs } from "./ifvg.js";
export { detectOrderBlocks, selectOrderBlocks } from "./ob.js";
export { detectBreakers, selectBreakers } from "./breaker.js";
export {
  detectLiquidity,
  selectLiquidityLevels,
  selectLiquiditySweeps,
} from "./liquidity.js";
export {
  detectDisplacements,
  selectDisplacements,
  type DisplacementConfig,
} from "./displacement.js";
export { detectInducements, selectInducements } from "./inducement.js";
export {
  detectPremiumDiscount,
  getActivePremiumDiscount,
} from "./premiumDiscount.js";
export {
  applyHtfAlignmentToTradeSetups,
  classifySetupGrade,
  computeTradeSetupStats,
  detectTradeSetups,
  detectTradeSetupsWithDiagnostics,
  evaluateCausalCrowdingFilter,
  selectTradeSetups,
  type CausalCrowdingDecision,
  type TradeSetupConfig,
  type TradeSetupDetectionResult,
  type TradeSetupEngineInputs,
  type TradeSetupHtfContext,
  type TradeSetupHtfInput,
} from "./tradeSetup.js";
export {
  DEFAULT_ALT_SLIPPAGE_RATE_PER_SIDE,
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_MATRIX_VARIANTS,
  DEFAULT_MIN_TEST_TRADES,
  DEFAULT_MIN_TRAIN_TRADES,
  DEFAULT_SLIPPAGE_RATE_PER_SIDE,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
  PHASE_93_MATRIX_VARIANTS,
  PHASE_93B_MATRIX_VARIANTS,
  aggregateMatrixRows,
  classifySymbol,
  computeCausalReturnCorrelation,
  computeTradeFundingR,
  computeTradeNetR,
  evaluateBacktestParams,
  evaluateProposalCriteria,
  evaluateRollingWalkForward,
  evaluateSetupsMetrics,
  evaluateWalkForwardComparisonMatrix,
  formatProfitFactor,
  getDefaultSlippageForSymbol,
  pickBestTrainRow,
  prepareBacktestContext,
  runBacktest,
  runBacktestSuite,
  simulatePortfolioRisk,
  type BacktestCostOptions,
  type BacktestMetrics,
  type BacktestParams,
  type BacktestRunResult,
  type BacktestSuiteOptions,
  type BacktestSuiteResult,
  type BacktestSweepRow,
  type DirectionMetrics,
  type EquityPoint,
  type GradeMetrics,
  type HistoricalFundingRate,
  type HtfCandleSeriesInput,
  type MatrixComparisonRow,
  type MatrixVariantAggregate,
  type MatrixVariantSpec,
  type MonthlyMetricsRow,
  type PortfolioRejectedTrade,
  type PortfolioRejectionReason,
  type PortfolioRiskOptions,
  type PortfolioRiskSimulationResult,
  type PortfolioRiskTradeInput,
  type PreparedBacktestContext,
  type ProposalCriterionCheck,
  type RollingWalkForwardOptions,
  type RollingWalkForwardResult,
  type RollingWalkForwardWindow,
  type SymbolClass,
  type WalkForwardResult,
} from "./backtest.js";
export {
  KILL_ZONE_DEFS,
  KILL_ZONE_LABELS,
  SESSION_DEFS,
  SESSION_LABELS,
  createIntlNyTimeResolver,
  detectSessions,
  isTimestampInKillZone,
  selectSessionLevels,
  selectSessionSweeps,
  type NyLocalTime,
  type NyTimeResolver,
} from "./sessions.js";
export {
  detectOrderFlow,
  isInShockCooldown,
  splitCandleBuySellVolume,
  type OrderFlowConfig,
} from "./orderFlow.js";
export {
  computeVolumeProfileWindow,
  detectVolumeProfile,
  extractVolumeProfileHvnZones,
  type VolumeProfileConfig,
  type VolumeProfileHvnZone,
} from "./volumeProfile.js";
export {
  detectEstimatedLiquidations,
  selectEstimatedLiquidations,
} from "./liquidations.js";
export {
  detectTrendlines,
  projectTrendlinePriceAtTime,
  selectTopTrendlines,
} from "./trendlines.js";
export { evaluatePinnedItems, isPinVisibleOnTimeframe } from "./pins.js";
export { detectSrZones, selectTopSrZones } from "./sr.js";
export { analyze } from "./analyze.js";
export { IncrementalEngineSession } from "./session.js";
export {
  DEFAULT_HTF_MAPPING,
  analyzeHtfOverlay,
  filterClosedHtfCandles,
  findFirstLtfCandleAtOrAfter,
  getHtfCloseTime,
  projectHtfAnalysis,
  resolveHtfTimeframes,
  type HtfBreakerItem,
  type HtfFvgItem,
  type HtfIfvgItem,
  type HtfLiquidityItem,
  type HtfMode,
  type HtfOrderBlockItem,
  type HtfOverlayOptions,
  type HtfOverlayResult,
  type HtfSelection,
} from "./htf.js";
export {
  computeDailyBtcBias,
  type ComputeDailyBtcBiasInput,
} from "./dailyBias.js";
export {
  buildScenarioMap,
  type BuildScenarioMapInput,
} from "./scenarioMap.js";
export {
  CONFIRM_TRAIL_STRATEGY_CONFIG,
  CONFIRM_TRAIL_STRATEGY_PROFILE,
  DEFAULT_STRATEGY_CONFIG,
  DEFAULT_STRATEGY_PROFILE,
  QUALITY1H_KILLZONE_CONFIG_HASH,
  QUALITY1H_KILLZONE_STRATEGY_CONFIG,
  QUALITY1H_KILLZONE_STRATEGY_PROFILE,
  QUALITY93B_STRATEGY_CONFIG,
  QUALITY93B_STRATEGY_PROFILE,
  STRATEGY_PROFILES,
  STRATEGY_PROFILE_NAMES,
  TRAIL_ATR_STRATEGY_CONFIG,
  TRAIL_ATR_STRATEGY_PROFILE,
  computeConfigHash,
  getStrategyProfile,
  isStrategyProfileName,
  migrateLegacyTradeHtfMode,
  serializeEngineConfig,
  type StrategyProfile,
  type StrategyProfileName,
} from "./profiles.js";
export {
  LIVE_SETUP_MAX_AGE_BARS,
  PHASE93B_QUALITY_CONFIG,
  detectPreEntryWatchPlans,
  evaluateMtfLiveEntries,
  isLiveSetupStale,
  isSetupInvalidatedOrCompleted,
  watchPlanToInspectEntry,
  type DetectPreEntryWatchPlansInput,
  type EvaluateMtfLiveEntriesInput,
} from "./mtfEntry.js";
export {
  formatAiSnapshot,
  type FormatAiSnapshotInput,
} from "./aiSnapshot.js";
export {
  FIB_OTE_LEVELS,
  computeFibLevels,
  computeMeasureMetrics,
  computePositionMetrics,
  isDrawingVisibleOnTimeframe,
  translateDrawingPayload,
  type DrawingPoint,
  type FibLevelItem,
  type ManualDrawing,
  type ManualDrawingKind,
  type ManualDrawingPayload,
  type ManualDrawingVisibility,
  type MeasureMetrics,
  type PositionMetrics,
} from "./drawings.js";
export {
  computeJournalStats,
  computeTradeRealizedR,
  evaluateTrackedTradeLifecycle,
  type EvaluateTrackedTradeContext,
  type JournalStats,
  type TrackedTrade,
  type TrackedTradeAlert,
  type TrackedTradeAlertCode,
  type TrackedTradeMode,
  type TrackedTradeSource,
  type TrackedTradeStatus,
} from "./tradeMonitor.js";
export {
  computeSafeLeverage,
  formatSignalPrice,
  formatTradeSignalMessage,
  formatTradeUpdateMessage,
  getDefaultMaxLeverageForSymbol,
  type FormatTradeSignalInput,
  type FormattedSignalCard,
  type SignalFormatOptions,
  type SignalRoiTarget,
} from "./signalFormatter.js";
