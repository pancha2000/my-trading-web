import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { TradeSetup } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface SetupGeometry {
  readonly x1: number;
  readonly x2: number;
  readonly yEntry: number;
  readonly ySl: number;
  readonly yTp1: number;
  readonly yTp2: number | null;
  readonly entryColor: string;
  readonly slColor: string;
  readonly tpColor: string;
  readonly setup: TradeSetup;
}

interface LabelBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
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

function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  const pad = 2;
  return (
    a.x1 - pad < b.x2 &&
    a.x2 + pad > b.x1 &&
    a.y1 - pad < b.y2 &&
    a.y2 + pad > b.y1
  );
}

export function formatSetupRBadge(setup: TradeSetup): string {
  if (setup.status === "stopped") {
    return setup.realizedR !== null && Math.abs(setup.realizedR + 1) > 1e-6
      ? `${setup.realizedR.toFixed(1)}R`
      : "-1R";
  }
  if (
    (setup.status === "tp1" || setup.status === "tp2") &&
    setup.realizedR !== null
  ) {
    return `${setup.realizedR >= 0 ? "+" : ""}${setup.realizedR.toFixed(1)}R`;
  }
  return `${setup.rewardRisk.toFixed(1)}R`;
}

class TradeSetupRenderer implements IPrimitivePaneRenderer {
  private readonly items: readonly SetupGeometry[];

  constructor(items: readonly SetupGeometry[]) {
    this.items = items;
  }

  draw(target: CanvasTarget): void {
    if (this.items.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";

      const placedBoxes: LabelBox[] = [];

      const drawHorizontalLine = (
        left: number,
        right: number,
        rawY: number,
        color: string,
        dashed: boolean,
        tag: string
      ) => {
        const y = Math.round(rawY) + 0.5;
        if (y < 0 || y > mediaSize.height) return;
        context.beginPath();
        context.strokeStyle = color;
        context.lineWidth = 1.25;
        context.setLineDash(dashed ? [4, 3] : []);
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();
        context.setLineDash([]);

        if (right - left > 28) {
          context.textAlign = "right";
          const tw = context.measureText(tag).width + 6;
          const bx1 = right - tw - 2;
          const by1 = y - 6;
          const box: LabelBox = { x1: bx1, y1: by1, x2: bx1 + tw, y2: by1 + 12 };
          if (!placedBoxes.some((b) => boxesOverlap(b, box))) {
            placedBoxes.push(box);
            context.fillStyle = "rgba(19, 23, 34, 0.85)";
            context.fillRect(box.x1, box.y1, tw, 12);
            context.fillStyle = color;
            context.fillText(tag, right - 5, y);
          }
        }
      };

      for (const item of this.items) {
        const left = Math.max(0, item.x1);
        const right = Math.min(mediaSize.width, Math.max(left + 40, item.x2));
        if (right <= 0 || left >= mediaSize.width) continue;

        const width = right - left;
        const { setup } = item;

        // Subtle reward & risk shading
        const rewardEdge = item.yTp2 ?? item.yTp1;
        const rewardTop = Math.min(item.yEntry, rewardEdge);
        const rewardH = Math.abs(rewardEdge - item.yEntry);
        if (rewardH > 1) {
          context.fillStyle = hexToRgba(item.tpColor, 0.06);
          context.fillRect(left, rewardTop, width, rewardH);
        }

        const riskTop = Math.min(item.yEntry, item.ySl);
        const riskH = Math.abs(item.ySl - item.yEntry);
        if (riskH > 1) {
          context.fillStyle = hexToRgba(item.slColor, 0.07);
          context.fillRect(left, riskTop, width, riskH);
        }

        drawHorizontalLine(
          left,
          right,
          item.yEntry,
          item.entryColor,
          setup.status === "pending",
          `${setup.direction === "long" ? "Long" : "Short"} Entry`
        );
        drawHorizontalLine(left, right, item.ySl, item.slColor, true, "SL");
        drawHorizontalLine(left, right, item.yTp1, item.tpColor, true, "TP1");
        if (item.yTp2 !== null) {
          drawHorizontalLine(
            left,
            right,
            item.yTp2,
            item.tpColor,
            false,
            "TP2"
          );
        }

        // Info badge box showing Score, R:R, status, and reasons
        const rText = formatSetupRBadge(setup);
        const dcaText =
          setup.dcaAdds.length > 0 ? ` · DCAx${String(setup.dcaAdds.length)}` : "";
        const headline = `${setup.direction.toUpperCase()} · ${String(setup.score)} · ${rText} · ${setup.status}${dcaText}`;
        const subline = setup.reasonsLine || setup.poiKind.toUpperCase();
        context.textAlign = "left";
        const boxW =
          Math.max(
            context.measureText(headline).width,
            context.measureText(subline).width
          ) + 10;
        const boxH = 26;
        const boxX = Math.max(2, Math.min(mediaSize.width - boxW - 2, left + 2));
        const preferredY =
          setup.direction === "long" ? item.ySl + 6 : item.ySl - boxH - 6;
        const boxY = Math.max(4, Math.min(mediaSize.height - boxH - 4, preferredY));
        const badgeBox: LabelBox = {
          x1: boxX,
          y1: boxY,
          x2: boxX + boxW,
          y2: boxY + boxH,
        };
        if (!placedBoxes.some((b) => boxesOverlap(b, badgeBox))) {
          placedBoxes.push(badgeBox);
          context.fillStyle = "rgba(19, 23, 34, 0.92)";
          context.fillRect(boxX, boxY, boxW, boxH);
          context.strokeStyle =
            setup.status === "stopped"
              ? item.slColor
              : setup.status === "tp1" || setup.status === "tp2"
                ? item.tpColor
                : item.entryColor;
          context.lineWidth = 1;
          context.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);

          context.fillStyle = "#e0e3eb";
          context.fillText(headline, boxX + 5, boxY + 8);
          context.fillStyle = "#9598a1";
          context.fillText(subline, boxX + 5, boxY + 19);
        }
      }

      context.restore();
    });
  }
}

class TradeSetupPaneView implements IPrimitivePaneView {
  private readonly source: TradeSetupPrimitive;

  constructor(source: TradeSetupPrimitive) {
    this.source = source;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "normal";
  }

  renderer(): IPrimitivePaneRenderer {
    return new TradeSetupRenderer(this.source.computeGeometries());
  }
}

export interface TradeSetupRenderConfig {
  readonly setups: readonly TradeSetup[];
  readonly entryColor: string;
  readonly slColor: string;
  readonly tpColor: string;
}

export class TradeSetupPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: TradeSetupRenderConfig = {
    setups: [],
    entryColor: "#2962ff",
    slColor: "#ef5350",
    tpColor: "#26a69a",
  };

  constructor() {
    this.paneViewsList = [new TradeSetupPaneView(this)];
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

  setSetups(next: TradeSetupRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeGeometries(): SetupGeometry[] {
    if (!this.attachedParam || this.config.setups.length === 0) return [];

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

    const out: SetupGeometry[] = [];
    for (const setup of this.config.setups) {
      if (lastVisible !== undefined && setup.formedAt > lastVisible) continue;
      if (
        setup.resolvedAt !== undefined &&
        firstVisible !== undefined &&
        setup.resolvedAt < firstVisible
      ) {
        continue;
      }

      const yEntry = series.priceToCoordinate(setup.entry);
      const ySl = series.priceToCoordinate(setup.stopLoss);
      const yTp1 = series.priceToCoordinate(setup.tp1);
      if (yEntry === null || ySl === null || yTp1 === null) continue;
      const yTp2 =
        setup.tp2 !== null ? series.priceToCoordinate(setup.tp2) : null;

      const c1 = timeScale.timeToCoordinate(setup.formedAt as UTCTimestamp);
      const x1: number = c1 !== null ? c1 : 0;

      let x2: number = chartWidth;
      if (setup.resolvedAt !== undefined) {
        const c2 = timeScale.timeToCoordinate(setup.resolvedAt as UTCTimestamp);
        x2 = c2 !== null ? Math.max(x1 + 48, c2) : Math.min(chartWidth, x1 + 140);
      } else {
        x2 = Math.min(chartWidth, Math.max(x1 + 96, chartWidth - 12));
      }

      out.push({
        x1,
        x2,
        yEntry,
        ySl,
        yTp1,
        yTp2,
        entryColor: this.config.entryColor,
        slColor: this.config.slColor,
        tpColor: this.config.tpColor,
        setup,
      });
    }

    return out;
  }
}
