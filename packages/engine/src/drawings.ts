import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";

export type ManualDrawingKind =
  | "hline"
  | "hray"
  | "trendline"
  | "box"
  | "fib"
  | "long_position"
  | "short_position";

export type ManualDrawingVisibility = "all" | "downward";

export interface DrawingPoint {
  readonly time: number;
  readonly price: number;
}

export type ManualDrawingPayload =
  | { readonly kind: "hline"; readonly price: number }
  | { readonly kind: "hray"; readonly p1: DrawingPoint }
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
      readonly kind: "fib";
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

export const FIB_OTE_LEVELS = [0, 0.5, 0.618, 0.705, 0.786, 1] as const;

export interface FibLevelItem {
  readonly ratio: number;
  readonly price: number;
  readonly label: string;
  readonly isOte: boolean;
}

export interface MeasureMetrics {
  readonly priceDiff: number;
  readonly priceDiffPct: number;
  readonly barCount: number;
  readonly durationSec: number;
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

/**
 * Computes retracement levels from anchor `p1Price` to impulse end `p2Price`.
 */
export function computeFibLevels(
  p1Price: number,
  p2Price: number
): FibLevelItem[] {
  return FIB_OTE_LEVELS.map((ratio) => ({
    ratio,
    price: p2Price + (p1Price - p2Price) * ratio,
    label: String(ratio),
    isOte: ratio === 0.618 || ratio === 0.705 || ratio === 0.786,
  }));
}

function minPayloadPrice(payload: ManualDrawingPayload): number {
  if (payload.kind === "hline") return payload.price;
  if (payload.kind === "hray") return payload.p1.price;
  if (
    payload.kind === "trendline" ||
    payload.kind === "box" ||
    payload.kind === "fib"
  ) {
    return Math.min(payload.p1.price, payload.p2.price);
  }
  return Math.min(payload.entry, payload.stopLoss, payload.takeProfit);
}

/**
 * Translates every point/price in a drawing payload uniformly while keeping prices strictly positive.
 */
export function translateDrawingPayload(
  payload: ManualDrawingPayload,
  deltaTimeSec: number,
  deltaPrice: number
): ManualDrawingPayload {
  const minP = minPayloadPrice(payload);
  const safeDeltaPrice = Math.max(deltaPrice, 1e-6 - minP);

  if (payload.kind === "hline") {
    return { kind: "hline", price: payload.price + safeDeltaPrice };
  }
  if (payload.kind === "hray") {
    return {
      kind: "hray",
      p1: {
        time: payload.p1.time + deltaTimeSec,
        price: payload.p1.price + safeDeltaPrice,
      },
    };
  }
  if (
    payload.kind === "trendline" ||
    payload.kind === "box" ||
    payload.kind === "fib"
  ) {
    return {
      ...payload,
      p1: {
        time: payload.p1.time + deltaTimeSec,
        price: payload.p1.price + safeDeltaPrice,
      },
      p2: {
        time: payload.p2.time + deltaTimeSec,
        price: payload.p2.price + safeDeltaPrice,
      },
    };
  }
  return {
    kind: payload.kind,
    startTime: payload.startTime + deltaTimeSec,
    endTime: payload.endTime + deltaTimeSec,
    entry: payload.entry + safeDeltaPrice,
    stopLoss: payload.stopLoss + safeDeltaPrice,
    takeProfit: payload.takeProfit + safeDeltaPrice,
  };
}

/**
 * Computes price delta, percentage change, bar count, and duration between two chart points.
 */
export function computeMeasureMetrics(
  p1: DrawingPoint,
  p2: DrawingPoint,
  barStepSec: number
): MeasureMetrics {
  const priceDiff = p2.price - p1.price;
  const priceDiffPct = p1.price > 0 ? (priceDiff / p1.price) * 100 : 0;
  const durationSec = Math.abs(p2.time - p1.time);
  const barCount = barStepSec > 0 ? Math.round(durationSec / barStepSec) : 0;
  return {
    priceDiff,
    priceDiffPct,
    barCount,
    durationSec,
  };
}
