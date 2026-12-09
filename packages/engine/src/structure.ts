import type {
  AnalysisResult,
  StructureLabel,
  StructureLabelType,
  SwingPoint,
  TrendDirection,
} from "./types.js";

export interface MarketStructureResult {
  readonly labels: readonly StructureLabel[];
  readonly activeSwings: readonly SwingPoint[];
  readonly trend: TrendDirection;
}

function classifyLabel(
  current: SwingPoint,
  previousSameType: SwingPoint
): StructureLabelType {
  if (current.type === "high") {
    return current.price > previousSameType.price ? "HH" : "LH";
  }
  return current.price < previousSameType.price ? "LL" : "HL";
}

function isMoreExtreme(candidate: SwingPoint, incumbent: SwingPoint): boolean {
  return candidate.type === "high"
    ? candidate.price > incumbent.price
    : candidate.price < incumbent.price;
}

function computeTrend(activeLabels: readonly StructureLabel[]): TrendDirection {
  if (activeLabels.length < 2) return "ranging";
  const prev = activeLabels[activeLabels.length - 2];
  const curr = activeLabels[activeLabels.length - 1];
  if (!prev || !curr) return "ranging";

  const pair = `${prev.label}:${curr.label}`;
  if (pair === "HH:HL" || pair === "HL:HH") return "bullish";
  if (pair === "LH:LL" || pair === "LL:LH") return "bearish";
  return "ranging";
}

/**
 * Collapses consecutive same-type major pivots to the more extreme pivot and
 * assigns HH/HL/LH/LL labels relative to the previous alternating pivot of
 * the same type. Superseded labels are retained with status="superseded" so
 * prefix runs never delete historical items retroactively.
 */
export function detectMarketStructure(
  majorSwings: readonly SwingPoint[]
): MarketStructureResult {
  const ordered = [...majorSwings].sort(
    (a, b) => a.confirmIndex - b.confirmIndex || a.pivotIndex - b.pivotIndex
  );

  const labels: StructureLabel[] = [];
  const activeSwings: SwingPoint[] = [];
  const labelIndexBySwingId = new Map<string, number>();

  let prevActiveHigh: SwingPoint | undefined;
  let prevActiveLow: SwingPoint | undefined;

  for (const swing of ordered) {
    const lastActive = activeSwings[activeSwings.length - 1];

    if (!lastActive) {
      activeSwings.push(swing);
      continue;
    }

    if (lastActive.type === swing.type) {
      if (!isMoreExtreme(swing, lastActive)) {
        continue;
      }

      const oldLabelIdx = labelIndexBySwingId.get(lastActive.id);
      if (oldLabelIdx !== undefined) {
        const oldLabel = labels[oldLabelIdx];
        if (oldLabel) {
          labels[oldLabelIdx] = {
            ...oldLabel,
            status: "superseded",
            supersededAt: swing.formedAt,
          };
        }
      }

      activeSwings[activeSwings.length - 1] = swing;

      const priorSameType =
        swing.type === "high" ? prevActiveHigh : prevActiveLow;
      if (priorSameType) {
        const label = classifyLabel(swing, priorSameType);
        labelIndexBySwingId.set(swing.id, labels.length);
        labels.push({
          id: `struct:${String(swing.pivotTime)}:${swing.type}`,
          swingId: swing.id,
          type: swing.type,
          label,
          price: swing.price,
          pivotTime: swing.pivotTime,
          pivotIndex: swing.pivotIndex,
          formedAt: swing.formedAt,
          status: "active",
        });
      }
      continue;
    }

    // Opposite pivot type: lock in the previous active pivot as the latest
    // confirmed alternating swing of its type.
    if (lastActive.type === "high") {
      prevActiveHigh = lastActive;
    } else {
      prevActiveLow = lastActive;
    }

    activeSwings.push(swing);

    const priorSameType =
      swing.type === "high" ? prevActiveHigh : prevActiveLow;
    if (priorSameType) {
      const label = classifyLabel(swing, priorSameType);
      labelIndexBySwingId.set(swing.id, labels.length);
      labels.push({
        id: `struct:${String(swing.pivotTime)}:${swing.type}`,
        swingId: swing.id,
        type: swing.type,
        label,
        price: swing.price,
        pivotTime: swing.pivotTime,
        pivotIndex: swing.pivotIndex,
        formedAt: swing.formedAt,
        status: "active",
      });
    }
  }

  const activeLabels = labels.filter((l) => l.status === "active");
  return {
    labels,
    activeSwings,
    trend: computeTrend(activeLabels),
  };
}

/**
 * Returns the active market trend immediately from the latest confirmed major
 * BOS/CHoCH break (by `formedAt`, tie-broken by last array entry), falling
 * back to `structure.trend` when no major breaks exist yet.
 */
export function getCurrentMarketTrend(
  analysis: Pick<AnalysisResult, "structure" | "structureBreaks"> | null
): TrendDirection {
  if (!analysis) return "ranging";
  const majorBreaks = analysis.structureBreaks.major;
  if (majorBreaks.length > 0) {
    let latest = majorBreaks[0];
    if (latest) {
      for (let i = 1; i < majorBreaks.length; i++) {
        const brk = majorBreaks[i];
        if (brk && brk.formedAt >= latest.formedAt) {
          latest = brk;
        }
      }
      return latest.trendAfter;
    }
  }
  return analysis.structure.trend;
}
