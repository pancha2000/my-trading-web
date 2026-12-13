import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";

export type ManualDrawingKind =
  | "hline"
  | "trendline"
  | "box"
  | "long_position"
  | "short_position";

export type ManualDrawingVisibility = "all" | "downward";

export interface DrawingPoint {
  readonly time: number;
  readonly price: number;
}

export type ManualDrawingPayload =
  | { readonly kind: "hline"; readonly price: number }
  | {
      readonly kind: "trendline";
      readonly p1: DrawingPoint;
      readonly p2: DrawingPoint;
      readonly extendRight?: boolean;
    }
  | {
      readonly kind: "box";
      readonly p1: DrawingPoint;
      readonly p2: DrawingPoint;
    }
  | {
      readonly kind: "long_position" | "short_position";
      readonly startTime: number;
      readonly endTime: number;
      readonly entry: number;
      readonly stopLoss: number;
      readonly takeProfit: number;
    };

export interface ManualDrawing {
  readonly id: string;
  readonly symbol: string;
  readonly sourceTf: Timeframe;
  readonly kind: ManualDrawingKind;
  readonly color: string;
  readonly label: string;
  readonly locked: boolean;
  readonly visibility: ManualDrawingVisibility;
  readonly payload: ManualDrawingPayload;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface PositionMetrics {
  readonly valid: boolean;
  readonly riskPct: number;
  readonly rewardPct: number;
  readonly rr: number;
}

/**
 * Returns true when a manual drawing should render on `currentTf`.
 */
export function isDrawingVisibleOnTimeframe(
  drawing: Pick<ManualDrawing, "sourceTf" | "visibility">,
  currentTf: Timeframe
): boolean {
  if (drawing.visibility === "all") return true;
  return TIMEFRAME_SECONDS[currentTf] <= TIMEFRAME_SECONDS[drawing.sourceTf];
}

/**
 * Computes Risk %, Reward %, and Reward:Risk ratio for Long/Short Position drawings.
 */
export function computePositionMetrics(
  kind: "long_position" | "short_position",
  entry: number,
  stopLoss: number,
  takeProfit: number
): PositionMetrics {
  if (
    !Number.isFinite(entry) ||
    !Number.isFinite(stopLoss) ||
    !Number.isFinite(takeProfit) ||
    entry <= 0
  ) {
    return { valid: false, riskPct: 0, rewardPct: 0, rr: 0 };
  }

  const valid =
    kind === "long_position"
      ? stopLoss < entry && takeProfit > entry
      : stopLoss > entry && takeProfit < entry;

  if (!valid) {
    return { valid: false, riskPct: 0, rewardPct: 0, rr: 0 };
  }

  const risk = Math.abs(entry - stopLoss);
  const reward = Math.abs(takeProfit - entry);
  const riskPct = (risk / entry) * 100;
  const rewardPct = (reward / entry) * 100;
  const rr = risk > 0 ? reward / risk : 0;

  return { valid: true, riskPct, rewardPct, rr };
}
