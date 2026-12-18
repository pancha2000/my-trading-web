import type { Timeframe } from "./index.js";

/**
 * Pure closed-candle OHLCV representation stored with UTC seconds timestamps.
 */
export interface Candle {
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
  readonly takerBuyVolume?: number;
  /** Optional exchange kline close time in UTC milliseconds (REST klines). */
  readonly closeTime?: number;
}

export type SwingScope = "internal" | "major";
export type SwingType = "high" | "low";

export interface SwingPoint {
  readonly id: string;
  readonly scope: SwingScope;
  readonly type: SwingType;
  readonly price: number;
  readonly pivotTime: number;
  readonly pivotIndex: number;
  readonly formedAt: number;
  readonly confirmIndex: number;
  readonly status: "active";
}

export type StructureLabelType = "HH" | "HL" | "LH" | "LL";
export type StructureStatus = "active" | "superseded";
export type TrendDirection = "bullish" | "bearish" | "ranging";

export interface StructureLabel {
  readonly id: string;
  readonly swingId: string;
  readonly type: SwingType;
  readonly label: StructureLabelType;
  readonly price: number;
  readonly pivotTime: number;
  readonly pivotIndex: number;
  readonly formedAt: number;
  readonly status: StructureStatus;
  readonly supersededAt?: number;
}

export type SrRole = "support" | "resistance";
export type SrStatus = "active" | "expired" | "merged";

export interface SrZone {
  readonly id: string;
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly startTime: number;
  readonly lastPivotTime: number;
  readonly lastPivotIndex: number;
  readonly lastTouchIndex?: number;
  readonly pivotCount: number;
  readonly touchCount: number;
  readonly qualityTouchCount: number;
  readonly flipCount: number;
  readonly flippedAt?: number;
  readonly strength: number;
  readonly role: SrRole;
  readonly status: SrStatus;
  readonly expiredAt?: number;
  readonly mergedAt?: number;
}

export type FvgDirection = "bullish" | "bearish";
export type FvgStatus = "open" | "partially_mitigated" | "filled" | "expired";

export interface FvgZone {
  readonly id: string;
  readonly direction: FvgDirection;
  readonly initialLow: number;
  readonly initialHigh: number;
  readonly low: number;
  readonly high: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly startTime: number;
  readonly status: FvgStatus;
  readonly mitigatedAt?: number;
  readonly filledAt?: number;
  readonly expiredAt?: number;
}

export type ObQuality = "valid" | "weak";
export type ObStatus = "active" | "tested" | "invalidated";

export interface OrderBlock {
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly scope: SwingScope;
  readonly originTime: number;
  readonly obTime: number;
  readonly startTime: number;
  readonly bodyLow: number;
  readonly bodyHigh: number;
  readonly wickLow: number;
  readonly wickHigh: number;
  readonly low: number;
  readonly high: number;
  readonly quality: ObQuality;
  readonly status: ObStatus;
  readonly testCount: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly testedAt?: number;
  readonly invalidatedAt?: number;
}

export type IfvgStatus = "open" | "tested" | "invalidated";

export interface IfvgZone {
  readonly id: string;
  readonly sourceFvgId: string;
  readonly direction: FvgDirection;
  readonly low: number;
  readonly high: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly startTime: number;
  readonly status: IfvgStatus;
  readonly testCount: number;
  readonly testedAt?: number;
  readonly invalidatedAt?: number;
}

export type BreakerQuality = "confirmed" | "weak";
export type BreakerStatus = "active" | "tested" | "invalidated";

export interface BreakerBlock {
  readonly id: string;
  readonly sourceObId: string;
  readonly direction: "bullish" | "bearish";
  readonly scope: SwingScope;
  readonly originTime: number;
  readonly obTime: number;
  readonly startTime: number;
  readonly bodyLow: number;
  readonly bodyHigh: number;
  readonly wickLow: number;
  readonly wickHigh: number;
  readonly low: number;
  readonly high: number;
  readonly quality: BreakerQuality;
  readonly status: BreakerStatus;
  readonly testCount: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly testedAt?: number;
  readonly invalidatedAt?: number;
}

export type LiquidityLevelKind = "EQH" | "EQL" | "PDH" | "PDL" | "PWH" | "PWL";
export type LiquidityLevelStatus = "active" | "swept" | "consumed" | "expired";

export interface LiquidityLevel {
  readonly id: string;
  readonly kind: LiquidityLevelKind;
  readonly side: "high" | "low";
  readonly price: number;
  readonly startTime: number;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly pivotCount: number;
  readonly status: LiquidityLevelStatus;
  readonly sweptAt?: number;
  readonly consumedAt?: number;
  readonly expiredAt?: number;
}

export interface LiquidityLevelSweep {
  readonly id: string;
  readonly levelId: string;
  readonly kind: LiquidityLevelKind;
  readonly side: "high" | "low";
  readonly level: number;
  readonly sweepPrice: number;
  readonly levelStartTime: number;
  readonly levelFormedAt: number;
  readonly time: number;
  readonly formedAt: number;
}

export type PremiumDiscountStatus = "active" | "superseded";

export interface PremiumDiscountRange {
  readonly id: string;
  readonly high: number;
  readonly low: number;
  readonly equilibrium: number;
  readonly oteLow: number;
  readonly oteHigh: number;
  readonly legDirection: "bullish" | "bearish";
  readonly startTime: number;
  readonly formedAt: number;
  readonly status: PremiumDiscountStatus;
  readonly supersededAt?: number;
}

export interface EngineConfig {
  readonly internalSwingN: number;
  readonly majorSwingN: number;
  readonly srLookbackCandles: number;
  readonly srAtrTolerance: number;
  readonly srMaxZones: number;
  readonly fvgMinAtrMultiple: number;
  readonly fvgMaxAgeCandles: number;
  readonly obUseWick: boolean;
  readonly obRequireFvg: boolean;
  readonly obInvalidateMode: ObInvalidateMode;
  readonly liquidityScope: SwingScope;
  readonly liquidityAtrTolerance: number;
  readonly displacementOnlyWithFvg: boolean;
  readonly setupStrictMode: boolean;
  readonly setupExitMode: TradeExitMode;
  readonly triggerLookbackBars: number;
  readonly setupHtfMode: TradeHtfMode;
  readonly setupEntryMode: TradeEntryMode;
  readonly setupMinRr: number;
  readonly setupSlAtrBuffer: number;
  readonly setupMaxRiskAtr: number;
  readonly setupMinRiskPct: number;
  readonly setupMinScore: number;
  readonly setupRequireRejectionBody: boolean;
  readonly setupRequireKillZone: boolean;
  readonly setupDcaEnabled: boolean;
  readonly setupMaxConcurrentTrades: number;
  readonly setupShockGuard: boolean;
  readonly setupUseHybridConfluence: boolean;
  readonly setupTwoZoneSplit: boolean;
  readonly setupFvgMaxMitigationPct: number;
  readonly setupTpTradeThroughAtr: number;
  readonly setupTpTradeThroughTick: number;
  readonly setupConfirmEntryMode: TradeConfirmEntryMode;
  readonly setupMinNetRr: number;
  readonly setupTriggerScope: TradeTriggerScope;
  readonly setupMinAtrPct: number;
  readonly setupMaxAtrPct: number;
  readonly setupMaxBarRangeAtr: number;
  readonly setupTrailRunnerOnSwing: boolean;
  readonly setupExcludeInternalSwingTargets: boolean;
  readonly setupHtfEmaPeriod: number;
  readonly setupPoiMaxAgeBars: number;
  readonly setupFvgPoiMinAtr: number;
  readonly setupMaxConsecutiveLosses: number;
  readonly setupLossCooldownBars: number;
  readonly setupDailyLossLimitR: number;
  readonly setupRegimeFilter: TradeRegimeFilterMode;
  readonly setupRegimeAdxPeriod: number;
  readonly setupRegimeAdxMin: number;
  readonly setupRegimeAtrWindow: number;
  readonly setupRegimeAtrMinPct: number;
  readonly setupFamilies: readonly TradeSetupFamily[];
  readonly setupUseIfvgPoi: boolean;
  readonly setupIfvgConfluenceScore: number;
  readonly setupMinRelVolume: number;
  readonly setupVpConfluence: boolean;
  readonly setupVpConfluenceScore: number;
  readonly setupAvoidLowVolumeNodeTp: boolean;
  readonly setupPartial1rBe: boolean;
  readonly setupTrailStructureAfterTp1: boolean;
  readonly setupTimeStopBars: number;
  readonly setupShockBlackoutAtrMult: number;
  readonly setupShockBlackoutBars: number;
  readonly newsBlackoutWindowsUtc: readonly number[];
  readonly newsBlackoutMinutes: number;
  readonly setupCrowdingFilter: TradeCrowdingFilterMode;
  readonly setupCrowdingFundingWindowDays: number;
  readonly setupCrowdingFundingHighPct: number;
  readonly setupCrowdingFundingLowPct: number;
  readonly setupCrowdingOiMode: TradeCrowdingOiMode;
  readonly setupCrowdingOiLookbackBars: number;
  readonly vpLookbackCandles: number;
  readonly vpBins: number;
  readonly shockAtrMultiple: number;
  readonly shockVolMultiple: number;
  readonly shockCooldownBars: number;
  readonly trendlineMaxLines: number;
}

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  internalSwingN: 3,
  majorSwingN: 10,
  srLookbackCandles: 1500,
  srAtrTolerance: 0.75,
  srMaxZones: 4,
  fvgMinAtrMultiple: 0.1,
  fvgMaxAgeCandles: 0,
  obUseWick: false,
  obRequireFvg: true,
  obInvalidateMode: "body",
  liquidityScope: "major",
  liquidityAtrTolerance: 0.1,
  displacementOnlyWithFvg: true,
  setupStrictMode: true,
  setupExitMode: "singleTp",
  triggerLookbackBars: 15,
  setupHtfMode: "required",
  setupEntryMode: "midpoint",
  setupMinRr: 2,
  setupSlAtrBuffer: 0.1,
  setupMaxRiskAtr: 3.0,
  setupMinRiskPct: 0.004,
  setupMinScore: 0,
  setupRequireRejectionBody: false,
  setupRequireKillZone: false,
  setupDcaEnabled: false,
  setupMaxConcurrentTrades: 1,
  setupShockGuard: true,
  setupUseHybridConfluence: true,
  setupTwoZoneSplit: false,
  setupFvgMaxMitigationPct: 0.7,
  setupTpTradeThroughAtr: 0,
  setupTpTradeThroughTick: 0,
  setupConfirmEntryMode: "none",
  setupMinNetRr: 0,
  setupTriggerScope: "all",
  setupMinAtrPct: 0,
  setupMaxAtrPct: 0,
  setupMaxBarRangeAtr: 0,
  setupTrailRunnerOnSwing: false,
  setupExcludeInternalSwingTargets: false,
  setupHtfEmaPeriod: 0,
  setupPoiMaxAgeBars: 0,
  setupFvgPoiMinAtr: 0,
  setupMaxConsecutiveLosses: 0,
  setupLossCooldownBars: 0,
  setupDailyLossLimitR: 0,
  setupRegimeFilter: "off",
  setupRegimeAdxPeriod: 14,
  setupRegimeAdxMin: 20,
  setupRegimeAtrWindow: 100,
  setupRegimeAtrMinPct: 0,
  setupFamilies: ["poi_rejection"],
  setupUseIfvgPoi: false,
  setupIfvgConfluenceScore: 0,
  setupMinRelVolume: 0,
  setupVpConfluence: false,
  setupVpConfluenceScore: 0,
  setupAvoidLowVolumeNodeTp: false,
  setupPartial1rBe: false,
  setupTrailStructureAfterTp1: false,
  setupTimeStopBars: 0,
  setupShockBlackoutAtrMult: 0,
  setupShockBlackoutBars: 0,
  newsBlackoutWindowsUtc: [],
  newsBlackoutMinutes: 0,
  setupCrowdingFilter: "off",
  setupCrowdingFundingWindowDays: 30,
  setupCrowdingFundingHighPct: 0.9,
  setupCrowdingFundingLowPct: 0.1,
  setupCrowdingOiMode: "off",
  setupCrowdingOiLookbackBars: 0,
  vpLookbackCandles: 200,
  vpBins: 48,
  shockAtrMultiple: 3.5,
  shockVolMultiple: 3.0,
  shockCooldownBars: 4,
  trendlineMaxLines: 3,
};

export type StructureBreakType = "BOS" | "CHoCH";
export type StructureBreakDirection = "bullish" | "bearish";
export type StructureBreakTrendState = "none" | "bullish" | "bearish";
export type StructureBreakScopeSetting = "internal" | "major" | "both";

export interface StructureBreak {
  readonly id: string;
  readonly type: StructureBreakType;
  readonly direction: StructureBreakDirection;
  readonly level: number;
  readonly pivotTime: number;
  readonly breakTime: number;
  readonly scope: SwingScope;
  readonly trendBefore: StructureBreakTrendState;
  readonly trendAfter: StructureBreakDirection;
  readonly formedAt: number;
  readonly status: "active";
}

export interface LiquiditySweepRecord {
  readonly id: string;
  readonly side: "high" | "low";
  readonly level: number;
  readonly pivotTime: number;
  readonly sweepTime: number;
  readonly scope: SwingScope;
  readonly formedAt: number;
}

export type SessionKind = "asia" | "london" | "newYork";
export type KillZoneKind = "londonKz" | "nyAmKz" | "londonCloseKz";

export interface SessionBand {
  readonly id: string;
  readonly kind: SessionKind;
  /** UTC calendar date YYYYMMDD */
  readonly dayKey: number;
  readonly startTime: number;
  readonly endTime: number;
  readonly windowStartUtc: number;
  readonly windowEndUtc: number;
  readonly high: number;
  readonly low: number;
  readonly formedAt: number;
  readonly closed: boolean;
  readonly closedAt?: number;
}

export interface KillZoneBand {
  readonly id: string;
  readonly kind: KillZoneKind;
  /** America/New_York calendar date YYYYMMDD */
  readonly dayKey: number;
  readonly startTime: number;
  readonly endTime: number;
  readonly formedAt: number;
  readonly closed: boolean;
  readonly closedAt?: number;
}

export type SessionLevelStatus = "active" | "swept" | "consumed";

export interface SessionLevel {
  readonly id: string;
  readonly sessionKind: SessionKind;
  readonly dayKey: number;
  readonly side: "high" | "low";
  readonly price: number;
  readonly startTime: number;
  readonly formedAt: number;
  readonly status: SessionLevelStatus;
  readonly sweptAt?: number;
  readonly consumedAt?: number;
}

export interface SessionSweep {
  readonly id: string;
  readonly levelId: string;
  readonly sessionKind: SessionKind;
  readonly side: "high" | "low";
  readonly price: number;
  readonly levelStartTime: number;
  readonly levelFormedAt: number;
  readonly time: number;
  readonly formedAt: number;
}

export interface SessionsResult {
  readonly bands: readonly SessionBand[];
  readonly killZones: readonly KillZoneBand[];
  readonly levels: readonly SessionLevel[];
  readonly sweeps: readonly SessionSweep[];
}

export interface DisplacementCandle {
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly candleTime: number;
  readonly candleIndex: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly body: number;
  readonly range: number;
  readonly atr: number;
  readonly atrMultiple: number;
  readonly bodyRatio: number;
  readonly formedAt: number;
  readonly fvgId?: string;
}

export type InducementStatus = "active" | "taken";

export interface InducementPoint {
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly side: "high" | "low";
  readonly breakId: string;
  readonly breakType: StructureBreakType;
  readonly breakTime: number;
  readonly swingId: string;
  readonly price: number;
  readonly pivotTime: number;
  readonly pivotIndex: number;
  readonly formedAt: number;
  readonly status: InducementStatus;
  readonly takenAt?: number;
}

export type ObInvalidateMode = "wick" | "body";
export type TradeHtfMode = "required" | "score";
export type TradeExitMode = "singleTp" | "partialBe" | "structureBe";
export type TradeRiskTier = "full" | "half";
export type SetupGrade = "A+" | "A" | "B";
export type TradeDirection = "long" | "short";
export type TradeEntryMode = "midpoint" | "nearEdge";
export type TradeConfirmEntryMode = "none" | "engulfing" | "micro_bos";
export type TradeTriggerScope = "all" | "external";
export type TradeRegimeFilterMode =
  | "off"
  | "trend_only"
  | "range_only"
  | "adaptive";
export type TradeCrowdingFilterMode =
  | "off"
  | "funding_only"
  | "funding_and_oi";
export type TradeCrowdingOiMode = "off" | "confirm_rising" | "block_falling";

export interface HistoricalFundingPoint {
  readonly fundingTime: number; // unix seconds (UTC settlement time)
  readonly fundingRate: number; // signed decimal rate (e.g. 0.0001 = 0.01%)
}

export interface HistoricalOpenInterestPoint {
  readonly time: number; // unix seconds
  readonly sumOpenInterest: number;
  readonly sumOpenInterestValue?: number;
}

export interface TradeSetupDerivativesContext {
  readonly fundingRates?: readonly HistoricalFundingPoint[];
  readonly openInterestHist?: readonly HistoricalOpenInterestPoint[];
}
export type MarketRegimeState = "trending" | "ranging";
export type TradeSetupFamily =
  | "poi_rejection"
  | "trend_pullback"
  | "breakout_retest";
export type TradePoiKind = "ob" | "fvg" | "breaker" | "ifvg";
export type TradeSetupStatus =
  | "pending"
  | "active"
  | "tp1"
  | "tp2"
  | "stopped"
  | "expired";

export interface TradeDcaAdd {
  readonly poiId: string;
  readonly poiKind: TradePoiKind;
  readonly price: number;
  readonly sizeMultiplier: 0.5;
  readonly filledAt: number;
}

export interface TradeSetup {
  readonly id: string;
  readonly family?: TradeSetupFamily;
  readonly direction: TradeDirection;
  readonly poiKind: TradePoiKind;
  readonly poiId: string;
  readonly poiLow: number;
  readonly poiHigh: number;
  readonly entry: number;
  readonly effectiveEntry: number;
  readonly stopLoss: number;
  readonly tp1: number;
  readonly tp2: number | null;
  readonly risk: number;
  readonly tp1Rr: number;
  readonly tp2Rr: number | null;
  readonly rewardRisk: number;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly reasonsLine: string;
  readonly strictMode: boolean;
  readonly htfAligned: boolean;
  readonly hasSweep: boolean;
  readonly hasValidPoiBonus: boolean;
  readonly inPdZone: boolean;
  readonly inOteZone: boolean;
  readonly inKillZone: boolean;
  readonly hasDisplacement: boolean;
  readonly dcaEnabled: boolean;
  readonly dcaAdds: readonly TradeDcaAdd[];
  readonly riskTier: TradeRiskTier;
  readonly riskMultiplier: 1 | 0.5;
  readonly hasVpConfluence: boolean;
  readonly hasSrConfluence: boolean;
  readonly hasAbsorption: boolean;
  readonly zone2Entry?: number;
  readonly atrValue?: number;
  readonly regimeState?: MarketRegimeState;
  readonly formedAt: number;
  readonly formIndex: number;
  readonly status: TradeSetupStatus;
  readonly filledAt?: number;
  readonly tp1At?: number;
  readonly tp2At?: number;
  readonly stoppedAt?: number;
  readonly expiredAt?: number;
  readonly resolvedAt?: number;
  readonly realizedR: number | null;
  readonly isRunnerOpen?: boolean;
}

export interface TradeSetupStats {
  readonly total: number;
  readonly resolved: number;
  readonly wins: number;
  readonly losses: number;
  readonly pending: number;
  readonly active: number;
  readonly tp1: number;
  readonly tp2: number;
  readonly openRunners: number;
  readonly stopped: number;
  readonly expired: number;
  readonly winRate: number;
  readonly averageR: number;
}

export interface TradeSetupFunnel {
  readonly totalBars: number;
  readonly noMajorTrend: number;
  readonly notInPdZone: number;
  readonly noRecentTrigger: number;
  readonly noTouchedPoi: number;
  readonly failedRejection: number;
  readonly riskTooSmall: number;
  readonly riskTooLarge: number;
  readonly noTargetOrLowRr: number;
  readonly failedKillZone: number;
  readonly failedHtf: number;
  readonly blockedByShock: number;
  readonly lowScore: number;
  readonly alreadyInTrade: number;
  readonly expiredOnOpen: number;
  readonly filled: number;
}

export interface CandleDeltaPoint {
  readonly time: number;
  readonly buyVolume: number;
  readonly sellVolume: number;
  readonly delta: number;
  readonly cvd: number;
  readonly deltaRatio: number;
  readonly isExact: boolean;
}

export interface AbsorptionSignal {
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly time: number;
  readonly candleIndex: number;
  readonly price: number;
  readonly volumeRatio: number;
  readonly delta: number;
  readonly formedAt: number;
}

export interface VolatilityShock {
  readonly id: string;
  readonly direction: "up" | "down" | "whipsaw";
  readonly time: number;
  readonly candleIndex: number;
  readonly rangeAtrMultiple: number;
  readonly volumeRatio: number;
  readonly cooldownUntilIndex: number;
  readonly formedAt: number;
}

export interface OrderFlowResult {
  readonly deltas: readonly CandleDeltaPoint[];
  readonly absorptions: readonly AbsorptionSignal[];
  readonly shocks: readonly VolatilityShock[];
}

export interface VolumeProfileBin {
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly volume: number;
  readonly buyVolume: number;
  readonly sellVolume: number;
}

export interface VolumeProfileResult {
  readonly startTime: number;
  readonly endTime: number;
  readonly formedAt: number;
  readonly lookbackUsed: number;
  readonly totalVolume: number;
  readonly poc: number;
  readonly vah: number;
  readonly val: number;
  readonly lvns: readonly number[];
  readonly bins: readonly VolumeProfileBin[];
}

export interface EstimatedLiqCluster {
  readonly id: string;
  readonly side: "long_liq" | "short_liq";
  readonly leverageTier: 10 | 25 | 50;
  readonly price: number;
  readonly weight: number;
  readonly sourceSwingTime: number;
  readonly formedAt: number;
  readonly status: "active" | "consumed";
  readonly consumedAt?: number;
  readonly estimated: true;
}

export type TrendlineSide = "support" | "resistance";
export type TrendlineStatus = "active" | "broken";

export interface Trendline {
  readonly id: string;
  readonly side: TrendlineSide;
  readonly startTime: number;
  readonly startPrice: number;
  readonly startIndex: number;
  readonly anchorTime: number;
  readonly anchorPrice: number;
  readonly anchorIndex: number;
  readonly slopePerSec: number;
  readonly slopePerBar: number;
  readonly touchCount: number;
  readonly touchTimes: readonly number[];
  readonly formedAt: number;
  readonly formIndex: number;
  readonly status: TrendlineStatus;
  readonly brokenAt?: number;
  readonly brokenIndex?: number;
  readonly brokenPrice?: number;
  readonly retestedAt?: number;
}

export type PinnedItemKind = "sr" | "trendline" | "ob" | "fvg" | "vp";
export type PinnedDirection = "bullish" | "bearish" | "neutral";

export interface PinnedBandPayload {
  readonly shape: "band";
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly startTime: number;
  readonly formedAt: number;
}

export interface PinnedTrendlinePayload {
  readonly shape: "trendline";
  readonly side: TrendlineSide;
  readonly startTime: number;
  readonly startPrice: number;
  readonly anchorTime: number;
  readonly anchorPrice: number;
  readonly slopePerSec: number;
  readonly formedAt: number;
}

export interface PinnedLinePayload {
  readonly shape: "line";
  readonly price: number;
  readonly startTime: number;
  readonly formedAt: number;
}

export type PinnedItemPayload =
  | PinnedBandPayload
  | PinnedTrendlinePayload
  | PinnedLinePayload;

export interface PinnedItem {
  readonly id: string;
  readonly symbol: string;
  readonly sourceTf: Timeframe;
  readonly kind: PinnedItemKind;
  readonly label: string;
  readonly direction: PinnedDirection;
  readonly payload: PinnedItemPayload;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface EvaluatedPinnedItem extends PinnedItem {
  readonly broken: boolean;
  readonly brokenAt?: number;
  readonly tested: boolean;
}

export type DailyBtcBiasVerdict = "BUY" | "SELL" | "RANGING";

export interface DailyBtcBiasResult {
  readonly dayKey: string;
  readonly bias: DailyBtcBiasVerdict;
  readonly btcPrice: number;
  readonly d1Trend: TrendDirection;
  readonly h4Trend: TrendDirection;
  readonly inDiscount: boolean;
  readonly inPremium: boolean;
  readonly pdhSwept: boolean;
  readonly pdlSwept: boolean;
  readonly prevWeekHigh: number | null;
  readonly prevWeekLow: number | null;
  readonly prevMonthHigh: number | null;
  readonly prevMonthLow: number | null;
  readonly keyLevels: readonly { readonly label: string; readonly price: number }[];
  readonly reasons: readonly string[];
  readonly computedAt: number;
}

export interface ScenarioMagnet {
  readonly label: string;
  readonly price: number;
  readonly distancePct: number;
  readonly timeframe: Timeframe | "1w" | "1M";
  readonly kind: string;
}

export interface IfThenScenario {
  readonly direction: "bullish" | "bearish";
  readonly zoneLabel: string;
  readonly zoneLow: number;
  readonly zoneHigh: number;
  readonly condition: string;
  readonly targetLabel: string;
  readonly targetPrice: number;
  readonly invalidation: number;
}

export interface ScenarioMapResult {
  readonly symbol: string;
  readonly currentPrice: number;
  readonly upsideMagnets: readonly ScenarioMagnet[];
  readonly downsideMagnets: readonly ScenarioMagnet[];
  readonly bullishScenario: IfThenScenario | null;
  readonly bearishScenario: IfThenScenario | null;
  readonly invalidationLevel: number | null;
  readonly summaryLines: readonly string[];
}

export interface DerivativesContextSummary {
  readonly fundingRate: number;
  readonly fundingExtreme: boolean;
  readonly openInterest?: number;
  readonly oiChange24hPct?: number | null;
}

export type MtfEntryCategory = "Swing" | "MTF Scalp" | "Watch Plan";
export type MtfChaseStatus =
  | "fresh"
  | "active_near_entry"
  | "in_drawdown"
  | "running_late";

export interface MtfEntryConfirmation {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
}

export interface MtfInspectArtifacts {
  readonly srZone?: SrZone;
  readonly trendline?: Trendline;
  readonly poi?: {
    readonly kind: TradePoiKind;
    readonly low: number;
    readonly high: number;
    readonly startTime: number;
    readonly formedAt: number;
    readonly direction: "bullish" | "bearish";
    readonly label: string;
  };
  readonly vp?: {
    readonly poc: number;
    readonly vah: number;
    readonly val: number;
    readonly formedAt: number;
  } | null;
  readonly sweepTime?: number;
  readonly chochTime?: number;
  readonly confirmations: readonly MtfEntryConfirmation[];
}

export interface MtfLiveEntry {
  readonly id: string;
  readonly category: MtfEntryCategory;
  readonly sourceTf: Timeframe;
  readonly htfAlignedWith: readonly Timeframe[];
  readonly setup: TradeSetup;
  readonly chaseStatus: MtfChaseStatus;
  readonly progressToTp1Pct: number;
  readonly riskTier: TradeRiskTier;
  readonly riskMultiplier: 1 | 0.5;
  readonly grade?: SetupGrade;
  readonly warnings: readonly string[];
  readonly inspectArtifacts: MtfInspectArtifacts;
}

export interface PreEntryWatchPlan {
  readonly id: string;
  readonly direction: TradeDirection;
  readonly sourceTf: Timeframe;
  readonly zoneKind: "ob" | "sr" | "fvg";
  readonly zoneLabel: string;
  readonly zoneLow: number;
  readonly zoneHigh: number;
  readonly entry1: number;
  readonly zone2Entry: number;
  readonly stopLoss: number;
  readonly tp1: number;
  readonly tp2: number | null;
  readonly rewardRisk: number;
  readonly distancePct: number;
  readonly status: "approaching" | "watching";
  readonly score: number;
  readonly riskTier: TradeRiskTier;
  readonly riskMultiplier: 1 | 0.5;
  readonly grade?: SetupGrade;
  readonly reasons: readonly string[];
  readonly warnings: readonly string[];
  readonly cancelRules: readonly string[];
  readonly inspectArtifacts: MtfInspectArtifacts;
}

export interface AnalysisResult {
  readonly atr: readonly number[];
  readonly swings: {
    readonly internal: readonly SwingPoint[];
    readonly major: readonly SwingPoint[];
  };
  readonly structure: {
    readonly labels: readonly StructureLabel[];
    readonly trend: TrendDirection;
  };
  readonly structureBreaks: {
    readonly internal: readonly StructureBreak[];
    readonly major: readonly StructureBreak[];
  };
  readonly sweeps: {
    readonly internal: readonly LiquiditySweepRecord[];
    readonly major: readonly LiquiditySweepRecord[];
  };
  readonly srZones: readonly SrZone[];
  readonly fvgs: readonly FvgZone[];
  readonly ifvgs: readonly IfvgZone[];
  readonly orderBlocks: {
    readonly internal: readonly OrderBlock[];
    readonly major: readonly OrderBlock[];
  };
  readonly breakers: {
    readonly internal: readonly BreakerBlock[];
    readonly major: readonly BreakerBlock[];
  };
  readonly liquidity: {
    readonly levels: readonly LiquidityLevel[];
    readonly sweeps: readonly LiquidityLevelSweep[];
  };
  readonly premiumDiscount: readonly PremiumDiscountRange[];
  readonly sessions: SessionsResult;
  readonly displacements: readonly DisplacementCandle[];
  readonly inducements: readonly InducementPoint[];
  readonly tradeSetups: readonly TradeSetup[];
  readonly orderFlow: OrderFlowResult;
  readonly volumeProfile: VolumeProfileResult | null;
  readonly estimatedLiquidations: readonly EstimatedLiqCluster[];
  readonly trendlines: readonly Trendline[];
  readonly lastClosedTime: number | null;
}
