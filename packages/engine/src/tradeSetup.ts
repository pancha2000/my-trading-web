import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";
import type {
  AnalysisResult,
  BreakerBlock,
  Candle,
  DisplacementCandle,
  FvgZone,
  InducementPoint,
  KillZoneBand,
  LiquidityLevel,
  LiquidityLevelSweep,
  LiquiditySweepRecord,
  OrderBlock,
  PremiumDiscountRange,
  SessionLevel,
  SessionSweep,
  StructureBreak,
  StructureLabel,
  SwingPoint,
  TradeDcaAdd,
  TradeDirection,
  TradeEntryMode,
  TradePoiKind,
  TradeSetup,
  TradeSetupStats,
  TradeSetupStatus,
  TrendDirection,
} from "./types.js";

export interface TradeSetupConfig {
  readonly setupEntryMode?: TradeEntryMode;
  readonly setupMinRr?: number;
  readonly setupSlAtrBuffer?: number;
  readonly setupRequireKillZone?: boolean;
  readonly setupDcaEnabled?: boolean;
}

export interface TradeSetupHtfInput {
  readonly htf: Timeframe;
  readonly rawAnalysis: AnalysisResult | null;
}

const TRIGGER_LOOKBACK_BARS = 50;
const EXPIRY_BARS = 100;
const SCORE_HTF = 20;
const SCORE_SWEEP = 20;
const SCORE_VALID_POI = 20;
const SCORE_PD = 15;
const SCORE_KZ = 15;
const SCORE_DISP = 10;

interface PoiCandidate {
  readonly kind: TradePoiKind;
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly low: number;
  readonly high: number;
  readonly formedAt: number;
  readonly goneAt?: number;
  readonly hasValidBonus: boolean;
  readonly hasDisplacementOrigin: boolean;
  readonly originTime: number;
}

interface TargetCandidate {
  readonly side: "high" | "low";
  readonly price: number;
  readonly formedAt: number;
  readonly consumedAt?: number;
}

interface MutableSetup {
  readonly id: string;
  readonly direction: TradeDirection;
  readonly poiKind: TradePoiKind;
  readonly poiId: string;
  readonly poiLow: number;
  readonly poiHigh: number;
  readonly entry: number;
  effectiveEntry: number;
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
  readonly htfAligned: boolean;
  readonly hasSweep: boolean;
  readonly hasValidPoiBonus: boolean;
  readonly inPdZone: boolean;
  readonly inKillZone: boolean;
  readonly hasDisplacement: boolean;
  readonly dcaEnabled: boolean;
  readonly dcaAdds: TradeDcaAdd[];
  readonly usedDcaPoiIds: Set<string>;
  readonly formedAt: number;
  readonly formIndex: number;
  status: TradeSetupStatus;
  tp1Locked: boolean;
  filledAt?: number;
  filledIndex?: number;
  tp1At?: number;
  tp2At?: number;
  stoppedAt?: number;
  expiredAt?: number;
  resolvedAt?: number;
  realizedR: number | null;
}

function computeExitR(setup: MutableSetup, exitPrice: number): number {
  const dirSign = setup.direction === "long" ? 1 : -1;
  if (setup.dcaAdds.length === 0) {
    if (exitPrice === setup.stopLoss) return -1;
    return (dirSign * (exitPrice - setup.entry)) / setup.risk;
  }
  let totalR = (dirSign * (exitPrice - setup.entry)) / setup.risk;
  for (const add of setup.dcaAdds) {
    totalR += (add.sizeMultiplier * dirSign * (exitPrice - add.price)) / setup.risk;
  }
  return totalR;
}

function toImmutableSetup(s: MutableSetup): TradeSetup {
  return {
    id: s.id,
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
    htfAligned: s.htfAligned,
    hasSweep: s.hasSweep,
    hasValidPoiBonus: s.hasValidPoiBonus,
    inPdZone: s.inPdZone,
    inKillZone: s.inKillZone,
    hasDisplacement: s.hasDisplacement,
    dcaEnabled: s.dcaEnabled,
    dcaAdds: [...s.dcaAdds],
    formedAt: s.formedAt,
    formIndex: s.formIndex,
    status: s.status,
    ...(s.filledAt !== undefined ? { filledAt: s.filledAt } : {}),
    ...(s.tp1At !== undefined ? { tp1At: s.tp1At } : {}),
    ...(s.tp2At !== undefined ? { tp2At: s.tp2At } : {}),
    ...(s.stoppedAt !== undefined ? { stoppedAt: s.stoppedAt } : {}),
    ...(s.expiredAt !== undefined ? { expiredAt: s.expiredAt } : {}),
    ...(s.resolvedAt !== undefined ? { resolvedAt: s.resolvedAt } : {}),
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
  readonly inKillZone: boolean;
  readonly hasDisplacement: boolean;
}): { readonly score: number; readonly reasons: string[]; readonly reasonsLine: string } {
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
  if (params.inKillZone) {
    score += SCORE_KZ;
    reasons.push("Kill zone");
  }
  if (params.hasDisplacement) {
    score += SCORE_DISP;
    reasons.push("Displacement");
  }

  return {
    score: Math.min(100, score),
    reasons,
    reasonsLine: reasons.join(" · "),
  };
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
}

/**
 * Detects causal Trade Setups from closed candles & upstream SMC/ICT stages,
 * simulating lifecycle status transitions (pending -> active -> tp1 -> tp2,
 * stopped, expired after 100 bars) conservatively (stop checked first when a
 * single candle touches both stop and target).
 */
export function detectTradeSetups(
  inputs: TradeSetupEngineInputs,
  config: TradeSetupConfig = {}
): TradeSetup[] {
  const { candles, atr } = inputs;
  if (candles.length === 0) return [];

  const entryMode: TradeEntryMode = config.setupEntryMode ?? "midpoint";
  const minRr = Math.max(1, config.setupMinRr ?? 2);
  const slAtrBuffer = Math.max(0, config.setupSlAtrBuffer ?? 0.1);
  const requireKillZone = config.setupRequireKillZone ?? false;
  const dcaEnabled = config.setupDcaEnabled ?? false;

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

  // Build sorted POI candidates using strictly immutable formation bounds
  const pois: PoiCandidate[] = [];
  for (const ob of inputs.orderBlocks) {
    if (ob.quality !== "valid") continue;
    pois.push({
      kind: "ob",
      id: ob.id,
      direction: ob.direction,
      low: ob.low,
      high: ob.high,
      formedAt: ob.formedAt,
      ...(ob.invalidatedAt !== undefined ? { goneAt: ob.invalidatedAt } : {}),
      hasValidBonus: true,
      hasDisplacementOrigin: false, // evaluated causally at setup formation
      originTime: ob.obTime,
    });
  }
  for (const brk of inputs.breakers) {
    if (brk.quality !== "confirmed") continue;
    pois.push({
      kind: "breaker",
      id: brk.id,
      direction: brk.direction,
      low: brk.low,
      high: brk.high,
      formedAt: brk.formedAt,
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
    pois.push({
      kind: "fvg",
      id: fvg.id,
      direction: fvg.direction,
      low: fvg.initialLow,
      high: fvg.initialHigh,
      formedAt: fvg.formedAt,
      ...(goneAt !== undefined ? { goneAt } : {}),
      hasValidBonus: false,
      hasDisplacementOrigin: fvgDisplacementSet.has(fvg.id),
      originTime: fvg.startTime - barStep,
    });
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
  for (const s of inputs.internalSweeps) {
    pushTrigger(s.formedAt, s.side === "low" ? "bullish" : "bearish", true);
  }
  for (const s of inputs.sessionSweeps) {
    pushTrigger(s.formedAt, s.side === "low" ? "bullish" : "bearish", true);
  }
  for (const idm of inputs.inducements) {
    if (idm.status === "taken" && idm.takenAt !== undefined) {
      pushTrigger(
        idm.takenAt,
        idm.side === "low" ? "bullish" : "bearish",
        true
      );
    }
  }
  for (const b of inputs.majorBreaks) {
    if (b.type === "CHoCH") {
      pushTrigger(b.formedAt, b.direction, false);
    }
  }
  for (const b of inputs.internalBreaks) {
    if (b.type === "CHoCH") {
      pushTrigger(b.formedAt, b.direction, false);
    }
  }
  triggers.sort((a, b) => a.index - b.index || a.time - b.time);

  // Build causal opposing targets list
  const targets: TargetCandidate[] = [];
  for (const sw of inputs.internalSwings) {
    targets.push({ side: sw.type, price: sw.price, formedAt: sw.formedAt });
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
  const activeTargets: TargetCandidate[] = [];
  const triggeredPoiIds = new Set<string>();

  let poiPtr = 0;
  let targetPtr = 0;
  let triggerPtr = 0;
  let breakPtr = 0;
  let pdPtr = 0;

  let currentMajorBreak: StructureBreak | null = null;
  let currentPd: PremiumDiscountRange | null = null;
  let lastBullTriggerIdx = -1;
  let lastBearTriggerIdx = -1;
  let lastBullSweepIdx = -1;
  let lastBearSweepIdx = -1;

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (!candle) continue;

    // 1. Advance existing pending/active/tp1 setups against this candle
    for (let sIdx = openSetups.length - 1; sIdx >= 0; sIdx--) {
      const setup = openSetups[sIdx];
      if (!setup) continue;

      if (setup.status === "pending") {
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

        // Conservative: if the fill candle also trades through SL, stop first
        const hitSlOnFill =
          setup.direction === "long"
            ? candle.low <= setup.stopLoss
            : candle.high >= setup.stopLoss;
        if (hitSlOnFill) {
          setup.status = "stopped";
          setup.stoppedAt = candle.time;
          setup.resolvedAt = candle.time;
          setup.realizedR = -1;
          openSetups.splice(sIdx, 1);
        }
        continue;
      }

      // Already filled ("active" or "tp1"): evaluate stop FIRST, then TP
      const hitSl =
        setup.direction === "long"
          ? candle.low <= setup.stopLoss
          : candle.high >= setup.stopLoss;
      const hitTp1 =
        setup.direction === "long"
          ? candle.high >= setup.tp1
          : candle.low <= setup.tp1;
      const hitTp2 =
        setup.tp2 !== null &&
        (setup.direction === "long"
          ? candle.high >= setup.tp2
          : candle.low <= setup.tp2);

      if (setup.status === "active") {
        if (hitSl) {
          setup.status = "stopped";
          setup.stoppedAt = candle.time;
          setup.resolvedAt = candle.time;
          setup.realizedR = computeExitR(setup, setup.stopLoss);
          openSetups.splice(sIdx, 1);
          continue;
        }
        if (hitTp2) {
          setup.tp1At ??= candle.time;
          setup.tp2At = candle.time;
          setup.status = "tp2";
          setup.resolvedAt = candle.time;
          setup.realizedR = computeExitR(setup, setup.tp2);
          openSetups.splice(sIdx, 1);
        } else if (hitTp1) {
          setup.status = "tp1";
          setup.tp1At = candle.time;
          setup.realizedR = computeExitR(setup, setup.tp1);
          if (setup.tp2 === null) {
            setup.resolvedAt = candle.time;
            openSetups.splice(sIdx, 1);
          }
        }
      } else if (setup.status === "tp1") {
        // Conservative: stop before TP2; if stop hits while waiting for TP2, lock TP1 outcome
        if (hitSl) {
          setup.tp1Locked = true;
          setup.realizedR = computeExitR(setup, setup.tp1);
          setup.resolvedAt = candle.time;
          openSetups.splice(sIdx, 1);
        } else if (hitTp2) {
          setup.status = "tp2";
          setup.tp2At = candle.time;
          setup.resolvedAt = candle.time;
          setup.realizedR = computeExitR(setup, setup.tp2);
          openSetups.splice(sIdx, 1);
        }
      }
    }

    // 2. Advance causal state pointers up to candle.time
    while (
      breakPtr < sortedMajorBreaks.length &&
      (sortedMajorBreaks[breakPtr]?.formedAt ?? Number.POSITIVE_INFINITY) <=
        candle.time
    ) {
      currentMajorBreak = sortedMajorBreaks[breakPtr] ?? currentMajorBreak;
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

    while (
      targetPtr < targets.length &&
      (targets[targetPtr]?.formedAt ?? Number.POSITIVE_INFINITY) <= candle.time
    ) {
      const tgt = targets[targetPtr];
      if (tgt) activeTargets.push(tgt);
      targetPtr += 1;
    }

    for (let idx = activeTargets.length - 1; idx >= 0; idx--) {
      const tgt = activeTargets[idx];
      if (!tgt) continue;
      if (tgt.consumedAt !== undefined && tgt.consumedAt <= candle.time) {
        activeTargets.splice(idx, 1);
      }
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

    // 3. Evaluate Safe DCA adds (if enabled) & whether a new setup forms on candle i close
    const majorTrend: TrendDirection = currentMajorBreak
      ? currentMajorBreak.trendAfter
      : computeCausalStructureTrend(inputs.structureLabels, candle.time);

    if (dcaEnabled && (majorTrend === "bullish" || majorTrend === "bearish")) {
      for (const setup of openSetups) {
        if (
          setup.status !== "active" ||
          setup.dcaAdds.length >= 2 ||
          setup.direction !== (majorTrend === "bullish" ? "long" : "short")
        ) {
          continue;
        }

        const prevPrice =
          setup.dcaAdds.length > 0
            ? (setup.dcaAdds[setup.dcaAdds.length - 1]?.price ?? setup.entry)
            : setup.entry;

        let bestAddPoi: PoiCandidate | null = null;
        let bestAddPrice = 0;

        for (const p of activePois) {
          if (p.direction !== majorTrend) continue;
          if (setup.usedDcaPoiIds.has(p.id)) continue;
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
          setup.usedDcaPoiIds.add(bestAddPoi.id);
          setup.dcaAdds.push({
            poiId: bestAddPoi.id,
            poiKind: bestAddPoi.kind,
            price: bestAddPrice,
            sizeMultiplier: 0.5,
            filledAt: candle.time,
          });
          const totalWeight = 1 + 0.5 * setup.dcaAdds.length;
          let weightedPriceSum = setup.entry;
          for (const add of setup.dcaAdds) {
            weightedPriceSum += add.sizeMultiplier * add.price;
          }
          setup.effectiveEntry = weightedPriceSum / totalWeight;
        }
      }
    }

    if (majorTrend !== "bullish" && majorTrend !== "bearish") continue;

    if (!currentPd) continue;
    const tradeDir: TradeDirection =
      majorTrend === "bullish" ? "long" : "short";
    const inPdZone =
      tradeDir === "long"
        ? candle.close < currentPd.equilibrium
        : candle.close > currentPd.equilibrium;
    if (!inPdZone) continue;

    const lastTrigIdx =
      majorTrend === "bullish" ? lastBullTriggerIdx : lastBearTriggerIdx;
    if (lastTrigIdx < 0 || i - lastTrigIdx > TRIGGER_LOOKBACK_BARS) continue;

    const lastSwpIdx =
      majorTrend === "bullish" ? lastBullSweepIdx : lastBearSweepIdx;
    const hasSweep =
      lastSwpIdx >= 0 && i - lastSwpIdx <= TRIGGER_LOOKBACK_BARS;

    // Pick best matching active POI touched by this candle
    const poiPriority: Record<TradePoiKind, number> = {
      ob: 3,
      breaker: 2,
      fvg: 1,
    };
    let chosenPoi: PoiCandidate | null = null;
    for (const p of activePois) {
      if (p.direction !== majorTrend) continue;
      if (triggeredPoiIds.has(p.id)) continue;
      if (candle.low > p.high || candle.high < p.low) continue;
      if (
        !chosenPoi ||
        poiPriority[p.kind] > poiPriority[chosenPoi.kind] ||
        (poiPriority[p.kind] === poiPriority[chosenPoi.kind] &&
          p.formedAt > chosenPoi.formedAt)
      ) {
        chosenPoi = p;
      }
    }
    if (!chosenPoi) continue;

    const atrVal = atr[i] ?? 0;
    const entry =
      entryMode === "nearEdge"
        ? tradeDir === "long"
          ? chosenPoi.high
          : chosenPoi.low
        : (chosenPoi.low + chosenPoi.high) / 2;
    const stopLoss =
      tradeDir === "long"
        ? chosenPoi.low - slAtrBuffer * atrVal
        : chosenPoi.high + slAtrBuffer * atrVal;
    const risk = tradeDir === "long" ? entry - stopLoss : stopLoss - entry;
    if (risk <= 0 || !Number.isFinite(risk) || risk < 0.002 * entry) continue;

    // Find opposing liquidity / swing levels at least 1R away
    const targetSide = tradeDir === "long" ? "high" : "low";
    const candidatePrices: number[] = [];
    for (const tgt of activeTargets) {
      if (tgt.side !== targetSide) continue;
      const dist = tradeDir === "long" ? tgt.price - entry : entry - tgt.price;
      if (dist >= risk) {
        candidatePrices.push(tgt.price);
      }
    }
    if (candidatePrices.length === 0) continue;

    candidatePrices.sort((a, b) =>
      tradeDir === "long" ? a - b : b - a
    );

    const uniqueTargets: number[] = [];
    for (const price of candidatePrices) {
      const prev = uniqueTargets[uniqueTargets.length - 1];
      if (prev === undefined || Math.abs(price - prev) > risk * 0.05) {
        uniqueTargets.push(price);
      }
    }

    const tp1 = uniqueTargets[0];
    if (tp1 === undefined) continue;
    const tp2 = uniqueTargets[1] ?? null;

    const tp1Rr = Math.abs(tp1 - entry) / risk;
    const tp2Rr = tp2 !== null ? Math.abs(tp2 - entry) / risk : null;
    const rewardRisk = tp2Rr ?? tp1Rr;

    if (rewardRisk < minRr) continue;

    const hasDisplacement =
      chosenPoi.hasDisplacementOrigin ||
      hasDisplacementNearTime(
        inputs.displacements,
        majorTrend,
        chosenPoi.originTime,
        candle.time,
        dispWindowSec
      );
    const inKillZone = isInsideKillZone(inputs.killZones, candle.time);
    if (requireKillZone && !inKillZone) continue;

    const scored = buildScoreAndReasons({
      direction: tradeDir,
      poiKind: chosenPoi.kind,
      htfAligned: false,
      hasSweep,
      hasValidPoiBonus: chosenPoi.hasValidBonus,
      inPdZone: true,
      inKillZone,
      hasDisplacement,
    });

    triggeredPoiIds.add(chosenPoi.id);
    const setup: MutableSetup = {
      id: `setup:${tradeDir}:${chosenPoi.id}:${String(candle.time)}`,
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
      htfAligned: false,
      hasSweep,
      hasValidPoiBonus: chosenPoi.hasValidBonus,
      inPdZone: true,
      inKillZone,
      hasDisplacement,
      dcaEnabled,
      dcaAdds: [],
      usedDcaPoiIds: new Set([chosenPoi.id]),
      formedAt: candle.time,
      formIndex: i,
      status: "pending",
      tp1Locked: false,
      realizedR: null,
    };
    allSetups.push(setup);
    openSetups.push(setup);
  }

  return allSetups.map(toImmutableSetup);
}

/**
 * Applies causal HTF trend alignment scoring onto existing trade setups.
 * Only adds the HTF alignment bonus when all active HTF overlays with a
 * determined causal trend at `setup.formedAt` agree with `setup.direction`.
 */
export function applyHtfAlignmentToTradeSetups(
  setups: readonly TradeSetup[],
  htfOverlays: readonly TradeSetupHtfInput[],
  htfEnabled: boolean,
  requireHtf: boolean = false
): TradeSetup[] {
  if (setups.length === 0) return [];
  if (!htfEnabled || htfOverlays.length === 0) {
    return requireHtf ? [] : [...setups];
  }

  const activeOverlays = htfOverlays.filter(
    (o): o is { readonly htf: Timeframe; readonly rawAnalysis: AnalysisResult } =>
      o.rawAnalysis !== null
  );
  if (activeOverlays.length === 0) {
    return requireHtf ? [] : [...setups];
  }

  const out: TradeSetup[] = [];
  for (const setup of setups) {
    const wantedTrend: TrendDirection =
      setup.direction === "long" ? "bullish" : "bearish";

    let alignedCount = 0;
    let disagrees = false;
    for (const overlay of activeOverlays) {
      const htfTrend = findCausalHtfTrend(
        overlay.htf,
        overlay.rawAnalysis,
        setup.formedAt
      );
      if (htfTrend === wantedTrend) {
        alignedCount += 1;
      } else if (htfTrend !== "ranging") {
        disagrees = true;
        break;
      }
    }

    const htfAligned = alignedCount > 0 && !disagrees;
    if (requireHtf && !htfAligned) continue;

    if (htfAligned === setup.htfAligned) {
      out.push(setup);
      continue;
    }

    const scored = buildScoreAndReasons({
      direction: setup.direction,
      poiKind: setup.poiKind,
      htfAligned,
      hasSweep: setup.hasSweep,
      hasValidPoiBonus: setup.hasValidPoiBonus,
      inPdZone: setup.inPdZone,
      inKillZone: setup.inKillZone,
      hasDisplacement: setup.hasDisplacement,
    });

    out.push({
      ...setup,
      htfAligned,
      score: scored.score,
      reasons: scored.reasons,
      reasonsLine: scored.reasonsLine,
    });
  }
  return out;
}

/**
 * Selects up to `maxItems` trade setups for chart rendering, prioritizing live
 * setups (`active` and `pending`) then newest historical setups, sorted chronologically.
 */
export function selectTradeSetups(
  setups: readonly TradeSetup[],
  maxItems: number = 5
): TradeSetup[] {
  if (maxItems <= 0 || setups.length <= maxItems) {
    return [...setups];
  }

  const live = setups.filter(
    (s) => s.status === "active" || s.status === "pending"
  );
  const finished = setups.filter(
    (s) => s.status !== "active" && s.status !== "pending"
  );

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
  let stopped = 0;
  let expired = 0;
  let sumR = 0;

  for (const s of setups) {
    if (s.status === "pending") pending += 1;
    else if (s.status === "active") active += 1;
    else if (s.status === "tp1") {
      tp1 += 1;
      sumR += s.realizedR ?? s.tp1Rr;
    } else if (s.status === "tp2") {
      tp2 += 1;
      sumR += s.realizedR ?? s.tp2Rr ?? s.tp1Rr;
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
    stopped,
    expired,
    winRate: resolved > 0 ? wins / resolved : 0,
    averageR: resolved > 0 ? sumR / resolved : 0,
  };
}
