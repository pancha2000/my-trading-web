import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { LiquidityLevel } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface LiqLine {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly color: string;
  readonly dashed: boolean;
  readonly label: string;
}

class LiquidityRenderer implements IPrimitivePaneRenderer {
  private readonly lines: readonly LiqLine[];

  constructor(lines: readonly LiqLine[]) {
    this.lines = lines;
  }

  draw(target: CanvasTarget): void {
    if (this.lines.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textAlign = "right";
      context.textBaseline = "middle";

      const usedLabelYs: number[] = [];

      for (const line of this.lines) {
        const left = Math.max(0, Math.min(line.x1, line.x2));
        const right = Math.min(mediaSize.width, Math.max(line.x1, line.x2));
        if (right - left <= 1) continue;

        const y = Math.round(line.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        context.beginPath();
        context.strokeStyle = line.color;
        context.lineWidth = 1;
        context.setLineDash(line.dashed ? [5, 4] : [2, 2]);
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();

        // Skip colliding right-edge labels when two levels sit on nearly identical y
        if (
          right - left > 32 &&
          !usedLabelYs.some((prevY) => Math.abs(prevY - y) < 12)
        ) {
          usedLabelYs.push(y);
          const metrics = context.measureText(line.label);
          const boxW = metrics.width + 6;
          const boxH = 12;
          const labelY = Math.max(8, Math.min(mediaSize.height - 8, y));

          context.fillStyle = "rgba(19, 23, 34, 0.85)";
          context.fillRect(right - boxW - 2, labelY - boxH / 2, boxW, boxH);

          context.fillStyle = line.color;
          context.fillText(line.label, right - 5, labelY);
        }
      }

      context.restore();
    });
  }
}

class LiquidityPaneView implements IPrimitivePaneView {
  private readonly primitive: LiquidityPrimitive;

  constructor(primitive: LiquidityPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const lines = this.primitive.computeLines();
    if (lines.length === 0) return null;
    return new LiquidityRenderer(lines);
  }
}

export interface LiquidityRenderConfig {
  readonly levels: readonly LiquidityLevel[];
  readonly eqhColor: string;
  readonly eqlColor: string;
  readonly pdColor: string;
}

export class LiquidityPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: LiquidityRenderConfig = {
    levels: [],
    eqhColor: "#ef5350",
    eqlColor: "#26a69a",
    pdColor: "#9598a1",
  };

  constructor() {
    this.paneViewsList = [new LiquidityPaneView(this)];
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

  setLevels(next: LiquidityRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeLines(): LiqLine[] {
    if (!this.attachedParam || this.config.levels.length === 0) return [];

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return [];

    const visibleRange = timeScale.getVisibleRange();
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;

    const lines: LiqLine[] = [];
    for (const lvl of this.config.levels) {
      if (lvl.status === "consumed" || lvl.status === "expired") continue;
      if (lastVisible !== undefined && lvl.startTime > lastVisible) continue;

      const y = series.priceToCoordinate(lvl.price);
      if (y === null) continue;

      const coord1 = timeScale.timeToCoordinate(lvl.startTime as UTCTimestamp);
      const x1: number = coord1 !== null ? coord1 : 0;

      const isEq = lvl.kind === "EQH" || lvl.kind === "EQL";
      const color = isEq
        ? lvl.kind === "EQH"
          ? this.config.eqhColor
          : this.config.eqlColor
        : this.config.pdColor;

      const label = lvl.status === "swept" ? `${lvl.kind} (swept)` : lvl.kind;

      lines.push({
        x1,
        x2: chartWidth,
        y,
        color,
        dashed: isEq,
        label,
      });
    }

    return lines;
  }
}
