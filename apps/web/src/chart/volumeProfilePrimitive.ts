import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
} from "lightweight-charts";
import type { VolumeProfileResult } from "@trading-app/engine";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface HistogramBar {
  readonly yTop: number;
  readonly yBottom: number;
  readonly ratio: number;
  readonly buyRatio: number;
  readonly isPoc: boolean;
}

interface ValueLine {
  readonly y: number;
  readonly color: string;
  readonly dashed: boolean;
  readonly label: string;
}

class VolumeProfileRenderer implements IPrimitivePaneRenderer {
  private readonly bars: readonly HistogramBar[];
  private readonly lines: readonly ValueLine[];

  constructor(bars: readonly HistogramBar[], lines: readonly ValueLine[]) {
    this.bars = bars;
    this.lines = lines;
  }

  draw(target: CanvasTarget): void {
    if (this.bars.length === 0 && this.lines.length === 0) return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();

      const maxHistWidth = Math.min(180, mediaSize.width * 0.2);

      for (const bar of this.bars) {
        const top = Math.min(bar.yTop, bar.yBottom);
        const bottom = Math.max(bar.yTop, bar.yBottom);
        const height = Math.max(1, bottom - top - 1);
        const totalWidth = Math.max(1, bar.ratio * maxHistWidth);
        const xLeft = mediaSize.width - totalWidth;

        context.fillStyle = bar.isPoc
          ? "rgba(247, 166, 0, 0.34)"
          : "rgba(96, 125, 179, 0.16)";
        context.fillRect(xLeft, top, totalWidth, height);

        if (!bar.isPoc && totalWidth > 3) {
          const buyWidth = totalWidth * bar.buyRatio;
          context.fillStyle = "rgba(38, 166, 154, 0.22)";
          context.fillRect(mediaSize.width - buyWidth, top, buyWidth, height);
        }
      }

      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";
      context.textAlign = "right";

      const placedLabelYs: number[] = [];

      for (const line of this.lines) {
        const y = Math.round(line.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        context.strokeStyle = line.color;
        context.lineWidth = line.dashed ? 1 : 1.5;
        context.setLineDash(line.dashed ? [4, 4] : []);
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(mediaSize.width, y);
        context.stroke();
        context.setLineDash([]);

        const labelY = Math.max(8, Math.min(mediaSize.height - 8, y - 7));
        if (!placedLabelYs.some((prev) => Math.abs(prev - labelY) < 12)) {
          placedLabelYs.push(labelY);
          context.fillStyle = line.color;
          context.fillText(line.label, mediaSize.width - 8, labelY);
        }
      }

      context.restore();
    });
  }
}

class VolumeProfilePaneView implements IPrimitivePaneView {
  private readonly primitive: VolumeProfilePrimitive;

  constructor(primitive: VolumeProfilePrimitive) {
    this.primitive = primitive;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer | null {
    const { bars, lines } = this.primitive.computeGeometry();
    if (bars.length === 0 && lines.length === 0) return null;
    return new VolumeProfileRenderer(bars, lines);
  }
}

export interface VolumeProfileRenderConfig {
  readonly profile: VolumeProfileResult | null;
  readonly enabled: boolean;
  readonly showHistogram: boolean;
  readonly showValueArea: boolean;
}

export class VolumeProfilePrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: VolumeProfileRenderConfig = {
    profile: null,
    enabled: false,
    showHistogram: true,
    showValueArea: true,
  };

  constructor() {
    this.paneViewsList = [new VolumeProfilePaneView(this)];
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

  setProfile(next: VolumeProfileRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computeGeometry(): { bars: HistogramBar[]; lines: ValueLine[] } {
    if (
      !this.attachedParam ||
      !this.config.enabled ||
      !this.config.profile ||
      this.config.profile.totalVolume <= 0
    ) {
      return { bars: [], lines: [] };
    }

    const { series } = this.attachedParam;
    const profile = this.config.profile;
    const bars: HistogramBar[] = [];
    const lines: ValueLine[] = [];

    if (this.config.showHistogram) {
      let maxBinVol = 0;
      for (const bin of profile.bins) {
        if (bin.volume > maxBinVol) maxBinVol = bin.volume;
      }
      if (maxBinVol > 0) {
        for (const bin of profile.bins) {
          if (bin.volume <= 0) continue;
          const yTop = series.priceToCoordinate(bin.high);
          const yBottom = series.priceToCoordinate(bin.low);
          if (yTop === null || yBottom === null) continue;
          const isPoc = Math.abs(bin.mid - profile.poc) <= (bin.high - bin.low) * 0.51;
          bars.push({
            yTop,
            yBottom,
            ratio: bin.volume / maxBinVol,
            buyRatio: bin.volume > 0 ? bin.buyVolume / bin.volume : 0.5,
            isPoc,
          });
        }
      }
    }

    if (this.config.showValueArea) {
      const yPoc = series.priceToCoordinate(profile.poc);
      if (yPoc !== null) {
        lines.push({
          y: yPoc,
          color: "#f7a600",
          dashed: false,
          label: "POC",
        });
      }
      const yVah = series.priceToCoordinate(profile.vah);
      if (yVah !== null) {
        lines.push({
          y: yVah,
          color: "#26c6da",
          dashed: true,
          label: "VAH",
        });
      }
      const yVal = series.priceToCoordinate(profile.val);
      if (yVal !== null) {
        lines.push({
          y: yVal,
          color: "#26c6da",
          dashed: true,
          label: "VAL",
        });
      }
    }

    return { bars, lines };
  }
}
