import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { StructureBreak } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface BreakLineSegment {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly color: string;
  readonly dashed: boolean;
  readonly label: string;
  readonly isBullish: boolean;
}

class StructureBreaksRenderer implements IPrimitivePaneRenderer {
  private readonly segments: readonly BreakLineSegment[];
  private readonly showLabels: boolean;

  constructor(segments: readonly BreakLineSegment[], showLabels: boolean) {
    this.segments = segments;
    this.showLabels = showLabels;
  }

  draw(target: CanvasTarget): void {
    if (this.segments.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";

      for (const seg of this.segments) {
        const left = Math.max(0, Math.min(seg.x1, seg.x2));
        const right = Math.min(mediaSize.width, Math.max(seg.x1, seg.x2));
        const width = right - left;
        if (width <= 1) continue;

        const y = Math.round(seg.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        context.beginPath();
        context.strokeStyle = seg.color;
        context.lineWidth = seg.dashed ? 1 : 1.5;
        context.setLineDash(seg.dashed ? [4, 3] : []);
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();

        if (this.showLabels && width >= 26) {
          const xMid = (left + right) / 2;
          const labelY = Math.max(
            10,
            Math.min(
              mediaSize.height - 10,
              seg.isBullish ? y - 9 : y + 9
            )
          );
          const metrics = context.measureText(seg.label);
          const padX = 3;
          const boxW = metrics.width + padX * 2;
          const boxH = 12;

          context.fillStyle = "rgba(19, 23, 34, 0.85)";
          context.fillRect(xMid - boxW / 2, labelY - boxH / 2, boxW, boxH);

          context.fillStyle = seg.color;
          context.fillText(seg.label, xMid, labelY);
        }
      }

      context.restore();
    });
  }
}

class StructureBreaksPaneView implements IPrimitivePaneView {
  private readonly primitive: StructureBreaksPrimitive;

  constructor(primitive: StructureBreaksPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const { segments, showLabels } = this.primitive.computeSegments();
    if (segments.length === 0) return null;
    return new StructureBreaksRenderer(segments, showLabels);
  }
}

export interface StructureBreaksRenderConfig {
  readonly breaks: readonly StructureBreak[];
  readonly showLabels: boolean;
  readonly bullishColor: string;
  readonly bearishColor: string;
}

export class StructureBreaksPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: StructureBreaksRenderConfig = {
    breaks: [],
    showLabels: true,
    bullishColor: "#26a69a",
    bearishColor: "#ef5350",
  };

  constructor() {
    this.paneViewsList = [new StructureBreaksPaneView(this)];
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

  setBreaks(next: StructureBreaksRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeSegments(): { segments: BreakLineSegment[]; showLabels: boolean } {
    if (!this.attachedParam || this.config.breaks.length === 0) {
      return { segments: [], showLabels: this.config.showLabels };
    }

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) {
      return { segments: [], showLabels: this.config.showLabels };
    }

    const visibleRange = timeScale.getVisibleRange();
    const firstVisible =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : undefined;
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;

    const segments: BreakLineSegment[] = [];
    for (const b of this.config.breaks) {
      const y = series.priceToCoordinate(b.level);
      if (y === null) continue;

      if (
        (firstVisible !== undefined && b.breakTime < firstVisible) ||
        (lastVisible !== undefined && b.pivotTime > lastVisible)
      ) {
        continue;
      }

      const coord1 = timeScale.timeToCoordinate(b.pivotTime as UTCTimestamp);
      const coord2 = timeScale.timeToCoordinate(b.breakTime as UTCTimestamp);

      const x1: number =
        coord1 !== null
          ? coord1
          : firstVisible !== undefined && b.pivotTime < firstVisible
            ? 0
            : 0;
      const x2: number =
        coord2 !== null
          ? coord2
          : lastVisible !== undefined && b.breakTime > lastVisible
            ? chartWidth
            : chartWidth;

      const isBullish = b.direction === "bullish";
      segments.push({
        x1,
        x2,
        y,
        color: isBullish
          ? this.config.bullishColor
          : this.config.bearishColor,
        dashed: b.scope === "internal",
        label: b.type,
        isBullish,
      });
    }

    return { segments, showLabels: this.config.showLabels };
  }
}
