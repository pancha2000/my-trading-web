import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import type { InducementPoint } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface IdmSegment {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly side: "high" | "low";
  readonly color: string;
  readonly label: string;
  readonly taken: boolean;
  readonly sortTime: number;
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

class InducementRenderer implements IPrimitivePaneRenderer {
  private readonly segments: readonly IdmSegment[];

  constructor(segments: readonly IdmSegment[]) {
    this.segments = segments;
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
        readonly seg: IdmSegment;
        readonly left: number;
        readonly right: number;
        readonly y: number;
      }

      const visible: VisibleSegment[] = [];

      for (const seg of this.segments) {
        const left = Math.max(0, Math.min(seg.x1, seg.x2));
        const right = Math.min(mediaSize.width, Math.max(seg.x1, seg.x2));
        if (right <= 0 || left >= mediaSize.width) continue;

        const y = Math.round(seg.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        const segLeft = right - left < 8 ? Math.max(0, right - 16) : left;

        context.beginPath();
        context.strokeStyle = seg.color;
        context.lineWidth = 1.25;
        context.setLineDash([4, 3]);
        context.moveTo(segLeft, y);
        context.lineTo(right, y);
        context.stroke();
        context.setLineDash([]);

        if (seg.taken && seg.x2 >= 0 && seg.x2 <= mediaSize.width) {
          context.fillStyle = seg.color;
          context.beginPath();
          context.arc(seg.x2, y, 2.5, 0, Math.PI * 2);
          context.fill();
        }

        visible.push({ seg, left: segLeft, right, y });
      }

      const placed: LabelBox[] = [];
      const boxH = 12;

      visible.sort((a, b) => b.seg.sortTime - a.seg.sortTime);

      for (const item of visible) {
        const metrics = context.measureText(item.seg.label);
        const boxW = metrics.width + 6;
        const rawMid = item.seg.taken
          ? Math.min(item.right - 2, Math.max(item.left + boxW / 2, (item.left + item.right) / 2))
          : Math.max(item.left + boxW / 2, (item.left + item.right) / 2);
        const xMid = Math.max(
          boxW / 2 + 2,
          Math.min(mediaSize.width - boxW / 2 - 2, rawMid)
        );
        const dirOffset = item.seg.side === "high" ? -10 : 10;

        let chosenY: number | null = null;
        for (const shift of [0, 12, -12, 24]) {
          const candY = item.y + (dirOffset > 0 ? dirOffset + shift : dirOffset - shift);
          if (candY < 10 || candY > mediaSize.height - 10) continue;
          const candBox: LabelBox = {
            x1: xMid - boxW / 2,
            y1: candY - boxH / 2,
            x2: xMid + boxW / 2,
            y2: candY + boxH / 2,
          };
          if (!placed.some((b) => boxesOverlap(b, candBox))) {
            placed.push(candBox);
            chosenY = candY;
            break;
          }
        }

        if (chosenY === null) continue;

        context.fillStyle = "rgba(19, 23, 34, 0.88)";
        context.fillRect(xMid - boxW / 2, chosenY - boxH / 2, boxW, boxH);
        context.fillStyle = item.seg.color;
        context.fillText(item.seg.label, xMid, chosenY);
      }

      context.restore();
    });
  }
}

class InducementPaneView implements IPrimitivePaneView {
  private readonly source: InducementPrimitive;

  constructor(source: InducementPrimitive) {
    this.source = source;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "normal";
  }

  renderer(): IPrimitivePaneRenderer {
    return new InducementRenderer(this.source.computeSegments());
  }
}

export interface InducementRenderConfig {
  readonly inducements: readonly InducementPoint[];
  readonly activeColor: string;
  readonly takenColor: string;
}

export class InducementPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: InducementRenderConfig = {
    inducements: [],
    activeColor: "#f7a600",
    takenColor: "#9598a1",
  };

  constructor() {
    this.paneViewsList = [new InducementPaneView(this)];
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

  setInducements(next: InducementRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeSegments(): IdmSegment[] {
    if (!this.attachedParam || this.config.inducements.length === 0) {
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

    const segments: IdmSegment[] = [];

    for (const idm of this.config.inducements) {
      if (lastVisible !== undefined && idm.pivotTime > lastVisible) continue;
      if (
        idm.status === "taken" &&
        idm.takenAt !== undefined &&
        firstVisible !== undefined &&
        idm.takenAt < firstVisible
      ) {
        continue;
      }

      const y = series.priceToCoordinate(idm.price);
      if (y === null) continue;

      const c1 = timeScale.timeToCoordinate(idm.pivotTime as UTCTimestamp);
      const x1: number = c1 !== null ? c1 : 0;

      if (idm.status === "taken" && idm.takenAt !== undefined) {
        const c2 = timeScale.timeToCoordinate(idm.takenAt as UTCTimestamp);
        if (c2 === null && lastVisible !== undefined && idm.takenAt > lastVisible) {
          continue;
        }
        const x2: number = c2 !== null ? c2 : chartWidth;
        segments.push({
          x1,
          x2,
          y,
          side: idm.side,
          color: this.config.takenColor,
          label: "IDM taken",
          taken: true,
          sortTime: idm.takenAt,
        });
      } else {
        const cFormed = timeScale.timeToCoordinate(idm.formedAt as UTCTimestamp);
        const targetEnd =
          cFormed !== null ? Math.max(cFormed + 16, x1 + 56) : x1 + 64;
        const x2 = Math.min(chartWidth, Math.min(x1 + 120, targetEnd));
        segments.push({
          x1,
          x2,
          y,
          side: idm.side,
          color: this.config.activeColor,
          label: "IDM",
          taken: false,
          sortTime: idm.formedAt,
        });
      }
    }

    return segments;
  }
}
