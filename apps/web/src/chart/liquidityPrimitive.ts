import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type {
  HtfLiquidityItem,
  LiquidityLevel,
  LiquidityLevelSweep,
} from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface LiqLine {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly color: string;
  readonly dashed: boolean;
  readonly label: string;
}

interface SweepLine {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly sweepTime: number;
  readonly side: "high" | "low";
  readonly kind: string;
  readonly color: string;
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

class LiquidityRenderer implements IPrimitivePaneRenderer {
  private readonly lines: readonly LiqLine[];
  private readonly sweeps: readonly SweepLine[];

  constructor(lines: readonly LiqLine[], sweeps: readonly SweepLine[]) {
    this.lines = lines;
    this.sweeps = sweeps;
  }

  draw(target: CanvasTarget): void {
    if (this.lines.length === 0 && this.sweeps.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";

      const placedBoxes: LabelBox[] = [];
      const boxH = 12;

      // 1. Active/swept liquidity levels (right-aligned labels)
      context.textAlign = "right";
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

        if (right - left > 32) {
          const metrics = context.measureText(line.label);
          const boxW = metrics.width + 6;
          const labelY = Math.max(8, Math.min(mediaSize.height - 8, y));
          const box: LabelBox = {
            x1: right - boxW - 2,
            y1: labelY - boxH / 2,
            x2: right - 2,
            y2: labelY + boxH / 2,
          };

          if (!placedBoxes.some((b) => boxesOverlap(b, box))) {
            placedBoxes.push(box);
            context.fillStyle = "rgba(19, 23, 34, 0.85)";
            context.fillRect(box.x1, box.y1, boxW, boxH);

            context.fillStyle = line.color;
            context.fillText(line.label, right - 5, labelY);
          }
        }
      }

      // 2. Draw all sweep lines (from level formation candle to sweep candle)
      interface DrawnSweep {
        readonly left: number;
        readonly right: number;
        readonly y: number;
        readonly sweepTime: number;
        readonly side: "high" | "low";
        readonly kind: string;
        readonly color: string;
      }
      const drawnSweeps: DrawnSweep[] = [];

      for (const sw of this.sweeps) {
        const left = Math.max(0, Math.min(sw.x1, sw.x2));
        const right = Math.min(mediaSize.width, Math.max(sw.x1, sw.x2));
        if (right <= 0 || left >= mediaSize.width) continue;

        const y = Math.round(sw.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        const segLeft = right - left < 8 ? Math.max(0, right - 12) : left;

        context.beginPath();
        context.strokeStyle = sw.color;
        context.lineWidth = 1.25;
        context.setLineDash([3, 3]);
        context.moveTo(segLeft, y);
        context.lineTo(right, y);
        context.stroke();

        // Small dot at the sweep candle end
        context.setLineDash([]);
        context.fillStyle = sw.color;
        context.beginPath();
        context.arc(sw.x2, y, 2.5, 0, Math.PI * 2);
        context.fill();

        drawnSweeps.push({
          left: segLeft,
          right,
          y,
          sweepTime: sw.sweepTime,
          side: sw.side,
          kind: sw.kind,
          color: sw.color,
        });
      }

      // 3. Merge sweeps that occur near the same candle & y into "Sweep xN", and offset/skip overlaps
      interface LabelCandidate {
        readonly xMid: number;
        readonly y: number;
        readonly side: "high" | "low";
        readonly color: string;
        readonly sweepTime: number;
        label: string;
        count: number;
      }
      const mergedGroups: LabelCandidate[] = [];
      const sortedForMerge = [...drawnSweeps].sort(
        (a, b) => b.sweepTime - a.sweepTime
      );

      for (const item of sortedForMerge) {
        const xMid = Math.max(
          26,
          Math.min(mediaSize.width - 26, (item.left + item.right) / 2)
        );
        const existing = mergedGroups.find(
          (g) =>
            g.side === item.side &&
            Math.abs(g.xMid - xMid) < 34 &&
            Math.abs(g.y - item.y) < 14
        );
        if (existing) {
          existing.count += 1;
          existing.label = `Sweep x${String(existing.count)}`;
        } else {
          mergedGroups.push({
            xMid,
            y: item.y,
            side: item.side,
            color: item.color,
            sweepTime: item.sweepTime,
            label: `${item.kind} sweep`,
            count: 1,
          });
        }
      }

      context.textAlign = "center";
      for (const grp of mergedGroups) {
        const metrics = context.measureText(grp.label);
        const boxW = metrics.width + 6;
        const offsets =
          grp.side === "high" ? [-9, -22, -35, 9] : [9, 22, 35, -9];

        let chosenBox: LabelBox | null = null;
        let chosenY = 0;

        for (const offset of offsets) {
          const candidateY = Math.max(
            8,
            Math.min(mediaSize.height - 8, grp.y + offset)
          );
          const box: LabelBox = {
            x1: grp.xMid - boxW / 2,
            y1: candidateY - boxH / 2,
            x2: grp.xMid + boxW / 2,
            y2: candidateY + boxH / 2,
          };
          if (!placedBoxes.some((p) => boxesOverlap(p, box))) {
            chosenBox = box;
            chosenY = candidateY;
            break;
          }
        }

        if (!chosenBox) continue;
        placedBoxes.push(chosenBox);

        context.fillStyle = "rgba(19, 23, 34, 0.88)";
        context.fillRect(
          chosenBox.x1,
          chosenBox.y1,
          chosenBox.x2 - chosenBox.x1,
          boxH
        );

        context.fillStyle = grp.color;
        context.fillText(grp.label, grp.xMid, chosenY);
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
    const { lines, sweeps } = this.primitive.computePrimitives();
    if (lines.length === 0 && sweeps.length === 0) return null;
    return new LiquidityRenderer(lines, sweeps);
  }
}

export interface LiquidityRenderConfig {
  readonly levels: readonly LiquidityLevel[];
  readonly htfLevels?: readonly HtfLiquidityItem[];
  readonly sweeps: readonly LiquidityLevelSweep[];
  readonly eqhColor: string;
  readonly eqlColor: string;
  readonly pdColor: string;
  readonly sweepColor: string;
}

export class LiquidityPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: LiquidityRenderConfig = {
    levels: [],
    sweeps: [],
    eqhColor: "#ef5350",
    eqlColor: "#26a69a",
    pdColor: "#9598a1",
    sweepColor: "#f7a600",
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

  computePrimitives(): { lines: LiqLine[]; sweeps: SweepLine[] } {
    const htfList = this.config.htfLevels ?? [];
    if (
      !this.attachedParam ||
      (this.config.levels.length === 0 &&
        htfList.length === 0 &&
        this.config.sweeps.length === 0)
    ) {
      return { lines: [], sweeps: [] };
    }

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) return { lines: [], sweeps: [] };

    const visibleRange = timeScale.getVisibleRange();
    const firstVisible =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : undefined;
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;

    const lines: LiqLine[] = [];
    const appendLevel = (lvl: LiquidityLevel, htfTag: string | null): void => {
      if (lvl.status === "consumed" || lvl.status === "expired") return;
      if (lastVisible !== undefined && lvl.startTime > lastVisible) return;

      const y = series.priceToCoordinate(lvl.price);
      if (y === null) return;

      const coord1 = timeScale.timeToCoordinate(lvl.startTime as UTCTimestamp);
      const x1: number = coord1 !== null ? coord1 : 0;

      const isEq = lvl.kind === "EQH" || lvl.kind === "EQL";
      const baseColor = isEq
        ? lvl.kind === "EQH"
          ? this.config.eqhColor
          : this.config.eqlColor
        : this.config.pdColor;

      const tagPrefix = htfTag !== null ? `${htfTag} ` : "";
      const label =
        lvl.status === "swept"
          ? `${tagPrefix}${lvl.kind} (swept)`
          : `${tagPrefix}${lvl.kind}`;

      lines.push({
        x1,
        x2: chartWidth,
        y,
        color: baseColor,
        dashed: htfTag !== null || isEq,
        label,
      });
    };

    for (const lvl of this.config.levels) {
      appendLevel(lvl, null);
    }
    for (const hlvl of htfList) {
      appendLevel(hlvl, hlvl.htf);
    }

    const sweeps: SweepLine[] = [];
    for (const sw of this.config.sweeps) {
      const originTime =
        sw.levelFormedAt < sw.time ? sw.levelFormedAt : sw.levelStartTime;
      if (
        (firstVisible !== undefined && sw.time < firstVisible) ||
        (lastVisible !== undefined && originTime > lastVisible)
      ) {
        continue;
      }

      const y = series.priceToCoordinate(sw.level);
      if (y === null) continue;

      const coord1 = timeScale.timeToCoordinate(originTime as UTCTimestamp);
      const coord2 = timeScale.timeToCoordinate(sw.time as UTCTimestamp);
      if (coord2 === null && lastVisible !== undefined && sw.time > lastVisible) {
        continue;
      }

      const x1: number = coord1 !== null ? coord1 : 0;
      const x2: number = coord2 !== null ? coord2 : chartWidth;

      sweeps.push({
        x1,
        x2,
        y,
        sweepTime: sw.time,
        side: sw.side,
        kind: sw.kind,
        color: this.config.sweepColor,
      });
    }

    return { lines, sweeps };
  }
}
