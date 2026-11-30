import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { PremiumDiscountRange } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface PdGeometry {
  readonly x1: number;
  readonly x2: number;
  readonly yHigh: number;
  readonly yEq: number;
  readonly yLow: number;
  readonly yOteTop: number;
  readonly yOteBottom: number;
  readonly showOte: boolean;
  readonly premiumColor: string;
  readonly discountColor: string;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(120, 123, 134, ${String(alpha)})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(120, 123, 134, ${String(alpha)})`;
  }
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

class PremiumDiscountRenderer implements IPrimitivePaneRenderer {
  private readonly geom: PdGeometry;

  constructor(geom: PdGeometry) {
    this.geom = geom;
  }

  draw(target: CanvasTarget): void {
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const left = Math.max(0, Math.min(this.geom.x1, mediaSize.width));
      const right = Math.min(mediaSize.width, this.geom.x2);
      const width = right - left;
      if (width <= 2) return;

      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textAlign = "right";
      context.textBaseline = "middle";

      const premTop = Math.min(this.geom.yHigh, this.geom.yEq);
      const premHeight = Math.abs(this.geom.yEq - this.geom.yHigh);

      const discTop = Math.min(this.geom.yEq, this.geom.yLow);
      const discHeight = Math.abs(this.geom.yLow - this.geom.yEq);

      // 1. Premium shaded band [EQ, High]
      if (premHeight > 1) {
        context.fillStyle = hexToRgba(this.geom.premiumColor, 0.08);
        context.fillRect(left, premTop, width, premHeight);
      }

      // 2. Discount shaded band [Low, EQ]
      if (discHeight > 1) {
        context.fillStyle = hexToRgba(this.geom.discountColor, 0.08);
        context.fillRect(left, discTop, width, discHeight);
      }

      // 3. Optional OTE band (62% - 79% retracement)
      if (this.geom.showOte) {
        const oteTop = Math.min(this.geom.yOteTop, this.geom.yOteBottom);
        const oteHeight = Math.max(
          2,
          Math.abs(this.geom.yOteBottom - this.geom.yOteTop)
        );
        context.fillStyle = "rgba(247, 166, 0, 0.14)";
        context.fillRect(left, oteTop, width, oteHeight);
        context.strokeStyle = "rgba(247, 166, 0, 0.55)";
        context.lineWidth = 1;
        context.setLineDash([3, 3]);
        context.strokeRect(
          left + 0.5,
          oteTop + 0.5,
          width - 1,
          Math.max(1, oteHeight - 1)
        );
        if (width > 64 && oteHeight >= 11) {
          context.fillStyle = "rgba(247, 166, 0, 0.9)";
          context.fillText("OTE 62-79%", right - 6, oteTop + oteHeight / 2);
        }
      }

      // 4. Boundary lines: High, EQ (50%), Low
      const yHigh = Math.round(this.geom.yHigh) + 0.5;
      const yEq = Math.round(this.geom.yEq) + 0.5;
      const yLow = Math.round(this.geom.yLow) + 0.5;

      context.lineWidth = 1;
      context.setLineDash([4, 3]);
      context.strokeStyle = hexToRgba(this.geom.premiumColor, 0.55);
      context.beginPath();
      context.moveTo(left, yHigh);
      context.lineTo(right, yHigh);
      context.stroke();

      context.setLineDash([5, 4]);
      context.strokeStyle = "rgba(149, 152, 161, 0.7)";
      context.beginPath();
      context.moveTo(left, yEq);
      context.lineTo(right, yEq);
      context.stroke();

      context.setLineDash([4, 3]);
      context.strokeStyle = hexToRgba(this.geom.discountColor, 0.55);
      context.beginPath();
      context.moveTo(left, yLow);
      context.lineTo(right, yLow);
      context.stroke();

      // 5. Labels: "Premium", "EQ", "Discount"
      if (width > 50) {
        context.fillStyle = hexToRgba(this.geom.premiumColor, 0.9);
        context.fillText(
          "Premium",
          right - 6,
          Math.max(10, yHigh + 9)
        );

        context.fillStyle = "#9598a1";
        context.fillText("EQ", right - 6, yEq - 8);

        context.fillStyle = hexToRgba(this.geom.discountColor, 0.9);
        context.fillText(
          "Discount",
          right - 6,
          Math.min(mediaSize.height - 10, yLow - 9)
        );
      }

      context.restore();
    });
  }
}

class PremiumDiscountPaneView implements IPrimitivePaneView {
  private readonly primitive: PremiumDiscountPrimitive;

  constructor(primitive: PremiumDiscountPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const geom = this.primitive.computeGeometry();
    if (!geom) return null;
    return new PremiumDiscountRenderer(geom);
  }
}

export interface PremiumDiscountRenderConfig {
  readonly range: PremiumDiscountRange | null;
  readonly showOte: boolean;
  readonly premiumColor: string;
  readonly discountColor: string;
}

export class PremiumDiscountPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: PremiumDiscountRenderConfig = {
    range: null,
    showOte: false,
    premiumColor: "#ef5350",
    discountColor: "#26a69a",
  };

  constructor() {
    this.paneViewsList = [new PremiumDiscountPaneView(this)];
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

  setRange(next: PremiumDiscountRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeGeometry(): PdGeometry | null {
    const r = this.config.range;
    if (!this.attachedParam || !r) return null;

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return null;

    const visibleRange = timeScale.getVisibleRange();
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;
    if (lastVisible !== undefined && r.startTime > lastVisible) {
      return null;
    }

    const yHigh = series.priceToCoordinate(r.high);
    const yEq = series.priceToCoordinate(r.equilibrium);
    const yLow = series.priceToCoordinate(r.low);
    const yOteTop = series.priceToCoordinate(r.oteHigh);
    const yOteBottom = series.priceToCoordinate(r.oteLow);
    if (
      yHigh === null ||
      yEq === null ||
      yLow === null ||
      yOteTop === null ||
      yOteBottom === null
    ) {
      return null;
    }

    const coord1 = timeScale.timeToCoordinate(r.startTime as UTCTimestamp);
    const x1: number = coord1 !== null ? coord1 : 0;

    return {
      x1,
      x2: chartWidth,
      yHigh,
      yEq,
      yLow,
      yOteTop,
      yOteBottom,
      showOte: this.config.showOte,
      premiumColor: this.config.premiumColor,
      discountColor: this.config.discountColor,
    };
  }
}
