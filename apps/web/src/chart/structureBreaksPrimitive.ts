import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { StructureBreak, SwingScope } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface BreakLineSegment {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly color: string;
  readonly scope: SwingScope;
  readonly breakTime: number;
  readonly label: string;
  readonly isBullish: boolean;
}

interface LabelBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  const pad = 2;
  return (
    a.x1 - pad < b.x2 &&
    a.x2 + pad > b.x1 &&
    a.y1 - pad < b.y2 &&
    a.y2 + pad > b.y1
  );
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

      interface VisibleSegment {
        readonly seg: BreakLineSegment;
        readonly left: number;
        readonly right: number;
        readonly y: number;
      }

      const visible: VisibleSegment[] = [];

      // 1. Draw all horizontal lines first (major solid, internal dashed)
      for (const seg of this.segments) {
        const left = Math.max(0, Math.min(seg.x1, seg.x2));
        const right = Math.min(mediaSize.width, Math.max(seg.x1, seg.x2));
        if (right - left <= 1) continue;

        const y = Math.round(seg.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        const isInternal = seg.scope === "internal";
        context.beginPath();
        context.strokeStyle = seg.color;
        context.lineWidth = isInternal ? 1 : 1.5;
        context.setLineDash(isInternal ? [4, 3] : []);
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();

        visible.push({ seg, left, right, y });
      }

      // 2. Place labels prioritizing major scope and newer break times, offsetting/skipping overlaps
      if (this.showLabels) {
        visible.sort((a, b) => {
          if (a.seg.scope !== b.seg.scope) {
            return a.seg.scope === "major" ? -1 : 1;
          }
          return b.seg.breakTime - a.seg.breakTime;
        });

        const placed: LabelBox[] = [];
        const boxH = 12;

        for (const item of visible) {
          const width = item.right - item.left;
          if (width < 24) continue;

          const xMid = (item.left + item.right) / 2;
          const metrics = context.measureText(item.seg.label);
          const boxW = metrics.width + 6;
          const offsets = item.seg.isBullish ? [-9, -22, 9] : [9, 22, -9];

          let chosenBox: LabelBox | null = null;
          let chosenY = 0;

          for (const offset of offsets) {
            const candidateY = Math.max(
              8,
              Math.min(mediaSize.height - 8, item.y + offset)
            );
            const box: LabelBox = {
              x1: xMid - boxW / 2,
              y1: candidateY - boxH / 2,
              x2: xMid + boxW / 2,
              y2: candidateY + boxH / 2,
            };
            if (!placed.some((p) => boxesOverlap(p, box))) {
              chosenBox = box;
              chosenY = candidateY;
              break;
            }
          }

          if (!chosenBox) continue;
          placed.push(chosenBox);

          context.fillStyle = "rgba(19, 23, 34, 0.85)";
          context.fillRect(
            chosenBox.x1,
            chosenBox.y1,
            chosenBox.x2 - chosenBox.x1,
            boxH
          );

          context.fillStyle = item.seg.color;
          context.fillText(item.seg.label, xMid, chosenY);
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

      const x1: number = coord1 !== null ? coord1 : 0;
      const x2: number = coord2 !== null ? coord2 : chartWidth;

      const isBullish = b.direction === "bullish";
      const label = b.scope === "internal" ? `i${b.type}` : b.type;

      segments.push({
        x1,
        x2,
        y,
        color: isBullish
          ? this.config.bullishColor
          : this.config.bearishColor,
        scope: b.scope,
        breakTime: b.breakTime,
        label,
        isBullish,
      });
    }

    return { segments, showLabels: this.config.showLabels };
  }
}
