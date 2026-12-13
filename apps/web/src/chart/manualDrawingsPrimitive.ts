import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  Logical,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import {
  TIMEFRAME_SECONDS,
  computePositionMetrics,
  type ManualDrawing,
  type Timeframe,
} from "@trading-app/engine";
import {
  getDrawingHandles,
  type DrawingHandlePoint,
  type HitTestCoordMapper,
} from "./hitTest.js";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(41, 98, 255, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(41, 98, 255, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

function fmtPriceLabel(price: number): string {
  if (!Number.isFinite(price)) return "";
  if (Math.abs(price) >= 1000) return price.toFixed(2);
  if (Math.abs(price) >= 10) return price.toFixed(3);
  return price.toFixed(4);
}

interface HlineGeo {
  readonly kind: "hline";
  readonly y: number;
  readonly color: string;
  readonly label: string;
  readonly handles: readonly DrawingHandlePoint[];
}

interface TrendlineGeo {
  readonly kind: "trendline";
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly rayX2: number;
  readonly rayY2: number;
  readonly color: string;
  readonly label: string;
  readonly handles: readonly DrawingHandlePoint[];
}

interface BoxGeo {
  readonly kind: "box";
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly color: string;
  readonly label: string;
  readonly handles: readonly DrawingHandlePoint[];
}

interface PositionGeo {
  readonly kind: "position";
  readonly posKind: "long_position" | "short_position";
  readonly left: number;
  readonly width: number;
  readonly yEntry: number;
  readonly ySl: number;
  readonly yTp: number;
  readonly color: string;
  readonly badge: string;
  readonly handles: readonly DrawingHandlePoint[];
}

type RenderedDrawingGeo = HlineGeo | TrendlineGeo | BoxGeo | PositionGeo;

class ManualDrawingsRenderer implements IPrimitivePaneRenderer {
  private readonly items: readonly RenderedDrawingGeo[];

  constructor(items: readonly RenderedDrawingGeo[]) {
    this.items = items;
  }

  draw(target: CanvasTarget): void {
    if (this.items.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";

      for (const item of this.items) {
        if (item.kind === "hline") {
          context.strokeStyle = item.color;
          context.lineWidth = 1.5;
          context.setLineDash([]);
          context.beginPath();
          context.moveTo(0, item.y);
          context.lineTo(mediaSize.width, item.y);
          context.stroke();

          context.textAlign = "right";
          context.textBaseline = "bottom";
          context.fillStyle = item.color;
          context.fillText(item.label, mediaSize.width - 8, item.y - 3);
        } else if (item.kind === "trendline") {
          context.strokeStyle = item.color;
          context.lineWidth = 1.75;
          context.setLineDash([]);
          context.beginPath();
          context.moveTo(item.x1, item.y1);
          context.lineTo(item.rayX2, item.rayY2);
          context.stroke();

          context.fillStyle = item.color;
          for (const [cx, cy] of [
            [item.x1, item.y1],
            [item.x2, item.y2],
          ] as const) {
            context.beginPath();
            context.arc(cx, cy, 3, 0, Math.PI * 2);
            context.fill();
          }

          if (item.label) {
            context.textAlign = "left";
            context.textBaseline = "bottom";
            context.fillText(
              item.label,
              (item.x1 + item.x2) * 0.5 + 4,
              (item.y1 + item.y2) * 0.5 - 4
            );
          }
        } else if (item.kind === "box") {
          context.fillStyle = hexToRgba(item.color, 0.14);
          context.fillRect(item.left, item.top, item.width, item.height);
          context.strokeStyle = item.color;
          context.lineWidth = 1;
          context.setLineDash([]);
          context.strokeRect(item.left, item.top, item.width, item.height);

          if (item.label) {
            context.fillStyle = item.color;
            context.textAlign = "left";
            context.textBaseline = "top";
            context.fillText(item.label, item.left + 6, item.top + 4);
          }
        } else {
          // TradingView-style Long / Short Position Tool
          const profitTop = Math.min(item.yEntry, item.yTp);
          const profitHeight = Math.max(1, Math.abs(item.yTp - item.yEntry));
          context.fillStyle = "rgba(38, 166, 154, 0.2)";
          context.fillRect(item.left, profitTop, item.width, profitHeight);
          context.strokeStyle = "rgba(38, 166, 154, 0.75)";
          context.lineWidth = 1;
          context.strokeRect(item.left, profitTop, item.width, profitHeight);

          const lossTop = Math.min(item.yEntry, item.ySl);
          const lossHeight = Math.max(1, Math.abs(item.ySl - item.yEntry));
          context.fillStyle = "rgba(239, 83, 80, 0.2)";
          context.fillRect(item.left, lossTop, item.width, lossHeight);
          context.strokeStyle = "rgba(239, 83, 80, 0.75)";
          context.lineWidth = 1;
          context.strokeRect(item.left, lossTop, item.width, lossHeight);

          // Entry divider line
          context.strokeStyle = item.color;
          context.lineWidth = 1.5;
          context.beginPath();
          context.moveTo(item.left, item.yEntry);
          context.lineTo(item.left + item.width, item.yEntry);
          context.stroke();

          // R:R badge pill
          const textWidth = context.measureText(item.badge).width;
          const pillW = textWidth + 10;
          const pillH = 16;
          const pillX = item.left + 4;
          const pillY =
            item.posKind === "long_position"
              ? item.yTp - pillH - 2
              : item.yTp + 2;
          context.fillStyle = "rgba(19, 23, 34, 0.9)";
          context.fillRect(pillX, pillY, pillW, pillH);
          context.strokeStyle = item.color;
          context.lineWidth = 1;
          context.strokeRect(pillX, pillY, pillW, pillH);
          context.fillStyle = "#ffffff";
          context.textAlign = "left";
          context.textBaseline = "middle";
          context.fillText(item.badge, pillX + 5, pillY + pillH * 0.5);
        }

        // Draw circular control handles when selected
        for (const h of item.handles) {
          context.fillStyle = "#ffffff";
          context.strokeStyle = item.color;
          context.lineWidth = 1.5;
          context.beginPath();
          context.arc(h.x, h.y, 4.5, 0, Math.PI * 2);
          context.fill();
          context.stroke();
        }
      }

      context.restore();
    });
  }
}

class ManualDrawingsPaneView implements IPrimitivePaneView {
  private readonly primitive: ManualDrawingsPrimitive;

  constructor(primitive: ManualDrawingsPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer {
    return new ManualDrawingsRenderer(this.primitive.computeGeometry());
  }
}

export class ManualDrawingsPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: ManualDrawingsPaneView[];
  private drawings: readonly ManualDrawing[] = [];
  private draft: ManualDrawing | null = null;
  private selectedId: string | null = null;
  private timeframe: Timeframe = "1h";
  private lastCandleTime = 0;
  private lastLogicalIndex: number | null = null;

  constructor() {
    this.paneViewsList = [new ManualDrawingsPaneView(this)];
  }

  attached(param: SeriesAttachedParameter): void {
    this.attachedParam = param;
  }

  detached(): void {
    this.attachedParam = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.paneViewsList;
  }

  setState(input: {
    readonly drawings: readonly ManualDrawing[];
    readonly draft: ManualDrawing | null;
    readonly selectedId: string | null;
    readonly timeframe: Timeframe;
    readonly lastCandleTime: number;
    readonly lastLogicalIndex: number | null;
  }): void {
    this.drawings = input.drawings;
    this.draft = input.draft;
    this.selectedId = input.selectedId;
    this.timeframe = input.timeframe;
    this.lastCandleTime = input.lastCandleTime;
    this.lastLogicalIndex = input.lastLogicalIndex;
    this.attachedParam?.requestUpdate();
  }

  createMapper(): HitTestCoordMapper | null {
    if (!this.attachedParam) return null;
    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const mediaWidth = timeScale.width();
    if (mediaWidth <= 0) return null;
    const barSec = TIMEFRAME_SECONDS[this.timeframe];

    const timeToX = (timeSec: number): number | null => {
      const exact = timeScale.timeToCoordinate(timeSec as UTCTimestamp);
      if (exact !== null) return exact;
      if (
        this.lastCandleTime > 0 &&
        this.lastLogicalIndex !== null &&
        barSec > 0
      ) {
        const logicalOffset = (timeSec - this.lastCandleTime) / barSec;
        const coord = timeScale.logicalToCoordinate(
          (this.lastLogicalIndex + logicalOffset) as Logical
        );
        return coord;
      }
      return null;
    };

    const priceToY = (price: number): number | null =>
      series.priceToCoordinate(price);

    return { timeToX, priceToY, mediaWidth };
  }

  computeGeometry(): RenderedDrawingGeo[] {
    const mapper = this.createMapper();
    if (!mapper) return [];

    const all: ManualDrawing[] = [...this.drawings];
    if (this.draft) all.push(this.draft);

    const out: RenderedDrawingGeo[] = [];

    for (const d of all) {
      const isSelected = d.id === this.selectedId;
      const handles =
        isSelected && !d.locked ? getDrawingHandles(d, mapper) : [];
      const p = d.payload;

      if (p.kind === "hline") {
        const y = mapper.priceToY(p.price);
        if (y === null) continue;
        const label = d.label
          ? `${d.label} (${fmtPriceLabel(p.price)})`
          : fmtPriceLabel(p.price);
        out.push({
          kind: "hline",
          y,
          color: d.color,
          label,
          handles,
        });
      } else if (p.kind === "trendline") {
        const x1 = mapper.timeToX(p.p1.time);
        const y1 = mapper.priceToY(p.p1.price);
        const x2 = mapper.timeToX(p.p2.time);
        const y2 = mapper.priceToY(p.p2.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
        let rayX2 = x2;
        let rayY2 = y2;
        if (p.extendRight && Math.abs(x2 - x1) > 1e-6 && mapper.mediaWidth > x2) {
          const slope = (y2 - y1) / (x2 - x1);
          rayX2 = mapper.mediaWidth;
          rayY2 = y1 + slope * (rayX2 - x1);
        }
        out.push({
          kind: "trendline",
          x1,
          y1,
          x2,
          y2,
          rayX2,
          rayY2,
          color: d.color,
          label: d.label,
          handles,
        });
      } else if (p.kind === "box") {
        const x1 = mapper.timeToX(p.p1.time);
        const y1 = mapper.priceToY(p.p1.price);
        const x2 = mapper.timeToX(p.p2.time);
        const y2 = mapper.priceToY(p.p2.price);
        if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
        const left = Math.min(x1, x2);
        const top = Math.min(y1, y2);
        const width = Math.max(2, Math.abs(x2 - x1));
        const height = Math.max(2, Math.abs(y2 - y1));
        out.push({
          kind: "box",
          left,
          top,
          width,
          height,
          color: d.color,
          label: d.label,
          handles,
        });
      } else {
        const x1 = mapper.timeToX(p.startTime);
        const x2 = mapper.timeToX(p.endTime);
        const yEntry = mapper.priceToY(p.entry);
        const ySl = mapper.priceToY(p.stopLoss);
        const yTp = mapper.priceToY(p.takeProfit);
        if (
          x1 === null ||
          x2 === null ||
          yEntry === null ||
          ySl === null ||
          yTp === null
        ) {
          continue;
        }
        const left = Math.min(x1, x2);
        const width = Math.max(24, Math.abs(x2 - x1));
        const metrics = computePositionMetrics(
          p.kind,
          p.entry,
          p.stopLoss,
          p.takeProfit
        );
        const tag = p.kind === "long_position" ? "LONG" : "SHORT";
        const badgeCore = metrics.valid
          ? `${tag} · R:R ${metrics.rr.toFixed(2)} · Risk ${metrics.riskPct.toFixed(2)}% / Reward ${metrics.rewardPct.toFixed(2)}%`
          : `${tag} · Invalid SL/TP`;
        const badge = d.label ? `${d.label} | ${badgeCore}` : badgeCore;
        out.push({
          kind: "position",
          posKind: p.kind,
          left,
          width,
          yEntry,
          ySl,
          yTp,
          color: d.color,
          badge,
          handles,
        });
      }
    }

    return out;
  }
}
