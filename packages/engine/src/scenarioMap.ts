import { formatSignalPrice } from "./signalFormatter.js";
import { getCurrentMarketTrend } from "./structure.js";
import type { Timeframe } from "./index.js";
import type {
  AnalysisResult,
  IfThenScenario,
  ScenarioMagnet,
  ScenarioMapResult,
} from "./types.js";

export interface BuildScenarioMapInput {
  readonly symbol: string;
  readonly currentPrice: number;
  readonly d1Analysis: AnalysisResult;
  readonly h4Analysis: AnalysisResult;
  readonly w1HighLow?: { readonly high: number; readonly low: number } | null;
  readonly m1HighLow?: { readonly high: number; readonly low: number } | null;
}

interface CandidateZone {
  readonly label: string;
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly timeframeWeight: number;
}

function makeMagnet(
  label: string,
  price: number,
  currentPrice: number,
  timeframe: Timeframe | "1w" | "1M",
  kind: string
): ScenarioMagnet {
  const safePrice = Math.max(Math.abs(currentPrice), 1e-9);
  const distancePct = ((price - currentPrice) / safePrice) * 100;
  return {
    label,
    price,
    distancePct,
    timeframe,
    kind,
  };
}

function collectMagnetsFromAnalysis(
  analysis: AnalysisResult,
  tf: "1d" | "4h",
  currentPrice: number,
  out: ScenarioMagnet[]
): void {
  const tfLabel = tf === "1d" ? "1D" : "4h";
  for (const lvl of analysis.liquidity.levels) {
    if (lvl.status !== "active") continue;
    out.push(
      makeMagnet(`${tfLabel} ${lvl.kind}`, lvl.price, currentPrice, tf, "liquidity")
    );
  }
  for (const fvg of analysis.fvgs) {
    if (fvg.status === "filled") continue;
    const edge = fvg.direction === "bearish" ? fvg.low : fvg.high;
    out.push(makeMagnet(`${tfLabel} FVG`, edge, currentPrice, tf, "fvg"));
  }
  for (const z of analysis.srZones) {
    if (z.status !== "active") continue;
    out.push(
      makeMagnet(
        `${tfLabel} ${z.role === "support" ? "BUY ZONE" : "SELL ZONE"}`,
        z.mid,
        currentPrice,
        tf,
        "sr"
      )
    );
  }
  if (analysis.volumeProfile) {
    out.push(
      makeMagnet(`${tfLabel} POC`, analysis.volumeProfile.poc, currentPrice, tf, "vp")
    );
    out.push(
      makeMagnet(`${tfLabel} VAH`, analysis.volumeProfile.vah, currentPrice, tf, "vp")
    );
    out.push(
      makeMagnet(`${tfLabel} VAL`, analysis.volumeProfile.val, currentPrice, tf, "vp")
    );
  }
}

function dedupeAndSelectMagnets(
  candidates: readonly ScenarioMagnet[],
  side: "upside" | "downside",
  currentPrice: number,
  limit = 4
): ScenarioMagnet[] {
  const filtered = candidates.filter((m) =>
    side === "upside" ? m.price > currentPrice : m.price < currentPrice
  );
  filtered.sort((a, b) =>
    side === "upside" ? a.price - b.price : b.price - a.price
  );

  const selected: ScenarioMagnet[] = [];
  for (const item of filtered) {
    const tooClose = selected.some(
      (prev) =>
        Math.abs(prev.price - item.price) / Math.max(Math.abs(currentPrice), 1e-9) <
        0.0015
    );
    if (tooClose) continue;
    selected.push(item);
    if (selected.length >= limit) break;
  }
  return selected;
}

function collectDirectionalZones(
  analysis: AnalysisResult,
  tf: "1D" | "4h",
  direction: "bullish" | "bearish",
  currentPrice: number,
  weight: number
): CandidateZone[] {
  const zones: CandidateZone[] = [];

  for (const z of analysis.srZones) {
    if (z.status !== "active") continue;
    const matches =
      (direction === "bullish" && z.role === "support" && z.mid <= currentPrice) ||
      (direction === "bearish" && z.role === "resistance" && z.mid >= currentPrice);
    if (!matches) continue;
    zones.push({
      label: `${tf} ${z.role === "support" ? "BUY ZONE" : "SELL ZONE"}`,
      low: z.low,
      high: z.high,
      mid: z.mid,
      timeframeWeight: weight,
    });
  }

  const obs = [...analysis.orderBlocks.major, ...analysis.orderBlocks.internal];
  for (const ob of obs) {
    if (ob.status === "invalidated" || ob.direction !== direction) continue;
    const mid = (ob.low + ob.high) / 2;
    const matches =
      direction === "bullish" ? mid <= currentPrice : mid >= currentPrice;
    if (!matches) continue;
    zones.push({
      label: `${tf} ${direction === "bullish" ? "Bullish" : "Bearish"} OB`,
      low: ob.low,
      high: ob.high,
      mid,
      timeframeWeight: weight,
    });
  }

  for (const fvg of analysis.fvgs) {
    if (fvg.status === "filled" || fvg.direction !== direction) continue;
    const mid = (fvg.low + fvg.high) / 2;
    const matches =
      direction === "bullish" ? mid <= currentPrice : mid >= currentPrice;
    if (!matches) continue;
    zones.push({
      label: `${tf} ${direction === "bullish" ? "Bullish" : "Bearish"} FVG`,
      low: fvg.low,
      high: fvg.high,
      mid,
      timeframeWeight: weight,
    });
  }

  return zones;
}

function pickBestZone(
  d1Zones: readonly CandidateZone[],
  h4Zones: readonly CandidateZone[],
  currentPrice: number
): CandidateZone | null {
  const all = [...d1Zones, ...h4Zones];
  if (all.length === 0) return null;
  all.sort((a, b) => {
    const distA = Math.abs(a.mid - currentPrice);
    const distB = Math.abs(b.mid - currentPrice);
    if (Math.abs(distA - distB) > 1e-9) return distA - distB;
    return b.timeframeWeight - a.timeframeWeight;
  });
  return all[0] ?? null;
}

/**
 * Builds conditional If-Then trade scenarios and nearest Draw-on-Liquidity magnets.
 */
export function buildScenarioMap(
  input: BuildScenarioMapInput
): ScenarioMapResult {
  const { symbol, currentPrice, d1Analysis, h4Analysis, w1HighLow, m1HighLow } = input;
  const rawMagnets: ScenarioMagnet[] = [];

  if (w1HighLow) {
    rawMagnets.push(makeMagnet("PWH", w1HighLow.high, currentPrice, "1w", "pwh"));
    rawMagnets.push(makeMagnet("PWL", w1HighLow.low, currentPrice, "1w", "pwl"));
  }
  if (m1HighLow) {
    rawMagnets.push(makeMagnet("PMH", m1HighLow.high, currentPrice, "1M", "pmh"));
    rawMagnets.push(makeMagnet("PML", m1HighLow.low, currentPrice, "1M", "pml"));
  }

  collectMagnetsFromAnalysis(d1Analysis, "1d", currentPrice, rawMagnets);
  collectMagnetsFromAnalysis(h4Analysis, "4h", currentPrice, rawMagnets);

  const upsideMagnets = dedupeAndSelectMagnets(
    rawMagnets,
    "upside",
    currentPrice,
    4
  );
  const downsideMagnets = dedupeAndSelectMagnets(
    rawMagnets,
    "downside",
    currentPrice,
    4
  );

  const bestBullZone = pickBestZone(
    collectDirectionalZones(d1Analysis, "1D", "bullish", currentPrice, 2),
    collectDirectionalZones(h4Analysis, "4h", "bullish", currentPrice, 1),
    currentPrice
  );
  const bestBearZone = pickBestZone(
    collectDirectionalZones(d1Analysis, "1D", "bearish", currentPrice, 2),
    collectDirectionalZones(h4Analysis, "4h", "bearish", currentPrice, 1),
    currentPrice
  );

  const firstUp = upsideMagnets[0];
  const firstDown = downsideMagnets[0];

  const latestAtr =
    h4Analysis.atr[h4Analysis.atr.length - 1] ??
    d1Analysis.atr[d1Analysis.atr.length - 1] ??
    0;
  const computeZoneInvBuffer = (low: number, high: number): number => {
    const widthBuffer = Math.max(0, (high - low) * 0.25);
    const atrBuffer = Number.isFinite(latestAtr) && latestAtr > 0 ? latestAtr * 0.25 : 0;
    const minEdgePct = Math.abs((low + high) / 2) * 0.0025;
    return Math.max(atrBuffer, widthBuffer, minEdgePct, 1e-8);
  };

  const bullishScenario: IfThenScenario | null = bestBullZone
    ? {
        direction: "bullish",
        zoneLabel: bestBullZone.label,
        zoneLow: bestBullZone.low,
        zoneHigh: bestBullZone.high,
        condition: "Pullback into zone + LTF Sweep/CHoCH",
        targetLabel: firstUp?.label ?? "1.5% Upside Extension",
        targetPrice: firstUp?.price ?? currentPrice * 1.015,
        invalidation: Math.max(
          1e-9,
          bestBullZone.low - computeZoneInvBuffer(bestBullZone.low, bestBullZone.high)
        ),
      }
    : null;

  const bearishScenario: IfThenScenario | null = bestBearZone
    ? {
        direction: "bearish",
        zoneLabel: bestBearZone.label,
        zoneLow: bestBearZone.low,
        zoneHigh: bestBearZone.high,
        condition: "Sweep/retest into zone + LTF Bearish CHoCH",
        targetLabel: firstDown?.label ?? "1.5% Downside Extension",
        targetPrice: firstDown?.price ?? currentPrice * 0.985,
        invalidation:
          bestBearZone.high + computeZoneInvBuffer(bestBearZone.low, bestBearZone.high),
      }
    : null;

  const d1Trend = getCurrentMarketTrend(d1Analysis);
  let invalidationLevel: number | null = null;
  const pool = d1Analysis.swings.major;
  if (d1Trend === "bullish") {
    const lows = pool.filter((s) => s.type === "low");
    invalidationLevel = lows[lows.length - 1]?.price ?? null;
  } else if (d1Trend === "bearish") {
    const highs = pool.filter((s) => s.type === "high");
    invalidationLevel = highs[highs.length - 1]?.price ?? null;
  } else {
    invalidationLevel = pool[pool.length - 1]?.price ?? null;
  }

  const summaryLines: string[] = [
    `${symbol} @ ${formatSignalPrice(currentPrice)} | 1D Trend: ${d1Trend}`,
  ];
  if (bullishScenario) {
    summaryLines.push(
      `IF ${bullishScenario.condition} @ ${bullishScenario.zoneLabel} (${formatSignalPrice(bullishScenario.zoneLow)}-${formatSignalPrice(bullishScenario.zoneHigh)}) -> Target ${bullishScenario.targetLabel} (${formatSignalPrice(bullishScenario.targetPrice)}), Inv < ${formatSignalPrice(bullishScenario.invalidation)}`
    );
  }
  if (bearishScenario) {
    summaryLines.push(
      `IF ${bearishScenario.condition} @ ${bearishScenario.zoneLabel} (${formatSignalPrice(bearishScenario.zoneLow)}-${formatSignalPrice(bearishScenario.zoneHigh)}) -> Target ${bearishScenario.targetLabel} (${formatSignalPrice(bearishScenario.targetPrice)}), Inv > ${formatSignalPrice(bearishScenario.invalidation)}`
    );
  }
  if (invalidationLevel !== null) {
    summaryLines.push(`Macro 1D invalidation: ${formatSignalPrice(invalidationLevel)}`);
  }

  return {
    symbol,
    currentPrice,
    upsideMagnets,
    downsideMagnets,
    bullishScenario,
    bearishScenario,
    invalidationLevel,
    summaryLines,
  };
}
