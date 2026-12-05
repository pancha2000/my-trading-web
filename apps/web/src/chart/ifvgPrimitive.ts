import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { HtfIfvgItem, IfvgZone } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface IfvgBox {
  readonly x1: number;
  readonly x2: number;
  readonly yTop: number;
  readonly yBottom: number;
  readonly fillColor: string;
  readonly borderColor: string;
  readonly labelColor: string;
  readonly dashed: boolean;
  readonly label: string;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(0, 188, 212, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(0, 188, 212, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

class IfvgRenderer implements IPrimitivePaneRenderer {
  private readonly boxes: readonly IfvgBox[];

  constructor(boxes: readonly IfvgBox[]) {
    this.boxes = boxes;
  }

  draw(target: CanvasTarget): void {
    if (this.boxes.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 9px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";
      context.textAlign = "right";

      for (const box of this.boxes) {
        const left = Math.max(0, Math.min(box.x1, box.x2));
        const right = Math.min(mediaSize.width, Math.max(box.x1, box.x2));
        const width = right - left;
        if (width <= 1) continue;

        const top = Math.min(box.yTop, box.yBottom);
        const height = Math.max(2, Math.abs(box.yBottom - box.yTop));

        context.fillStyle = box.fillColor;
        context.fillRect(left, top, width, height);

        context.strokeStyle = box.borderColor;
        context.lineWidth = 1;
        context.setLineDash(box.dashed ? [5, 3] : []);
        context.strokeRect(
          left + 0.5,
          top + 0.5,
          width - 1,
          Math.max(1, height - 1)
        );

        if (width > 36 && height >= 11) {
          context.fillStyle = box.labelColor;
          context.fillText(box.label, right - 4, top + height / 2);
        }
      }

      context.restore();
    });
  }
}

class IfvgPaneView implements IPrimitivePaneView {
  private readonly primitive: IfvgPrimitive;

  constructor(primitive: IfvgPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const boxes = this.primitive.computeBoxes();
    if (boxes.length === 0) return null;
    return new IfvgRenderer(boxes);
  }
}

export interface IfvgRenderConfig {
  readonly ifvgs: readonly IfvgZone[];
  readonly htfIfvgs?: readonly HtfIfvgItem[];
  readonly bullishColor: string;
  readonly bearishColor: string;
}

export class IfvgPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: IfvgRenderConfig = {
    ifvgs: [],
    bullishColor: "#00bcd4",
    bearishColor: "#ff7043",
  };

  constructor() {
    this.paneViewsList = [new IfvgPaneView(this)];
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

  setIfvgs(next: IfvgRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeBoxes(): IfvgBox[] {
    const htfList = this.config.htfIfvgs ?? [];
    if (
      !this.attachedParam ||
      (this.config.ifvgs.length === 0 && htfList.length === 0)
    ) {
      return [];
    }

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return [];

    const visibleRange = timeScale.getVisibleRange();
    const firstVisible =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : undefined;
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;

    const boxes: IfvgBox[] = [];
    const appendBox = (z: IfvgZone, htfTag: string | null): void => {
      const yTop = series.priceToCoordinate(z.high);
      const yBottom = series.priceToCoordinate(z.low);
      if (yTop === null || yBottom === null) return;

      const endTime = z.invalidatedAt;
      if (
        (lastVisible !== undefined && z.startTime > lastVisible) ||
        (firstVisible !== undefined &&
          endTime !== undefined &&
          endTime < firstVisible)
      ) {
        return;
      }

      const coord1 = timeScale.timeToCoordinate(z.startTime as UTCTimestamp);
      const x1: number = coord1 !== null ? coord1 : 0;

      let x2: number = chartWidth;
      if (endTime !== undefined) {
        const coord2 = timeScale.timeToCoordinate(endTime as UTCTimestamp);
        x2 = coord2 !== null ? coord2 : chartWidth;
      }

      const baseHex =
        z.direction === "bullish"
          ? this.config.bullishColor
          : this.config.bearishColor;

      const isHtf = htfTag !== null;
      const isInv = z.status === "invalidated";
      const fillAlpha = isHtf
        ? isInv
          ? 0.03
          : 0.07
        : isInv
          ? 0.05
          : z.status === "tested"
            ? 0.14
            : 0.18;

      const tag = isHtf ? `${htfTag} IFVG` : "IFVG";
      const suffix = z.testCount > 0 ? ` ×${String(z.testCount)}` : "";

      boxes.push({
        x1,
        x2,
        yTop,
        yBottom,
        fillColor: hexToRgba(baseHex, fillAlpha),
        borderColor: hexToRgba(
          baseHex,
          isInv ? 0.25 : isHtf ? 0.45 : 0.65
        ),
        labelColor: hexToRgba(baseHex, isInv ? 0.5 : 0.9),
        dashed: isHtf || z.status !== "open",
        label: `${tag}${suffix}`,
      });
    };

    for (const hz of htfList) {
      appendBox(hz, hz.htf);
    }
    for (const z of this.config.ifvgs) {
      appendBox(z, null);
    }

    return boxes;
  }
}
