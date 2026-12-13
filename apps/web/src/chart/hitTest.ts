import {
  isDrawingVisibleOnTimeframe,
  projectTrendlinePriceAtTime,
  type EvaluatedPinnedItem,
  type FvgZone,
  type ManualDrawing,
  type OrderBlock,
  type SrZone,
  type Timeframe,
  type Trendline,
  type VolumeProfileResult,
} from "@trading-app/engine";
import type { PinUpsertInput } from "../lib/api.js";

export type DrawingHandleKey = "p1" | "p2" | "price" | "entry" | "sl" | "tp";

export interface DrawingHandlePoint {
  readonly key: DrawingHandleKey;
  readonly x: number;
  readonly y: number;
}

export interface HitTestCoordMapper {
  readonly timeToX: (timeSec: number) => number | null;
  readonly priceToY: (price: number) => number | null;
  readonly mediaWidth: number;
}

export type ChartHitResult =
  | {
      readonly kind: "handle";
      readonly drawing: ManualDrawing;
      readonly handle: DrawingHandleKey;
    }
  | {
      readonly kind: "drawing";
      readonly drawing: ManualDrawing;
    }
  | {
      readonly kind: "pin";
      readonly pin: EvaluatedPinnedItem;
    }
  | {
      readonly kind: "auto";
      readonly autoKind: "sr" | "trendline" | "ob" | "fvg" | "vp";
      readonly label: string;
      readonly pinInput: PinUpsertInput;
    };

export const HIT_THRESHOLD_PX = 8;

/**
 * Shortest Euclidean distance from point (px, py) to segment (x1, y1)-(x2, y2).
 */
export function distanceToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Returns pixel coordinates for interactive handles on a manual drawing.
 */
export function getDrawingHandles(
  drawing: ManualDrawing,
  mapper: HitTestCoordMapper
): DrawingHandlePoint[] {
  const p = drawing.payload;
  if (p.kind === "hline") {
    const y = mapper.priceToY(p.price);
    if (y === null) return [];
    return [{ key: "price", x: mapper.mediaWidth * 0.5, y }];
  }

  if (p.kind === "hray") {
    const x1 = mapper.timeToX(p.p1.time);
    const y1 = mapper.priceToY(p.p1.price);
    if (x1 === null || y1 === null) return [];
    return [{ key: "p1", x: x1, y: y1 }];
  }

  if (p.kind === "trendline" || p.kind === "box" || p.kind === "fib") {
    const x1 = mapper.timeToX(p.p1.time);
    const y1 = mapper.priceToY(p.p1.price);
    const x2 = mapper.timeToX(p.p2.time);
    const y2 = mapper.priceToY(p.p2.price);
    const out: DrawingHandlePoint[] = [];
    if (x1 !== null && y1 !== null) out.push({ key: "p1", x: x1, y: y1 });
    if (x2 !== null && y2 !== null) out.push({ key: "p2", x: x2, y: y2 });
    return out;
  }

  const x1 = mapper.timeToX(p.startTime);
  const x2 = mapper.timeToX(p.endTime);
  const yEntry = mapper.priceToY(p.entry);
  const ySl = mapper.priceToY(p.stopLoss);
  const yTp = mapper.priceToY(p.takeProfit);
  if (x1 === null || x2 === null || yEntry === null || ySl === null || yTp === null) {
    return [];
  }
  const xMid = (x1 + x2) / 2;
  return [
    { key: "entry", x: x1, y: yEntry },
    { key: "sl", x: xMid, y: ySl },
    { key: "tp", x: xMid, y: yTp },
    { key: "p2", x: x2, y: yEntry },
  ];
}

function hitTestDrawingBody(
  x: number,
  y: number,
  drawing: ManualDrawing,
  mapper: HitTestCoordMapper
): boolean {
  const p = drawing.payload;
  if (p.kind === "hline") {
    const yLine = mapper.priceToY(p.price);
    return yLine !== null && Math.abs(y - yLine) <= HIT_THRESHOLD_PX;
  }

  if (p.kind === "hray") {
    const x1 = mapper.timeToX(p.p1.time);
    const y1 = mapper.priceToY(p.p1.price);
    if (x1 === null || y1 === null) return false;
    return (
      x >= x1 - 4 &&
      x <= mapper.mediaWidth &&
      Math.abs(y - y1) <= HIT_THRESHOLD_PX
    );
  }

  if (p.kind === "fib") {
    const x1 = mapper.timeToX(p.p1.time);
    const y1 = mapper.priceToY(p.p1.price);
    const x2 = mapper.timeToX(p.p2.time);
    const y2 = mapper.priceToY(p.p2.price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return false;
    const minX = Math.min(x1, x2) - 4;
    const maxX = Math.max(x1, x2) + 4;
    const minY = Math.min(y1, y2) - 4;
    const maxY = Math.max(y1, y2) + 4;
    return x >= minX && x <= maxX && y >= minY && y <= maxY;
  }

  if (p.kind === "trendline") {
    const x1 = mapper.timeToX(p.p1.time);
    const y1 = mapper.priceToY(p.p1.price);
    const x2 = mapper.timeToX(p.p2.time);
    const y2 = mapper.priceToY(p.p2.price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return false;
    let endX = x2;
    let endY = y2;
    if (p.extendRight && Math.abs(x2 - x1) > 1e-6 && mapper.mediaWidth > x2) {
      const slope = (y2 - y1) / (x2 - x1);
      endX = mapper.mediaWidth;
      endY = y1 + slope * (endX - x1);
    }
    return distanceToSegment(x, y, x1, y1, endX, endY) <= HIT_THRESHOLD_PX;
  }

  if (p.kind === "box") {
    const x1 = mapper.timeToX(p.p1.time);
    const y1 = mapper.priceToY(p.p1.price);
    const x2 = mapper.timeToX(p.p2.time);
    const y2 = mapper.priceToY(p.p2.price);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return false;
    const minX = Math.min(x1, x2) - 4;
    const maxX = Math.max(x1, x2) + 4;
    const minY = Math.min(y1, y2) - 4;
    const maxY = Math.max(y1, y2) + 4;
    return x >= minX && x <= maxX && y >= minY && y <= maxY;
  }

  const x1 = mapper.timeToX(p.startTime);
  const x2 = mapper.timeToX(p.endTime);
  const yEntry = mapper.priceToY(p.entry);
  const ySl = mapper.priceToY(p.stopLoss);
  const yTp = mapper.priceToY(p.takeProfit);
  if (x1 === null || x2 === null || yEntry === null || ySl === null || yTp === null) {
    return false;
  }
  const minX = Math.min(x1, x2) - 4;
  const maxX = Math.max(x1, x2) + 4;
  const minY = Math.min(yEntry, ySl, yTp) - 4;
  const maxY = Math.max(yEntry, ySl, yTp) + 4;
  return x >= minX && x <= maxX && y >= minY && y <= maxY;
}

function pointInBand(
  x: number,
  y: number,
  startTime: number,
  low: number,
  high: number,
  mapper: HitTestCoordMapper
): boolean {
  const yTop = mapper.priceToY(high);
  const yBottom = mapper.priceToY(low);
  if (yTop === null || yBottom === null) return false;
  const xCoord = mapper.timeToX(startTime);
  const left = xCoord === null ? 0 : Math.min(xCoord, mapper.mediaWidth);
  const minY = Math.min(yTop, yBottom) - 2;
  const maxY = Math.max(yTop, yBottom) + 2;
  return x >= left && x <= mapper.mediaWidth && y >= minY && y <= maxY;
}

export interface HitTestChartInput {
  readonly x: number;
  readonly y: number;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly mapper: HitTestCoordMapper;
  readonly drawings: readonly ManualDrawing[];
  readonly selectedDrawingId: string | null;
  readonly pinnedItems: readonly EvaluatedPinnedItem[];
  readonly autoSrZones: readonly SrZone[];
  readonly autoTrendlines: readonly Trendline[];
  readonly autoObs: readonly OrderBlock[];
  readonly autoFvgs: readonly FvgZone[];
  readonly autoVp: VolumeProfileResult | null;
}

/**
 * Hit-tests chart objects at pixel point (x, y) in priority order:
 * 1) Selected drawing handles, 2) Manual drawings, 3) Pinned items, 4) Auto overlays.
 */
export function hitTestChartPoint(input: HitTestChartInput): ChartHitResult | null {
  const {
    x,
    y,
    symbol,
    timeframe,
    mapper,
    drawings,
    selectedDrawingId,
    pinnedItems,
    autoSrZones,
    autoTrendlines,
    autoObs,
    autoFvgs,
    autoVp,
  } = input;

  const visibleDrawings = drawings.filter((d) =>
    isDrawingVisibleOnTimeframe(d, timeframe)
  );

  // 1. Selected drawing handle priority
  if (selectedDrawingId) {
    const sel = visibleDrawings.find((d) => d.id === selectedDrawingId);
    if (sel && !sel.locked) {
      const handles = getDrawingHandles(sel, mapper);
      for (const h of handles) {
        if (Math.hypot(x - h.x, y - h.y) <= HIT_THRESHOLD_PX) {
          return { kind: "handle", drawing: sel, handle: h.key };
        }
      }
    }
  }

  // 2. Visible manual drawings (newest on top)
  for (let i = visibleDrawings.length - 1; i >= 0; i--) {
    const drawing = visibleDrawings[i];
    if (drawing && hitTestDrawingBody(x, y, drawing, mapper)) {
      return { kind: "drawing", drawing };
    }
  }

  // 3. Pinned items
  for (const pin of pinnedItems) {
    if (pin.payload.shape === "band") {
      if (
        pointInBand(
          x,
          y,
          pin.payload.startTime,
          pin.payload.low,
          pin.payload.high,
          mapper
        )
      ) {
        return { kind: "pin", pin };
      }
    } else if (pin.payload.shape === "line") {
      const yLine = mapper.priceToY(pin.payload.price);
      if (yLine !== null && Math.abs(y - yLine) <= HIT_THRESHOLD_PX) {
        return { kind: "pin", pin };
      }
    } else {
      const x1 = mapper.timeToX(pin.payload.startTime);
      const y1 = mapper.priceToY(pin.payload.startPrice);
      const x2Raw = mapper.timeToX(pin.payload.anchorTime);
      const y2Raw = mapper.priceToY(pin.payload.anchorPrice);
      if (x1 !== null && y1 !== null && x2Raw !== null && y2Raw !== null) {
        let endX = x2Raw;
        let endY = y2Raw;
        if (Math.abs(x2Raw - x1) > 1e-6 && mapper.mediaWidth > x2Raw) {
          const slope = (y2Raw - y1) / (x2Raw - x1);
          endX = mapper.mediaWidth;
          endY = y1 + slope * (endX - x1);
        }
        if (distanceToSegment(x, y, x1, y1, endX, endY) <= HIT_THRESHOLD_PX) {
          return { kind: "pin", pin };
        }
      }
    }
  }

  // 4. Auto Overlays: Trendlines -> S/R -> OB -> FVG -> VP
  for (const tl of autoTrendlines) {
    const x1 = mapper.timeToX(tl.startTime);
    const y1 = mapper.priceToY(tl.startPrice);
    const endTime = Math.max(tl.anchorTime, tl.formedAt);
    const endPrice = projectTrendlinePriceAtTime(tl, endTime);
    const x2 = mapper.timeToX(endTime);
    const y2 = mapper.priceToY(endPrice);
    if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
      let rayEndX = x2;
      let rayEndY = y2;
      if (
        tl.status === "active" &&
        Math.abs(x2 - x1) > 1e-6 &&
        mapper.mediaWidth > x2
      ) {
        const slope = (y2 - y1) / (x2 - x1);
        rayEndX = mapper.mediaWidth;
        rayEndY = y1 + slope * (rayEndX - x1);
      }
      if (distanceToSegment(x, y, x1, y1, rayEndX, rayEndY) <= HIT_THRESHOLD_PX) {
        const label = `TL ${tl.side === "support" ? "SUP" : "RES"} (${String(tl.touchCount)})`;
        return {
          kind: "auto",
          autoKind: "trendline",
          label,
          pinInput: {
            id: `pin:${symbol}:${timeframe}:trendline:${tl.id}`,
            symbol,
            sourceTf: timeframe,
            kind: "trendline",
            label,
            direction: tl.side === "support" ? "bullish" : "bearish",
            payload: {
              shape: "trendline",
              side: tl.side,
              startTime: tl.startTime,
              startPrice: tl.startPrice,
              anchorTime: tl.anchorTime,
              anchorPrice: tl.anchorPrice,
              slopePerSec: tl.slopePerSec,
              formedAt: tl.formedAt,
            },
          },
        };
      }
    }
  }

  for (const z of autoSrZones) {
    if (pointInBand(x, y, z.startTime, z.low, z.high, mapper)) {
      const base = z.role === "support" ? "BUY ZONE" : "SELL ZONE";
      const label = z.flipCount >= 1 ? `${base} · FLIP` : base;
      return {
        kind: "auto",
        autoKind: "sr",
        label,
        pinInput: {
          id: `pin:${symbol}:${timeframe}:sr:${z.id}`,
          symbol,
          sourceTf: timeframe,
          kind: "sr",
          label,
          direction: z.role === "support" ? "bullish" : "bearish",
          payload: {
            shape: "band",
            low: z.low,
            high: z.high,
            mid: z.mid,
            startTime: z.startTime,
            formedAt: z.formedAt,
          },
        },
      };
    }
  }

  for (const ob of autoObs) {
    if (pointInBand(x, y, ob.startTime, ob.low, ob.high, mapper)) {
      const label = `${ob.direction === "bullish" ? "Bull" : "Bear"} OB`;
      return {
        kind: "auto",
        autoKind: "ob",
        label,
        pinInput: {
          id: `pin:${symbol}:${timeframe}:ob:${ob.id}`,
          symbol,
          sourceTf: timeframe,
          kind: "ob",
          label,
          direction: ob.direction,
          payload: {
            shape: "band",
            low: ob.low,
            high: ob.high,
            mid: (ob.low + ob.high) / 2,
            startTime: ob.startTime,
            formedAt: ob.formedAt,
          },
        },
      };
    }
  }

  for (const fvg of autoFvgs) {
    if (pointInBand(x, y, fvg.startTime, fvg.low, fvg.high, mapper)) {
      const label = `${fvg.direction === "bullish" ? "Bull" : "Bear"} FVG`;
      return {
        kind: "auto",
        autoKind: "fvg",
        label,
        pinInput: {
          id: `pin:${symbol}:${timeframe}:fvg:${fvg.id}`,
          symbol,
          sourceTf: timeframe,
          kind: "fvg",
          label,
          direction: fvg.direction,
          payload: {
            shape: "band",
            low: fvg.low,
            high: fvg.high,
            mid: (fvg.low + fvg.high) / 2,
            startTime: fvg.startTime,
            formedAt: fvg.formedAt,
          },
        },
      };
    }
  }

  if (autoVp) {
    const vpLevels = [
      { id: "poc", label: "POC", price: autoVp.poc },
      { id: "vah", label: "VAH", price: autoVp.vah },
      { id: "val", label: "VAL", price: autoVp.val },
    ] as const;
    for (const lv of vpLevels) {
      const yLv = mapper.priceToY(lv.price);
      if (yLv !== null && Math.abs(y - yLv) <= HIT_THRESHOLD_PX) {
        return {
          kind: "auto",
          autoKind: "vp",
          label: lv.label,
          pinInput: {
            id: `pin:${symbol}:${timeframe}:vp:${lv.id}`,
            symbol,
            sourceTf: timeframe,
            kind: "vp",
            label: `${timeframe === "1d" ? "1D" : timeframe} ${lv.label}`,
            direction: "neutral",
            payload: {
              shape: "line",
              price: lv.price,
              startTime: autoVp.startTime,
              formedAt: autoVp.formedAt,
            },
          },
        };
      }
    }
  }

  return null;
}
