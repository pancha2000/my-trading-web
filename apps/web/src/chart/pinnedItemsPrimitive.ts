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
  type EvaluatedPinnedItem,
} from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface PinnedBandGeo {
  readonly shape: "band";
  readonly x1: number;
  readonly x2: number;
  readonly yTop: number;
  readonly yBottom: number;
  readonly fillColor: string;
  readonly borderColor: string;
  readonly labelColor: string;
  readonly broken: boolean;
  readonly label: string;
}

interface PinnedRayGeo {
  readonly shape: "ray";
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly color: string;
  readonly broken: boolean;
  readonly label: string;
}

type PinnedGeo = PinnedBandGeo | PinnedRayGeo;

function colorForDirection(
  dir: EvaluatedPinnedItem["direction"],
  broken: boolean
): { readonly fill: string; readonly line: string; readonly text: string } {
  const lineAlpha = broken ? 0.42 : 0.92;
  const fillAlpha = broken ? 0.05 : 0.14;
  if (dir === "bullish") {
    return {
      fill: `rgba(38, 166, 154, ${String(fillAlpha)})`,
      line: `rgba(38, 166, 154, ${String(lineAlpha)})`,
      text: `rgba(77, 208, 193, ${String(lineAlpha)})`,
    };
  }
  if (dir === "bearish") {
    return {
      fill: `rgba(239, 83, 80, ${String(fillAlpha)})`,
      line: `rgba(239, 83, 80, ${String(lineAlpha)})`,
      text: `rgba(255, 138, 128, ${String(lineAlpha)})`,
    };
  }
  return {
    fill: `rgba(247, 166, 0, ${String(fillAlpha)})`,
    line: `rgba(247, 166, 0, ${String(lineAlpha)})`,
    text: `rgba(255, 202, 40, ${String(lineAlpha)})`,
  };
}

class PinnedItemsRenderer implements IPrimitivePaneRenderer {
  private readonly items: readonly PinnedGeo[];

  constructor(items: readonly PinnedGeo[]) {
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
        if (item.shape === "band") {
          const left = Math.max(0, Math.min(item.x1, mediaSize.width));
          const right = Math.min(mediaSize.width, item.x2);
          const w = right - left;
          if (w <= 1) continue;

          const top = Math.min(item.yTop, item.yBottom);
          const bottom = Math.max(item.yTop, item.yBottom);
          const h = Math.max(2, bottom - top);

          context.fillStyle = item.fillColor;
          context.fillRect(left, top, w, h);

          context.strokeStyle = item.borderColor;
          context.lineWidth = 1.25;
          context.setLineDash(item.broken ? [4, 4] : [6, 3]);
          context.beginPath();
          context.moveTo(left, top + 0.5);
          context.lineTo(right, top + 0.5);
          context.moveTo(left, top + h - 0.5);
          context.lineTo(right, top + h - 0.5);
          context.stroke();
          context.setLineDash([]);

          if (w > 48) {
            const labelY = Math.max(8, Math.min(mediaSize.height - 8, top + h / 2));
            if (!placedYs.some((py) => Math.abs(py - labelY) < 12)) {
              placedYs.push(labelY);
              context.fillStyle = item.labelColor;
              context.fillText(item.label, right - 6, labelY);
            }
          }
        } else {
          context.strokeStyle = item.color;
          context.lineWidth = item.broken ? 1 : 1.5;
          context.setLineDash(item.broken ? [4, 4] : [6, 2]);
          context.beginPath();
          context.moveTo(item.x1, item.y1);
          context.lineTo(item.x2, item.y2);
          context.stroke();
          context.setLineDash([]);

          const labelY = Math.max(8, Math.min(mediaSize.height - 8, item.y2 - 7));
          if (!placedYs.some((py) => Math.abs(py - labelY) < 12)) {
            placedYs.push(labelY);
            context.fillStyle = item.color;
            context.fillText(item.label, mediaSize.width - 8, labelY);
          }
        }
      }

      context.restore();
    });
  }
}

class PinnedItemsPaneView implements IPrimitivePaneView {
  private readonly primitive: PinnedItemsPrimitive;

  constructor(primitive: PinnedItemsPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const items = this.primitive.computeGeometry();
    if (items.length === 0) return null;
    return new PinnedItemsRenderer(items);
  }
}

export class PinnedItemsPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private items: readonly EvaluatedPinnedItem[] = [];
  private enabled = true;

  constructor() {
    this.paneViewsList = [new PinnedItemsPaneView(this)];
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

  setPinnedItems(
    items: readonly EvaluatedPinnedItem[],
    enabled: boolean
  ): void {
    this.items = items;
    this.enabled = enabled;
    this.attachedParam?.requestUpdate();
  }

  computeGeometry(): PinnedGeo[] {
    if (!this.attachedParam || !this.enabled || this.items.length === 0) {
      return [];
    }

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

    const out: PinnedGeo[] = [];

    for (const pin of this.items) {
      const palette = colorForDirection(pin.direction, pin.broken);
      const tfTag = pin.sourceTf === "1d" ? "1D" : pin.sourceTf;
      const badge = `📌 [${tfTag}] ${pin.label}${pin.broken ? " · BROKEN" : ""}`;

      if (pin.payload.shape === "band") {
        const yTop = series.priceToCoordinate(pin.payload.high);
        const yBottom = series.priceToCoordinate(pin.payload.low);
        if (yTop === null || yBottom === null) continue;
        const coord = timeScale.timeToCoordinate(
          pin.payload.startTime as UTCTimestamp
        );
        let x1: number;
        if (coord === null) {
          if (fromSec !== null && pin.payload.startTime > fromSec) continue;
          x1 = 0;
        } else {
          x1 = coord;
        }
        out.push({
          shape: "band",
          x1,
          x2: chartWidth,
          yTop,
          yBottom,
          fillColor: palette.fill,
          borderColor: palette.line,
          labelColor: palette.text,
          broken: pin.broken,
          label: badge,
        });
      } else if (pin.payload.shape === "line") {
        const y = series.priceToCoordinate(pin.payload.price);
        if (y === null) continue;
        const coord = timeScale.timeToCoordinate(
          pin.payload.startTime as UTCTimestamp
        );
        const x1 = coord !== null ? Math.max(0, coord) : 0;
        out.push({
          shape: "ray",
          x1,
          y1: Math.round(y) + 0.5,
          x2: chartWidth,
          y2: Math.round(y) + 0.5,
          color: palette.text,
          broken: pin.broken,
          label: badge,
        });
      } else {
        if (fromSec === null || toSec === null || toSec <= fromSec) continue;
        if (pin.payload.startTime > toSec) continue;
        const tA = Math.max(pin.payload.startTime, fromSec);
        const tB = toSec;
        const xA = timeScale.timeToCoordinate(tA as UTCTimestamp);
        const xB = timeScale.timeToCoordinate(tB);
        if (xA === null || xB === null || Math.abs(xB - xA) < 1) continue;
        const yA = series.priceToCoordinate(
          projectTrendlinePriceAtTime(pin.payload, tA)
        );
        const yB = series.priceToCoordinate(
          projectTrendlinePriceAtTime(pin.payload, tB)
        );
        if (yA === null || yB === null) continue;
        const pxSlope = (yB - yA) / (xB - xA);
        out.push({
          shape: "ray",
          x1: xA,
          y1: yA,
          x2: chartWidth,
          y2: yA + pxSlope * (chartWidth - xA),
          color: palette.text,
          broken: pin.broken,
          label: badge,
        });
      }
    }

    return out;
  }
}
