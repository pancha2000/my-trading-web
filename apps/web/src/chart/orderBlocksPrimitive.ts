import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { HtfOrderBlockItem, OrderBlock } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface ObBox {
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
  if (clean.length !== 6) return `rgba(41, 98, 255, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(41, 98, 255, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

class OrderBlocksRenderer implements IPrimitivePaneRenderer {
  private readonly boxes: readonly ObBox[];

  constructor(boxes: readonly ObBox[]) {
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
        context.setLineDash(box.dashed ? [4, 2] : []);
        context.strokeRect(
          left + 0.5,
          top + 0.5,
          width - 1,
          Math.max(1, height - 1)
        );

        if (width > 36 && height >= 11) {
          context.fillStyle = box.labelColor;
          context.fillText(box.label, right - 5, top + height / 2);
        }
      }

      context.restore();
    });
  }
}

class OrderBlocksPaneView implements IPrimitivePaneView {
  private readonly primitive: OrderBlocksPrimitive;

  constructor(primitive: OrderBlocksPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const boxes = this.primitive.computeBoxes();
    if (boxes.length === 0) return null;
    return new OrderBlocksRenderer(boxes);
  }
}

export interface OrderBlocksRenderConfig {
  readonly orderBlocks: readonly OrderBlock[];
  readonly htfOrderBlocks?: readonly HtfOrderBlockItem[];
  readonly bullishColor: string;
  readonly bearishColor: string;
}

export class OrderBlocksPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: OrderBlocksRenderConfig = {
    orderBlocks: [],
    bullishColor: "#2962ff",
    bearishColor: "#f7525f",
  };

  constructor() {
    this.paneViewsList = [new OrderBlocksPaneView(this)];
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

  setOrderBlocks(next: OrderBlocksRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeBoxes(): ObBox[] {
    const htfList = this.config.htfOrderBlocks ?? [];
    if (
      !this.attachedParam ||
      (this.config.orderBlocks.length === 0 && htfList.length === 0)
    ) {
      return [];
    }

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return [];

    const visibleRange = timeScale.getVisibleRange();
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;

    const boxes: ObBox[] = [];
    const appendOb = (ob: OrderBlock, htfTag: string | null): void => {
      if (ob.status === "invalidated") return;
      if (lastVisible !== undefined && ob.startTime > lastVisible) return;

      const yTop = series.priceToCoordinate(ob.high);
      const yBottom = series.priceToCoordinate(ob.low);
      if (yTop === null || yBottom === null) return;

      const coord1 = timeScale.timeToCoordinate(ob.startTime as UTCTimestamp);
      const x1: number = coord1 !== null ? coord1 : 0;

      const baseHex =
        ob.direction === "bullish"
          ? this.config.bullishColor
          : this.config.bearishColor;

      const isHtf = htfTag !== null;
      const isWeak = ob.quality === "weak";
      const baseTag = ob.scope === "internal" ? "iOB" : "OB";
      const prefix = isHtf ? `${htfTag} ${baseTag}` : baseTag;
      const suffix =
        ob.testCount > 0
          ? ` ×${String(ob.testCount)}`
          : isWeak
            ? " (w)"
            : "";

      boxes.push({
        x1,
        x2: chartWidth,
        yTop,
        yBottom,
        fillColor: hexToRgba(
          baseHex,
          isHtf ? (isWeak ? 0.05 : 0.08) : isWeak ? 0.1 : 0.2
        ),
        borderColor: hexToRgba(
          baseHex,
          isHtf ? (isWeak ? 0.35 : 0.52) : isWeak ? 0.45 : 0.75
        ),
        labelColor: hexToRgba(
          baseHex,
          isHtf ? 0.85 : isWeak ? 0.75 : 0.95
        ),
        dashed: isHtf || isWeak || ob.scope === "internal",
        label: `${prefix}${suffix}`,
      });
    };

    for (const hob of htfList) {
      appendOb(hob, hob.htf);
    }
    for (const ob of this.config.orderBlocks) {
      appendOb(ob, null);
    }

    return boxes;
  }
}
