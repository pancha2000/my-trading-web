import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import {
  projectTrendlinePriceAtTime,
  type Trendline,
} from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface RenderedTrendline {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly touchPoints: readonly { readonly x: number; readonly y: number }[];
  readonly color: string;
  readonly broken: boolean;
  readonly label: string;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(247, 166, 0, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(247, 166, 0, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

class TrendlinesRenderer implements IPrimitivePaneRenderer {
  private readonly items: readonly RenderedTrendline[];

  constructor(items: readonly RenderedTrendline[]) {
    this.items = items;
  }

  draw(target: CanvasTarget): void {
    if (this.items.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";
      context.textAlign = "right";

      const placedYs: number[] = [];

      for (const item of this.items) {
        context.strokeStyle = item.color;
        context.lineWidth = item.broken ? 1 : 1.5;
        context.setLineDash(item.broken ? [5, 4] : []);
        context.beginPath();
        context.moveTo(item.x1, item.y1);
        context.lineTo(item.x2, item.y2);
        context.stroke();
        context.setLineDash([]);

        if (!item.broken) {
          context.fillStyle = item.color;
          for (const pt of item.touchPoints) {
            context.beginPath();
            context.arc(pt.x, pt.y, 2.5, 0, Math.PI * 2);
            context.fill();
          }
        }

        const labelY = Math.max(8, Math.min(mediaSize.height - 8, item.y2 - 7));
        if (!placedYs.some((prev) => Math.abs(prev - labelY) < 12)) {
          placedYs.push(labelY);
          context.fillStyle = item.color;
          context.fillText(item.label, mediaSize.width - 8, labelY);
        }
      }

      context.restore();
    });
  }
}

class TrendlinesPaneView implements IPrimitivePaneView {
  private readonly primitive: TrendlinesPrimitive;

  constructor(primitive: TrendlinesPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const items = this.primitive.computeGeometry();
    if (items.length === 0) return null;
    return new TrendlinesRenderer(items);
  }
}

export interface TrendlinesRenderConfig {
  readonly lines: readonly Trendline[];
  readonly supportColor: string;
  readonly resistanceColor: string;
}

export class TrendlinesPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: TrendlinesRenderConfig = {
    lines: [],
    supportColor: "#f7a600",
    resistanceColor: "#ef5350",
  };

  constructor() {
    this.paneViewsList = [new TrendlinesPaneView(this)];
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

  setTrendlines(next: TrendlinesRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeGeometry(): RenderedTrendline[] {
    if (!this.attachedParam || this.config.lines.length === 0) return [];
    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return [];

    const visibleRange = timeScale.getVisibleRange();
    const fromSec =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : null;
    const toSec =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : null;
    if (fromSec === null || toSec === null || toSec <= fromSec) return [];

    const out: RenderedTrendline[] = [];

    for (const line of this.config.lines) {
      if (line.startTime > toSec) continue;
      const tA = Math.max(line.startTime, fromSec);
      const tB = toSec;
      const xA = timeScale.timeToCoordinate(tA as UTCTimestamp);
      const xB = timeScale.timeToCoordinate(tB);
      if (xA === null || xB === null || Math.abs(xB - xA) < 1) continue;

      const yA = series.priceToCoordinate(projectTrendlinePriceAtTime(line, tA));
      const yB = series.priceToCoordinate(projectTrendlinePriceAtTime(line, tB));
      if (yA === null || yB === null) continue;

      const pxSlope = (yB - yA) / (xB - xA);
      const xEnd = chartWidth;
      const yEnd = yA + pxSlope * (xEnd - xA);

      const touchPoints: { x: number; y: number }[] = [];
      for (const tt of line.touchTimes) {
        if (tt < fromSec || tt > toSec) continue;
        const tx = timeScale.timeToCoordinate(tt as UTCTimestamp);
        const ty = series.priceToCoordinate(
          projectTrendlinePriceAtTime(line, tt)
        );
        if (tx !== null && ty !== null) {
          touchPoints.push({ x: tx, y: ty });
        }
      }

      const baseColor =
        line.side === "support"
          ? this.config.supportColor
          : this.config.resistanceColor;
      const broken = line.status === "broken";
      const tag = line.side === "support" ? "TL SUP" : "TL RES";
      const label = `${tag} (${String(line.touchCount)})${broken ? " · BRK" : ""}`;

      out.push({
        x1: xA,
        y1: yA,
        x2: xEnd,
        y2: yEnd,
        touchPoints,
        color: hexToRgba(baseColor, broken ? 0.45 : 0.92),
        broken,
        label,
      });
    }

    return out;
  }
}
