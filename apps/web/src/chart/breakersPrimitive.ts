import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { BreakerBlock, HtfBreakerItem } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface BreakerBox {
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
  if (clean.length !== 6) return `rgba(171, 71, 188, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(171, 71, 188, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

class BreakersRenderer implements IPrimitivePaneRenderer {
  private readonly boxes: readonly BreakerBox[];

  constructor(boxes: readonly BreakerBox[]) {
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

        if (width > 42 && height >= 11) {
          context.fillStyle = box.labelColor;
          context.fillText(box.label, right - 5, top + height / 2);
        }
      }

      context.restore();
    });
  }
}

class BreakersPaneView implements IPrimitivePaneView {
  private readonly primitive: BreakersPrimitive;

  constructor(primitive: BreakersPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const boxes = this.primitive.computeBoxes();
    if (boxes.length === 0) return null;
    return new BreakersRenderer(boxes);
  }
}

export interface BreakersRenderConfig {
  readonly breakers: readonly BreakerBlock[];
  readonly htfBreakers?: readonly HtfBreakerItem[];
  readonly bullishColor: string;
  readonly bearishColor: string;
}

export class BreakersPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: BreakersRenderConfig = {
    breakers: [],
    bullishColor: "#4caf50",
    bearishColor: "#ab47bc",
  };

  constructor() {
    this.paneViewsList = [new BreakersPaneView(this)];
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

  setBreakers(next: BreakersRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeBoxes(): BreakerBox[] {
    const htfList = this.config.htfBreakers ?? [];
    if (
      !this.attachedParam ||
      (this.config.breakers.length === 0 && htfList.length === 0)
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

    const boxes: BreakerBox[] = [];
    const appendBreaker = (b: BreakerBlock, htfTag: string | null): void => {
      const yTop = series.priceToCoordinate(b.high);
      const yBottom = series.priceToCoordinate(b.low);
      if (yTop === null || yBottom === null) return;

      const endTime = b.invalidatedAt;
      if (
        (lastVisible !== undefined && b.startTime > lastVisible) ||
        (firstVisible !== undefined &&
          endTime !== undefined &&
          endTime < firstVisible)
      ) {
        return;
      }

      const coord1 = timeScale.timeToCoordinate(b.startTime as UTCTimestamp);
      const x1: number = coord1 !== null ? coord1 : 0;

      let x2: number = chartWidth;
      if (endTime !== undefined) {
        const coord2 = timeScale.timeToCoordinate(endTime as UTCTimestamp);
        x2 = coord2 !== null ? coord2 : chartWidth;
      }

      const baseHex =
        b.direction === "bullish"
          ? this.config.bullishColor
          : this.config.bearishColor;

      const isHtf = htfTag !== null;
      const isWeak = b.quality === "weak";
      const isInv = b.status === "invalidated";
      const baseLabel = b.scope === "internal" ? "iBreaker" : "Breaker";
      const prefix = isHtf ? `${htfTag} ${baseLabel}` : baseLabel;
      const suffix =
        b.testCount > 0
          ? ` ×${String(b.testCount)}`
          : isWeak
            ? " (w)"
            : "";

      boxes.push({
        x1,
        x2,
        yTop,
        yBottom,
        fillColor: hexToRgba(
          baseHex,
          isInv
            ? 0.04
            : isHtf
              ? isWeak
                ? 0.05
                : 0.08
              : isWeak
                ? 0.1
                : 0.18
        ),
        borderColor: hexToRgba(
          baseHex,
          isInv ? 0.25 : isHtf ? 0.48 : isWeak ? 0.45 : 0.72
        ),
        labelColor: hexToRgba(baseHex, isInv ? 0.5 : 0.9),
        dashed: isHtf || isWeak || b.scope === "internal",
        label: `${prefix}${suffix}`,
      });
    };

    for (const hb of htfList) {
      appendBreaker(hb, hb.htf);
    }
    for (const b of this.config.breakers) {
      appendBreaker(b, null);
    }

    return boxes;
  }
}
