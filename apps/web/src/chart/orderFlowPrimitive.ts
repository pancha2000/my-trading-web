import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type {
  AbsorptionSignal,
  EstimatedLiqCluster,
  VolatilityShock,
} from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface AbsorptionMarker {
  readonly x: number;
  readonly y: number;
  readonly direction: "bullish" | "bearish";
  readonly color: string;
}

interface ShockBand {
  readonly x: number;
  readonly color: string;
  readonly textColor: string;
}

interface LiqLine {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly color: string;
  readonly label: string;
}

class OrderFlowRenderer implements IPrimitivePaneRenderer {
  private readonly absorptions: readonly AbsorptionMarker[];
  private readonly shocks: readonly ShockBand[];
  private readonly liqLines: readonly LiqLine[];

  constructor(
    absorptions: readonly AbsorptionMarker[],
    shocks: readonly ShockBand[],
    liqLines: readonly LiqLine[]
  ) {
    this.absorptions = absorptions;
    this.shocks = shocks;
    this.liqLines = liqLines;
  }

  draw(target: CanvasTarget): void {
    if (
      this.absorptions.length === 0 &&
      this.shocks.length === 0 &&
      this.liqLines.length === 0
    ) {
      return;
    }

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 9px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";

      // 1. Shock vertical tint bands + top badge
      for (const shock of this.shocks) {
        if (shock.x < -10 || shock.x > mediaSize.width + 10) continue;
        context.fillStyle = shock.color;
        context.fillRect(shock.x - 5, 0, 10, mediaSize.height);

        context.fillStyle = shock.textColor;
        context.textAlign = "center";
        context.fillText("SHOCK", shock.x, 12);
      }

      // 2. Estimated liquidation clusters (right-edge labels, non-overlapping)
      const placedLiqYs: number[] = [];
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textAlign = "right";
      for (const liq of this.liqLines) {
        const left = Math.max(0, Math.min(liq.x1, liq.x2));
        const right = Math.min(mediaSize.width, Math.max(liq.x1, liq.x2));
        if (right - left <= 1) continue;
        const y = Math.round(liq.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        context.strokeStyle = liq.color;
        context.lineWidth = 1;
        context.setLineDash([3, 3]);
        context.beginPath();
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();
        context.setLineDash([]);

        if (right - left > 48) {
          const labelY = Math.max(8, Math.min(mediaSize.height - 8, y - 6));
          if (!placedLiqYs.some((prev) => Math.abs(prev - labelY) < 12)) {
            placedLiqYs.push(labelY);
            context.fillStyle = liq.color;
            context.fillText(liq.label, right - 6, labelY);
          }
        }
      }

      // 3. Absorption markers
      context.font =
        "700 9px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textAlign = "center";
      for (const abs of this.absorptions) {
        if (abs.x < -10 || abs.x > mediaSize.width + 10) continue;
        if (abs.y < 10 || abs.y > mediaSize.height - 10) continue;

        context.fillStyle = abs.color;
        context.beginPath();
        context.arc(abs.x, abs.y, 2.5, 0, Math.PI * 2);
        context.fill();

        const labelY = abs.direction === "bullish" ? abs.y + 10 : abs.y - 10;
        if (labelY >= 8 && labelY <= mediaSize.height - 8) {
          context.fillText("ABS", abs.x, labelY);
        }
      }

      context.restore();
    });
  }
}

class OrderFlowPaneView implements IPrimitivePaneView {
  private readonly primitive: OrderFlowPrimitive;

  constructor(primitive: OrderFlowPrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "top";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const { absorptions, shocks, liqLines } = this.primitive.computeGeometry();
    if (
      absorptions.length === 0 &&
      shocks.length === 0 &&
      liqLines.length === 0
    ) {
      return null;
    }
    return new OrderFlowRenderer(absorptions, shocks, liqLines);
  }
}

export interface OrderFlowRenderConfig {
  readonly absorptions: readonly AbsorptionSignal[];
  readonly shocks: readonly VolatilityShock[];
  readonly estimatedLiquidations: readonly EstimatedLiqCluster[];
  readonly enabled: boolean;
  readonly showAbsorption: boolean;
  readonly showShocks: boolean;
  readonly showEstLiq: boolean;
}

export class OrderFlowPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: OrderFlowRenderConfig = {
    absorptions: [],
    shocks: [],
    estimatedLiquidations: [],
    enabled: false,
    showAbsorption: true,
    showShocks: true,
    showEstLiq: false,
  };

  constructor() {
    this.paneViewsList = [new OrderFlowPaneView(this)];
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

  setOrderFlow(next: OrderFlowRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeGeometry(): {
    absorptions: AbsorptionMarker[];
    shocks: ShockBand[];
    liqLines: LiqLine[];
  } {
    if (!this.attachedParam || !this.config.enabled) {
      return { absorptions: [], shocks: [], liqLines: [] };
    }

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) {
      return { absorptions: [], shocks: [], liqLines: [] };
    }

    const visibleRange = timeScale.getVisibleRange();
    const firstVisibleTime =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : undefined;

    const absorptions: AbsorptionMarker[] = [];
    if (this.config.showAbsorption) {
      for (const sig of this.config.absorptions.slice(-40)) {
        const x = timeScale.timeToCoordinate(sig.time as UTCTimestamp);
        const y = series.priceToCoordinate(sig.price);
        if (x === null || y === null) continue;
        absorptions.push({
          x,
          y,
          direction: sig.direction,
          color: sig.direction === "bullish" ? "#26a69a" : "#ef5350",
        });
      }
    }

    const shocks: ShockBand[] = [];
    if (this.config.showShocks) {
      for (const shock of this.config.shocks.slice(-20)) {
        const x = timeScale.timeToCoordinate(shock.time as UTCTimestamp);
        if (x === null) continue;
        shocks.push({
          x,
          color: "rgba(255, 167, 38, 0.14)",
          textColor: "#ffb74d",
        });
      }
    }

    const liqLines: LiqLine[] = [];
    if (this.config.showEstLiq) {
      for (const cluster of this.config.estimatedLiquidations) {
        if (cluster.status !== "active") continue;
        const y = series.priceToCoordinate(cluster.price);
        if (y === null) continue;
        const coord = timeScale.timeToCoordinate(
          cluster.sourceSwingTime as UTCTimestamp
        );
        let x1: number;
        if (coord === null) {
          if (
            firstVisibleTime !== undefined &&
            cluster.sourceSwingTime > firstVisibleTime
          ) {
            continue;
          }
          x1 = 0;
        } else {
          x1 = coord;
        }
        liqLines.push({
          x1,
          x2: chartWidth,
          y,
          color: cluster.side === "short_liq" ? "#ff9800" : "#29b6f6",
          label: `Est. Liq ${String(cluster.leverageTier)}x`,
        });
      }
    }

    return { absorptions, shocks, liqLines };
  }
}
