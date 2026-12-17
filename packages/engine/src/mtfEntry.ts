import { selectTopSrZones } from "./sr.js";
import { getCurrentMarketTrend } from "./structure.js";
import {
  QUALITY93B_STRATEGY_CONFIG,
  getStrategyProfile,
  type StrategyProfileName,
} from "./profiles.js";
import {
  applyHtfAlignmentToTradeSetups,
  classifySetupGrade,
} from "./tradeSetup.js";
import { projectTrendlinePriceAtTime, selectTopTrendlines } from "./trendlines.js";
import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";
import {
  type AnalysisResult,
  type Candle,
  type DailyBtcBiasResult,
  type DerivativesContextSummary,
  type EngineConfig,
  type MtfChaseStatus,
  type MtfEntryCategory,
  type MtfEntryConfirmation,
  type MtfInspectArtifacts,
  type MtfLiveEntry,
  type PreEntryWatchPlan,
  type SrZone,
  type TradeDirection,
  type TradeRiskTier,
  type TradeSetup,
  type Trendline,
} from "./types.js";

/** Phase 9.3b quality defaults for live MTF entry detection. */
export const PHASE93B_QUALITY_CONFIG: EngineConfig = QUALITY93B_STRATEGY_CONFIG;

export const LIVE_SETUP_MAX_AGE_BARS: Readonly<Record<string, number>> = {
  "15m": 8, // 2h
  "1h": 6, // 6h
  "4h": 4, // 16h
  "1d": 2, // 48h
};

/**
 * Returns true if a live setup has exceeded the freshness window for its timeframe.
 */
export function isLiveSetupStale(
  setup: Pick<TradeSetup, "formedAt">,
  timeframe: Timeframe,
  nowSec: number,
  maxAgeBarsOverride?: number
): boolean {
  if (!Number.isFinite(setup.formedAt) || setup.formedAt <= 0 || !Number.isFinite(nowSec)) {
    return false;
  }
  const maxBars = maxAgeBarsOverride ?? LIVE_SETUP_MAX_AGE_BARS[timeframe] ?? 4;
  const stepSec = TIMEFRAME_SECONDS[timeframe];
  return nowSec - setup.formedAt > maxBars * stepSec;
}

/**
 * Returns true when a live/pending setup has already hit its SL or TP1
 * at `currentPrice` or across closed LTF candles since its formation/fill.
 */
export function isSetupInvalidatedOrCompleted(
  setup: Pick<
    TradeSetup,
    "direction" | "status" | "stopLoss" | "tp1" | "formedAt" | "filledAt"
  >,
  options: {
    readonly currentPrice?: number;
    readonly ltfCandles?: readonly Candle[];
  } = {}
): boolean {
  const isLong = setup.direction === "long";
  const { currentPrice, ltfCandles } = options;

  if (currentPrice !== undefined && Number.isFinite(currentPrice) && currentPrice > 0) {
    if (isLong) {
      if (currentPrice <= setup.stopLoss || currentPrice >= setup.tp1) {
        return true;
      }
    } else if (currentPrice >= setup.stopLoss || currentPrice <= setup.tp1) {
      return true;
    }
  }

  if (ltfCandles && ltfCandles.length > 0) {
    const refTime =
      setup.status === "active" && setup.filledAt !== undefined
        ? setup.filledAt
        : setup.formedAt;
    for (const bar of ltfCandles) {
      if (bar.time <= refTime) continue;
      if (isLong) {
        if (bar.low <= setup.stopLoss || bar.high >= setup.tp1) {
          return true;
        }
      } else if (bar.high >= setup.stopLoss || bar.low <= setup.tp1) {
        return true;
      }
    }
  }

  return false;
}

export interface EvaluateMtfLiveEntriesInput {
  readonly symbol: string;
  readonly profile?: StrategyProfileName;
  readonly config?: EngineConfig;
  readonly currentPrice?: number;
  readonly ltfCandles?: readonly Candle[];
  readonly nowSec?: number;
  readonly d1Analysis: AnalysisResult;
  readonly h4Analysis: AnalysisResult;
  readonly h1Analysis: AnalysisResult;
  readonly m15Analysis: AnalysisResult;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly derivatives?: DerivativesContextSummary | null;
}

export interface DetectPreEntryWatchPlansInput {
  readonly symbol: string;
  readonly currentPrice: number;
  readonly d1Analysis: AnalysisResult;
  readonly h4Analysis: AnalysisResult;
  readonly d1Candles?: readonly Candle[];
  readonly h4Candles?: readonly Candle[];
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly derivatives?: DerivativesContextSummary | null;
  readonly maxPlans?: number;
  readonly fvgMaxMitigationPct?: number;
}

function fmtPriceCompact(v: number): string {
  if (!Number.isFinite(v)) return "N/A";
  if (Math.abs(v) >= 1000) return v.toFixed(2);
  if (Math.abs(v) >= 10) return v.toFixed(3);
  return v.toFixed(4);
}

function rangesOverlapOrNear(
  aLow: number,
  aHigh: number,
  bLow: number,
  bHigh: number,
  tolerance: number
): boolean {
  return aLow <= bHigh + tolerance && aHigh >= bLow - tolerance;
}

function alignsWithHtfPoiOrTrendline(
  setup: TradeSetup,
  htfAnalyses: readonly AnalysisResult[]
): boolean {
  const atr = setup.atrValue ?? setup.entry * 0.01;
  const tol = Math.max(atr * 0.5, setup.entry * 0.005);
  const setupDir = setup.direction === "long" ? "bullish" : "bearish";
  const srDir = setup.direction === "long" ? "support" : "resistance";
  const asOfTime = setup.formedAt;

  for (const htf of htfAnalyses) {
    for (const ob of [...htf.orderBlocks.major, ...htf.orderBlocks.internal]) {
      if (ob.direction !== setupDir) continue;
      if (ob.formedAt > asOfTime) continue;
      if (
        ob.status === "invalidated" &&
        (ob.invalidatedAt === undefined || ob.invalidatedAt <= asOfTime)
      ) {
        continue;
      }
      if (rangesOverlapOrNear(setup.poiLow, setup.poiHigh, ob.low, ob.high, tol)) {
        return true;
      }
    }
    for (const fvg of htf.fvgs) {
      if (fvg.direction !== setupDir) continue;
      if (fvg.formedAt > asOfTime) continue;
      if (fvg.status === "expired") continue;
      if (
        fvg.status === "filled" &&
        (fvg.filledAt === undefined || fvg.filledAt <= asOfTime)
      ) {
        continue;
      }
      if (rangesOverlapOrNear(setup.poiLow, setup.poiHigh, fvg.low, fvg.high, tol)) {
        return true;
      }
    }
    for (const sr of htf.srZones) {
      if (sr.role !== srDir) continue;
      if (sr.formedAt > asOfTime) continue;
      const endedBefore =
        sr.status !== "active" &&
        (sr.expiredAt !== undefined
          ? sr.expiredAt <= asOfTime
          : sr.mergedAt !== undefined
            ? sr.mergedAt <= asOfTime
            : true);
      if (endedBefore) continue;
      if (rangesOverlapOrNear(setup.poiLow, setup.poiHigh, sr.low, sr.high, tol)) {
        return true;
      }
    }
    for (const tl of htf.trendlines) {
      if (tl.side !== srDir) continue;
      if (tl.formedAt > asOfTime) continue;
      if (
        tl.status !== "active" &&
        (tl.brokenAt === undefined || tl.brokenAt <= asOfTime)
      ) {
        continue;
      }
      const projected = projectTrendlinePriceAtTime(tl, asOfTime);
      if (
        projected >= setup.poiLow - tol &&
        projected <= setup.poiHigh + tol
      ) {
        return true;
      }
    }
  }
  return false;
}

function buildInspectArtifacts(
  setup: TradeSetup,
  analysis: AnalysisResult
): MtfInspectArtifacts {
  const atr = setup.atrValue ?? setup.entry * 0.01;
  const tol = Math.max(atr * 0.5, setup.entry * 0.004);
  const dir = setup.direction === "long" ? "bullish" : "bearish";
  const srSide = setup.direction === "long" ? "support" : "resistance";

  let srZone: SrZone | undefined;
  const topSrs = selectTopSrZones(analysis.srZones, setup.entry, 6);
  for (const z of topSrs) {
    if (
      z.role === srSide &&
      rangesOverlapOrNear(setup.poiLow, setup.poiHigh, z.low, z.high, tol)
    ) {
      srZone = z;
      break;
    }
  }
  if (!srZone) {
    srZone = topSrs.find((z) => z.role === srSide);
  }

  let trendline: Trendline | undefined;
  const topLines = selectTopTrendlines(
    analysis.trendlines,
    setup.formedAt,
    setup.entry,
    4,
    false
  );
  for (const tl of topLines) {
    if (tl.side !== srSide) continue;
    const projected = projectTrendlinePriceAtTime(tl, setup.formedAt);
    if (projected >= setup.poiLow - tol && projected <= setup.poiHigh + tol) {
      trendline = tl;
      break;
    }
  }
  if (!trendline) {
    trendline = topLines.find((tl) => tl.side === srSide);
  }

  let poiStartTime = setup.formedAt;
  if (setup.poiKind === "ob") {
    const ob = [...analysis.orderBlocks.major, ...analysis.orderBlocks.internal].find(
      (o) => o.id === setup.poiId
    );
    if (ob) poiStartTime = ob.startTime;
  } else if (setup.poiKind === "fvg") {
    const fvg = analysis.fvgs.find((f) => f.id === setup.poiId);
    if (fvg) poiStartTime = fvg.startTime;
  } else if (setup.poiKind === "ifvg") {
    const ifvg = analysis.ifvgs.find((z) => z.id === setup.poiId);
    if (ifvg) poiStartTime = ifvg.startTime;
  } else {
    const brk = [...analysis.breakers.major, ...analysis.breakers.internal].find(
      (b) => b.id === setup.poiId
    );
    if (brk) poiStartTime = brk.startTime;
  }

  const latestSweep = [...analysis.sweeps.major, ...analysis.sweeps.internal]
    .filter((sw) => sw.sweepTime <= setup.formedAt)
    .pop();
  const latestChoch = [
    ...analysis.structureBreaks.major,
    ...analysis.structureBreaks.internal,
  ]
    .filter((br) => br.type === "CHoCH" && br.formedAt <= setup.formedAt)
    .pop();

  const confirmations: MtfEntryConfirmation[] = [
    { id: "htf", label: "HTF Alignment", passed: setup.htfAligned },
    {
      id: "trigger",
      label: "Sweep / CHoCH Trigger",
      passed: setup.hasSweep || Boolean(latestChoch),
    },
    { id: "poi", label: `POI (${setup.poiKind.toUpperCase()})`, passed: true },
    {
      id: "location",
      label: "Discount / Premium + S/R",
      passed: setup.inPdZone || setup.hasSrConfluence,
    },
    {
      id: "hybrid",
      label: "Volume Profile / Order Flow",
      passed: setup.hasVpConfluence || setup.hasAbsorption,
    },
    { id: "rr", label: `R:R ${setup.rewardRisk.toFixed(1)}R`, passed: setup.rewardRisk >= 2 },
  ];

  return {
    ...(srZone ? { srZone } : {}),
    ...(trendline ? { trendline } : {}),
    poi: {
      kind: setup.poiKind,
      low: setup.poiLow,
      high: setup.poiHigh,
      startTime: poiStartTime,
      formedAt: setup.formedAt,
      direction: dir,
      label: `${setup.poiKind.toUpperCase()} (${dir})`,
    },
    vp: analysis.volumeProfile
      ? {
          poc: analysis.volumeProfile.poc,
          vah: analysis.volumeProfile.vah,
          val: analysis.volumeProfile.val,
          formedAt: analysis.volumeProfile.formedAt,
        }
      : null,
    ...(latestSweep ? { sweepTime: latestSweep.sweepTime } : {}),
    ...(latestChoch ? { chochTime: latestChoch.formedAt } : {}),
    confirmations,
  };
}

function computeChaseStatus(
  setup: TradeSetup,
  currentPrice?: number
): {
  readonly chaseStatus: MtfChaseStatus;
  readonly progressToTp1Pct: number;
  readonly chaseWarning: string | null;
} {
  if (setup.status === "pending") {
    return {
      chaseStatus: "fresh",
      progressToTp1Pct: 0,
      chaseWarning: null,
    };
  }

  if (currentPrice === undefined || !Number.isFinite(currentPrice)) {
    return {
      chaseStatus: "active_near_entry",
      progressToTp1Pct: 0,
      chaseWarning: null,
    };
  }

  const totalDist =
    setup.direction === "long"
      ? setup.tp1 - setup.effectiveEntry
      : setup.effectiveEntry - setup.tp1;
  const traveled =
    setup.direction === "long"
      ? currentPrice - setup.effectiveEntry
      : setup.effectiveEntry - currentPrice;

  const pctRaw = totalDist > 0 ? (traveled / totalDist) * 100 : 0;
  const progressToTp1Pct = Math.round(pctRaw * 10) / 10;

  if (progressToTp1Pct >= 35) {
    return {
      chaseStatus: "running_late",
      progressToTp1Pct,
      chaseWarning: `Already moved ${String(Math.round(progressToTp1Pct))}% toward TP1 — late to chase`,
    };
  }

  if (pctRaw < 0) {
    const slDist = Math.abs(setup.effectiveEntry - setup.stopLoss);
    const drawdownPct =
      slDist > 0 ? Math.max(0, (-traveled / slDist) * 100) : 0;
    return {
      chaseStatus: "in_drawdown",
      progressToTp1Pct,
      chaseWarning:
        drawdownPct >= 25
          ? `In drawdown (${String(Math.round(drawdownPct))}% toward SL)`
          : null,
    };
  }

  return {
    chaseStatus: "active_near_entry",
    progressToTp1Pct,
    chaseWarning: null,
  };
}

function buildEntryRecord(
  category: MtfEntryCategory,
  sourceTf: Timeframe,
  htfAlignedWith: readonly Timeframe[],
  setup: TradeSetup,
  analysis: AnalysisResult,
  dailyBtcBias: DailyBtcBiasResult,
  derivatives?: DerivativesContextSummary | null,
  currentPrice?: number
): MtfLiveEntry {
  let riskTier: TradeRiskTier = setup.riskTier;
  let riskMultiplier: 1 | 0.5 = setup.riskMultiplier;
  const warnings: string[] = [];

  if (dailyBtcBias.bias === "RANGING") {
    riskTier = "half";
    riskMultiplier = 0.5;
    warnings.push("BTC Daily Bias is RANGING — downgraded to 0.5x risk");
  } else if (
    (dailyBtcBias.bias === "BUY" && setup.direction === "short") ||
    (dailyBtcBias.bias === "SELL" && setup.direction === "long")
  ) {
    riskTier = "half";
    riskMultiplier = 0.5;
    warnings.push(
      `Counter BTC Daily Bias (${dailyBtcBias.bias}) — downgraded to 0.5x risk`
    );
  }

  if (derivatives?.fundingExtreme) {
    const crowded =
      (derivatives.fundingRate > 0 && setup.direction === "long") ||
      (derivatives.fundingRate < 0 && setup.direction === "short");
    if (crowded) {
      riskTier = "half";
      riskMultiplier = 0.5;
      warnings.push(
        `Extreme funding (${(derivatives.fundingRate * 100).toFixed(3)}%) crowded in trade direction — downgraded to 0.5x risk`
      );
    }
  }

  const chase = computeChaseStatus(setup, currentPrice);
  if (chase.chaseWarning) {
    warnings.push(chase.chaseWarning);
  }

  return {
    id: `${sourceTf}:${setup.id}`,
    category,
    sourceTf,
    htfAlignedWith,
    setup,
    chaseStatus: chase.chaseStatus,
    progressToTp1Pct: chase.progressToTp1Pct,
    riskTier,
    riskMultiplier,
    grade: classifySetupGrade(setup),
    warnings,
    inspectArtifacts: buildInspectArtifacts(setup, analysis),
  };
}

/**
 * Evaluates live active/pending Swing (4h/1h) and MTF Scalp (15m) entries across HTF analyses.
 */
export function evaluateMtfLiveEntries(
  input: EvaluateMtfLiveEntriesInput
): MtfLiveEntry[] {
  const {
    currentPrice,
    ltfCandles,
    nowSec,
    d1Analysis,
    h4Analysis,
    h1Analysis,
    m15Analysis,
    dailyBtcBias,
    derivatives,
  } = input;

  const cfg = input.config ?? getStrategyProfile(input.profile ?? "quality93b").config;
  const entries: MtfLiveEntry[] = [];
  const refNowSec =
    nowSec ??
    (ltfCandles && ltfCandles.length > 0
      ? ltfCandles[ltfCandles.length - 1]?.time
      : undefined);

  const isLiveValid = (s: TradeSetup, tf: Timeframe): boolean => {
    if (s.status !== "active" && s.status !== "pending") return false;
    if (cfg.setupHtfMode === "required" && !s.htfAligned) return false;
    if (isSetupInvalidatedOrCompleted(s, { currentPrice, ltfCandles })) {
      return false;
    }
    if (refNowSec !== undefined && isLiveSetupStale(s, tf, refNowSec)) {
      return false;
    }
    return true;
  };

  const h4Aligned = applyHtfAlignmentToTradeSetups(
    h4Analysis.tradeSetups,
    [{ htf: "1d", rawAnalysis: d1Analysis }],
    true,
    cfg.setupHtfMode,
    cfg.setupMinScore
  ).filter((s) => isLiveValid(s, "4h"));

  for (const s of h4Aligned) {
    entries.push(
      buildEntryRecord(
        "Swing",
        "4h",
        ["1d"],
        s,
        h4Analysis,
        dailyBtcBias,
        derivatives,
        currentPrice
      )
    );
  }

  const h1Aligned = applyHtfAlignmentToTradeSetups(
    h1Analysis.tradeSetups,
    [{ htf: "4h", rawAnalysis: h4Analysis }],
    true,
    cfg.setupHtfMode,
    cfg.setupMinScore
  ).filter((s) => isLiveValid(s, "1h"));

  for (const s of h1Aligned) {
    entries.push(
      buildEntryRecord(
        "Swing",
        "1h",
        ["4h"],
        s,
        h1Analysis,
        dailyBtcBias,
        derivatives,
        currentPrice
      )
    );
  }

  const m15Aligned = applyHtfAlignmentToTradeSetups(
    m15Analysis.tradeSetups,
    [
      { htf: "4h", rawAnalysis: h4Analysis },
      { htf: "1h", rawAnalysis: h1Analysis },
    ],
    true,
    cfg.setupHtfMode,
    cfg.setupMinScore
  ).filter(
    (s) =>
      isLiveValid(s, "15m") &&
      alignsWithHtfPoiOrTrendline(s, [h4Analysis, h1Analysis])
  );

  for (const s of m15Aligned) {
    entries.push(
      buildEntryRecord(
        "MTF Scalp",
        "15m",
        ["4h", "1h"],
        s,
        m15Analysis,
        dailyBtcBias,
        derivatives,
        currentPrice
      )
    );
  }

  entries.sort((a, b) => {
    if (a.category !== b.category) {
      return a.category === "Swing" ? -1 : 1;
    }
    return b.setup.score - a.setup.score;
  });

  return entries;
}

interface RawWatchZone {
  readonly id: string;
  readonly direction: TradeDirection;
  readonly sourceTf: "4h" | "1d";
  readonly zoneKind: "ob" | "sr" | "fvg";
  readonly priority: number;
  readonly zoneLow: number;
  readonly zoneHigh: number;
  readonly startTime: number;
  readonly formedAt: number;
  readonly analysis: AnalysisResult;
  readonly srZone?: SrZone;
}

function isSwingConsumedInAnalysis(
  sw: {
    readonly type: "high" | "low";
    readonly price: number;
    readonly pivotTime: number;
    readonly formedAt: number;
  },
  a: AnalysisResult,
  allSwings: readonly {
    readonly type: "high" | "low";
    readonly price: number;
    readonly pivotTime: number;
  }[],
  candles?: readonly Candle[]
): boolean {
  const isHigh = sw.type === "high";
  for (const other of allSwings) {
    if (other.type !== sw.type || other.pivotTime <= sw.pivotTime) continue;
    if (isHigh ? other.price >= sw.price : other.price <= sw.price) {
      return true;
    }
  }
  const allBreaks = [...a.structureBreaks.major, ...a.structureBreaks.internal];
  for (const brk of allBreaks) {
    if (brk.pivotTime === sw.pivotTime && Math.abs(brk.level - sw.price) <= 1e-9) {
      return true;
    }
    if (brk.breakTime > sw.pivotTime) {
      if (isHigh && brk.direction === "bullish" && brk.level >= sw.price - 1e-9) {
        return true;
      }
      if (!isHigh && brk.direction === "bearish" && brk.level <= sw.price + 1e-9) {
        return true;
      }
    }
  }
  for (const sweep of a.liquidity.sweeps) {
    if (sweep.time > sw.pivotTime && sweep.side === sw.type) {
      if (isHigh ? sweep.sweepPrice >= sw.price : sweep.sweepPrice <= sw.price) {
        return true;
      }
    }
  }
  if (candles && candles.length > 0) {
    for (const bar of candles) {
      if (bar.time <= sw.pivotTime) continue;
      if (isHigh ? bar.high >= sw.price : bar.low <= sw.price) {
        return true;
      }
    }
  }
  return false;
}

function collectOppositeWatchTargets(
  direction: TradeDirection,
  currentPrice: number,
  d1Analysis: AnalysisResult,
  h4Analysis: AnalysisResult,
  d1Candles?: readonly Candle[],
  h4Candles?: readonly Candle[]
): number[] {
  const prices: number[] = [];
  const accept = (p: number) =>
    Number.isFinite(p) &&
    (direction === "long" ? p > currentPrice : p < currentPrice);

  const pairs: readonly {
    readonly analysis: AnalysisResult;
    readonly candles?: readonly Candle[];
  }[] = [
    { analysis: h4Analysis, candles: h4Candles },
    { analysis: d1Analysis, candles: d1Candles },
  ];

  for (const { analysis: a, candles } of pairs) {
    for (const lvl of a.liquidity.levels) {
      if (lvl.status !== "active") continue;
      if (direction === "long" && lvl.side === "high" && accept(lvl.price)) {
        prices.push(lvl.price);
      } else if (
        direction === "short" &&
        lvl.side === "low" &&
        accept(lvl.price)
      ) {
        prices.push(lvl.price);
      }
    }
    const allSwings = [...a.swings.major, ...a.swings.internal];
    for (const sw of allSwings) {
      if (direction === "long" && sw.type === "high" && accept(sw.price)) {
        if (!isSwingConsumedInAnalysis(sw, a, allSwings, candles)) {
          prices.push(sw.price);
        }
      } else if (
        direction === "short" &&
        sw.type === "low" &&
        accept(sw.price)
      ) {
        if (!isSwingConsumedInAnalysis(sw, a, allSwings, candles)) {
          prices.push(sw.price);
        }
      }
    }
    for (const sr of a.srZones) {
      if (sr.status !== "active") continue;
      if (direction === "long" && sr.role === "resistance" && accept(sr.low)) {
        prices.push(sr.low);
      } else if (
        direction === "short" &&
        sr.role === "support" &&
        accept(sr.high)
      ) {
        prices.push(sr.high);
      }
    }
    if (a.volumeProfile) {
      if (accept(a.volumeProfile.poc)) prices.push(a.volumeProfile.poc);
      if (direction === "long" && accept(a.volumeProfile.vah)) {
        prices.push(a.volumeProfile.vah);
      }
      if (direction === "short" && accept(a.volumeProfile.val)) {
        prices.push(a.volumeProfile.val);
      }
    }
  }

  prices.sort((a, b) => (direction === "long" ? a - b : b - a));
  const unique: number[] = [];
  for (const p of prices) {
    const prev = unique[unique.length - 1];
    if (prev !== undefined && Math.abs(prev - p) / Math.max(p, 1e-9) < 0.001) {
      continue;
    }
    unique.push(p);
  }
  return unique;
}

/**
 * Detects 1-3 untouched upcoming HTF planned limit zones before price arrives.
 */
export function detectPreEntryWatchPlans(
  input: DetectPreEntryWatchPlansInput
): PreEntryWatchPlan[] {
  const {
    symbol,
    currentPrice,
    d1Analysis,
    h4Analysis,
    d1Candles,
    h4Candles,
    dailyBtcBias,
    derivatives,
    maxPlans = 3,
    fvgMaxMitigationPct = 0.7,
  } = input;

  if (!Number.isFinite(currentPrice) || currentPrice <= 0 || maxPlans <= 0) {
    return [];
  }

  const d1Trend = getCurrentMarketTrend(d1Analysis);
  const h4Trend = getCurrentMarketTrend(h4Analysis);
  const alignedTrends =
    (d1Trend === "bullish" && h4Trend === "bullish") ||
    (d1Trend === "bearish" && h4Trend === "bearish");

  const allowedDirs: readonly TradeDirection[] =
    d1Trend === "bullish" && h4Trend === "bullish"
      ? ["long"]
      : d1Trend === "bearish" && h4Trend === "bearish"
        ? ["short"]
        : ["long", "short"];

  const h4Atr = h4Analysis.atr[h4Analysis.atr.length - 1];
  const d1Atr = d1Analysis.atr[d1Analysis.atr.length - 1];
  const fallbackAtr = currentPrice * 0.02;
  const refAtr = h4Atr && h4Atr > 0 ? h4Atr : d1Atr && d1Atr > 0 ? d1Atr : fallbackAtr;

  const rawZones: RawWatchZone[] = [];
  const pushFromAnalysis = (a: AnalysisResult, tf: "4h" | "1d") => {
    const tfBias = tf === "4h" ? 2 : 1;
    for (const ob of [...a.orderBlocks.major, ...a.orderBlocks.internal]) {
      if (ob.status !== "active" || ob.quality !== "valid") continue;
      const dir: TradeDirection = ob.direction === "bullish" ? "long" : "short";
      if (!allowedDirs.includes(dir)) continue;
      rawZones.push({
        id: `${tf}:${ob.id}`,
        direction: dir,
        sourceTf: tf,
        zoneKind: "ob",
        priority: 30 + tfBias,
        zoneLow: ob.low,
        zoneHigh: ob.high,
        startTime: ob.startTime,
        formedAt: ob.formedAt,
        analysis: a,
      });
    }
    for (const sr of a.srZones) {
      if (sr.status !== "active") continue;
      const dir: TradeDirection = sr.role === "support" ? "long" : "short";
      if (!allowedDirs.includes(dir)) continue;
      rawZones.push({
        id: `${tf}:${sr.id}`,
        direction: dir,
        sourceTf: tf,
        zoneKind: "sr",
        priority: 20 + tfBias,
        zoneLow: sr.low,
        zoneHigh: sr.high,
        startTime: sr.startTime,
        formedAt: sr.formedAt,
        analysis: a,
        srZone: sr,
      });
    }
    for (const fvg of a.fvgs) {
      if (fvg.status !== "open" && fvg.status !== "partially_mitigated") continue;
      const initialSpan = fvg.initialHigh - fvg.initialLow;
      const remSpan = fvg.high - fvg.low;
      if (initialSpan <= 0 || remSpan <= 0) continue;
      const mitigatedRatio = 1 - remSpan / initialSpan;
      if (mitigatedRatio > fvgMaxMitigationPct + 1e-9) continue;
      const dir: TradeDirection = fvg.direction === "bullish" ? "long" : "short";
      if (!allowedDirs.includes(dir)) continue;
      rawZones.push({
        id: `${tf}:${fvg.id}`,
        direction: dir,
        sourceTf: tf,
        zoneKind: "fvg",
        priority: 10 + tfBias,
        zoneLow: fvg.low,
        zoneHigh: fvg.high,
        startTime: fvg.startTime,
        formedAt: fvg.formedAt,
        analysis: a,
      });
    }
  };

  pushFromAnalysis(h4Analysis, "4h");
  pushFromAnalysis(d1Analysis, "1d");

  const validCandidates = rawZones.filter((z) => {
    const untouched =
      z.direction === "long"
        ? z.zoneHigh < currentPrice
        : z.zoneLow > currentPrice;
    if (!untouched) return false;
    const entry1 = (z.zoneLow + z.zoneHigh) / 2;
    const distPct = (Math.abs(currentPrice - entry1) / currentPrice) * 100;
    return distPct >= 0.25 && distPct <= 12;
  });

  validCandidates.sort((a, b) => {
    if (a.priority !== b.priority) return b.priority - a.priority;
    const midA = (a.zoneLow + a.zoneHigh) / 2;
    const midB = (b.zoneLow + b.zoneHigh) / 2;
    return Math.abs(currentPrice - midA) - Math.abs(currentPrice - midB);
  });

  // Deduplicate overlapping zones within 0.5 * atr keeping higher priority (ob > sr > fvg)
  const deduped: RawWatchZone[] = [];
  for (const cand of validCandidates) {
    const overlapsExisting = deduped.some(
      (kept) =>
        kept.direction === cand.direction &&
        rangesOverlapOrNear(
          kept.zoneLow,
          kept.zoneHigh,
          cand.zoneLow,
          cand.zoneHigh,
          refAtr * 0.5
        )
    );
    if (!overlapsExisting) {
      deduped.push(cand);
    }
  }

  const activeSrZones = [
    ...h4Analysis.srZones.filter((z) => z.status === "active"),
    ...d1Analysis.srZones.filter((z) => z.status === "active"),
  ];
  const latestPd =
    d1Analysis.premiumDiscount[d1Analysis.premiumDiscount.length - 1] ??
    h4Analysis.premiumDiscount[h4Analysis.premiumDiscount.length - 1];

  const plans: PreEntryWatchPlan[] = [];

  for (const zone of deduped) {
    const aAtr = zone.analysis.atr[zone.analysis.atr.length - 1];
    const zoneAtr = aAtr && aAtr > 0 ? aAtr : refAtr;
    const entry1 = (zone.zoneLow + zone.zoneHigh) / 2;
    const stopLoss =
      zone.direction === "long"
        ? zone.zoneLow - 0.25 * zoneAtr
        : zone.zoneHigh + 0.25 * zoneAtr;
    const risk = Math.abs(entry1 - stopLoss);
    const cleanSym = symbol.trim().toUpperCase();
    const minRiskRatio =
      zone.sourceTf === "4h"
        ? cleanSym === "BTCUSDT" || cleanSym === "ETHUSDT"
          ? 0.006
          : 0.01
        : 0.004;
    if (risk < minRiskRatio * entry1 || risk > 3.5 * zoneAtr || risk <= 0) {
      continue;
    }

    const zone2Entry = entry1 + 0.5 * (stopLoss - entry1);
    const targets = collectOppositeWatchTargets(
      zone.direction,
      currentPrice,
      d1Analysis,
      h4Analysis,
      d1Candles,
      h4Candles
    );

    const tp1 = targets.find((t) => Math.abs(t - entry1) / risk >= 1.8);
    if (tp1 === undefined) continue;
    const tp2 =
      targets.find((t) =>
        zone.direction === "long" ? t > tp1 + 0.25 * risk : t < tp1 - 0.25 * risk
      ) ?? null;

    const rewardRisk = Number((Math.abs(tp1 - entry1) / risk).toFixed(2));
    const distancePct = Number(
      ((Math.abs(currentPrice - entry1) / currentPrice) * 100).toFixed(2)
    );
    const status: "approaching" | "watching" =
      distancePct <= 1.5 ? "approaching" : "watching";

    const matchingSr =
      zone.srZone ??
      activeSrZones.find(
        (sr) =>
          sr.role === (zone.direction === "long" ? "support" : "resistance") &&
          rangesOverlapOrNear(
            zone.zoneLow,
            zone.zoneHigh,
            sr.low,
            sr.high,
            zoneAtr * 0.5
          )
      );
    const hasSr = Boolean(matchingSr);

    const vp = zone.analysis.volumeProfile ?? h4Analysis.volumeProfile ?? d1Analysis.volumeProfile;
    const hasVp = Boolean(
      vp &&
        [vp.poc, vp.vah, vp.val].some(
          (lv) => lv >= zone.zoneLow - 0.5 * zoneAtr && lv <= zone.zoneHigh + 0.5 * zoneAtr
        )
    );

    const refTime = Math.max(zone.formedAt, zone.startTime);
    const desiredTlSide = zone.direction === "long" ? "support" : "resistance";
    const matchingTl = selectTopTrendlines(
      [...zone.analysis.trendlines, ...h4Analysis.trendlines],
      refTime,
      entry1,
      4,
      false
    ).find((tl) => {
      if (tl.side !== desiredTlSide) return false;
      const proj = projectTrendlinePriceAtTime(tl, refTime);
      return proj >= zone.zoneLow - 0.5 * zoneAtr && proj <= zone.zoneHigh + 0.5 * zoneAtr;
    });
    const hasTl = Boolean(matchingTl);

    const inPd = latestPd
      ? zone.direction === "long"
        ? entry1 <= latestPd.equilibrium
        : entry1 >= latestPd.equilibrium
      : false;

    let score = zone.zoneKind === "ob" ? 40 : zone.zoneKind === "sr" ? 35 : 30;
    const reasons: string[] = [
      `${zone.sourceTf} ${zone.zoneKind.toUpperCase()} (${zone.direction})`,
    ];

    if (alignedTrends) {
      score += 15;
      reasons.push("1D+4h trend aligned");
    }
    if (hasSr) {
      score += 15;
      reasons.push("S/R zone overlap");
    }
    if (hasVp) {
      score += 10;
      reasons.push("VP level confluence");
    }
    if (hasTl) {
      score += 10;
      reasons.push("Trendline confluence");
    }
    if (inPd) {
      score += 10;
      reasons.push(zone.direction === "long" ? "Discount zone" : "Premium zone");
    }
    score = Math.min(100, score);

    const fullQuality = alignedTrends && score >= 70;
    let riskTier: TradeRiskTier = fullQuality ? "full" : "half";
    let riskMultiplier: 1 | 0.5 = fullQuality ? 1 : 0.5;
    const warnings: string[] = [];

    if (!alignedTrends) {
      warnings.push("1D & 4h trends conflicting/ranging — 0.5x risk");
    } else if (score < 70) {
      warnings.push("Watch Plan score < 70 — 0.5x risk");
    }

    if (dailyBtcBias.bias === "RANGING") {
      riskTier = "half";
      riskMultiplier = 0.5;
      warnings.push("BTC Daily Bias is RANGING — downgraded to 0.5x risk");
    } else if (
      (dailyBtcBias.bias === "BUY" && zone.direction === "short") ||
      (dailyBtcBias.bias === "SELL" && zone.direction === "long")
    ) {
      riskTier = "half";
      riskMultiplier = 0.5;
      warnings.push(
        `Counter BTC Daily Bias (${dailyBtcBias.bias}) — downgraded to 0.5x risk`
      );
    }

    if (derivatives?.fundingExtreme) {
      const crowded =
        (derivatives.fundingRate > 0 && zone.direction === "long") ||
        (derivatives.fundingRate < 0 && zone.direction === "short");
      if (crowded) {
        riskTier = "half";
        riskMultiplier = 0.5;
        warnings.push(
          `Extreme funding (${(derivatives.fundingRate * 100).toFixed(3)}%) crowded in plan direction — downgraded to 0.5x risk`
        );
      }
    }

    const cancelRules: string[] = [
      `Cancel if price hits TP1 (${fmtPriceCompact(tp1)}) before filling`,
      "Cancel on Volatility Shock candle into zone",
      "Cancel if 4h/1D closes beyond structure / opposite CHoCH",
    ];

    const poiKind: "ob" | "fvg" = zone.zoneKind === "fvg" ? "fvg" : "ob";
    const zoneLabel = `${zone.sourceTf} ${zone.direction === "long" ? "Bullish" : "Bearish"} ${zone.zoneKind.toUpperCase()}`;
    const inspectArtifacts: MtfInspectArtifacts = {
      ...(matchingSr ? { srZone: matchingSr } : {}),
      ...(matchingTl ? { trendline: matchingTl } : {}),
      poi: {
        kind: poiKind,
        low: zone.zoneLow,
        high: zone.zoneHigh,
        startTime: zone.startTime,
        formedAt: zone.formedAt,
        direction: zone.direction === "long" ? "bullish" : "bearish",
        label: zoneLabel,
      },
      vp: vp
        ? { poc: vp.poc, vah: vp.vah, val: vp.val, formedAt: vp.formedAt }
        : null,
      confirmations: [
        { id: "htf", label: "1D + 4h Trend Aligned", passed: alignedTrends },
        { id: "sr", label: "S/R Confluence", passed: hasSr },
        { id: "vp", label: "Volume Profile Level", passed: hasVp },
        { id: "tl", label: "Trendline Confluence", passed: hasTl },
        { id: "pd", label: "Discount / Premium", passed: inPd },
        { id: "rr", label: `R:R ${rewardRisk.toFixed(1)}R`, passed: rewardRisk >= 1.8 },
      ],
    };

    plans.push({
      id: `watch:${zone.id}`,
      direction: zone.direction,
      sourceTf: zone.sourceTf,
      zoneKind: zone.zoneKind,
      zoneLabel,
      zoneLow: zone.zoneLow,
      zoneHigh: zone.zoneHigh,
      entry1,
      zone2Entry,
      stopLoss,
      tp1,
      tp2,
      rewardRisk,
      distancePct,
      status,
      score,
      riskTier,
      riskMultiplier,
      grade: classifySetupGrade({
        score,
        htfAligned: alignedTrends,
        family: "poi_rejection",
      }),
      reasons,
      warnings,
      cancelRules,
      inspectArtifacts,
    });
  }

  plans.sort((a, b) => {
    if (a.status !== b.status) {
      return a.status === "approaching" ? -1 : 1;
    }
    if (a.score !== b.score) return b.score - a.score;
    return a.distancePct - b.distancePct;
  });

  return plans.slice(0, maxPlans);
}

/**
 * Converts a PreEntryWatchPlan into an MtfLiveEntry so it can open directly in Chart Auto Inspect Mode.
 */
export function watchPlanToInspectEntry(plan: PreEntryWatchPlan): MtfLiveEntry {
  const risk = Math.max(Math.abs(plan.entry1 - plan.stopLoss), 1e-9);
  const formedAt =
    plan.inspectArtifacts.poi?.formedAt ??
    plan.inspectArtifacts.poi?.startTime ??
    plan.inspectArtifacts.srZone?.formedAt ??
    plan.inspectArtifacts.trendline?.formedAt ??
    0;
  const poiKind: "ob" | "fvg" = plan.zoneKind === "fvg" ? "fvg" : "ob";
  const htfConfirmed =
    plan.inspectArtifacts.confirmations.find((c) => c.id === "htf")?.passed ??
    false;

  const setup: TradeSetup = {
    id: plan.id,
    direction: plan.direction,
    poiKind,
    poiId: plan.id,
    poiLow: plan.zoneLow,
    poiHigh: plan.zoneHigh,
    entry: plan.entry1,
    effectiveEntry: plan.entry1,
    stopLoss: plan.stopLoss,
    tp1: plan.tp1,
    tp2: plan.tp2,
    risk,
    tp1Rr: plan.rewardRisk,
    tp2Rr: plan.tp2 !== null ? Number((Math.abs(plan.tp2 - plan.entry1) / risk).toFixed(2)) : null,
    rewardRisk: plan.rewardRisk,
    score: plan.score,
    reasons: plan.reasons,
    reasonsLine: plan.reasons.join(" · "),
    strictMode: true,
    htfAligned: htfConfirmed,
    hasSweep: false,
    hasValidPoiBonus: plan.zoneKind === "ob",
    inPdZone: true,
    inOteZone: false,
    inKillZone: false,
    hasDisplacement: false,
    dcaEnabled: true,
    dcaAdds: [],
    riskTier: plan.riskTier,
    riskMultiplier: plan.riskMultiplier,
    hasVpConfluence: Boolean(plan.inspectArtifacts.vp),
    hasSrConfluence: Boolean(plan.inspectArtifacts.srZone),
    hasAbsorption: false,
    zone2Entry: plan.zone2Entry,
    formedAt,
    formIndex: 0,
    status: "pending",
    realizedR: null,
  };

  return {
    id: plan.id,
    category: "Watch Plan",
    sourceTf: plan.sourceTf,
    htfAlignedWith: plan.sourceTf === "4h" ? ["1d"] : [],
    setup,
    chaseStatus: "fresh",
    progressToTp1Pct: 0,
    riskTier: plan.riskTier,
    riskMultiplier: plan.riskMultiplier,
    grade: plan.grade ?? classifySetupGrade(setup),
    warnings: plan.warnings,
    inspectArtifacts: plan.inspectArtifacts,
  };
}
