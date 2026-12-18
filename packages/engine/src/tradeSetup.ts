import { candleTrueRange } from "./atr.js";
import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";
import { isInShockCooldown } from "./orderFlow.js";
import {
  classifyMarketRegimeAt,
  computeAdxSeries,
  type MarketRegimeSnapshot,
} from "./regime.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type BreakerBlock,
  type Candle,
  type DisplacementCandle,
  type FvgZone,
  type HistoricalFundingPoint,
  type HistoricalOpenInterestPoint,
  type IfvgZone,
  type InducementPoint,
  type KillZoneBand,
  type LiquidityLevel,
  type LiquidityLevelSweep,
  type LiquiditySweepRecord,
  type MarketRegimeState,
  type OrderBlock,
  type OrderFlowResult,
  type PremiumDiscountRange,
  type SessionLevel,
  type SessionSweep,
  type SetupGrade,
  type SrZone,
  type StructureBreak,
  type StructureLabel,
  type SwingPoint,
  type TradeConfirmEntryMode,
  type TradeCrowdingFilterMode,
  type TradeCrowdingOiMode,
  type TradeDcaAdd,
  type TradeDirection,
  type TradeEntryMode,
  type TradeExitMode,
  type TradeHtfMode,
  type TradePoiKind,
  type TradeRegimeFilterMode,
  type TradeRiskTier,
  type TradeSetup,
  type TradeSetupDerivativesContext,
  type TradeSetupFamily,
  type TradeSetupFunnel,
  type TradeSetupStats,
  type TradeSetupStatus,
  type TradeTriggerScope,
  type TrendDirection,
} from "./types.js";
import {
  computeVolumeProfileWindow,
  extractVolumeProfileHvnZones,
  type VolumeProfileHvnZone,
} from "./volumeProfile.js";

export interface TradeSetupHtfInput {
  readonly htf: Timeframe;
  readonly rawAnalysis: AnalysisResult | null;
  readonly candles?: readonly Candle[];
}

export interface TradeSetupHtfContext {
  readonly overlays: readonly TradeSetupHtfInput[];
  readonly enabled: boolean;
  readonly mode: TradeHtfMode;
}

export interface TradeSetupConfig {
  readonly setupStrictMode?: boolean;
  readonly setupExitMode?: TradeExitMode;
  readonly triggerLookbackBars?: number;
  readonly setupHtfMode?: TradeHtfMode;
  readonly setupEntryMode?: TradeEntryMode;
  readonly setupMinRr?: number;
  readonly setupSlAtrBuffer?: number;
  readonly setupMaxRiskAtr?: number;
  readonly setupMinRiskPct?: number;
  readonly setupMinScore?: number;
  readonly setupRequireRejectionBody?: boolean;
  readonly setupRequireKillZone?: boolean;
  readonly setupDcaEnabled?: boolean;
  readonly setupMaxConcurrentTrades?: number;
  readonly setupShockGuard?: boolean;
  readonly setupUseHybridConfluence?: boolean;
  readonly setupTwoZoneSplit?: boolean;
  readonly setupFvgMaxMitigationPct?: number;
  readonly setupTpTradeThroughAtr?: number;
  readonly setupTpTradeThroughTick?: number;
  readonly setupConfirmEntryMode?: TradeConfirmEntryMode;
  readonly setupMinNetRr?: number;
  readonly setupCostRatePerSide?: number;
  readonly setupTriggerScope?: TradeTriggerScope;
  readonly setupMinAtrPct?: number;
  readonly setupMaxAtrPct?: number;
  readonly setupMaxBarRangeAtr?: number;
  readonly setupTrailRunnerOnSwing?: boolean;
  readonly setupExcludeInternalSwingTargets?: boolean;
  readonly setupHtfEmaPeriod?: number;
  readonly setupPoiMaxAgeBars?: number;
  readonly setupFvgPoiMinAtr?: number;
  readonly setupMaxConsecutiveLosses?: number;
  readonly setupLossCooldownBars?: number;
  readonly setupDailyLossLimitR?: number;
  readonly setupRegimeFilter?: TradeRegimeFilterMode;
  readonly setupRegimeAdxPeriod?: number;
  readonly setupRegimeAdxMin?: number;
  readonly setupRegimeAtrWindow?: number;
  readonly setupRegimeAtrMinPct?: number;
  readonly setupFamilies?: readonly TradeSetupFamily[];
  readonly setupUseIfvgPoi?: boolean;
  readonly setupIfvgConfluenceScore?: number;
  readonly setupMinRelVolume?: number;
  readonly setupVpConfluence?: boolean;
  readonly setupVpConfluenceScore?: number;
  readonly setupAvoidLowVolumeNodeTp?: boolean;
  readonly setupPartial1rBe?: boolean;
  readonly setupTrailStructureAfterTp1?: boolean;
  readonly setupTimeStopBars?: number;
  readonly setupShockBlackoutAtrMult?: number;
  readonly setupShockBlackoutBars?: number;
  readonly newsBlackoutWindowsUtc?: readonly number[];
  readonly newsBlackoutMinutes?: number;
  readonly setupCrowdingFilter?: TradeCrowdingFilterMode;
  readonly setupCrowdingFundingWindowDays?: number;
  readonly setupCrowdingFundingHighPct?: number;
  readonly setupCrowdingFundingLowPct?: number;
  readonly setupCrowdingOiMode?: TradeCrowdingOiMode;
  readonly setupCrowdingOiLookbackBars?: number;
  readonly derivatives?: TradeSetupDerivativesContext;
  readonly vpLookbackCandles?: number;
  readonly vpBins?: number;
  readonly htfContext?: TradeSetupHtfContext;
}

export interface TradeSetupDetectionResult {
  readonly setups: TradeSetup[];
  readonly funnel: TradeSetupFunnel;
}

const LEGACY_TRIGGER_LOOKBACK_BARS = 50;
const EXPIRY_BARS = 100;
const MAX_DCA_ADDS = 2;
const MAX_DCA_WORST_CASE_R = 1.5;
const DEFAULT_COST_RATE_PER_SIDE = 0.0005;
const SCORE_HTF = 20;
const SCORE_SWEEP = 20;
const SCORE_VALID_POI = 20;
const SCORE_PD = 15;
const SCORE_OTE = 10;
const SCORE_KZ = 15;
const SCORE_DISP = 10;
const SCORE_VP = 10;
const SCORE_SR = 10;
const SCORE_ABS = 10;

interface PoiCandidate {
  readonly kind: TradePoiKind;
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly initialLow: number;
  readonly initialHigh: number;
  low: number;
  high: number;
  readonly legOriginLow: number;
  readonly legOriginHigh: number;
  readonly formedAt: number;
  readonly formBarIdx: number;
  readonly initialAtrRatio: number;
  readonly goneAt?: number;
  readonly hasValidBonus: boolean;
  readonly hasDisplacementOrigin: boolean;
  readonly originTime: number;
}

function isPoiEligibleForSetup(
  p: PoiCandidate,
  fvgMaxMitigationPct: number
): boolean {
  if (p.kind !== "fvg" && p.kind !== "ifvg") return true;
  const initialSpan = p.initialHigh - p.initialLow;
  if (initialSpan <= 0 || p.high <= p.low) return false;
  const mitigatedRatio = 1 - (p.high - p.low) / initialSpan;
  return mitigatedRatio <= fvgMaxMitigationPct + 1e-9;
}

function shrinkActiveFvgPois(
  activePois: readonly PoiCandidate[],
  candle: Candle
): void {
  for (const p of activePois) {
    if (p.kind !== "fvg" && p.kind !== "ifvg") continue;
    if (p.direction === "bullish") {
      if (candle.low < p.high) {
        p.high = Math.max(p.initialLow, Math.min(p.high, candle.low));
      }
    } else if (candle.high > p.low) {
      p.low = Math.min(p.initialHigh, Math.max(p.low, candle.high));
    }
  }
}

interface TargetCandidate {
  readonly side: "high" | "low";
  readonly price: number;
  readonly formedAt: number;
  readonly consumedAt?: number;
}

interface MutableSetup {
  readonly id: string;
  readonly family?: TradeSetupFamily;
  readonly direction: TradeDirection;
  readonly poiKind: TradePoiKind;
  readonly poiId: string;
  readonly poiLow: number;
  readonly poiHigh: number;
  entry: number;
  effectiveEntry: number;
  readonly stopLoss: number;
  readonly tp1: number;
  readonly tp2: number | null;
  risk: number;
  tp1Rr: number;
  tp2Rr: number | null;
  rewardRisk: number;
  readonly score: number;
  readonly reasons: readonly string[];
  readonly reasonsLine: string;
  readonly exitMode: TradeExitMode;
  readonly strictMode: boolean;
  readonly htfAligned: boolean;
  readonly hasSweep: boolean;
  readonly hasValidPoiBonus: boolean;
  readonly inPdZone: boolean;
  readonly inOteZone: boolean;
  readonly inKillZone: boolean;
  readonly hasDisplacement: boolean;
  readonly dcaEnabled: boolean;
  readonly dcaAdds: TradeDcaAdd[];
  readonly usedDcaTriggerIds: Set<string>;
  pendingDcaTriggerId: string | null;
  riskTier: TradeRiskTier;
  riskMultiplier: 1 | 0.5;
  readonly hasVpConfluence: boolean;
  readonly hasSrConfluence: boolean;
  readonly hasAbsorption: boolean;
  zone2Entry?: number;
  atrValue?: number;
  regimeState?: MarketRegimeState;
  runnerBeArmed: boolean;
  trailingStopLoss?: number;
  partial1rBooked?: boolean;
  reachedHalfR?: boolean;
  isRunnerOpen?: boolean;
  readonly formedAt: number;
  readonly formIndex: number;
  status: TradeSetupStatus;
  filledAt?: number;
  filledIndex?: number;
  tp1At?: number;
  tp2At?: number;
  stoppedAt?: number;
  expiredAt?: number;
  resolvedAt?: number;
  realizedR: number | null;
}

/**
 * Pure causal setup grade classifier (`"A+" | "A" | "B"`) derived strictly
 * from attributes known at `formedAt` (score, HTF alignment, regime state, family).
 */
export function classifySetupGrade(input: {
  readonly score: number;
  readonly htfAligned: boolean;
  readonly regimeState?: MarketRegimeState;
  readonly family?: TradeSetupFamily;
}): SetupGrade {
  const family = input.family ?? "poi_rejection";
  const isRanging = input.regimeState === "ranging";
  if (
    input.htfAligned &&
    !isRanging &&
    (family === "poi_rejection" ? input.score >= 80 : input.score >= 85)
  ) {
    return "A+";
  }
  if (
    (input.htfAligned &&
      input.score >= 65 &&
      !(isRanging && input.score < 75)) ||
    (!isRanging && input.score >= 75)
  ) {
    return "A";
  }
  return "B";
}

function computeRiskTier(
  htfAligned: boolean,
  score: number,
  atrVal: number,
  entry: number
): { readonly riskTier: TradeRiskTier; readonly riskMultiplier: 1 | 0.5 } {
  const highVol =
    atrVal > 0 && entry > 0 ? atrVal / Math.max(entry, 1e-9) > 0.03 : false;
  const riskTier: TradeRiskTier =
    htfAligned && score >= 75 && !highVol ? "full" : "half";
  return {
    riskTier,
    riskMultiplier: riskTier === "full" ? 1 : 0.5,
  };
}

function computePositionR(setup: MutableSetup, exitPrice: number): number {
  const dirSign = setup.direction === "long" ? 1 : -1;
  const initialWeight = setup.zone2Entry !== undefined ? 0.5 : 1.0;
  const entryR =
    exitPrice === setup.stopLoss
      ? -1
      : (dirSign * (exitPrice - setup.entry)) / setup.risk;
  if (setup.dcaAdds.length === 0) {
    return initialWeight * entryR;
  }
  let totalR = initialWeight * entryR;
  for (const add of setup.dcaAdds) {
    totalR +=
      (add.sizeMultiplier * dirSign * (exitPrice - add.price)) / setup.risk;
  }
  return totalR;
}

function toImmutableSetup(s: MutableSetup): TradeSetup {
  return {
    id: s.id,
    ...(s.family !== undefined ? { family: s.family } : {}),
    direction: s.direction,
    poiKind: s.poiKind,
    poiId: s.poiId,
    poiLow: s.poiLow,
    poiHigh: s.poiHigh,
    entry: s.entry,
    effectiveEntry: s.effectiveEntry,
    stopLoss: s.stopLoss,
    tp1: s.tp1,
    tp2: s.tp2,
    risk: s.risk,
    tp1Rr: s.tp1Rr,
    tp2Rr: s.tp2Rr,
    rewardRisk: s.rewardRisk,
    score: s.score,
    reasons: s.reasons,
    reasonsLine: s.reasonsLine,
    strictMode: s.strictMode,
    htfAligned: s.htfAligned,
    hasSweep: s.hasSweep,
    hasValidPoiBonus: s.hasValidPoiBonus,
    inPdZone: s.inPdZone,
    inOteZone: s.inOteZone,
    inKillZone: s.inKillZone,
    hasDisplacement: s.hasDisplacement,
    dcaEnabled: s.dcaEnabled,
    dcaAdds: [...s.dcaAdds],
    riskTier: s.riskTier,
    riskMultiplier: s.riskMultiplier,
    hasVpConfluence: s.hasVpConfluence,
    hasSrConfluence: s.hasSrConfluence,
    hasAbsorption: s.hasAbsorption,
    ...(s.zone2Entry !== undefined ? { zone2Entry: s.zone2Entry } : {}),
    ...(s.atrValue !== undefined ? { atrValue: s.atrValue } : {}),
    ...(s.regimeState !== undefined ? { regimeState: s.regimeState } : {}),
    formedAt: s.formedAt,
    formIndex: s.formIndex,
    status: s.status,
    ...(s.filledAt !== undefined ? { filledAt: s.filledAt } : {}),
    ...(s.tp1At !== undefined ? { tp1At: s.tp1At } : {}),
    ...(s.tp2At !== undefined ? { tp2At: s.tp2At } : {}),
    ...(s.stoppedAt !== undefined ? { stoppedAt: s.stoppedAt } : {}),
    ...(s.expiredAt !== undefined ? { expiredAt: s.expiredAt } : {}),
    ...(s.resolvedAt !== undefined ? { resolvedAt: s.resolvedAt } : {}),
    ...(s.isRunnerOpen ? { isRunnerOpen: true } : {}),
    realizedR: s.realizedR,
  };
}

function computeCausalStructureTrend(
  labels: readonly StructureLabel[],
  asOfTime: number
): TrendDirection {
  const active: StructureLabel[] = [];
  for (const label of labels) {
    if (label.formedAt > asOfTime) break;
    if (label.supersededAt !== undefined && label.supersededAt <= asOfTime) {
      continue;
    }
    active.push(label);
  }
  if (active.length < 2) return "ranging";
  const prev = active[active.length - 2];
  const curr = active[active.length - 1];
  if (!prev || !curr) return "ranging";
  const pair = `${prev.label}:${curr.label}`;
  if (pair === "HH:HL" || pair === "HL:HH") return "bullish";
  if (pair === "LH:LL" || pair === "LL:LH") return "bearish";
  return "ranging";
}

function findCausalHtfTrend(
  htf: Timeframe,
  rawAnalysis: AnalysisResult,
  asOfLtfTime: number
): TrendDirection {
  const duration = TIMEFRAME_SECONDS[htf];
  let latestBreak: StructureBreak | null = null;
  for (const brk of rawAnalysis.structureBreaks.major) {
    if (brk.formedAt + duration > asOfLtfTime) break;
    latestBreak = brk;
  }
  if (latestBreak) {
    return latestBreak.trendAfter;
  }

  const active: StructureLabel[] = [];
  for (const label of rawAnalysis.structure.labels) {
    const visibleAt = label.formedAt + duration;
    if (visibleAt > asOfLtfTime) break;
    if (
      label.supersededAt !== undefined &&
      label.supersededAt + duration <= asOfLtfTime
    ) {
      continue;
    }
    active.push(label);
  }
  if (active.length < 2) return "ranging";
  const prev = active[active.length - 2];
  const curr = active[active.length - 1];
  if (!prev || !curr) return "ranging";
  const pair = `${prev.label}:${curr.label}`;
  if (pair === "HH:HL" || pair === "HL:HH") return "bullish";
  if (pair === "LH:LL" || pair === "LL:LH") return "bearish";
  return "ranging";
}

interface HtfEmaPoint {
  readonly visibleAt: number;
  readonly close: number;
  readonly ema: number;
  readonly prevEma: number;
}

function buildHtfEmaTimeline(
  htf: Timeframe,
  candles: readonly Candle[],
  period: number
): HtfEmaPoint[] {
  if (period <= 0 || candles.length === 0) return [];
  const duration = TIMEFRAME_SECONDS[htf];
  const k = 2 / (period + 1);
  const first = candles[0];
  if (!first) return [];
  let ema = first.close;
  const out: HtfEmaPoint[] = [];
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c) continue;
    const prevEma = ema;
    ema = i === 0 ? c.close : c.close * k + ema * (1 - k);
    out.push({
      visibleAt: c.time + duration,
      close: c.close,
      ema,
      prevEma,
    });
  }
  return out;
}

function findCausalHtfEmaDirection(
  timeline: readonly HtfEmaPoint[],
  asOfLtfTime: number
): TrendDirection {
  if (timeline.length < 2) return "ranging";
  let lo = 0;
  let hi = timeline.length - 1;
  let matchIdx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pt = timeline[mid];
    if (pt && pt.visibleAt <= asOfLtfTime) {
      matchIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (matchIdx < 1) return "ranging";
  const pt = timeline[matchIdx];
  if (!pt) return "ranging";
  if (pt.close > pt.ema && pt.ema > pt.prevEma) return "bullish";
  if (pt.close < pt.ema && pt.ema < pt.prevEma) return "bearish";
  return "ranging";
}

function hasDisplacementNearTime(
  displacements: readonly DisplacementCandle[],
  direction: "bullish" | "bearish",
  originTime: number,
  asOfTime: number,
  windowSeconds: number
): boolean {
  for (const d of displacements) {
    if (d.formedAt > asOfTime) break;
    if (d.direction !== direction) continue;
    if (Math.abs(d.candleTime - originTime) <= windowSeconds) {
      return true;
    }
  }
  return false;
}

function isInsideKillZone(
  killZones: readonly KillZoneBand[],
  candleTime: number
): boolean {
  for (const kz of killZones) {
    if (kz.startTime <= candleTime && candleTime <= kz.endTime) {
      return true;
    }
  }
  return false;
}

function buildScoreAndReasons(params: {
  readonly direction: TradeDirection;
  readonly poiKind: TradePoiKind;
  readonly htfAligned: boolean;
  readonly hasSweep: boolean;
  readonly hasValidPoiBonus: boolean;
  readonly inPdZone: boolean;
  readonly inOteZone: boolean;
  readonly inKillZone: boolean;
  readonly hasDisplacement: boolean;
  readonly hasVpConfluence?: boolean;
  readonly hasSrConfluence?: boolean;
  readonly hasAbsorption?: boolean;
  readonly ifvgConfluenceScore?: number;
  readonly vpPocHvnBonus?: number;
}): {
  readonly score: number;
  readonly reasons: string[];
  readonly reasonsLine: string;
} {
  let score = 0;
  const reasons: string[] = [];

  if (params.htfAligned) {
    score += SCORE_HTF;
    reasons.push("HTF aligned");
  }
  if (params.hasSweep) {
    score += SCORE_SWEEP;
    reasons.push("Sweep before entry");
  }
  if (params.hasValidPoiBonus) {
    score += SCORE_VALID_POI;
    reasons.push(
      params.poiKind === "breaker" ? "Confirmed breaker" : "Valid OB"
    );
  }
  if (params.inPdZone) {
    score += SCORE_PD;
    reasons.push(params.direction === "long" ? "Discount" : "Premium");
  }
  if (params.inOteZone) {
    score += SCORE_OTE;
    reasons.push("OTE 62-79%");
  }
  if (params.inKillZone) {
    score += SCORE_KZ;
    reasons.push("Kill zone");
  }
  if (params.hasDisplacement) {
    score += SCORE_DISP;
    reasons.push("Displacement");
  }
  if (params.hasVpConfluence) {
    score += SCORE_VP;
    reasons.push("VP");
  }
  if (params.hasSrConfluence) {
    score += SCORE_SR;
    reasons.push("S/R");
  }
  if (params.hasAbsorption) {
    score += SCORE_ABS;
    reasons.push("ABS");
  }
  if (params.ifvgConfluenceScore && params.ifvgConfluenceScore > 0) {
    score += params.ifvgConfluenceScore;
    reasons.push("IFVG");
  }
  if (params.vpPocHvnBonus && params.vpPocHvnBonus > 0) {
    score += params.vpPocHvnBonus;
    reasons.push("VP POC/HVN");
  }

  return {
    score: Math.min(100, score),
    reasons,
    reasonsLine: reasons.join(" · "),
  };
}

function doesPoiOverlapPocOrHvn(
  poiLow: number,
  poiHigh: number,
  atrVal: number,
  vp: ReturnType<typeof computeVolumeProfileWindow>,
  hvnZones: readonly VolumeProfileHvnZone[]
): boolean {
  if (!vp || vp.totalVolume <= 0) return false;
  const tol = 0.5 * atrVal;
  const lo = poiLow - tol;
  const hi = poiHigh + tol;
  if (vp.poc >= lo && vp.poc <= hi) {
    return true;
  }
  for (const hvn of hvnZones) {
    if (hvn.low <= hi && hvn.high >= lo) {
      return true;
    }
  }
  return false;
}

function isRejectionCandle(
  candle: Candle,
  direction: TradeDirection,
  poi: PoiCandidate,
  requireBodyRatio: boolean
): boolean {
  const range = candle.high - candle.low;
  if (range <= 0) return false;

  if (direction === "long") {
    if (candle.close <= candle.open) return false;
    if (candle.close < poi.low) return false;
    if (requireBodyRatio && candle.close - candle.open < 0.5 * range) {
      return false;
    }
    return true;
  }

  if (candle.close >= candle.open) return false;
  if (candle.close > poi.high) return false;
  if (requireBodyRatio && candle.open - candle.close < 0.5 * range) {
    return false;
  }
  return true;
}

function matchesConfirmEntry(
  candles: readonly Candle[],
  idx: number,
  direction: TradeDirection,
  poi: PoiCandidate,
  internalBreaksByIdx: ReadonlyMap<number, readonly StructureBreak[]>,
  mode: TradeConfirmEntryMode
): boolean {
  if (mode === "none") return true;
  const curr = candles[idx];
  if (!curr) return false;

  if (mode === "engulfing") {
    if (idx < 1) return false;
    const prev = candles[idx - 1];
    if (!prev) return false;
    if (direction === "long") {
      return (
        curr.close > curr.open &&
        prev.close < prev.open &&
        curr.close > prev.open &&
        curr.open <= prev.close
      );
    }
    return (
      curr.close < curr.open &&
      prev.close > prev.open &&
      curr.close < prev.open &&
      curr.open >= prev.close
    );
  }

  // "micro_bos": directional close accompanied by recent internal break (<= 2 bars) or 2-bar high/low close-out
  const wantedDir: "bullish" | "bearish" =
    direction === "long" ? "bullish" : "bearish";
  if (direction === "long" ? curr.close <= curr.open : curr.close >= curr.open) {
    return false;
  }
  for (let look = Math.max(0, idx - 2); look <= idx; look++) {
    const breaksHere = internalBreaksByIdx.get(look);
    if (
      breaksHere?.some(
        (b) => b.direction === wantedDir && b.formedAt > poi.formedAt
      )
    ) {
      return true;
    }
  }
  if (idx >= 2) {
    const p1 = candles[idx - 1];
    const p2 = candles[idx - 2];
    if (p1 && p2) {
      if (direction === "long") {
        return curr.close > Math.max(p1.high, p2.high);
      }
      return curr.close < Math.min(p1.low, p2.low);
    }
  }
  return false;
}

function computeEstimatedWinCostR(
  entry: number,
  risk: number,
  costRatePerSide: number
): number {
  if (risk <= 0 || !Number.isFinite(risk)) return Number.POSITIVE_INFINITY;
  return (2 * costRatePerSide * entry) / risk;
}

function computeWorstCaseLossR(
  setup: MutableSetup,
  candidateAddPrice: number
): number {
  const dirSign = setup.direction === "long" ? 1 : -1;
  const initialWeight = setup.zone2Entry !== undefined ? 0.5 : 1.0;
  let worstR = initialWeight;
  for (const add of setup.dcaAdds) {
    worstR +=
      (add.sizeMultiplier * dirSign * (add.price - setup.stopLoss)) /
      setup.risk;
  }
  worstR +=
    (0.5 * dirSign * (candidateAddPrice - setup.stopLoss)) / setup.risk;
  return worstR;
}

function updateEffectiveEntry(setup: MutableSetup): void {
  const initialWeight = setup.zone2Entry !== undefined ? 0.5 : 1.0;
  let totalWeight = initialWeight;
  let weightedSum = initialWeight * setup.entry;
  for (const add of setup.dcaAdds) {
    totalWeight += add.sizeMultiplier;
    weightedSum += add.sizeMultiplier * add.price;
  }
  setup.effectiveEntry = weightedSum / totalWeight;
}

function evaluateStopAndTargets(
  setup: MutableSetup,
  candle: Candle,
  internalBosList: readonly StructureBreak[] = [],
  tpTradeThroughAtr = 0,
  tpTradeThroughTick = 0,
  internalSwingsAtBar: readonly SwingPoint[] = [],
  trailRunnerOnSwing = false,
  exitOpts: {
    readonly partial1rBe?: boolean;
    readonly trailStructureAfterTp1?: boolean;
    readonly timeStopBars?: number;
    readonly barIndex?: number;
  } = {}
): boolean {
  const dir = setup.direction;
  const partial1rBe = exitOpts.partial1rBe ?? false;
  const trailStructureAfterTp1 = exitOpts.trailStructureAfterTp1 ?? false;
  const timeStopBars = exitOpts.timeStopBars ?? 0;
  const barIndex = exitOpts.barIndex ?? setup.formIndex;
  const wantedDir: "bullish" | "bearish" =
    dir === "long" ? "bullish" : "bearish";
  const hasAlignedBosAfterFill = internalBosList.some(
    (b) =>
      b.direction === wantedDir &&
      (setup.filledAt === undefined || b.formedAt > setup.filledAt)
  );
  const hitOriginalSl =
    dir === "long"
      ? candle.low <= setup.stopLoss
      : candle.high >= setup.stopLoss;
  const tpPad = Math.max(
    0,
    tpTradeThroughTick,
    tpTradeThroughAtr * (setup.atrValue ?? 0)
  );
  const hitTp1 =
    dir === "long"
      ? candle.high >= setup.tp1 + tpPad
      : candle.low <= setup.tp1 - tpPad;
  const tp2Price = setup.tp2;
  const hitTp2Price =
    tp2Price !== null &&
    (dir === "long"
      ? candle.high >= tp2Price + tpPad
      : candle.low <= tp2Price - tpPad)
      ? tp2Price
      : null;

  if (setup.status === "active") {
    if (setup.partial1rBooked) {
      const beLevel = setup.effectiveEntry;
      const oneRPrice =
        dir === "long"
          ? setup.effectiveEntry + setup.risk
          : setup.effectiveEntry - setup.risk;
      const hitBe = dir === "long" ? candle.low <= beLevel : candle.high >= beLevel;
      if (hitBe) {
        const beFill =
          dir === "long"
            ? Math.min(beLevel, candle.open)
            : Math.max(beLevel, candle.open);
        setup.realizedR =
          0.5 * computePositionR(setup, oneRPrice) +
          0.5 * computePositionR(setup, beFill);
        setup.status = "tp1";
        setup.resolvedAt = candle.time;
        return true;
      }
      if (hitTp1) {
        setup.status = "tp1";
        setup.tp1At = candle.time;
        setup.resolvedAt = candle.time;
        setup.realizedR =
          0.5 * computePositionR(setup, oneRPrice) +
          0.5 * computePositionR(setup, setup.tp1);
        return true;
      }
      return false;
    }

    if (hitOriginalSl) {
      // Gap-through stop realism: fill at the worse of stopLoss and candle.open
      const stopFill =
        dir === "long"
          ? Math.min(setup.stopLoss, candle.open)
          : Math.max(setup.stopLoss, candle.open);
      setup.status = "stopped";
      setup.stoppedAt = candle.time;
      setup.resolvedAt = candle.time;
      setup.realizedR = computePositionR(setup, stopFill);
      return true;
    }

    if (hitTp2Price !== null) {
      setup.tp1At ??= candle.time;
      setup.tp2At = candle.time;
      setup.status = "tp2";
      setup.resolvedAt = candle.time;
      const r1 = computePositionR(setup, setup.tp1);
      const r2 = computePositionR(setup, hitTp2Price);
      setup.realizedR = 0.5 * r1 + 0.5 * r2;
      return true;
    }

    if (hitTp1) {
      setup.status = "tp1";
      setup.tp1At = candle.time;
      setup.reachedHalfR = true;
      const r1 = computePositionR(setup, setup.tp1);
      if (partial1rBe) {
        const oneRPrice =
          dir === "long"
            ? setup.effectiveEntry + setup.risk
            : setup.effectiveEntry - setup.risk;
        const rPartial = computePositionR(setup, oneRPrice);
        setup.partial1rBooked = true;
        setup.realizedR = 0.5 * rPartial + 0.5 * r1;
        setup.resolvedAt = candle.time;
        return true;
      }
      if (setup.tp2 === null && !trailStructureAfterTp1) {
        setup.realizedR = r1;
        setup.resolvedAt = candle.time;
        return true;
      }
      if (trailStructureAfterTp1 || setup.exitMode === "partialBe") {
        setup.runnerBeArmed = true;
      } else if (setup.exitMode === "structureBe") {
        const closeBeyondTp1 =
          dir === "long" ? candle.close > setup.tp1 : candle.close < setup.tp1;
        if (closeBeyondTp1 || hasAlignedBosAfterFill) {
          setup.runnerBeArmed = true;
        }
      }
      if (setup.tp2 === null && trailStructureAfterTp1) {
        setup.isRunnerOpen = true;
      }
      setup.realizedR = 0.5 * r1;
      return false;
    }

    if (partial1rBe) {
      const oneRPrice =
        dir === "long"
          ? setup.effectiveEntry + setup.risk
          : setup.effectiveEntry - setup.risk;
      const hitOneR =
        dir === "long" ? candle.high >= oneRPrice : candle.low <= oneRPrice;
      if (hitOneR) {
        setup.partial1rBooked = true;
        setup.runnerBeArmed = true;
        setup.reachedHalfR = true;
        setup.tp1At ??= candle.time;
        setup.realizedR = 0.5 * computePositionR(setup, oneRPrice);
        return false;
      }
    }

    if (setup.zone2Entry !== undefined && setup.dcaAdds.length === 0) {
      const z2 = setup.zone2Entry;
      const touchedZone2 =
        dir === "long" ? candle.low <= z2 : candle.high >= z2;
      if (touchedZone2) {
        setup.dcaAdds.push({
          poiId: "zone2",
          poiKind: setup.poiKind,
          price: z2,
          sizeMultiplier: 0.5,
          filledAt: candle.time,
        });
        updateEffectiveEntry(setup);
      }
    }

    if (timeStopBars > 0 && setup.filledIndex !== undefined) {
      const favDist =
        dir === "long"
          ? candle.high - setup.effectiveEntry
          : setup.effectiveEntry - candle.low;
      if (setup.risk > 0 && favDist / setup.risk >= 0.5) {
        setup.reachedHalfR = true;
      }
      if (!setup.reachedHalfR && barIndex - setup.filledIndex >= timeStopBars) {
        setup.status = "stopped";
        setup.stoppedAt = candle.time;
        setup.resolvedAt = candle.time;
        setup.realizedR = computePositionR(setup, candle.close);
        return true;
      }
    }
    return false;
  }

  if (setup.status === "tp1") {
    const trailActive = trailRunnerOnSwing || trailStructureAfterTp1;
    const useBeStop =
      trailStructureAfterTp1 ||
      setup.exitMode !== "structureBe" ||
      setup.runnerBeArmed;
    const baseRunnerSl = useBeStop ? setup.effectiveEntry : setup.stopLoss;
    const runnerSl =
      trailActive && setup.trailingStopLoss !== undefined
        ? dir === "long"
          ? Math.max(baseRunnerSl, setup.trailingStopLoss)
          : Math.min(baseRunnerSl, setup.trailingStopLoss)
        : baseRunnerSl;
    const hitRunnerSl =
      dir === "long" ? candle.low <= runnerSl : candle.high >= runnerSl;
    if (hitRunnerSl) {
      const runnerStopFill =
        dir === "long"
          ? Math.min(runnerSl, candle.open)
          : Math.max(runnerSl, candle.open);
      setup.realizedR =
        0.5 * computePositionR(setup, setup.tp1) +
        0.5 * computePositionR(setup, runnerStopFill);
      setup.resolvedAt = candle.time;
      setup.isRunnerOpen = undefined;
      return true;
    }
    if (hitTp2Price !== null) {
      setup.status = "tp2";
      setup.tp2At = candle.time;
      setup.resolvedAt = candle.time;
      setup.isRunnerOpen = undefined;
      const r1 = computePositionR(setup, setup.tp1);
      const r2 = computePositionR(setup, hitTp2Price);
      setup.realizedR = 0.5 * r1 + 0.5 * r2;
      return true;
    }
    if (setup.exitMode === "structureBe" && !setup.runnerBeArmed) {
      const closeBeyondTp1 =
        dir === "long" ? candle.close > setup.tp1 : candle.close < setup.tp1;
      if (closeBeyondTp1 || hasAlignedBosAfterFill) {
        setup.runnerBeArmed = true;
      }
    }
    if (trailActive) {
      for (const sw of internalSwingsAtBar) {
        if (setup.filledAt !== undefined && sw.pivotTime <= setup.filledAt) {
          continue;
        }
        if (dir === "long" && sw.type === "low") {
          const curFloor = setup.trailingStopLoss ?? setup.effectiveEntry;
          if (sw.price > curFloor && sw.price < candle.close) {
            setup.trailingStopLoss = sw.price;
          }
        } else if (dir === "short" && sw.type === "high") {
          const curCeil = setup.trailingStopLoss ?? setup.effectiveEntry;
          if (sw.price < curCeil && sw.price > candle.close) {
            setup.trailingStopLoss = sw.price;
          }
        }
      }
    }
  }

  return false;
}

export interface TradeSetupEngineInputs {
  readonly candles: readonly Candle[];
  readonly atr: readonly number[];
  readonly majorSwings: readonly SwingPoint[];
  readonly internalSwings: readonly SwingPoint[];
  readonly structureLabels: readonly StructureLabel[];
  readonly majorBreaks: readonly StructureBreak[];
  readonly internalBreaks: readonly StructureBreak[];
  readonly majorSweeps: readonly LiquiditySweepRecord[];
  readonly internalSweeps: readonly LiquiditySweepRecord[];
  readonly fvgs: readonly FvgZone[];
  readonly ifvgs?: readonly IfvgZone[];
  readonly orderBlocks: readonly OrderBlock[];
  readonly breakers: readonly BreakerBlock[];
  readonly liquidityLevels: readonly LiquidityLevel[];
  readonly liquiditySweeps: readonly LiquidityLevelSweep[];
  readonly sessionLevels: readonly SessionLevel[];
  readonly sessionSweeps: readonly SessionSweep[];
  readonly killZones: readonly KillZoneBand[];
  readonly inducements: readonly InducementPoint[];
  readonly premiumDiscount: readonly PremiumDiscountRange[];
  readonly displacements: readonly DisplacementCandle[];
  readonly srZones?: readonly SrZone[];
  readonly orderFlow?: OrderFlowResult;
  readonly derivatives?: TradeSetupDerivativesContext;
}

export interface CausalCrowdingDecision {
  readonly allowed: boolean;
  readonly blockedBy: "none" | "funding" | "oi";
  readonly fundingPct: number | null;
  readonly oiDeltaPct: number | null;
}

const MIN_CROWDING_FUNDING_SAMPLES = 6;

function upperBoundFundingPoints(
  sorted: readonly HistoricalFundingPoint[],
  timeSec: number
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const item = sorted[mid];
    if (item && item.fundingTime <= timeSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundOiPoints(
  sorted: readonly HistoricalOpenInterestPoint[],
  timeSec: number
): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const item = sorted[mid];
    if (item && item.time <= timeSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Evaluates causal crowding restrictions at `timeSec` using ONLY data points
 * strictly stamped `<= timeSec` (mid-rank rolling funding percentile + OI lookback change).
 */
export function evaluateCausalCrowdingFilter(input: {
  readonly timeSec: number;
  readonly direction: TradeDirection;
  readonly mode: TradeCrowdingFilterMode;
  readonly sortedFundingRates: readonly HistoricalFundingPoint[];
  readonly fundingWindowDays: number;
  readonly fundingHighPct: number;
  readonly fundingLowPct: number;
  readonly sortedOpenInterest: readonly HistoricalOpenInterestPoint[];
  readonly oiMode: TradeCrowdingOiMode;
  readonly oiLookbackBars: number;
}): CausalCrowdingDecision {
  if (input.mode === "off") {
    return { allowed: true, blockedBy: "none", fundingPct: null, oiDeltaPct: null };
  }

  let fundingPct: number | null = null;
  if (input.sortedFundingRates.length > 0) {
    const endIdx = upperBoundFundingPoints(input.sortedFundingRates, input.timeSec);
    const windowDays = input.fundingWindowDays > 0 ? input.fundingWindowDays : 30;
    const windowStartSec = input.timeSec - windowDays * 86400;
    let startIdx = endIdx;
    while (startIdx > 0) {
      const pt = input.sortedFundingRates[startIdx - 1];
      if (!pt || pt.fundingTime < windowStartSec) break;
      startIdx -= 1;
    }
    const sampleCount = endIdx - startIdx;
    if (sampleCount >= MIN_CROWDING_FUNDING_SAMPLES) {
      const latestPt = input.sortedFundingRates[endIdx - 1];
      if (latestPt) {
        const latest = latestPt.fundingRate;
        let countLess = 0;
        let countEqual = 0;
        for (let j = startIdx; j < endIdx; j++) {
          const val = input.sortedFundingRates[j]?.fundingRate ?? 0;
          if (val < latest) countLess += 1;
          else if (val === latest) countEqual += 1;
        }
        fundingPct =
          (countLess + 0.5 * (countEqual - 1)) / Math.max(1, sampleCount - 1);
        if (input.direction === "long" && fundingPct > input.fundingHighPct) {
          return {
            allowed: false,
            blockedBy: "funding",
            fundingPct,
            oiDeltaPct: null,
          };
        }
        if (input.direction === "short" && fundingPct < input.fundingLowPct) {
          return {
            allowed: false,
            blockedBy: "funding",
            fundingPct,
            oiDeltaPct: null,
          };
        }
      }
    }
  }

  let oiDeltaPct: number | null = null;
  if (
    input.mode === "funding_and_oi" &&
    input.oiMode !== "off" &&
    input.oiLookbackBars > 0 &&
    input.sortedOpenInterest.length > 0
  ) {
    const oiEnd = upperBoundOiPoints(input.sortedOpenInterest, input.timeSec);
    const lookback = Math.max(1, Math.floor(input.oiLookbackBars));
    if (oiEnd >= lookback + 1) {
      const latestOi = input.sortedOpenInterest[oiEnd - 1];
      const prevOi = input.sortedOpenInterest[oiEnd - 1 - lookback];
      if (latestOi && prevOi && prevOi.sumOpenInterest > 0) {
        oiDeltaPct =
          ((latestOi.sumOpenInterest - prevOi.sumOpenInterest) /
            prevOi.sumOpenInterest) *
          100;
        if (
          input.oiMode === "confirm_rising" &&
          latestOi.sumOpenInterest <= prevOi.sumOpenInterest
        ) {
          return {
            allowed: false,
            blockedBy: "oi",
            fundingPct,
            oiDeltaPct,
          };
        }
        if (
          input.oiMode === "block_falling" &&
          latestOi.sumOpenInterest < prevOi.sumOpenInterest
        ) {
          return {
            allowed: false,
            blockedBy: "oi",
            fundingPct,
            oiDeltaPct,
          };
        }
      }
    }
  }

  return { allowed: true, blockedBy: "none", fundingPct, oiDeltaPct };
}

/**
 * Detects causal Trade Setups from closed candles & upstream SMC/ICT stages,
 * supporting Strict V2 confirmation (trigger window, OTE confluence, origin SL,
 * rejection candle + next-open fill, partial TP1->BE / TP2 accounting, Smart DCA)
 * as well as relaxed legacy mode for backtest A/B comparison.
 */
export function detectTradeSetups(
  inputs: TradeSetupEngineInputs,
  config: TradeSetupConfig = {}
): TradeSetup[] {
  return detectTradeSetupsWithDiagnostics(inputs, config).setups;
}

/**
 * Detects causal Trade Setups from closed candles & upstream SMC/ICT stages
 * along with per-gate Filter Funnel diagnostics.
 */
export function detectTradeSetupsWithDiagnostics(
  inputs: TradeSetupEngineInputs,
  config: TradeSetupConfig = {}
): TradeSetupDetectionResult {
  const { candles, atr } = inputs;
  const funnel = {
    totalBars: 0,
    noMajorTrend: 0,
    notInPdZone: 0,
    noRecentTrigger: 0,
    noTouchedPoi: 0,
    failedRejection: 0,
    riskTooSmall: 0,
    riskTooLarge: 0,
    noTargetOrLowRr: 0,
    failedKillZone: 0,
    failedHtf: 0,
    blockedByShock: 0,
    lowScore: 0,
    alreadyInTrade: 0,
    expiredOnOpen: 0,
    filled: 0,
  };
  if (candles.length === 0) {
    return { setups: [], funnel };
  }

  const strictMode = config.setupStrictMode ?? true;
  const exitMode: TradeExitMode = config.setupExitMode ?? "singleTp";
  const triggerLookbackBars = strictMode
    ? Math.max(1, Math.floor(config.triggerLookbackBars ?? 15))
    : Math.max(
        1,
        Math.floor(config.triggerLookbackBars ?? LEGACY_TRIGGER_LOOKBACK_BARS)
      );
  const entryMode: TradeEntryMode = config.setupEntryMode ?? "midpoint";
  const minRr = Math.max(1, config.setupMinRr ?? 2);
  const slAtrBuffer = Math.max(0, config.setupSlAtrBuffer ?? 0.1);
  const maxRiskAtr = Math.max(0.5, config.setupMaxRiskAtr ?? 3.0);
  const minRiskPct = Math.max(0, config.setupMinRiskPct ?? 0.004);
  const minScore = Math.max(
    0,
    config.setupMinScore ?? DEFAULT_ENGINE_CONFIG.setupMinScore
  );
  const requireRejectionBody = config.setupRequireRejectionBody ?? false;
  const requireKillZone = config.setupRequireKillZone ?? false;
  const dcaEnabled = config.setupDcaEnabled ?? false;
  const shockGuard = config.setupShockGuard ?? DEFAULT_ENGINE_CONFIG.setupShockGuard;
  const useHybridConfluence =
    config.setupUseHybridConfluence ??
    DEFAULT_ENGINE_CONFIG.setupUseHybridConfluence;
  const twoZoneSplit =
    config.setupTwoZoneSplit ?? DEFAULT_ENGINE_CONFIG.setupTwoZoneSplit;
  const fvgMaxMitigationPct = Math.max(
    0,
    Math.min(
      1,
      config.setupFvgMaxMitigationPct ??
        DEFAULT_ENGINE_CONFIG.setupFvgMaxMitigationPct
    )
  );
  const tpTradeThroughAtr = Math.max(
    0,
    config.setupTpTradeThroughAtr ??
      DEFAULT_ENGINE_CONFIG.setupTpTradeThroughAtr
  );
  const tpTradeThroughTick = Math.max(
    0,
    config.setupTpTradeThroughTick ??
      DEFAULT_ENGINE_CONFIG.setupTpTradeThroughTick
  );
  const confirmEntryMode: TradeConfirmEntryMode =
    config.setupConfirmEntryMode ?? DEFAULT_ENGINE_CONFIG.setupConfirmEntryMode;
  const minNetRr = Math.max(
    0,
    config.setupMinNetRr ?? DEFAULT_ENGINE_CONFIG.setupMinNetRr
  );
  const costRatePerSide = Math.max(
    0,
    config.setupCostRatePerSide ?? DEFAULT_COST_RATE_PER_SIDE
  );
  const triggerScope: TradeTriggerScope =
    config.setupTriggerScope ?? DEFAULT_ENGINE_CONFIG.setupTriggerScope;
  const minAtrPct = Math.max(
    0,
    config.setupMinAtrPct ?? DEFAULT_ENGINE_CONFIG.setupMinAtrPct
  );
  const maxAtrPct = Math.max(
    0,
    config.setupMaxAtrPct ?? DEFAULT_ENGINE_CONFIG.setupMaxAtrPct
  );
  const maxBarRangeAtr = Math.max(
    0,
    config.setupMaxBarRangeAtr ?? DEFAULT_ENGINE_CONFIG.setupMaxBarRangeAtr
  );
  const trailRunnerOnSwing =
    config.setupTrailRunnerOnSwing ??
    DEFAULT_ENGINE_CONFIG.setupTrailRunnerOnSwing;
  const excludeInternalSwingTargets =
    config.setupExcludeInternalSwingTargets ??
    DEFAULT_ENGINE_CONFIG.setupExcludeInternalSwingTargets;
  const htfEmaPeriod = Math.max(
    0,
    Math.floor(config.setupHtfEmaPeriod ?? DEFAULT_ENGINE_CONFIG.setupHtfEmaPeriod)
  );
  const poiMaxAgeBars = Math.max(
    0,
    Math.floor(config.setupPoiMaxAgeBars ?? DEFAULT_ENGINE_CONFIG.setupPoiMaxAgeBars)
  );
  const fvgPoiMinAtr = Math.max(
    0,
    config.setupFvgPoiMinAtr ?? DEFAULT_ENGINE_CONFIG.setupFvgPoiMinAtr
  );
  const maxConsecutiveLosses = Math.max(
    0,
    Math.floor(
      config.setupMaxConsecutiveLosses ??
        DEFAULT_ENGINE_CONFIG.setupMaxConsecutiveLosses
    )
  );
  const lossCooldownBars = Math.max(
    0,
    Math.floor(
      config.setupLossCooldownBars ?? DEFAULT_ENGINE_CONFIG.setupLossCooldownBars
    )
  );
  const dailyLossLimitR = Math.max(
    0,
    config.setupDailyLossLimitR ?? DEFAULT_ENGINE_CONFIG.setupDailyLossLimitR
  );
  const regimeFilter: TradeRegimeFilterMode =
    config.setupRegimeFilter ?? DEFAULT_ENGINE_CONFIG.setupRegimeFilter;
  const regimeAdxPeriod = Math.max(
    2,
    Math.floor(
      config.setupRegimeAdxPeriod ?? DEFAULT_ENGINE_CONFIG.setupRegimeAdxPeriod
    )
  );
  const regimeAdxMin = Math.max(
    0,
    config.setupRegimeAdxMin ?? DEFAULT_ENGINE_CONFIG.setupRegimeAdxMin
  );
  const regimeAtrWindow = Math.max(
    1,
    Math.floor(
      config.setupRegimeAtrWindow ?? DEFAULT_ENGINE_CONFIG.setupRegimeAtrWindow
    )
  );
  const regimeAtrMinPct = Math.max(
    0,
    config.setupRegimeAtrMinPct ?? DEFAULT_ENGINE_CONFIG.setupRegimeAtrMinPct
  );
  const regimeAdxSeries =
    regimeFilter !== "off"
      ? computeAdxSeries(candles, regimeAdxPeriod)
      : undefined;
  const rawFamilies =
    config.setupFamilies && config.setupFamilies.length > 0
      ? config.setupFamilies
      : DEFAULT_ENGINE_CONFIG.setupFamilies;
  const enabledFamilies: TradeSetupFamily[] = [];
  for (const f of rawFamilies) {
    if (!enabledFamilies.includes(f)) {
      enabledFamilies.push(f);
    }
  }
  if (enabledFamilies.length === 0) {
    enabledFamilies.push("poi_rejection");
  }
  const hasPoiRejectionFamily = enabledFamilies.includes("poi_rejection");
  const hasTrendPullbackFamily = enabledFamilies.includes("trend_pullback");
  const hasBreakoutRetestFamily = enabledFamilies.includes("breakout_retest");
  const isDefaultFamilyOnly =
    enabledFamilies.length === 1 && enabledFamilies[0] === "poi_rejection";
  const useIfvgPoi =
    config.setupUseIfvgPoi ?? DEFAULT_ENGINE_CONFIG.setupUseIfvgPoi;
  const ifvgConfluenceScore = Math.max(
    0,
    config.setupIfvgConfluenceScore ??
      DEFAULT_ENGINE_CONFIG.setupIfvgConfluenceScore
  );
  const minRelVolume = Math.max(
    0,
    config.setupMinRelVolume ?? DEFAULT_ENGINE_CONFIG.setupMinRelVolume
  );
  const vpConfluence =
    config.setupVpConfluence ?? DEFAULT_ENGINE_CONFIG.setupVpConfluence;
  const vpConfluenceScore = Math.max(
    0,
    config.setupVpConfluenceScore ?? DEFAULT_ENGINE_CONFIG.setupVpConfluenceScore
  );
  const effectiveVpBonus = vpConfluence
    ? vpConfluenceScore > 0
      ? vpConfluenceScore
      : 10
    : vpConfluenceScore;
  const avoidLowVolumeNodeTp =
    config.setupAvoidLowVolumeNodeTp ??
    DEFAULT_ENGINE_CONFIG.setupAvoidLowVolumeNodeTp;
  const partial1rBe =
    config.setupPartial1rBe ?? DEFAULT_ENGINE_CONFIG.setupPartial1rBe;
  const trailStructureAfterTp1 =
    config.setupTrailStructureAfterTp1 ??
    DEFAULT_ENGINE_CONFIG.setupTrailStructureAfterTp1;
  const timeStopBars = Math.max(
    0,
    Math.floor(
      config.setupTimeStopBars ?? DEFAULT_ENGINE_CONFIG.setupTimeStopBars
    )
  );
  const shockBlackoutAtrMult = Math.max(
    0,
    config.setupShockBlackoutAtrMult ??
      DEFAULT_ENGINE_CONFIG.setupShockBlackoutAtrMult
  );
  const shockBlackoutBars = Math.max(
    0,
    Math.floor(
      config.setupShockBlackoutBars ??
        DEFAULT_ENGINE_CONFIG.setupShockBlackoutBars
    )
  );
  const newsBlackoutWindowsUtc =
    config.newsBlackoutWindowsUtc ??
    DEFAULT_ENGINE_CONFIG.newsBlackoutWindowsUtc;
  const newsBlackoutMinutes = Math.max(
    0,
    config.newsBlackoutMinutes ?? DEFAULT_ENGINE_CONFIG.newsBlackoutMinutes
  );
  const newsBlackoutHalfSec =
    newsBlackoutWindowsUtc.length > 0
      ? (newsBlackoutMinutes > 0 ? newsBlackoutMinutes : 60) * 60
      : 0;
  const crowdingFilter: TradeCrowdingFilterMode =
    config.setupCrowdingFilter ?? DEFAULT_ENGINE_CONFIG.setupCrowdingFilter;
  const crowdingFundingWindowDays =
    config.setupCrowdingFundingWindowDays ??
    DEFAULT_ENGINE_CONFIG.setupCrowdingFundingWindowDays;
  const crowdingFundingHighPct =
    config.setupCrowdingFundingHighPct ??
    DEFAULT_ENGINE_CONFIG.setupCrowdingFundingHighPct;
  const crowdingFundingLowPct =
    config.setupCrowdingFundingLowPct ??
    DEFAULT_ENGINE_CONFIG.setupCrowdingFundingLowPct;
  const crowdingOiMode: TradeCrowdingOiMode =
    config.setupCrowdingOiMode ?? DEFAULT_ENGINE_CONFIG.setupCrowdingOiMode;
  const crowdingOiLookbackBars = Math.max(
    0,
    Math.floor(
      config.setupCrowdingOiLookbackBars ??
        DEFAULT_ENGINE_CONFIG.setupCrowdingOiLookbackBars
    )
  );
  const derivativesCtx = inputs.derivatives ?? config.derivatives;
  const sortedCrowdingFunding =
    crowdingFilter !== "off" && derivativesCtx?.fundingRates?.length
      ? [...derivativesCtx.fundingRates]
          .filter(
            (r) =>
              Number.isFinite(r.fundingTime) && Number.isFinite(r.fundingRate)
          )
          .sort((a, b) => a.fundingTime - b.fundingTime)
      : [];
  const sortedCrowdingOi =
    crowdingFilter === "funding_and_oi" &&
    crowdingOiMode !== "off" &&
    crowdingOiLookbackBars > 0 &&
    derivativesCtx?.openInterestHist?.length
      ? [...derivativesCtx.openInterestHist]
          .filter(
            (p) =>
              Number.isFinite(p.time) &&
              Number.isFinite(p.sumOpenInterest) &&
              p.sumOpenInterest > 0
          )
          .sort((a, b) => a.time - b.time)
      : [];
  const passesCrowdingFilter = (
    barTime: number,
    dir: TradeDirection
  ): boolean => {
    if (crowdingFilter === "off") return true;
    return evaluateCausalCrowdingFilter({
      timeSec: barTime,
      direction: dir,
      mode: crowdingFilter,
      sortedFundingRates: sortedCrowdingFunding,
      fundingWindowDays: crowdingFundingWindowDays,
      fundingHighPct: crowdingFundingHighPct,
      fundingLowPct: crowdingFundingLowPct,
      sortedOpenInterest: sortedCrowdingOi,
      oiMode: crowdingOiMode,
      oiLookbackBars: crowdingOiLookbackBars,
    }).allowed;
  };
  let lastCausalBlackoutShockIdx = -1;
  const vpLookbackCandles =
    config.vpLookbackCandles ?? DEFAULT_ENGINE_CONFIG.vpLookbackCandles;
  const vpBins = config.vpBins ?? DEFAULT_ENGINE_CONFIG.vpBins;

  const volSma20: number[] = [];
  if (minRelVolume > 0) {
    let runningVol = 0;
    for (let idx = 0; idx < candles.length; idx++) {
      const curVol = Math.max(0, candles[idx]?.volume ?? 0);
      runningVol += curVol;
      if (idx >= 20) {
        runningVol -= Math.max(0, candles[idx - 20]?.volume ?? 0);
      }
      const count = Math.min(idx + 1, 20);
      volSma20.push(count > 0 ? runningVol / count : 0);
    }
  }
  const passesMinRelVolume = (barIdx: number): boolean => {
    if (minRelVolume <= 0) return true;
    const bar = candles[barIdx];
    const avg = volSma20[barIdx] ?? 0;
    if (!bar || avg <= 0) return false;
    return Math.max(0, bar.volume) >= minRelVolume * avg;
  };
  const maxConcurrentTrades = Math.max(
    1,
    Math.floor(config.setupMaxConcurrentTrades ?? 1)
  );
  const htfContext = config.htfContext;
  const activeHtfOverlays =
    htfContext && htfContext.enabled
      ? htfContext.overlays.filter(
          (
            o
          ): o is {
            readonly htf: Timeframe;
            readonly rawAnalysis: AnalysisResult;
            readonly candles?: readonly Candle[];
          } => o.rawAnalysis !== null
        )
      : [];
  const htfEmaTimelines = new Map<Timeframe, readonly HtfEmaPoint[]>();
  if (htfEmaPeriod > 0) {
    for (const overlay of activeHtfOverlays) {
      if (overlay.candles && overlay.candles.length > 0) {
        htfEmaTimelines.set(
          overlay.htf,
          buildHtfEmaTimeline(overlay.htf, overlay.candles, htfEmaPeriod)
        );
      }
    }
  }

  const timeToIndex = new Map<number, number>();
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c) timeToIndex.set(c.time, i);
  }

  const barStep =
    candles.length >= 2 && candles[1] && candles[0]
      ? Math.max(60, candles[1].time - candles[0].time)
      : 900;
  const dispWindowSec = barStep * 3;

  const fvgDisplacementSet = new Set<string>();
  for (const d of inputs.displacements) {
    if (d.fvgId) fvgDisplacementSet.add(d.fvgId);
  }

  const computeLegExtremes = (
    fromTime: number,
    toTime: number,
    fallbackLow: number,
    fallbackHigh: number
  ): { readonly low: number; readonly high: number } => {
    const startIdx = timeToIndex.get(fromTime);
    const endIdx = timeToIndex.get(toTime);
    if (startIdx === undefined || endIdx === undefined) {
      return { low: fallbackLow, high: fallbackHigh };
    }
    const loIdx = Math.max(0, Math.min(startIdx, endIdx));
    const hiIdx = Math.min(candles.length - 1, Math.max(startIdx, endIdx));
    let legLow = fallbackLow;
    let legHigh = fallbackHigh;
    for (let idx = loIdx; idx <= hiIdx; idx++) {
      const barItem = candles[idx];
      if (!barItem) continue;
      if (barItem.low < legLow) legLow = barItem.low;
      if (barItem.high > legHigh) legHigh = barItem.high;
    }
    return { low: legLow, high: legHigh };
  };

  // Build sorted POI candidates using strictly immutable formation bounds
  const pois: PoiCandidate[] = [];
  for (const ob of inputs.orderBlocks) {
    if (ob.quality !== "valid") continue;
    const legExt = computeLegExtremes(ob.originTime, ob.obTime, ob.low, ob.high);
    pois.push({
      kind: "ob",
      id: ob.id,
      direction: ob.direction,
      initialLow: ob.low,
      initialHigh: ob.high,
      low: ob.low,
      high: ob.high,
      legOriginLow: legExt.low,
      legOriginHigh: legExt.high,
      formedAt: ob.formedAt,
      formBarIdx: timeToIndex.get(ob.formedAt) ?? ob.formIndex,
      initialAtrRatio: Number.POSITIVE_INFINITY,
      ...(ob.invalidatedAt !== undefined ? { goneAt: ob.invalidatedAt } : {}),
      hasValidBonus: true,
      hasDisplacementOrigin: false,
      originTime: ob.obTime,
    });
  }
  for (const brk of inputs.breakers) {
    if (brk.quality !== "confirmed") continue;
    const legExt = computeLegExtremes(
      brk.originTime,
      brk.obTime,
      brk.low,
      brk.high
    );
    pois.push({
      kind: "breaker",
      id: brk.id,
      direction: brk.direction,
      initialLow: brk.low,
      initialHigh: brk.high,
      low: brk.low,
      high: brk.high,
      legOriginLow: legExt.low,
      legOriginHigh: legExt.high,
      formedAt: brk.formedAt,
      formBarIdx: timeToIndex.get(brk.formedAt) ?? brk.formIndex,
      initialAtrRatio: Number.POSITIVE_INFINITY,
      ...(brk.invalidatedAt !== undefined
        ? { goneAt: brk.invalidatedAt }
        : {}),
      hasValidBonus: true,
      hasDisplacementOrigin: false,
      originTime: brk.obTime,
    });
  }
  for (const fvg of inputs.fvgs) {
    const goneAt =
      fvg.filledAt !== undefined && fvg.expiredAt !== undefined
        ? Math.min(fvg.filledAt, fvg.expiredAt)
        : (fvg.filledAt ?? fvg.expiredAt);
    const originStartTime =
      candles[Math.max(0, fvg.formIndex - 2)]?.time ?? fvg.startTime;
    const legExt = computeLegExtremes(
      originStartTime,
      fvg.formedAt,
      fvg.initialLow,
      fvg.initialHigh
    );
    const fvgFormBarIdx = timeToIndex.get(fvg.formedAt) ?? fvg.formIndex;
    const fvgAtr = atr[fvgFormBarIdx] ?? 0;
    const initialAtrRatio =
      fvgAtr > 0
        ? (fvg.initialHigh - fvg.initialLow) / fvgAtr
        : Number.POSITIVE_INFINITY;
    pois.push({
      kind: "fvg",
      id: fvg.id,
      direction: fvg.direction,
      initialLow: fvg.initialLow,
      initialHigh: fvg.initialHigh,
      low: fvg.initialLow,
      high: fvg.initialHigh,
      legOriginLow: legExt.low,
      legOriginHigh: legExt.high,
      formedAt: fvg.formedAt,
      formBarIdx: fvgFormBarIdx,
      initialAtrRatio,
      ...(goneAt !== undefined ? { goneAt } : {}),
      hasValidBonus: false,
      hasDisplacementOrigin: fvgDisplacementSet.has(fvg.id),
      originTime: fvg.startTime - barStep,
    });
  }
  const ifvgConfluenceTimeline: PoiCandidate[] = [];
  if ((useIfvgPoi || ifvgConfluenceScore > 0) && inputs.ifvgs) {
    for (const z of inputs.ifvgs) {
      const formBarIdx = timeToIndex.get(z.formedAt) ?? z.formIndex;
      const originStartTime =
        candles[Math.max(0, formBarIdx - 2)]?.time ?? z.startTime;
      const legExt = computeLegExtremes(
        originStartTime,
        z.formedAt,
        z.low,
        z.high
      );
      const ifvgAtr = atr[formBarIdx] ?? 0;
      const initialAtrRatio =
        ifvgAtr > 0 ? (z.high - z.low) / ifvgAtr : Number.POSITIVE_INFINITY;
      const makeIfvgCandidate = (): PoiCandidate => ({
        kind: "ifvg",
        id: z.id,
        direction: z.direction,
        initialLow: z.low,
        initialHigh: z.high,
        low: z.low,
        high: z.high,
        legOriginLow: legExt.low,
        legOriginHigh: legExt.high,
        formedAt: z.formedAt,
        formBarIdx,
        initialAtrRatio,
        ...(z.invalidatedAt !== undefined ? { goneAt: z.invalidatedAt } : {}),
        hasValidBonus: false,
        hasDisplacementOrigin: false,
        originTime: originStartTime,
      });
      if (useIfvgPoi) {
        pois.push(makeIfvgCandidate());
      }
      if (ifvgConfluenceScore > 0) {
        ifvgConfluenceTimeline.push(makeIfvgCandidate());
      }
    }
    ifvgConfluenceTimeline.sort((a, b) => a.formedAt - b.formedAt);
  }
  pois.sort((a, b) => a.formedAt - b.formedAt);

  // Build sweep & CHoCH prerequisite timeline sorted by formedAt
  interface TriggerEvent {
    readonly time: number;
    readonly index: number;
    readonly direction: "bullish" | "bearish";
    readonly isSweep: boolean;
  }
  const triggers: TriggerEvent[] = [];
  const pushTrigger = (
    time: number,
    direction: "bullish" | "bearish",
    isSweep: boolean
  ) => {
    const idx = timeToIndex.get(time);
    if (idx !== undefined) {
      triggers.push({ time, index: idx, direction, isSweep });
    }
  };
  for (const s of inputs.liquiditySweeps) {
    pushTrigger(s.formedAt, s.side === "low" ? "bullish" : "bearish", true);
  }
  for (const s of inputs.majorSweeps) {
    pushTrigger(s.formedAt, s.side === "low" ? "bullish" : "bearish", true);
  }
  if (triggerScope !== "external") {
    for (const s of inputs.internalSweeps) {
      pushTrigger(s.formedAt, s.side === "low" ? "bullish" : "bearish", true);
    }
  }
  for (const s of inputs.sessionSweeps) {
    pushTrigger(s.formedAt, s.side === "low" ? "bullish" : "bearish", true);
  }
  if (triggerScope !== "external") {
    for (const idm of inputs.inducements) {
      if (idm.status === "taken" && idm.takenAt !== undefined) {
        pushTrigger(
          idm.takenAt,
          idm.side === "low" ? "bullish" : "bearish",
          true
        );
      }
    }
  }
  for (const b of inputs.majorBreaks) {
    if (b.type === "CHoCH") {
      pushTrigger(b.formedAt, b.direction, false);
    }
  }
  if (triggerScope !== "external") {
    for (const b of inputs.internalBreaks) {
      if (b.type === "CHoCH") {
        pushTrigger(b.formedAt, b.direction, false);
      }
    }
  }
  triggers.sort((a, b) => a.index - b.index || a.time - b.time);

  // Index internal swings by confirmIndex for H5 / H18 trailing runner stop
  const internalSwingsByConfirmIdx = new Map<number, SwingPoint[]>();
  if (trailRunnerOnSwing || trailStructureAfterTp1) {
    for (const sw of inputs.internalSwings) {
      const idx = timeToIndex.get(sw.formedAt) ?? sw.confirmIndex;
      const list = internalSwingsByConfirmIdx.get(idx);
      if (list) list.push(sw);
      else internalSwingsByConfirmIdx.set(idx, [sw]);
    }
  }

  // Index internal CHoCHs per candle index for Strict Smart DCA, internal BOS for Structure BE, and all internal breaks for H1
  const internalChochByIdx = new Map<number, StructureBreak[]>();
  const internalBosByIdx = new Map<number, StructureBreak[]>();
  const internalBreaksByIdx = new Map<number, StructureBreak[]>();
  for (const b of inputs.internalBreaks) {
    const idx = timeToIndex.get(b.formedAt);
    if (idx === undefined) continue;
    const allList = internalBreaksByIdx.get(idx);
    if (allList) allList.push(b);
    else internalBreaksByIdx.set(idx, [b]);
    if (b.type === "CHoCH") {
      const list = internalChochByIdx.get(idx);
      if (list) list.push(b);
      else internalChochByIdx.set(idx, [b]);
    } else {
      const list = internalBosByIdx.get(idx);
      if (list) list.push(b);
      else internalBosByIdx.set(idx, [b]);
    }
  }

  const sortedSrZones = [...(inputs.srZones ?? [])].sort(
    (a, b) => a.formIndex - b.formIndex || a.formedAt - b.formedAt
  );
  const absorptions = inputs.orderFlow?.absorptions ?? [];
  const shocks = inputs.orderFlow?.shocks ?? [];

  // Build causal opposing targets list
  const targets: TargetCandidate[] = [];
  if (!excludeInternalSwingTargets) {
    for (const sw of inputs.internalSwings) {
      targets.push({ side: sw.type, price: sw.price, formedAt: sw.formedAt });
    }
  }
  for (const sw of inputs.majorSwings) {
    targets.push({ side: sw.type, price: sw.price, formedAt: sw.formedAt });
  }
  for (const lvl of inputs.liquidityLevels) {
    const consumedAt =
      lvl.consumedAt !== undefined && lvl.expiredAt !== undefined
        ? Math.min(lvl.consumedAt, lvl.expiredAt)
        : (lvl.consumedAt ?? lvl.expiredAt);
    targets.push({
      side: lvl.side,
      price: lvl.price,
      formedAt: lvl.formedAt,
      ...(consumedAt !== undefined ? { consumedAt } : {}),
    });
  }
  for (const lvl of inputs.sessionLevels) {
    targets.push({
      side: lvl.side,
      price: lvl.price,
      formedAt: lvl.formedAt,
      ...(lvl.consumedAt !== undefined ? { consumedAt: lvl.consumedAt } : {}),
    });
  }
  targets.sort((a, b) => a.formedAt - b.formedAt);

  const sortedMajorBreaks = [...inputs.majorBreaks].sort(
    (a, b) => a.formedAt - b.formedAt
  );
  const sortedPdRanges = [...inputs.premiumDiscount].sort(
    (a, b) => a.formedAt - b.formedAt
  );

  const allSetups: MutableSetup[] = [];
  const openSetups: MutableSetup[] = [];
  const activePois: PoiCandidate[] = [];
  const activeIfvgConfluence: PoiCandidate[] = [];
  const activeTargets: TargetCandidate[] = [];
  const activeSrZones: SrZone[] = [];
  const triggeredPoiIds = new Set<string>();
  const triggeredPullbackPoiIds = new Set<string>();
  const triggeredOteIds = new Set<string>();
  interface SrBreakoutWatcher {
    readonly key: string;
    readonly zoneId: string;
    readonly direction: TradeDirection;
    readonly zoneLow: number;
    readonly zoneHigh: number;
    readonly breakBarIdx: number;
    readonly breakTime: number;
    readonly breakAtr: number;
    readonly breakClose: number;
    readonly zoneStrength: number;
    readonly expiresBarIdx: number;
    used: boolean;
    invalidated: boolean;
  }
  const srWatchers: SrBreakoutWatcher[] = [];
  const srWatcherKeys = new Set<string>();

  let poiPtr = 0;
  let ifvgConfPtr = 0;
  let targetPtr = 0;
  let srPtr = 0;
  let triggerPtr = 0;
  let breakPtr = 0;
  let pdPtr = 0;
  let absStartPtr = 0;

  let currentMajorBreak: StructureBreak | null = null;
  let latestMajorBos: StructureBreak | null = null;
  let currentPd: PremiumDiscountRange | null = null;
  let lastBullTriggerIdx = -1;
  let lastBearTriggerIdx = -1;
  let lastBullSweepIdx = -1;
  let lastBearSweepIdx = -1;
  const circuit = {
    consecutiveLosses: 0,
    cooldownUntilIdx: -1,
    currentUtcDay: -1,
    dayRealizedR: 0,
    dailyHalted: false,
  };

  const recordClosedOutcome = (
    setup: MutableSetup,
    barIdx: number,
    barTime: number
  ): void => {
    if (maxConsecutiveLosses <= 0 && dailyLossLimitR <= 0) return;
    if (
      setup.status !== "stopped" &&
      setup.status !== "tp1" &&
      setup.status !== "tp2"
    ) {
      return;
    }
    const tradeR =
      setup.realizedR ?? (setup.status === "stopped" ? -1 : 0);
    const resDay = Math.floor(barTime / 86400);
    if (resDay !== circuit.currentUtcDay) {
      circuit.currentUtcDay = resDay;
      circuit.dayRealizedR = 0;
      circuit.dailyHalted = false;
    }
    circuit.dayRealizedR += tradeR;
    if (dailyLossLimitR > 0 && circuit.dayRealizedR <= -dailyLossLimitR + 1e-9) {
      circuit.dailyHalted = true;
    }
    if (tradeR < 0) {
      circuit.consecutiveLosses += 1;
      if (
        maxConsecutiveLosses > 0 &&
        circuit.consecutiveLosses >= maxConsecutiveLosses
      ) {
        circuit.cooldownUntilIdx = barIdx + Math.max(1, lossCooldownBars);
        circuit.consecutiveLosses = 0;
      }
    } else if (tradeR > 0) {
      circuit.consecutiveLosses = 0;
    }
  };

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (!candle) continue;
    if (shockBlackoutAtrMult > 0 && shockBlackoutBars > 0) {
      const atrNow = atr[i] ?? 0;
      if (atrNow > 0) {
        const trNow = candleTrueRange(
          candle,
          i > 0 ? candles[i - 1] : undefined
        );
        if (trNow >= shockBlackoutAtrMult * atrNow) {
          lastCausalBlackoutShockIdx = i;
        }
      }
    }
    const barDay = Math.floor(candle.time / 86400);
    if (barDay !== circuit.currentUtcDay) {
      circuit.currentUtcDay = barDay;
      circuit.dayRealizedR = 0;
      circuit.dailyHalted = false;
    }

    // 1. Advance existing pending/active/tp1 setups against this candle
    for (let sIdx = openSetups.length - 1; sIdx >= 0; sIdx--) {
      const setup = openSetups[sIdx];
      if (!setup) continue;

      if (setup.status === "pending") {
        if (setup.strictMode) {
          // Strict Mode: fills at NEXT candle's open (i === setup.formIndex + 1)
          const openPrice = candle.open;
          const gappedPastBoundary =
            setup.direction === "long"
              ? openPrice <= setup.stopLoss || openPrice >= setup.tp1
              : openPrice >= setup.stopLoss || openPrice <= setup.tp1;
          const newRisk =
            setup.direction === "long"
              ? openPrice - setup.stopLoss
              : setup.stopLoss - openPrice;
          const fillAtrVal = atr[i] ?? 0;
          const validRisk =
            newRisk > 0 &&
            Number.isFinite(newRisk) &&
            newRisk >= minRiskPct * openPrice &&
            fillAtrVal > 0 &&
            newRisk <= maxRiskAtr * fillAtrVal;

          const newTp1Rr = validRisk
            ? Math.abs(setup.tp1 - openPrice) / newRisk
            : 0;
          const newTp2Rr =
            validRisk && setup.tp2 !== null
              ? Math.abs(setup.tp2 - openPrice) / newRisk
              : null;
          const newRewardRisk = newTp2Rr ?? newTp1Rr;
          const invalidRrAfterOpen =
            exitMode === "singleTp"
              ? newTp1Rr < minRr
              : newTp1Rr < 1.2 || newRewardRisk < minRr;
          const estWinCostOpen = validRisk
            ? computeEstimatedWinCostR(openPrice, newRisk, costRatePerSide)
            : Number.POSITIVE_INFINITY;
          const invalidNetRrOpen =
            minNetRr > 0 && newTp1Rr - estWinCostOpen < minNetRr;

          if (
            gappedPastBoundary ||
            !validRisk ||
            invalidRrAfterOpen ||
            invalidNetRrOpen
          ) {
            setup.status = "expired";
            setup.expiredAt = candle.time;
            setup.resolvedAt = candle.time;
            funnel.expiredOnOpen += 1;
            openSetups.splice(sIdx, 1);
            continue;
          }

          setup.entry = openPrice;
          setup.effectiveEntry = openPrice;
          setup.risk = newRisk;
          setup.tp1Rr = newTp1Rr;
          setup.tp2Rr = newTp2Rr;
          setup.rewardRisk = newRewardRisk;
          setup.atrValue = fillAtrVal;
          if (setup.zone2Entry !== undefined) {
            const validZ2 =
              setup.direction === "long"
                ? setup.stopLoss < setup.zone2Entry && setup.zone2Entry < openPrice
                : openPrice < setup.zone2Entry && setup.zone2Entry < setup.stopLoss;
            if (!validZ2) {
              setup.zone2Entry = openPrice + 0.5 * (setup.stopLoss - openPrice);
            }
          }
          const updatedTier = computeRiskTier(
            setup.htfAligned,
            setup.score,
            fillAtrVal,
            openPrice
          );
          setup.riskTier = updatedTier.riskTier;
          setup.riskMultiplier = updatedTier.riskMultiplier;
          setup.status = "active";
          setup.filledAt = candle.time;
          setup.filledIndex = i;
          funnel.filled += 1;

          // Evaluate stop loss BEFORE TP on the fill candle itself
          const done = evaluateStopAndTargets(
            setup,
            candle,
            internalBosByIdx.get(i) ?? [],
            tpTradeThroughAtr,
            tpTradeThroughTick,
            internalSwingsByConfirmIdx.get(i) ?? [],
            trailRunnerOnSwing,
            {
              partial1rBe,
              trailStructureAfterTp1,
              timeStopBars,
              barIndex: i,
            }
          );
          if (done) {
            recordClosedOutcome(setup, i, candle.time);
            openSetups.splice(sIdx, 1);
          }
          continue;
        }

        // Legacy mode: limit order fills within 100 bars
        if (i - setup.formIndex > EXPIRY_BARS) {
          setup.status = "expired";
          setup.expiredAt = candle.time;
          setup.resolvedAt = candle.time;
          openSetups.splice(sIdx, 1);
          continue;
        }

        const touchedEntry =
          candle.low <= setup.entry && candle.high >= setup.entry;
        if (!touchedEntry) continue;

        setup.status = "active";
        setup.filledAt = candle.time;
        setup.filledIndex = i;
        funnel.filled += 1;

        const hitSlOnFill =
          setup.direction === "long"
            ? candle.low <= setup.stopLoss
            : candle.high >= setup.stopLoss;
        if (hitSlOnFill) {
          const stopFill =
            setup.direction === "long"
              ? Math.min(setup.stopLoss, candle.open)
              : Math.max(setup.stopLoss, candle.open);
          setup.status = "stopped";
          setup.stoppedAt = candle.time;
          setup.resolvedAt = candle.time;
          setup.realizedR = computePositionR(setup, stopFill);
          recordClosedOutcome(setup, i, candle.time);
          openSetups.splice(sIdx, 1);
        }
        continue;
      }

      // Apply queued Strict Smart DCA fill at candle open BEFORE checking SL/TP
      if (
        setup.strictMode &&
        setup.dcaEnabled &&
        setup.status === "active" &&
        setup.pendingDcaTriggerId !== null &&
        setup.dcaAdds.length < MAX_DCA_ADDS
      ) {
        const triggerId = setup.pendingDcaTriggerId;
        setup.pendingDcaTriggerId = null;
        const addPrice = candle.open;
        const validOpen =
          setup.direction === "long"
            ? setup.stopLoss < addPrice && addPrice < setup.tp1
            : setup.tp1 < addPrice && addPrice < setup.stopLoss;
        if (
          validOpen &&
          computeWorstCaseLossR(setup, addPrice) <= MAX_DCA_WORST_CASE_R + 1e-9
        ) {
          setup.usedDcaTriggerIds.add(triggerId);
          setup.dcaAdds.push({
            poiId: triggerId,
            poiKind: setup.poiKind,
            price: addPrice,
            sizeMultiplier: 0.5,
            filledAt: candle.time,
          });
          updateEffectiveEntry(setup);
        }
      }

      const done = evaluateStopAndTargets(
        setup,
        candle,
        internalBosByIdx.get(i) ?? [],
        tpTradeThroughAtr,
        tpTradeThroughTick,
        internalSwingsByConfirmIdx.get(i) ?? [],
        trailRunnerOnSwing,
        {
          partial1rBe,
          trailStructureAfterTp1,
          timeStopBars,
          barIndex: i,
        }
      );
      if (done) {
        recordClosedOutcome(setup, i, candle.time);
        openSetups.splice(sIdx, 1);
      }
    }

    // 2. Advance causal state pointers up to candle.time
    while (
      breakPtr < sortedMajorBreaks.length &&
      (sortedMajorBreaks[breakPtr]?.formedAt ?? Number.POSITIVE_INFINITY) <=
        candle.time
    ) {
      const brk = sortedMajorBreaks[breakPtr];
      if (brk) {
        currentMajorBreak = brk;
        if (brk.type === "BOS") {
          latestMajorBos = brk;
        }
      }
      breakPtr += 1;
    }

    while (
      pdPtr < sortedPdRanges.length &&
      (sortedPdRanges[pdPtr]?.formedAt ?? Number.POSITIVE_INFINITY) <=
        candle.time
    ) {
      currentPd = sortedPdRanges[pdPtr] ?? currentPd;
      pdPtr += 1;
    }

    while (
      triggerPtr < triggers.length &&
      (triggers[triggerPtr]?.index ?? Number.POSITIVE_INFINITY) <= i
    ) {
      const tr = triggers[triggerPtr];
      if (tr) {
        if (tr.direction === "bullish") {
          lastBullTriggerIdx = Math.max(lastBullTriggerIdx, tr.index);
          if (tr.isSweep) {
            lastBullSweepIdx = Math.max(lastBullSweepIdx, tr.index);
          }
        } else {
          lastBearTriggerIdx = Math.max(lastBearTriggerIdx, tr.index);
          if (tr.isSweep) {
            lastBearSweepIdx = Math.max(lastBearSweepIdx, tr.index);
          }
        }
      }
      triggerPtr += 1;
    }

    // Remove targets consumed by metadata or traded through on a candle after they became active
    for (let idx = activeTargets.length - 1; idx >= 0; idx--) {
      const tgt = activeTargets[idx];
      if (!tgt) continue;
      const metadataConsumed =
        tgt.consumedAt !== undefined && tgt.consumedAt <= candle.time;
      const priceTradedThrough =
        tgt.formedAt < candle.time &&
        (tgt.side === "high"
          ? candle.high >= tgt.price
          : candle.low <= tgt.price);
      if (metadataConsumed || priceTradedThrough) {
        activeTargets.splice(idx, 1);
      }
    }

    while (
      targetPtr < targets.length &&
      (targets[targetPtr]?.formedAt ?? Number.POSITIVE_INFINITY) <= candle.time
    ) {
      const tgt = targets[targetPtr];
      if (
        tgt &&
        (tgt.consumedAt === undefined || tgt.consumedAt > candle.time)
      ) {
        activeTargets.push(tgt);
      }
      targetPtr += 1;
    }
    if (activeTargets.length > 350) {
      activeTargets.splice(0, activeTargets.length - 350);
    }

    // Add POIs that formed STRICTLY BEFORE this candle (so formation candle doesn't self-trigger)
    while (
      poiPtr < pois.length &&
      (pois[poiPtr]?.formedAt ?? Number.POSITIVE_INFINITY) < candle.time
    ) {
      const p = pois[poiPtr];
      if (p) activePois.push(p);
      poiPtr += 1;
    }
    for (let idx = activePois.length - 1; idx >= 0; idx--) {
      const p = activePois[idx];
      if (!p) continue;
      if (p.goneAt !== undefined && p.goneAt <= candle.time) {
        activePois.splice(idx, 1);
      }
    }

    if (ifvgConfluenceScore > 0) {
      while (
        ifvgConfPtr < ifvgConfluenceTimeline.length &&
        (ifvgConfluenceTimeline[ifvgConfPtr]?.formedAt ??
          Number.POSITIVE_INFINITY) < candle.time
      ) {
        const z = ifvgConfluenceTimeline[ifvgConfPtr];
        if (z) activeIfvgConfluence.push(z);
        ifvgConfPtr += 1;
      }
      for (let idx = activeIfvgConfluence.length - 1; idx >= 0; idx--) {
        const z = activeIfvgConfluence[idx];
        if (!z) continue;
        if (z.goneAt !== undefined && z.goneAt <= candle.time) {
          activeIfvgConfluence.splice(idx, 1);
        }
      }
    }

    while (
      srPtr < sortedSrZones.length &&
      (sortedSrZones[srPtr]?.formIndex ?? Number.POSITIVE_INFINITY) <= i
    ) {
      const z = sortedSrZones[srPtr];
      if (
        z &&
        z.formedAt <= candle.time &&
        (z.expiredAt === undefined || z.expiredAt > candle.time) &&
        (z.mergedAt === undefined || z.mergedAt > candle.time)
      ) {
        activeSrZones.push(z);
      }
      srPtr += 1;
    }
    for (let idx = activeSrZones.length - 1; idx >= 0; idx--) {
      const z = activeSrZones[idx];
      if (!z) continue;
      if (
        (z.expiredAt !== undefined && z.expiredAt <= candle.time) ||
        (z.mergedAt !== undefined && z.mergedAt <= candle.time)
      ) {
        activeSrZones.splice(idx, 1);
      }
    }
    while (
      absStartPtr < absorptions.length &&
      (absorptions[absStartPtr]?.candleIndex ?? Number.POSITIVE_INFINITY) < i - 2
    ) {
      absStartPtr += 1;
    }

    if (hasBreakoutRetestFamily) {
      const curAtr = atr[i] ?? 0;
      const prevBar = i > 0 ? candles[i - 1] : undefined;
      for (const w of srWatchers) {
        if (w.used || w.invalidated) continue;
        if (i > w.expiresBarIdx) {
          w.invalidated = true;
          continue;
        }
        const failDist = curAtr > 0 ? 0.35 * curAtr : 0;
        if (
          (w.direction === "long" && candle.close < w.zoneLow - failDist) ||
          (w.direction === "short" && candle.close > w.zoneHigh + failDist)
        ) {
          w.invalidated = true;
        }
      }
      if (prevBar && curAtr > 0) {
        const breakPad = 0.35 * curAtr;
        const nearPad = 0.1 * curAtr;
        for (const z of activeSrZones) {
          if (z.formedAt >= candle.time) continue;
          if (
            prevBar.close <= z.high + nearPad &&
            candle.close > z.high + breakPad &&
            candle.close > candle.open
          ) {
            const key = `${z.id}:long`;
            if (!srWatcherKeys.has(key)) {
              srWatcherKeys.add(key);
              srWatchers.push({
                key,
                zoneId: z.id,
                direction: "long",
                zoneLow: z.low,
                zoneHigh: z.high,
                breakBarIdx: i,
                breakTime: candle.time,
                breakAtr: curAtr,
                breakClose: candle.close,
                zoneStrength: z.strength,
                expiresBarIdx: i + 30,
                used: false,
                invalidated: false,
              });
            }
          } else if (
            prevBar.close >= z.low - nearPad &&
            candle.close < z.low - breakPad &&
            candle.close < candle.open
          ) {
            const key = `${z.id}:short`;
            if (!srWatcherKeys.has(key)) {
              srWatcherKeys.add(key);
              srWatchers.push({
                key,
                zoneId: z.id,
                direction: "short",
                zoneLow: z.low,
                zoneHigh: z.high,
                breakBarIdx: i,
                breakTime: candle.time,
                breakAtr: curAtr,
                breakClose: candle.close,
                zoneStrength: z.strength,
                expiresBarIdx: i + 30,
                used: false,
                invalidated: false,
              });
            }
          }
        }
      }
    }

    // 3. Evaluate DCA triggers on active trades (Strict: internal CHoCH in drawdown -> next open; Legacy: deeper POI)
    const majorTrend: TrendDirection = currentMajorBreak
      ? currentMajorBreak.trendAfter
      : computeCausalStructureTrend(inputs.structureLabels, candle.time);

    if (dcaEnabled) {
      const chochsHere = internalChochByIdx.get(i) ?? [];
      for (const setup of openSetups) {
        if (setup.status !== "active" || setup.dcaAdds.length >= MAX_DCA_ADDS) {
          continue;
        }
        const wantedDir: "bullish" | "bearish" =
          setup.direction === "long" ? "bullish" : "bearish";

        if (setup.strictMode) {
          if (setup.pendingDcaTriggerId !== null) continue;
          if (setup.filledIndex !== undefined && i <= setup.filledIndex) continue;
          const inDrawdown =
            setup.direction === "long"
              ? candle.close < setup.entry
              : candle.close > setup.entry;
          if (!inDrawdown) continue;

          const matchingChoch = chochsHere.find(
            (b) =>
              b.direction === wantedDir && !setup.usedDcaTriggerIds.has(b.id)
          );
          if (matchingChoch) {
            setup.pendingDcaTriggerId = matchingChoch.id;
          }
          continue;
        }

        // Legacy DCA path: deeper valid POI inside [SL, prevPrice]
        if (majorTrend !== wantedDir) continue;
        const prevPrice =
          setup.dcaAdds.length > 0
            ? (setup.dcaAdds[setup.dcaAdds.length - 1]?.price ?? setup.entry)
            : setup.entry;

        let bestAddPoi: PoiCandidate | null = null;
        let bestAddPrice = 0;

        for (const p of activePois) {
          if (p.direction !== majorTrend) continue;
          if (!isPoiEligibleForSetup(p, fvgMaxMitigationPct)) continue;
          if (setup.usedDcaTriggerIds.has(p.id)) continue;
          const addPrice =
            entryMode === "nearEdge"
              ? setup.direction === "long"
                ? p.high
                : p.low
              : (p.low + p.high) / 2;

          const validDeeper =
            setup.direction === "long"
              ? setup.stopLoss < addPrice && addPrice < prevPrice
              : prevPrice < addPrice && addPrice < setup.stopLoss;
          if (!validDeeper) continue;
          if (candle.low > addPrice || candle.high < addPrice) continue;
          if (
            !bestAddPoi ||
            (setup.direction === "long"
              ? addPrice > bestAddPrice
              : addPrice < bestAddPrice)
          ) {
            bestAddPoi = p;
            bestAddPrice = addPrice;
          }
        }

        if (bestAddPoi) {
          setup.usedDcaTriggerIds.add(bestAddPoi.id);
          setup.dcaAdds.push({
            poiId: bestAddPoi.id,
            poiKind: bestAddPoi.kind,
            price: bestAddPrice,
            sizeMultiplier: 0.5,
            filledAt: candle.time,
          });
          updateEffectiveEntry(setup);
        }
      }
    }

    // 4. Evaluate whether a new setup forms on candle i close (then causally shrink FVG POIs)
    try {
    funnel.totalBars += 1;

    let openTradeCount = 0;
    for (const s of openSetups) {
      if (s.status === "pending" || s.status === "active") {
        openTradeCount += 1;
      }
    }
    if (openTradeCount >= maxConcurrentTrades) {
      funnel.alreadyInTrade += 1;
      continue;
    }

    if (
      (circuit.cooldownUntilIdx >= 0 && i <= circuit.cooldownUntilIdx) ||
      circuit.dailyHalted
    ) {
      funnel.alreadyInTrade += 1;
      continue;
    }

    if (shockGuard && isInShockCooldown(shocks, i)) {
      funnel.blockedByShock += 1;
      continue;
    }

    if (
      shockBlackoutAtrMult > 0 &&
      shockBlackoutBars > 0 &&
      lastCausalBlackoutShockIdx >= 0 &&
      i - lastCausalBlackoutShockIdx <= shockBlackoutBars
    ) {
      funnel.blockedByShock += 1;
      continue;
    }

    if (newsBlackoutHalfSec > 0 && newsBlackoutWindowsUtc.length > 0) {
      let inNewsBlackout = false;
      for (const evtSec of newsBlackoutWindowsUtc) {
        if (Math.abs(candle.time - evtSec) <= newsBlackoutHalfSec) {
          inNewsBlackout = true;
          break;
        }
      }
      if (inNewsBlackout) {
        funnel.blockedByShock += 1;
        continue;
      }
    }

    if (minAtrPct > 0 || maxAtrPct > 0 || maxBarRangeAtr > 0) {
      const regAtr = atr[i] ?? 0;
      const atrPct = candle.close > 0 ? regAtr / candle.close : 0;
      const barRangeAtr =
        regAtr > 0 ? (candle.high - candle.low) / regAtr : Number.POSITIVE_INFINITY;
      const tooLow = minAtrPct > 0 && (regAtr <= 0 || atrPct < minAtrPct);
      const tooHigh = maxAtrPct > 0 && atrPct > maxAtrPct;
      const barSpike =
        maxBarRangeAtr > 0 && (regAtr <= 0 || barRangeAtr > maxBarRangeAtr);
      if (tooLow || tooHigh || barSpike) {
        funnel.blockedByShock += 1;
        continue;
      }
    }

    let barRegime: MarketRegimeSnapshot | null = null;
    if (regimeFilter !== "off") {
      barRegime = classifyMarketRegimeAt({
        candles,
        atr,
        index: i,
        adxSeries: regimeAdxSeries,
        activeHtfOverlays,
        ltfLabels: inputs.structureLabels,
        ltfMajorBreaks: inputs.majorBreaks,
        config: {
          adxPeriod: regimeAdxPeriod,
          adxMin: regimeAdxMin,
          atrWindow: regimeAtrWindow,
          atrMinPct: regimeAtrMinPct,
        },
      });
      if (regimeFilter === "trend_only" && barRegime.state !== "trending") {
        funnel.blockedByShock += 1;
        continue;
      }
      if (regimeFilter === "range_only" && barRegime.state !== "ranging") {
        funnel.blockedByShock += 1;
        continue;
      }
    }

    const countOpenSlots = (): number => {
      let c = 0;
      for (const s of openSetups) {
        if (s.status === "pending" || s.status === "active") c += 1;
      }
      return c;
    };

    const isAdaptiveRanging =
      regimeFilter === "adaptive" && barRegime?.state === "ranging";
    const effectiveMinRr = isAdaptiveRanging
      ? Math.max(minRr + 0.5, 2.5)
      : minRr;
    const effectiveMinScore = isAdaptiveRanging
      ? Math.max(minScore + 15, 75)
      : minScore;
    const DEDUPE_BAR_WINDOW = 10;

    const hasDuplicateSetupInWindow = (
      dir: TradeDirection,
      zoneLow: number,
      zoneHigh: number,
      poiId: string,
      atrValForTol: number,
      currentFam: TradeSetupFamily
    ): boolean => {
      const tol = Math.max(atrValForTol * 0.5, zoneLow * 0.002);
      for (let idx = allSetups.length - 1; idx >= 0; idx--) {
        const prev = allSetups[idx];
        if (!prev) continue;
        const prevFam = prev.family ?? "poi_rejection";
        if (prevFam === currentFam && prev.poiId !== poiId) {
          continue;
        }
        const activeOrRecent =
          i - prev.formIndex <= DEDUPE_BAR_WINDOW ||
          prev.status === "pending" ||
          prev.status === "active";
        if (!activeOrRecent) continue;
        if (prev.direction !== dir) continue;
        if (
          prev.poiId === poiId ||
          (zoneLow <= prev.poiHigh + tol && zoneHigh >= prev.poiLow - tol)
        ) {
          return true;
        }
      }
      return false;
    };

    const selectTpTargetsForCandidate = (
      tradeDir: TradeDirection,
      entry: number,
      risk: number,
      vp: ReturnType<typeof computeVolumeProfileWindow>,
      hvnZones: readonly VolumeProfileHvnZone[]
    ): { readonly tp1: number; readonly tp2: number | null } | null => {
      const targetSide = tradeDir === "long" ? "high" : "low";
      const structuralPrices: number[] = [];
      for (const tgt of activeTargets) {
        if (tgt.side !== targetSide) continue;
        const dist = tradeDir === "long" ? tgt.price - entry : entry - tgt.price;
        if (dist >= risk) {
          structuralPrices.push(tgt.price);
        }
      }
      const vpMagnetPrices: number[] = [];
      if (useHybridConfluence && vp !== null) {
        const vpTargets =
          tradeDir === "long" ? [vp.poc, vp.vah] : [vp.poc, vp.val];
        for (const p of vpTargets) {
          const untouched =
            tradeDir === "long" ? p > candle.high : p < candle.low;
          const dist = tradeDir === "long" ? p - entry : entry - p;
          if (untouched && dist >= risk) {
            vpMagnetPrices.push(p);
          }
        }
      }
      if (structuralPrices.length === 0 && vpMagnetPrices.length === 0) {
        return null;
      }

      structuralPrices.sort((a, b) => (tradeDir === "long" ? a - b : b - a));
      vpMagnetPrices.sort((a, b) => (tradeDir === "long" ? a - b : b - a));

      let finalTp1: number;
      let finalTp2: number | null;
      if (exitMode === "singleTp") {
        const tp1 =
          structuralPrices.find(
            (p) => Math.abs(p - entry) / risk >= effectiveMinRr
          ) ??
          vpMagnetPrices.find(
            (p) => Math.abs(p - entry) / risk >= effectiveMinRr
          );
        if (tp1 === undefined) return null;
        finalTp1 = tp1;
        finalTp2 = null;
      } else {
        const structTp1 = structuralPrices.find(
          (p) => Math.abs(p - entry) / risk >= 1.5
        );
        const tp1 =
          structTp1 ??
          vpMagnetPrices.find((p) => Math.abs(p - entry) / risk >= 1.5);
        if (tp1 === undefined) return null;
        finalTp1 = tp1;

        const firstRr = Math.abs(finalTp1 - entry) / risk;
        const tp1Dist = Math.abs(finalTp1 - entry);
        const minTp2Rr = Math.max(effectiveMinRr, firstRr + 0.75);
        const combinedTargets = [...structuralPrices, ...vpMagnetPrices].sort(
          (a, b) => (tradeDir === "long" ? a - b : b - a)
        );
        finalTp2 = null;
        for (const p of combinedTargets) {
          const pDist = Math.abs(p - entry);
          if (pDist > tp1Dist + 1e-9 && pDist / risk >= minTp2Rr) {
            finalTp2 = p;
            break;
          }
        }
        if (finalTp2 === null && firstRr < effectiveMinRr) {
          return null;
        }
      }

      if (avoidLowVolumeNodeTp && vp !== null && hvnZones.length > 0) {
        const blockingHvns = hvnZones
          .filter((z) =>
            tradeDir === "long"
              ? z.low > entry && z.high < finalTp1 - 1e-9
              : z.high < entry && z.low > finalTp1 + 1e-9
          )
          .sort((a, b) =>
            tradeDir === "long" ? a.low - b.low : b.high - a.high
          );
        const firstWall = blockingHvns[0];
        if (firstWall) {
          const preHvnPrice =
            tradeDir === "long" ? firstWall.low : firstWall.high;
          const preHvnRr = Math.abs(preHvnPrice - entry) / risk;
          if (preHvnRr < effectiveMinRr) {
            return null;
          }
          finalTp1 = preHvnPrice;
          if (finalTp2 !== null) {
            const minTp2AfterSnap = Math.max(effectiveMinRr, preHvnRr + 0.75);
            if (Math.abs(finalTp2 - entry) / risk < minTp2AfterSnap) {
              finalTp2 = null;
            }
          }
        }
      }

      return { tp1: finalTp1, tp2: finalTp2 };
    };

    const runPoiRejection = (): void => {
    if (majorTrend !== "bullish" && majorTrend !== "bearish") {
      funnel.noMajorTrend += 1;
      return;
    }
    if (!currentPd) {
      funnel.notInPdZone += 1;
      return;
    }

    const tradeDir: TradeDirection =
      majorTrend === "bullish" ? "long" : "short";
    const inPdZone =
      tradeDir === "long"
        ? candle.close < currentPd.equilibrium
        : candle.close > currentPd.equilibrium;
    if (!inPdZone) {
      funnel.notInPdZone += 1;
      return;
    }

    const lastTrigIdx =
      majorTrend === "bullish" ? lastBullTriggerIdx : lastBearTriggerIdx;
    if (lastTrigIdx < 0 || i - lastTrigIdx > triggerLookbackBars) {
      funnel.noRecentTrigger += 1;
      return;
    }

    const lastSwpIdx =
      majorTrend === "bullish" ? lastBullSweepIdx : lastBearSweepIdx;
    const hasSweep =
      lastSwpIdx >= 0 && i - lastSwpIdx <= triggerLookbackBars;

    // Pick best matching active POI touched (and in strict mode, confirmed by rejection candle)
    const poiPriority: Record<TradePoiKind, number> = {
      ob: 4,
      breaker: 3,
      fvg: 2,
      ifvg: 1,
    };
    let touchedAnyPoi = false;
    let chosenPoi: PoiCandidate | null = null;
    for (const p of activePois) {
      if (p.direction !== majorTrend) continue;
      if (!isPoiEligibleForSetup(p, fvgMaxMitigationPct)) continue;
      if (poiMaxAgeBars > 0 && p.formBarIdx >= 0 && i - p.formBarIdx > poiMaxAgeBars) {
        continue;
      }
      if (fvgPoiMinAtr > 0 && p.kind === "fvg" && p.initialAtrRatio < fvgPoiMinAtr) {
        continue;
      }
      if (triggeredPoiIds.has(p.id)) continue;
      if (candle.low > p.high || candle.high < p.low) continue;
      touchedAnyPoi = true;
      if (
        strictMode &&
        !isRejectionCandle(candle, tradeDir, p, requireRejectionBody)
      ) {
        continue;
      }
      if (
        confirmEntryMode !== "none" &&
        !matchesConfirmEntry(
          candles,
          i,
          tradeDir,
          p,
          internalBreaksByIdx,
          confirmEntryMode
        )
      ) {
        continue;
      }
      if (
        !chosenPoi ||
        poiPriority[p.kind] > poiPriority[chosenPoi.kind] ||
        (poiPriority[p.kind] === poiPriority[chosenPoi.kind] &&
          p.formedAt > chosenPoi.formedAt)
      ) {
        chosenPoi = p;
      }
    }
    if (!touchedAnyPoi) {
      funnel.noTouchedPoi += 1;
      return;
    }
    if (!chosenPoi) {
      funnel.failedRejection += 1;
      return;
    }
    if (!passesMinRelVolume(i)) {
      funnel.failedRejection += 1;
      return;
    }
    if (!passesCrowdingFilter(candle.time, tradeDir)) {
      funnel.blockedByShock += 1;
      return;
    }

    const atrVal = atr[i] ?? 0;
    const entry = strictMode
      ? candle.close
      : entryMode === "nearEdge"
        ? tradeDir === "long"
          ? chosenPoi.high
          : chosenPoi.low
        : (chosenPoi.low + chosenPoi.high) / 2;

    const stopAnchor = strictMode
      ? tradeDir === "long"
        ? Math.min(chosenPoi.low, chosenPoi.legOriginLow)
        : Math.max(chosenPoi.high, chosenPoi.legOriginHigh)
      : tradeDir === "long"
        ? chosenPoi.low
        : chosenPoi.high;

    const stopLoss =
      tradeDir === "long"
        ? stopAnchor - slAtrBuffer * atrVal
        : stopAnchor + slAtrBuffer * atrVal;

    const risk = tradeDir === "long" ? entry - stopLoss : stopLoss - entry;
    if (risk <= 0 || !Number.isFinite(risk) || risk < minRiskPct * entry) {
      funnel.riskTooSmall += 1;
      return;
    }
    if (strictMode && (atrVal <= 0 || risk > maxRiskAtr * atrVal)) {
      funnel.riskTooLarge += 1;
      return;
    }

    // Lazy hybrid confluences (computed only after cheap filters pass, strictly up to bar i)
    const needVp =
      useHybridConfluence || effectiveVpBonus > 0 || avoidLowVolumeNodeTp;
    const vp = needVp
      ? computeVolumeProfileWindow(candles, i, vpLookbackCandles, vpBins)
      : null;
    const hvnZones =
      vp !== null && (effectiveVpBonus > 0 || avoidLowVolumeNodeTp)
        ? extractVolumeProfileHvnZones(vp)
        : [];

    let hasLegacyVpConfluence = false;
    if (useHybridConfluence && vp !== null) {
      const vpTol = 0.5 * atrVal;
      const nearPoi = (price: number) =>
        price >= chosenPoi.low - vpTol && price <= chosenPoi.high + vpTol;
      hasLegacyVpConfluence =
        nearPoi(vp.poc) ||
        (tradeDir === "long" ? nearPoi(vp.val) : nearPoi(vp.vah));
    }
    const hasPocOrHvnOverlap =
      effectiveVpBonus > 0 &&
      doesPoiOverlapPocOrHvn(
        chosenPoi.low,
        chosenPoi.high,
        atrVal,
        vp,
        hvnZones
      );
    const hasVpConfluence = hasLegacyVpConfluence || hasPocOrHvnOverlap;

    let hasSrConfluence = false;
    if (useHybridConfluence) {
      for (const z of activeSrZones) {
        if (chosenPoi.low > z.high || chosenPoi.high < z.low) continue;
        const causalSideOk =
          tradeDir === "long" ? candle.close >= z.low : candle.close <= z.high;
        if (causalSideOk) {
          hasSrConfluence = true;
          break;
        }
      }
    }

    let hasAbsorption = false;
    if (useHybridConfluence) {
      const wantedAbsDir = tradeDir === "long" ? "bullish" : "bearish";
      for (let aIdx = absStartPtr; aIdx < absorptions.length; aIdx++) {
        const a = absorptions[aIdx];
        if (!a || a.candleIndex > i) break;
        if (a.direction === wantedAbsDir) {
          hasAbsorption = true;
          break;
        }
      }
    }

    const pickedTp = selectTpTargetsForCandidate(
      tradeDir,
      entry,
      risk,
      vp,
      hvnZones
    );
    if (!pickedTp) {
      funnel.noTargetOrLowRr += 1;
      return;
    }
    const { tp1, tp2 } = pickedTp;

    const tp1Rr = Math.abs(tp1 - entry) / risk;
    const tp2Rr = tp2 !== null ? Math.abs(tp2 - entry) / risk : null;
    const rewardRisk = tp2Rr ?? tp1Rr;

    if (minNetRr > 0) {
      const estWinCost = computeEstimatedWinCostR(entry, risk, costRatePerSide);
      if (tp1Rr - estWinCost < minNetRr) {
        funnel.noTargetOrLowRr += 1;
        return;
      }
    }

    const inKillZone = isInsideKillZone(inputs.killZones, candle.time);
    if (requireKillZone && !inKillZone) {
      funnel.failedKillZone += 1;
      return;
    }

    const htfEval = htfContext
      ? evaluateCausalHtfAlignment(
          tradeDir,
          candle.time,
          activeHtfOverlays,
          htfContext.enabled,
          htfContext.overlays.length > 0,
          htfContext.mode,
          htfEmaPeriod,
          htfEmaTimelines
        )
      : { passed: true, htfAligned: false };
    if (!htfEval.passed) {
      funnel.failedHtf += 1;
      return;
    }

    const inOteZone =
      (entry >= currentPd.oteLow && entry <= currentPd.oteHigh) ||
      (chosenPoi.low <= currentPd.oteHigh &&
        chosenPoi.high >= currentPd.oteLow);

    const hasDisplacement =
      chosenPoi.hasDisplacementOrigin ||
      hasDisplacementNearTime(
        inputs.displacements,
        majorTrend,
        chosenPoi.originTime,
        candle.time,
        dispWindowSec
      );

    let hasIfvgConfluence = false;
    if (ifvgConfluenceScore > 0) {
      for (const z of activeIfvgConfluence) {
        if (z.direction !== majorTrend) continue;
        if (!isPoiEligibleForSetup(z, fvgMaxMitigationPct)) continue;
        if (poiMaxAgeBars > 0 && z.formBarIdx >= 0 && i - z.formBarIdx > poiMaxAgeBars) {
          continue;
        }
        if (chosenPoi.low <= z.high && chosenPoi.high >= z.low) {
          hasIfvgConfluence = true;
          break;
        }
      }
    }

    const scored = buildScoreAndReasons({
      direction: tradeDir,
      poiKind: chosenPoi.kind,
      htfAligned: htfEval.htfAligned,
      hasSweep,
      hasValidPoiBonus: chosenPoi.hasValidBonus,
      inPdZone: true,
      inOteZone,
      inKillZone,
      hasDisplacement,
      hasVpConfluence: hasLegacyVpConfluence,
      hasSrConfluence,
      hasAbsorption,
      ...(hasIfvgConfluence ? { ifvgConfluenceScore } : {}),
      ...(hasPocOrHvnOverlap ? { vpPocHvnBonus: effectiveVpBonus } : {}),
    });

    const potentialMaxScore = htfContext
      ? scored.score
      : Math.min(100, scored.score + SCORE_HTF);
    const adaptiveConfluenceOk =
      !isAdaptiveRanging ||
      (hasSweep &&
        (useHybridConfluence
          ? hasVpConfluence || hasSrConfluence || hasAbsorption
          : chosenPoi.hasValidBonus));
    if (!adaptiveConfluenceOk) {
      funnel.lowScore += 1;
      return;
    }
    if (effectiveMinScore > 0 && potentialMaxScore < effectiveMinScore) {
      funnel.lowScore += 1;
      return;
    }

    let zone2Entry: number | undefined;
    if (twoZoneSplit) {
      let bestZ2: number | null = null;
      let bestZ2Priority = -1;
      for (const p of activePois) {
        if (p.id === chosenPoi.id || p.direction !== majorTrend) continue;
        if (!isPoiEligibleForSetup(p, fvgMaxMitigationPct)) continue;
        if (triggeredPoiIds.has(p.id)) continue;
        const candPrice =
          entryMode === "nearEdge"
            ? tradeDir === "long"
              ? p.high
              : p.low
            : (p.low + p.high) / 2;
        const inside =
          tradeDir === "long"
            ? stopLoss < candPrice && candPrice < entry
            : entry < candPrice && candPrice < stopLoss;
        if (!inside) continue;
        const prio = poiPriority[p.kind];
        if (
          bestZ2 === null ||
          prio > bestZ2Priority ||
          (prio === bestZ2Priority &&
            (tradeDir === "long" ? candPrice > bestZ2 : candPrice < bestZ2))
        ) {
          bestZ2 = candPrice;
          bestZ2Priority = prio;
        }
      }
      zone2Entry = bestZ2 ?? entry + 0.5 * (stopLoss - entry);
    }

    const riskTierInfo = computeRiskTier(
      htfEval.htfAligned,
      scored.score,
      atrVal,
      entry
    );

    triggeredPoiIds.add(chosenPoi.id);
    const setup: MutableSetup = {
      id: `setup:${tradeDir}:${chosenPoi.id}:${String(candle.time)}`,
      ...(!isDefaultFamilyOnly ? { family: "poi_rejection" as const } : {}),
      direction: tradeDir,
      poiKind: chosenPoi.kind,
      poiId: chosenPoi.id,
      poiLow: chosenPoi.low,
      poiHigh: chosenPoi.high,
      entry,
      effectiveEntry: entry,
      stopLoss,
      tp1,
      tp2,
      risk,
      tp1Rr,
      tp2Rr,
      rewardRisk,
      score: scored.score,
      reasons: scored.reasons,
      reasonsLine: scored.reasonsLine,
      exitMode,
      strictMode,
      htfAligned: htfEval.htfAligned,
      hasSweep,
      hasValidPoiBonus: chosenPoi.hasValidBonus,
      inPdZone: true,
      inOteZone,
      inKillZone,
      hasDisplacement,
      dcaEnabled,
      dcaAdds: [],
      usedDcaTriggerIds: new Set([chosenPoi.id]),
      pendingDcaTriggerId: null,
      riskTier: riskTierInfo.riskTier,
      riskMultiplier: riskTierInfo.riskMultiplier,
      hasVpConfluence,
      hasSrConfluence,
      hasAbsorption,
      ...(zone2Entry !== undefined ? { zone2Entry } : {}),
      atrValue: atrVal,
      ...(barRegime !== null ? { regimeState: barRegime.state } : {}),
      runnerBeArmed: false,
      formedAt: candle.time,
      formIndex: i,
      status: "pending",
      realizedR: null,
    };
    allSetups.push(setup);
    openSetups.push(setup);
    };

    const runTrendPullback = (): void => {
      if (majorTrend !== "bullish" && majorTrend !== "bearish") return;
      if (!latestMajorBos || latestMajorBos.direction !== majorTrend) return;
      if (candle.time <= latestMajorBos.formedAt) return;
      const bosBarIdx = timeToIndex.get(latestMajorBos.formedAt) ?? -1;
      if (bosBarIdx < 0 || i - bosBarIdx > 60) return;

      const tradeDir: TradeDirection =
        majorTrend === "bullish" ? "long" : "short";
      const htfEval = htfContext
        ? evaluateCausalHtfAlignment(
            tradeDir,
            candle.time,
            activeHtfOverlays,
            htfContext.enabled,
            htfContext.overlays.length > 0,
            htfContext.mode,
            htfEmaPeriod,
            htfEmaTimelines
          )
        : { passed: true, htfAligned: true };
      if (htfContext && htfContext.enabled && htfContext.overlays.length > 0 && !htfEval.htfAligned) {
        return;
      }

      if (tradeDir === "long" ? candle.close <= candle.open : candle.close >= candle.open) {
        return;
      }

      const atrVal = atr[i] ?? 0;
      const pbPriority: Record<TradePoiKind, number> = {
        ob: 3,
        fvg: 2,
        breaker: 1,
        ifvg: 0,
      };
      let chosenKind: TradePoiKind = "fvg";
      let chosenId = "";
      let zoneLow = 0;
      let zoneHigh = 0;
      let chosenHasValidBonus = false;
      let bestPrio = -1;
      let bestFormedAt = -1;
      let isOteZonePick = false;

      for (const p of activePois) {
        if (p.kind !== "ob" && p.kind !== "fvg") continue;
        if (p.direction !== majorTrend) continue;
        if (!isPoiEligibleForSetup(p, fvgMaxMitigationPct)) continue;
        if (p.formedAt < latestMajorBos.pivotTime) continue;
        if (triggeredPullbackPoiIds.has(p.id) || triggeredPoiIds.has(p.id)) continue;
        if (candle.low > p.high || candle.high < p.low) continue;
        const holdsZone =
          tradeDir === "long" ? candle.close >= p.low : candle.close <= p.high;
        if (!holdsZone) continue;
        if (
          hasDuplicateSetupInWindow(
            tradeDir,
            p.low,
            p.high,
            p.id,
            atrVal,
            "trend_pullback"
          )
        ) {
          continue;
        }
        const prio = pbPriority[p.kind];
        if (
          chosenId === "" ||
          prio > bestPrio ||
          (prio === bestPrio && p.formedAt > bestFormedAt)
        ) {
          chosenId = p.id;
          chosenKind = p.kind;
          zoneLow = p.low;
          zoneHigh = p.high;
          chosenHasValidBonus = p.hasValidBonus;
          bestPrio = prio;
          bestFormedAt = p.formedAt;
        }
      }

      // Check causal OTE (0.618-0.786) retracement band if no OB/FVG matched
      let ote618 = 0;
      let ote786 = 0;
      let hasOteOverlap = false;
      if (currentPd && currentPd.high > currentPd.low) {
        const span = currentPd.high - currentPd.low;
        if (tradeDir === "long") {
          ote786 = currentPd.high - 0.786 * span;
          ote618 = currentPd.high - 0.618 * span;
        } else {
          ote618 = currentPd.low + 0.618 * span;
          ote786 = currentPd.low + 0.786 * span;
        }
        const oteBandLow = Math.min(ote618, ote786);
        const oteBandHigh = Math.max(ote618, ote786);
        if (chosenId !== "") {
          hasOteOverlap = zoneLow <= oteBandHigh && zoneHigh >= oteBandLow;
        } else if (
          currentPd.legDirection === majorTrend &&
          !triggeredOteIds.has(currentPd.id) &&
          candle.low <= oteBandHigh &&
          candle.high >= oteBandLow &&
          (tradeDir === "long"
            ? candle.close >= oteBandLow
            : candle.close <= oteBandHigh) &&
          !hasDuplicateSetupInWindow(
            tradeDir,
            oteBandLow,
            oteBandHigh,
            `ote:${currentPd.id}`,
            atrVal,
            "trend_pullback"
          )
        ) {
          chosenId = `ote:${currentPd.id}`;
          chosenKind = "ob";
          zoneLow = oteBandLow;
          zoneHigh = oteBandHigh;
          chosenHasValidBonus = false;
          isOteZonePick = true;
          hasOteOverlap = true;
        }
      }

      if (chosenId === "") return;
      if (!passesMinRelVolume(i)) return;
      if (!passesCrowdingFilter(candle.time, tradeDir)) {
        funnel.blockedByShock += 1;
        return;
      }

      const entry = candle.close;
      let pbExtreme = tradeDir === "long" ? zoneLow : zoneHigh;
      const startScan = Math.max(0, i - 4);
      for (let k = startScan; k <= i; k++) {
        const b = candles[k];
        if (!b) continue;
        pbExtreme =
          tradeDir === "long"
            ? Math.min(pbExtreme, b.low)
            : Math.max(pbExtreme, b.high);
      }
      const stopLoss =
        tradeDir === "long"
          ? pbExtreme - slAtrBuffer * atrVal
          : pbExtreme + slAtrBuffer * atrVal;
      const risk = tradeDir === "long" ? entry - stopLoss : stopLoss - entry;
      if (risk <= 0 || !Number.isFinite(risk) || risk < minRiskPct * entry) {
        return;
      }
      if (strictMode && (atrVal <= 0 || risk > maxRiskAtr * atrVal)) {
        return;
      }

      const needVp =
        useHybridConfluence || effectiveVpBonus > 0 || avoidLowVolumeNodeTp;
      const vp = needVp
        ? computeVolumeProfileWindow(candles, i, vpLookbackCandles, vpBins)
        : null;
      const hvnZones =
        vp !== null && (effectiveVpBonus > 0 || avoidLowVolumeNodeTp)
          ? extractVolumeProfileHvnZones(vp)
          : [];
      const pickedTp = selectTpTargetsForCandidate(
        tradeDir,
        entry,
        risk,
        vp,
        hvnZones
      );
      if (!pickedTp) return;
      const { tp1, tp2 } = pickedTp;

      const tp1Rr = Math.abs(tp1 - entry) / risk;
      const tp2Rr = tp2 !== null ? Math.abs(tp2 - entry) / risk : null;
      const rewardRisk = tp2Rr ?? tp1Rr;
      if (minNetRr > 0) {
        const estWinCost = computeEstimatedWinCostR(entry, risk, costRatePerSide);
        if (tp1Rr - estWinCost < minNetRr) return;
      }

      const inKillZone = isInsideKillZone(inputs.killZones, candle.time);
      if (requireKillZone && !inKillZone) return;

      let hasLegacyVpConfluence = false;
      if (useHybridConfluence && vp !== null) {
        const vpTol = 0.5 * atrVal;
        const nearZ = (px: number) => px >= zoneLow - vpTol && px <= zoneHigh + vpTol;
        hasLegacyVpConfluence =
          nearZ(vp.poc) || (tradeDir === "long" ? nearZ(vp.val) : nearZ(vp.vah));
      }
      const hasPocOrHvnOverlap =
        effectiveVpBonus > 0 &&
        doesPoiOverlapPocOrHvn(zoneLow, zoneHigh, atrVal, vp, hvnZones);
      const hasVpConfluence = hasLegacyVpConfluence || hasPocOrHvnOverlap;
      let hasSrConfluence = false;
      for (const z of activeSrZones) {
        if (zoneLow <= z.high && zoneHigh >= z.low) {
          hasSrConfluence = true;
          break;
        }
      }

      const candleRange = candle.high - candle.low;
      const strongBody =
        candleRange > 0 && Math.abs(candle.close - candle.open) >= 0.5 * candleRange;
      let pbScore = 20; // Causal BOS origin
      const pbReasons: string[] = ["Trend pullback post-BOS"];
      if (htfEval.htfAligned) {
        pbScore += 25;
        pbReasons.push("HTF aligned");
      }
      if (!isOteZonePick) {
        pbScore += chosenKind === "ob" ? 20 : 15;
        pbReasons.push(chosenKind === "ob" ? "Pullback OB" : "Pullback FVG");
      }
      if (hasOteOverlap) {
        pbScore += 15;
        pbReasons.push("OTE 0.618-0.786");
      }
      if (strongBody) {
        pbScore += 10;
        pbReasons.push("Strong close");
      }
      if (hasLegacyVpConfluence || hasSrConfluence || inKillZone) {
        pbScore += 10;
        pbReasons.push(
          hasLegacyVpConfluence
            ? "VP level"
            : hasSrConfluence
              ? "S/R confluence"
              : "Kill zone"
        );
      }
      if (hasPocOrHvnOverlap) {
        pbScore += effectiveVpBonus;
        pbReasons.push("VP POC/HVN");
      }
      pbScore = Math.min(100, pbScore);

      if (
        isAdaptiveRanging &&
        !(hasVpConfluence || hasSrConfluence || chosenHasValidBonus)
      ) {
        return;
      }
      if (effectiveMinScore > 0 && pbScore < effectiveMinScore) return;

      if (isOteZonePick && currentPd) {
        triggeredOteIds.add(currentPd.id);
      } else {
        triggeredPullbackPoiIds.add(chosenId);
      }

      const riskTierInfo = computeRiskTier(htfEval.htfAligned, pbScore, atrVal, entry);
      const setup: MutableSetup = {
        id: `setup:pb:${tradeDir}:${chosenId}:${String(candle.time)}`,
        family: "trend_pullback",
        direction: tradeDir,
        poiKind: chosenKind,
        poiId: chosenId,
        poiLow: zoneLow,
        poiHigh: zoneHigh,
        entry,
        effectiveEntry: entry,
        stopLoss,
        tp1,
        tp2,
        risk,
        tp1Rr,
        tp2Rr,
        rewardRisk,
        score: pbScore,
        reasons: pbReasons,
        reasonsLine: pbReasons.join(" · "),
        exitMode,
        strictMode,
        htfAligned: htfEval.htfAligned,
        hasSweep: false,
        hasValidPoiBonus: chosenHasValidBonus,
        inPdZone: true,
        inOteZone: hasOteOverlap,
        inKillZone,
        hasDisplacement: false,
        dcaEnabled: false,
        dcaAdds: [],
        usedDcaTriggerIds: new Set([chosenId]),
        pendingDcaTriggerId: null,
        riskTier: riskTierInfo.riskTier,
        riskMultiplier: riskTierInfo.riskMultiplier,
        hasVpConfluence,
        hasSrConfluence,
        hasAbsorption: false,
        atrValue: atrVal,
        ...(barRegime !== null ? { regimeState: barRegime.state } : {}),
        runnerBeArmed: false,
        formedAt: candle.time,
        formIndex: i,
        status: "pending",
        realizedR: null,
      };
      allSetups.push(setup);
      openSetups.push(setup);
    };

    const runBreakoutRetest = (): void => {
      if (srWatchers.length === 0) return;
      const atrVal = atr[i] ?? 0;

      let chosenWatcher: SrBreakoutWatcher | null = null;
      for (let wIdx = srWatchers.length - 1; wIdx >= 0; wIdx--) {
        const w = srWatchers[wIdx];
        if (!w || w.used || w.invalidated) continue;
        if (w.breakBarIdx >= i || i > w.expiresBarIdx) continue;
        if (candle.low > w.zoneHigh || candle.high < w.zoneLow) continue;

        const confirmed =
          w.direction === "long"
            ? candle.close > candle.open && candle.close > w.zoneHigh
            : candle.close < candle.open && candle.close < w.zoneLow;
        if (!confirmed) continue;

        if (
          hasDuplicateSetupInWindow(
            w.direction,
            w.zoneLow,
            w.zoneHigh,
            w.zoneId,
            atrVal,
            "breakout_retest"
          )
        ) {
          continue;
        }
        chosenWatcher = w;
        break;
      }
      if (!chosenWatcher) return;
      if (!passesMinRelVolume(i)) return;

      const tradeDir = chosenWatcher.direction;
      if (!passesCrowdingFilter(candle.time, tradeDir)) {
        funnel.blockedByShock += 1;
        return;
      }
      const htfEval = htfContext
        ? evaluateCausalHtfAlignment(
            tradeDir,
            candle.time,
            activeHtfOverlays,
            htfContext.enabled,
            htfContext.overlays.length > 0,
            htfContext.mode,
            htfEmaPeriod,
            htfEmaTimelines
          )
        : { passed: true, htfAligned: false };
      if (!htfEval.passed) return;

      const entry = candle.close;
      const stopAnchor =
        tradeDir === "long"
          ? Math.min(chosenWatcher.zoneLow, candle.low)
          : Math.max(chosenWatcher.zoneHigh, candle.high);
      const stopLoss =
        tradeDir === "long"
          ? stopAnchor - slAtrBuffer * atrVal
          : stopAnchor + slAtrBuffer * atrVal;
      const risk = tradeDir === "long" ? entry - stopLoss : stopLoss - entry;
      if (risk <= 0 || !Number.isFinite(risk) || risk < minRiskPct * entry) {
        return;
      }
      if (strictMode && (atrVal <= 0 || risk > maxRiskAtr * atrVal)) {
        return;
      }

      const needVp =
        useHybridConfluence || effectiveVpBonus > 0 || avoidLowVolumeNodeTp;
      const vp = needVp
        ? computeVolumeProfileWindow(candles, i, vpLookbackCandles, vpBins)
        : null;
      const hvnZones =
        vp !== null && (effectiveVpBonus > 0 || avoidLowVolumeNodeTp)
          ? extractVolumeProfileHvnZones(vp)
          : [];
      const pickedTp = selectTpTargetsForCandidate(
        tradeDir,
        entry,
        risk,
        vp,
        hvnZones
      );
      if (!pickedTp) return;
      const { tp1, tp2 } = pickedTp;

      const tp1Rr = Math.abs(tp1 - entry) / risk;
      const tp2Rr = tp2 !== null ? Math.abs(tp2 - entry) / risk : null;
      const rewardRisk = tp2Rr ?? tp1Rr;
      if (minNetRr > 0) {
        const estWinCost = computeEstimatedWinCostR(entry, risk, costRatePerSide);
        if (tp1Rr - estWinCost < minNetRr) return;
      }

      const inKillZone = isInsideKillZone(inputs.killZones, candle.time);
      if (requireKillZone && !inKillZone) return;

      let hasLegacyVpConfluence = false;
      if (useHybridConfluence && vp !== null) {
        const vpTol = 0.5 * atrVal;
        const nearZ = (px: number) =>
          px >= chosenWatcher.zoneLow - vpTol &&
          px <= chosenWatcher.zoneHigh + vpTol;
        hasLegacyVpConfluence =
          nearZ(vp.poc) || (tradeDir === "long" ? nearZ(vp.val) : nearZ(vp.vah));
      }
      const hasPocOrHvnOverlap =
        effectiveVpBonus > 0 &&
        doesPoiOverlapPocOrHvn(
          chosenWatcher.zoneLow,
          chosenWatcher.zoneHigh,
          atrVal,
          vp,
          hvnZones
        );
      const hasVpConfluence = hasLegacyVpConfluence || hasPocOrHvnOverlap;

      const breakEdge =
        tradeDir === "long" ? chosenWatcher.zoneHigh : chosenWatcher.zoneLow;
      const strongBreakout =
        chosenWatcher.breakAtr > 0 &&
        Math.abs(chosenWatcher.breakClose - breakEdge) >=
          0.5 * chosenWatcher.breakAtr;
      const candleRange = candle.high - candle.low;
      const strongRetestClose =
        candleRange > 0 && Math.abs(candle.close - candle.open) >= 0.45 * candleRange;

      let brScore = strongBreakout ? 25 : 15;
      const brReasons: string[] = ["S/R breakout retest"];
      brScore += chosenWatcher.zoneStrength >= 4 ? 20 : 10;
      if (htfEval.htfAligned) {
        brScore += 20;
        brReasons.push("HTF aligned");
      }
      if (strongRetestClose) {
        brScore += 15;
        brReasons.push("Retest rejection");
      }
      if (hasLegacyVpConfluence) {
        brScore += 10;
        brReasons.push("VP confluence");
      }
      if (hasPocOrHvnOverlap) {
        brScore += effectiveVpBonus;
        brReasons.push("VP POC/HVN");
      }
      if (inKillZone) {
        brScore += 10;
        brReasons.push("Kill zone");
      }
      brScore = Math.min(100, brScore);

      if (isAdaptiveRanging && !hasVpConfluence && chosenWatcher.zoneStrength < 4) {
        return;
      }
      if (effectiveMinScore > 0 && brScore < effectiveMinScore) return;

      chosenWatcher.used = true;
      const riskTierInfo = computeRiskTier(htfEval.htfAligned, brScore, atrVal, entry);
      const setup: MutableSetup = {
        id: `setup:br:${tradeDir}:${chosenWatcher.zoneId}:${String(candle.time)}`,
        family: "breakout_retest",
        direction: tradeDir,
        poiKind: "ob",
        poiId: chosenWatcher.zoneId,
        poiLow: chosenWatcher.zoneLow,
        poiHigh: chosenWatcher.zoneHigh,
        entry,
        effectiveEntry: entry,
        stopLoss,
        tp1,
        tp2,
        risk,
        tp1Rr,
        tp2Rr,
        rewardRisk,
        score: brScore,
        reasons: brReasons,
        reasonsLine: brReasons.join(" · "),
        exitMode,
        strictMode,
        htfAligned: htfEval.htfAligned,
        hasSweep: false,
        hasValidPoiBonus: false,
        inPdZone: false,
        inOteZone: false,
        inKillZone,
        hasDisplacement: false,
        dcaEnabled: false,
        dcaAdds: [],
        usedDcaTriggerIds: new Set([chosenWatcher.zoneId]),
        pendingDcaTriggerId: null,
        riskTier: riskTierInfo.riskTier,
        riskMultiplier: riskTierInfo.riskMultiplier,
        hasVpConfluence,
        hasSrConfluence: true,
        hasAbsorption: false,
        atrValue: atrVal,
        ...(barRegime !== null ? { regimeState: barRegime.state } : {}),
        runnerBeArmed: false,
        formedAt: candle.time,
        formIndex: i,
        status: "pending",
        realizedR: null,
      };
      allSetups.push(setup);
      openSetups.push(setup);
    };

    if (hasPoiRejectionFamily) {
      runPoiRejection();
    }
    if (hasTrendPullbackFamily && countOpenSlots() < maxConcurrentTrades) {
      runTrendPullback();
    }
    if (hasBreakoutRetestFamily && countOpenSlots() < maxConcurrentTrades) {
      runBreakoutRetest();
    }
    } finally {
      shrinkActiveFvgPois(activePois, candle);
      if (ifvgConfluenceScore > 0) {
        shrinkActiveFvgPois(activeIfvgConfluence, candle);
      }
    }
  }

  return {
    setups: allSetups.map(toImmutableSetup),
    funnel,
  };
}

function evaluateCausalHtfAlignment(
  direction: TradeDirection,
  formedAt: number,
  activeOverlays: readonly {
    readonly htf: Timeframe;
    readonly rawAnalysis: AnalysisResult;
  }[],
  enabled: boolean,
  hasAnyOverlay: boolean,
  mode: TradeHtfMode,
  htfEmaPeriod = 0,
  htfEmaTimelines?: ReadonlyMap<Timeframe, readonly HtfEmaPoint[]>
): { readonly passed: boolean; readonly htfAligned: boolean } {
  if (activeOverlays.length === 0) {
    if (mode === "required" && enabled && hasAnyOverlay) {
      return { passed: false, htfAligned: false };
    }
    return { passed: true, htfAligned: false };
  }

  const wantedTrend: TrendDirection =
    direction === "long" ? "bullish" : "bearish";
  let alignedCount = 0;
  let disagrees = false;

  for (const overlay of activeOverlays) {
    const htfTrend = findCausalHtfTrend(
      overlay.htf,
      overlay.rawAnalysis,
      formedAt
    );
    if (htfTrend === wantedTrend) {
      alignedCount += 1;
    } else if (htfTrend !== "ranging") {
      disagrees = true;
      break;
    }
    if (htfEmaPeriod > 0 && htfEmaTimelines) {
      const timeline = htfEmaTimelines.get(overlay.htf);
      if (timeline && timeline.length > 0) {
        const emaDir = findCausalHtfEmaDirection(timeline, formedAt);
        if (emaDir !== wantedTrend) {
          return { passed: false, htfAligned: false };
        }
      }
    }
  }

  const htfAligned = alignedCount > 0 && !disagrees;
  if (mode === "required" && !htfAligned) {
    return { passed: false, htfAligned: false };
  }
  return { passed: true, htfAligned };
}

/**
 * Applies causal HTF trend alignment onto existing trade setups.
 * - `"required"` mode: blocks setups whenever HTF trend opposes OR is `"ranging"` (undetermined).
 * - `"score"` mode: keeps all setups and awards `+20` score points when HTF aligns.
 */
export function applyHtfAlignmentToTradeSetups(
  setups: readonly TradeSetup[],
  htfOverlays: readonly TradeSetupHtfInput[],
  htfEnabled: boolean,
  htfModeOrRequire: TradeHtfMode | boolean = "score",
  minScore: number = 0
): TradeSetup[] {
  if (setups.length === 0) return [];
  const safeMinScore = Math.max(0, minScore);
  const htfMode: TradeHtfMode =
    typeof htfModeOrRequire === "boolean"
      ? htfModeOrRequire
        ? "required"
        : "score"
      : htfModeOrRequire;

  const activeOverlays = htfEnabled
    ? htfOverlays.filter(
        (
          o
        ): o is { readonly htf: Timeframe; readonly rawAnalysis: AnalysisResult } =>
          o.rawAnalysis !== null
      )
    : [];

  if (activeOverlays.length === 0) {
    if (htfMode === "required" && htfEnabled && htfOverlays.length > 0) {
      return [];
    }
    return safeMinScore > 0
      ? setups.filter((s) => s.score >= safeMinScore)
      : [...setups];
  }

  const out: TradeSetup[] = [];
  for (const setup of setups) {
    const htfEval = evaluateCausalHtfAlignment(
      setup.direction,
      setup.formedAt,
      activeOverlays,
      htfEnabled,
      htfOverlays.length > 0,
      htfMode
    );
    if (!htfEval.passed) continue;

    if (htfEval.htfAligned === setup.htfAligned) {
      if (safeMinScore > 0 && setup.score < safeMinScore) continue;
      const tier = computeRiskTier(
        setup.htfAligned,
        setup.score,
        setup.atrValue ?? 0,
        setup.entry
      );
      if (tier.riskTier === setup.riskTier) {
        out.push(setup);
      } else {
        out.push({
          ...setup,
          riskTier: tier.riskTier,
          riskMultiplier: tier.riskMultiplier,
        });
      }
      continue;
    }

    const scored = buildScoreAndReasons({
      direction: setup.direction,
      poiKind: setup.poiKind,
      htfAligned: htfEval.htfAligned,
      hasSweep: setup.hasSweep,
      hasValidPoiBonus: setup.hasValidPoiBonus,
      inPdZone: setup.inPdZone,
      inOteZone: setup.inOteZone,
      inKillZone: setup.inKillZone,
      hasDisplacement: setup.hasDisplacement,
      hasVpConfluence: setup.hasVpConfluence,
      hasSrConfluence: setup.hasSrConfluence,
      hasAbsorption: setup.hasAbsorption,
    });
    if (safeMinScore > 0 && scored.score < safeMinScore) continue;
    const tier = computeRiskTier(
      htfEval.htfAligned,
      scored.score,
      setup.atrValue ?? 0,
      setup.entry
    );

    out.push({
      ...setup,
      htfAligned: htfEval.htfAligned,
      score: scored.score,
      reasons: scored.reasons,
      reasonsLine: scored.reasonsLine,
      riskTier: tier.riskTier,
      riskMultiplier: tier.riskMultiplier,
    });
  }
  return out;
}

/**
 * Selects up to `maxItems` trade setups for chart rendering.
 * When `includeHistory` is false (default for live chart), returns ONLY `active` and
 * `pending` setups sorted chronologically without backfilling resolved historical trades.
 */
export function selectTradeSetups(
  setups: readonly TradeSetup[],
  maxItems: number = 5,
  includeHistory: boolean = false
): TradeSetup[] {
  if (maxItems <= 0) return [];

  const live = setups
    .filter((s) => s.status === "active" || s.status === "pending")
    .sort((a, b) => a.formedAt - b.formedAt);

  if (!includeHistory) {
    if (live.length <= maxItems) return live;
    return live.slice(live.length - maxItems);
  }

  if (setups.length <= maxItems) {
    return [...setups].sort((a, b) => a.formedAt - b.formedAt);
  }

  const finished = setups
    .filter((s) => s.status !== "active" && s.status !== "pending")
    .sort((a, b) => a.formedAt - b.formedAt);

  const picked: TradeSetup[] = [];
  for (let i = live.length - 1; i >= 0 && picked.length < maxItems; i--) {
    const item = live[i];
    if (item) picked.push(item);
  }
  for (let i = finished.length - 1; i >= 0 && picked.length < maxItems; i--) {
    const item = finished[i];
    if (item) picked.push(item);
  }

  picked.sort((a, b) => a.formedAt - b.formedAt);
  return picked;
}

/**
 * Computes win rate and average R across resolved trade setups in loaded history.
 */
export function computeTradeSetupStats(
  setups: readonly TradeSetup[]
): TradeSetupStats {
  let pending = 0;
  let active = 0;
  let tp1 = 0;
  let tp2 = 0;
  let openRunners = 0;
  let stopped = 0;
  let expired = 0;
  let sumR = 0;

  for (const s of setups) {
    if (s.status === "pending") pending += 1;
    else if (s.status === "active") active += 1;
    else if (s.status === "tp1") {
      if (s.tp2 !== null && s.resolvedAt === undefined) {
        // Runner still open at TP1 — keep separate and do NOT count as a closed win
        openRunners += 1;
      } else {
        tp1 += 1;
        sumR += s.realizedR ?? (s.tp2 === null ? s.tp1Rr : 0.5 * s.tp1Rr);
      }
    } else if (s.status === "tp2") {
      tp2 += 1;
      sumR += s.realizedR ?? 0.5 * s.tp1Rr + 0.5 * (s.tp2Rr ?? s.tp1Rr);
    } else if (s.status === "stopped") {
      stopped += 1;
      sumR += s.realizedR ?? -1;
    } else {
      expired += 1;
    }
  }

  const wins = tp1 + tp2;
  const losses = stopped;
  const resolved = wins + losses;

  return {
    total: setups.length,
    resolved,
    wins,
    losses,
    pending,
    active,
    tp1,
    tp2,
    openRunners,
    stopped,
    expired,
    winRate: resolved > 0 ? wins / resolved : 0,
    averageR: resolved > 0 ? sumR / resolved : 0,
  };
}
