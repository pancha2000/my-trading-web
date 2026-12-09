import { selectTopSrZones } from "./sr.js";
import { applyHtfAlignmentToTradeSetups } from "./tradeSetup.js";
import { projectTrendlinePriceAtTime, selectTopTrendlines } from "./trendlines.js";
import type { Timeframe } from "./index.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type DailyBtcBiasResult,
  type DerivativesContextSummary,
  type EngineConfig,
  type MtfEntryCategory,
  type MtfEntryConfirmation,
  type MtfInspectArtifacts,
  type MtfLiveEntry,
  type SrZone,
  type TradeRiskTier,
  type TradeSetup,
  type Trendline,
} from "./types.js";

/** Proven Phase 9.3b quality defaults for live MTF entry detection. */
export const PHASE93B_QUALITY_CONFIG: EngineConfig = {
  ...DEFAULT_ENGINE_CONFIG,
  setupStrictMode: true,
  setupHtfMode: "required",
  setupShockGuard: true,
  setupUseHybridConfluence: true,
  setupTwoZoneSplit: true,
  setupExitMode: "singleTp",
  setupSlAtrBuffer: 0.25,
  setupRequireRejectionBody: true,
  setupMinScore: 60,
  setupMinRr: 2,
};

export interface EvaluateMtfLiveEntriesInput {
  readonly symbol: string;
  readonly d1Analysis: AnalysisResult;
  readonly h4Analysis: AnalysisResult;
  readonly h1Analysis: AnalysisResult;
  readonly m15Analysis: AnalysisResult;
  readonly dailyBtcBias: DailyBtcBiasResult;
  readonly derivatives?: DerivativesContextSummary | null;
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

  for (const htf of htfAnalyses) {
    for (const ob of [...htf.orderBlocks.major, ...htf.orderBlocks.internal]) {
      if (ob.status === "invalidated" || ob.direction !== setupDir) continue;
      if (rangesOverlapOrNear(setup.poiLow, setup.poiHigh, ob.low, ob.high, tol)) {
        return true;
      }
    }
    for (const fvg of htf.fvgs) {
      if (fvg.status === "filled" || fvg.direction !== setupDir) continue;
      if (rangesOverlapOrNear(setup.poiLow, setup.poiHigh, fvg.low, fvg.high, tol)) {
        return true;
      }
    }
    for (const sr of htf.srZones) {
      if (sr.status !== "active" || sr.role !== srDir) continue;
      if (rangesOverlapOrNear(setup.poiLow, setup.poiHigh, sr.low, sr.high, tol)) {
        return true;
      }
    }
    for (const tl of htf.trendlines) {
      if (tl.status !== "active" || tl.side !== srDir) continue;
      const projected = projectTrendlinePriceAtTime(tl, setup.formedAt);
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

function buildEntryRecord(
  category: MtfEntryCategory,
  sourceTf: Timeframe,
  htfAlignedWith: readonly Timeframe[],
  setup: TradeSetup,
  analysis: AnalysisResult,
  dailyBtcBias: DailyBtcBiasResult,
  derivatives?: DerivativesContextSummary | null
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

  return {
    id: `${sourceTf}:${setup.id}`,
    category,
    sourceTf,
    htfAlignedWith,
    setup,
    riskTier,
    riskMultiplier,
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
    d1Analysis,
    h4Analysis,
    h1Analysis,
    m15Analysis,
    dailyBtcBias,
    derivatives,
  } = input;

  const entries: MtfLiveEntry[] = [];

  const h4Aligned = applyHtfAlignmentToTradeSetups(
    h4Analysis.tradeSetups,
    [{ htf: "1d", rawAnalysis: d1Analysis }],
    true,
    "required",
    PHASE93B_QUALITY_CONFIG.setupMinScore
  ).filter(
    (s) => (s.status === "active" || s.status === "pending") && s.htfAligned
  );

  for (const s of h4Aligned) {
    entries.push(
      buildEntryRecord(
        "Swing",
        "4h",
        ["1d"],
        s,
        h4Analysis,
        dailyBtcBias,
        derivatives
      )
    );
  }

  const h1Aligned = applyHtfAlignmentToTradeSetups(
    h1Analysis.tradeSetups,
    [{ htf: "4h", rawAnalysis: h4Analysis }],
    true,
    "required",
    PHASE93B_QUALITY_CONFIG.setupMinScore
  ).filter(
    (s) => (s.status === "active" || s.status === "pending") && s.htfAligned
  );

  for (const s of h1Aligned) {
    entries.push(
      buildEntryRecord(
        "Swing",
        "1h",
        ["4h"],
        s,
        h1Analysis,
        dailyBtcBias,
        derivatives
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
    "required",
    PHASE93B_QUALITY_CONFIG.setupMinScore
  ).filter(
    (s) =>
      (s.status === "active" || s.status === "pending") &&
      s.htfAligned &&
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
        derivatives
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
