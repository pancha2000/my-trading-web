import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { SrZone } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface ZoneBox {
  readonly x1: number;
  readonly x2: number;
  readonly yTop: number;
  readonly yBottom: number;
  readonly yMid: number | null;
  readonly fillColor: string;
  readonly borderColor: string;
  readonly midColor: string;
  readonly labelColor: string;
  readonly label: string;
}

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

class SrZonesRenderer implements IPrimitivePaneRenderer {
  private readonly boxes: readonly ZoneBox[];

  constructor(boxes: readonly ZoneBox[]) {
    this.boxes = boxes;
  }

  draw(target: CanvasTarget): void {
    if (this.boxes.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";

      const placedLabelYs: number[] = [];

      for (const box of this.boxes) {
        const x = Math.max(0, Math.min(box.x1, mediaSize.width));
        const right = Math.min(mediaSize.width, box.x2);
        const width = right - x;
        if (width <= 1) continue;

        const top = Math.min(box.yTop, box.yBottom);
        const bottom = Math.max(box.yTop, box.yBottom);
        const height = Math.max(2, bottom - top);

        context.fillStyle = box.fillColor;
        context.fillRect(x, top, width, height);

        // Crisp 1px top and bottom borders
        context.strokeStyle = box.borderColor;
        context.lineWidth = 1;
        context.setLineDash([]);
        context.beginPath();
        context.moveTo(x, top + 0.5);
        context.lineTo(right, top + 0.5);
        context.moveTo(x, top + height - 0.5);
        context.lineTo(right, top + height - 0.5);
        context.stroke();

        // Light dashed horizontal midline
        if (box.yMid !== null && height >= 6) {
          context.strokeStyle = box.midColor;
          context.setLineDash([4, 4]);
          context.beginPath();
          context.moveTo(x, box.yMid + 0.5);
          context.lineTo(right, box.yMid + 0.5);
          context.stroke();
          context.setLineDash([]);
        }

        if (width > 56) {
          const baseY = Math.max(
            8,
            Math.min(mediaSize.height - 8, box.yMid ?? top + height / 2)
          );
          const candidateOffsets = [0, -12, 12];
          let chosenY: number | null = null;
          for (const offset of candidateOffsets) {
            const candidateY = baseY + offset;
            if (candidateY < 8 || candidateY > mediaSize.height - 8) continue;
            const overlaps = placedLabelYs.some(
              (prevY) => Math.abs(prevY - candidateY) < 12
            );
            if (!overlaps) {
              chosenY = candidateY;
              break;
            }
          }
          if (chosenY !== null) {
            placedLabelYs.push(chosenY);
            context.fillStyle = box.labelColor;
            context.textAlign = "right";
            context.fillText(box.label, right - 6, chosenY);
          }
        }
      }

      context.restore();
    });
  }
}

class SrZonesPaneView implements IPrimitivePaneView {
  private readonly primitive: SrZonesPrimitive;

  constructor(primitive: SrZonesPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const boxes = this.primitive.computeBoxes();
    if (boxes.length === 0) return null;
    return new SrZonesRenderer(boxes);
  }
}

export interface SrZonesRenderConfig {
  readonly zones: readonly SrZone[];
  readonly supportColor: string;
  readonly resistanceColor: string;
}

export class SrZonesPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: SrZonesRenderConfig = {
    zones: [],
    supportColor: "#26a69a",
    resistanceColor: "#ef5350",
  };

  constructor() {
    this.paneViewsList = [new SrZonesPaneView(this)];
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

  setZones(next: SrZonesRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeBoxes(): ZoneBox[] {
    if (!this.attachedParam || this.config.zones.length === 0) return [];

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return [];

    const visibleRange = timeScale.getVisibleRange();
    const firstVisibleTime =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : undefined;

    const boxes: ZoneBox[] = [];
    for (const z of this.config.zones) {
      const yTop = series.priceToCoordinate(z.high);
      const yBottom = series.priceToCoordinate(z.low);
      if (yTop === null || yBottom === null) continue;
      const yMid = series.priceToCoordinate(z.mid);

      const coord = timeScale.timeToCoordinate(z.startTime as UTCTimestamp);
      let x1: number;
      if (coord === null) {
        if (firstVisibleTime !== undefined && z.startTime > firstVisibleTime) {
          // Zone starts to the right of visible range
          continue;
        }
        x1 = 0;
      } else {
        x1 = coord;
      }

      const baseHex =
        z.role === "support"
          ? this.config.supportColor
          : this.config.resistanceColor;
      const baseTitle = z.role === "support" ? "BUY ZONE" : "SELL ZONE";
      const flipPart = z.flipCount >= 1 ? " · FLIP" : "";

      boxes.push({
        x1,
        x2: chartWidth,
        yTop,
        yBottom,
        yMid,
        fillColor: hexToRgba(baseHex, 0.12),
        borderColor: hexToRgba(baseHex, 0.55),
        midColor: hexToRgba(baseHex, 0.35),
        labelColor: hexToRgba(baseHex, 0.95),
        label: `${baseTitle}${flipPart} (${String(z.strength)})`,
      });
    }

    return boxes;
  }
}
