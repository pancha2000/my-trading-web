import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { FvgZone, HtfFvgItem } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface FvgBox {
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
  if (clean.length !== 6) return `rgba(38, 166, 154, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(38, 166, 154, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

class FvgRenderer implements IPrimitivePaneRenderer {
  private readonly boxes: readonly FvgBox[];

  constructor(boxes: readonly FvgBox[]) {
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

        if (width > 32 && height >= 11) {
          context.fillStyle = box.labelColor;
          context.fillText(box.label, right - 4, top + height / 2);
        }
      }

      context.restore();
    });
  }
}

class FvgPaneView implements IPrimitivePaneView {
  private readonly primitive: FvgPrimitive;

  constructor(primitive: FvgPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const boxes = this.primitive.computeBoxes();
    if (boxes.length === 0) return null;
    return new FvgRenderer(boxes);
  }
}

export interface FvgRenderConfig {
  readonly fvgs: readonly FvgZone[];
  readonly htfFvgs?: readonly HtfFvgItem[];
  readonly bullishColor: string;
  readonly bearishColor: string;
}

export class FvgPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: FvgRenderConfig = {
    fvgs: [],
    bullishColor: "#26a69a",
    bearishColor: "#ef5350",
  };

  constructor() {
    this.paneViewsList = [new FvgPaneView(this)];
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

  setFvgs(next: FvgRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeBoxes(): FvgBox[] {
    const htfList = this.config.htfFvgs ?? [];
    if (
      !this.attachedParam ||
      (this.config.fvgs.length === 0 && htfList.length === 0)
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

    const boxes: FvgBox[] = [];
    const appendBox = (
      f: FvgZone,
      htfTag: string | null
    ): void => {
      const yTop = series.priceToCoordinate(f.high);
      const yBottom = series.priceToCoordinate(f.low);
      if (yTop === null || yBottom === null) return;

      const endTime = f.filledAt ?? f.expiredAt;
      if (
        (lastVisible !== undefined && f.startTime > lastVisible) ||
        (firstVisible !== undefined &&
          endTime !== undefined &&
          endTime < firstVisible)
      ) {
        return;
      }

      const coord1 = timeScale.timeToCoordinate(f.startTime as UTCTimestamp);
      const x1: number = coord1 !== null ? coord1 : 0;

      let x2: number = chartWidth;
      if (endTime !== undefined) {
        const coord2 = timeScale.timeToCoordinate(endTime as UTCTimestamp);
        x2 = coord2 !== null ? coord2 : chartWidth;
      }

      const baseHex =
        f.direction === "bullish"
          ? this.config.bullishColor
          : this.config.bearishColor;

      const isHtf = htfTag !== null;
      const fillAlpha = isHtf
        ? f.status === "open"
          ? 0.08
          : f.status === "partially_mitigated"
            ? 0.05
            : 0.03
        : f.status === "open"
          ? 0.2
          : f.status === "partially_mitigated"
            ? 0.14
            : 0.07;

      boxes.push({
        x1,
        x2,
        yTop,
        yBottom,
        fillColor: hexToRgba(baseHex, fillAlpha),
        borderColor: hexToRgba(
          baseHex,
          isHtf
            ? f.status === "filled"
              ? 0.22
              : 0.48
            : f.status === "filled"
              ? 0.28
              : 0.55
        ),
        labelColor: hexToRgba(
          baseHex,
          f.status === "filled" ? 0.5 : isHtf ? 0.85 : 0.9
        ),
        dashed: isHtf || f.status !== "open",
        label: isHtf ? `${htfTag} FVG` : "FVG",
      });
    };

    // Draw HTF lighter boxes behind local FVGs
    for (const hf of htfList) {
      appendBox(hf, hf.htf);
    }
    for (const f of this.config.fvgs) {
      appendBox(f, null);
    }

    return boxes;
  }
}
