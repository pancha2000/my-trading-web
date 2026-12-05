import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  UTCTimestamp,
} from "lightweight-charts";
import {
  SESSION_LABELS,
  TIMEFRAME_SECONDS,
  selectSessionLevels,
  selectSessionSweeps,
  type AnalysisResult,
  type KillZoneBand,
  type KillZoneKind,
  type SessionBand,
  type SessionKind,
  type SessionLevel,
  type SessionSweep,
  type Timeframe,
} from "@trading-app/engine";
import type { LayerSettings } from "../store/useChartStore.js";

type CanvasTarget = Parameters<IPrimitivePaneRenderer["draw"]>[0];

interface BandRect {
  readonly x1: number;
  readonly x2: number;
  readonly color: string;
  readonly label: string;
}

interface LevelLine {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly color: string;
  readonly dashed: boolean;
  readonly label: string;
}

interface SweepMarker {
  readonly x1: number;
  readonly x2: number;
  readonly y: number;
  readonly side: "high" | "low";
  readonly color: string;
  readonly label: string;
}

interface LabelBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

const KILL_ZONE_SHORT: Readonly<Record<KillZoneKind, string>> = {
  londonKz: "LDN KZ",
  nyAmKz: "NY AM",
  londonCloseKz: "LDN Close",
};

const SESSION_SHORT: Readonly<Record<SessionKind, string>> = {
  asia: "Asia",
  london: "London",
  newYork: "NY",
};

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

class SessionsRenderer implements IPrimitivePaneRenderer {
  private readonly sessionRects: readonly BandRect[];
  private readonly killZoneRects: readonly BandRect[];
  private readonly levels: readonly LevelLine[];
  private readonly sweeps: readonly SweepMarker[];

  constructor(
    sessionRects: readonly BandRect[],
    killZoneRects: readonly BandRect[],
    levels: readonly LevelLine[],
    sweeps: readonly SweepMarker[]
  ) {
    this.sessionRects = sessionRects;
    this.killZoneRects = killZoneRects;
    this.levels = levels;
    this.sweeps = sweeps;
  }

  draw(target: CanvasTarget): void {
    if (
      this.sessionRects.length === 0 &&
      this.killZoneRects.length === 0 &&
      this.levels.length === 0 &&
      this.sweeps.length === 0
    ) {
      return;
    }

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      context.save();
      context.font =
        "600 10px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, sans-serif";
      context.textBaseline = "middle";

      const placedBoxes: LabelBox[] = [];
      const boxH = 12;

      // 1. Shaded vertical session bands
      context.textAlign = "left";
      for (const rect of this.sessionRects) {
        const left = Math.max(0, rect.x1);
        const right = Math.min(mediaSize.width, rect.x2);
        const width = right - left;
        if (width <= 1) continue;

        context.fillStyle = hexToRgba(rect.color, 0.055);
        context.fillRect(left, 0, width, mediaSize.height);

        context.beginPath();
        context.strokeStyle = hexToRgba(rect.color, 0.28);
        context.lineWidth = 1;
        context.setLineDash([4, 4]);
        context.moveTo(Math.round(left) + 0.5, 0);
        context.lineTo(Math.round(left) + 0.5, mediaSize.height);
        context.stroke();
        context.setLineDash([]);

        if (width > 24) {
          const textW = context.measureText(rect.label).width + 6;
          const labelX = left + 4;
          const labelY = 26;
          const box: LabelBox = {
            x1: labelX - 2,
            y1: labelY - boxH / 2,
            x2: labelX + textW,
            y2: labelY + boxH / 2,
          };
          if (box.x2 <= mediaSize.width && !placedBoxes.some((b) => boxesOverlap(b, box))) {
            placedBoxes.push(box);
            context.fillStyle = "rgba(19, 23, 34, 0.72)";
            context.fillRect(box.x1, box.y1, textW, boxH);
            context.fillStyle = hexToRgba(rect.color, 0.92);
            context.fillText(rect.label, labelX + 1, labelY);
          }
        }
      }

      // 2. Kill zones as a thinner top strip
      const kzStripTop = 3;
      const kzStripH = 14;
      for (const kz of this.killZoneRects) {
        const left = Math.max(0, kz.x1);
        const right = Math.min(mediaSize.width, kz.x2);
        const width = right - left;
        if (width <= 1) continue;

        context.fillStyle = hexToRgba(kz.color, 0.22);
        context.fillRect(left, kzStripTop, width, kzStripH);

        context.fillStyle = hexToRgba(kz.color, 0.85);
        context.fillRect(left, kzStripTop + kzStripH - 1.5, width, 1.5);

        if (width > 28) {
          const textW = context.measureText(kz.label).width;
          if (textW + 6 <= width) {
            context.fillStyle = "#f0f3fa";
            context.fillText(kz.label, left + 4, kzStripTop + kzStripH / 2);
          }
        }
      }

      // 3. Session High / Low horizontal lines extending right
      context.textAlign = "right";
      for (const line of this.levels) {
        const left = Math.max(0, Math.min(line.x1, line.x2));
        const right = Math.min(mediaSize.width, Math.max(line.x1, line.x2));
        if (right - left <= 1) continue;

        const y = Math.round(line.y) + 0.5;
        if (y < 0 || y > mediaSize.height) continue;

        context.beginPath();
        context.strokeStyle = line.color;
        context.lineWidth = 1;
        context.setLineDash(line.dashed ? [4, 3] : []);
        context.moveTo(left, y);
        context.lineTo(right, y);
        context.stroke();
        context.setLineDash([]);

        if (right - left > 36) {
          const boxW = context.measureText(line.label).width + 6;
          const labelY = Math.max(24, Math.min(mediaSize.height - 8, y));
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

      // 4. Session sweep dashed trace + label ("Asia high swept", etc.)
      context.textAlign = "center";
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
        context.setLineDash([]);

        context.fillStyle = sw.color;
        context.beginPath();
        context.arc(sw.x2, y, 2.5, 0, Math.PI * 2);
        context.fill();

        const boxW = context.measureText(sw.label).width + 8;
        const xMid = Math.max(
          boxW / 2 + 2,
          Math.min(mediaSize.width - boxW / 2 - 2, sw.x2)
        );
        const yOffset = sw.side === "high" ? -10 : 10;
        const labelY = Math.max(22, Math.min(mediaSize.height - 8, y + yOffset));
        const box: LabelBox = {
          x1: xMid - boxW / 2,
          y1: labelY - boxH / 2,
          x2: xMid + boxW / 2,
          y2: labelY + boxH / 2,
        };
        if (!placedBoxes.some((b) => boxesOverlap(b, box))) {
          placedBoxes.push(box);
          context.fillStyle = "rgba(19, 23, 34, 0.9)";
          context.fillRect(box.x1, box.y1, boxW, boxH);
          context.fillStyle = sw.color;
          context.fillText(sw.label, xMid, labelY);
        }
      }

      context.restore();
    });
  }
}

class SessionsPaneView implements IPrimitivePaneView {
  private readonly source: SessionsPrimitive;

  constructor(source: SessionsPrimitive) {
    this.source = source;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return "bottom";
  }

  renderer(): IPrimitivePaneRenderer {
    const geom = this.source.computePrimitives();
    return new SessionsRenderer(
      geom.sessionRects,
      geom.killZoneRects,
      geom.levels,
      geom.sweeps
    );
  }
}

export interface SessionsRenderConfig {
  readonly enabled: boolean;
  readonly bands: readonly SessionBand[];
  readonly killZones: readonly KillZoneBand[];
  readonly levels: readonly SessionLevel[];
  readonly sweeps: readonly SessionSweep[];
  readonly enabledSessions: ReadonlySet<SessionKind>;
  readonly enabledKillZones: ReadonlySet<KillZoneKind>;
  readonly sessionColors: Readonly<Record<SessionKind, string>>;
  readonly killZoneColors: Readonly<Record<KillZoneKind, string>>;
  readonly showHighLow: boolean;
  readonly showSweeps: boolean;
}

export function isIntradayTimeframe(timeframe: Timeframe): boolean {
  return TIMEFRAME_SECONDS[timeframe] <= TIMEFRAME_SECONDS["4h"];
}

export function buildSessionsRenderConfig(
  analysis: AnalysisResult | null,
  timeframe: Timeframe,
  settings: LayerSettings["sessions"],
  currentPrice: number | null
): SessionsRenderConfig {
  const intraday = isIntradayTimeframe(timeframe);
  const enabledSessions = new Set<SessionKind>();
  if (settings.showAsia) enabledSessions.add("asia");
  if (settings.showLondon) enabledSessions.add("london");
  if (settings.showNewYork) enabledSessions.add("newYork");

  const enabledKillZones = new Set<KillZoneKind>();
  if (settings.showLondonKz) enabledKillZones.add("londonKz");
  if (settings.showNyAmKz) enabledKillZones.add("nyAmKz");
  if (settings.showLondonCloseKz) enabledKillZones.add("londonCloseKz");

  const sessionColors: Readonly<Record<SessionKind, string>> = {
    asia: settings.asiaColor,
    london: settings.londonColor,
    newYork: settings.newYorkColor,
  };
  const killZoneColors: Readonly<Record<KillZoneKind, string>> = {
    londonKz: settings.londonKzColor,
    nyAmKz: settings.nyAmKzColor,
    londonCloseKz: settings.londonCloseKzColor,
  };

  if (!settings.enabled || !intraday || !analysis) {
    return {
      enabled: false,
      bands: [],
      killZones: [],
      levels: [],
      sweeps: [],
      enabledSessions,
      enabledKillZones,
      sessionColors,
      killZoneColors,
      showHighLow: settings.showHighLow,
      showSweeps: settings.showSweeps,
    };
  }

  return {
    enabled: true,
    bands: analysis.sessions.bands,
    killZones: analysis.sessions.killZones,
    levels: settings.showHighLow
      ? selectSessionLevels(
          analysis.sessions.levels,
          currentPrice,
          enabledSessions,
          true,
          12
        )
      : [],
    sweeps: settings.showSweeps
      ? selectSessionSweeps(analysis.sessions.sweeps, enabledSessions, 20)
      : [],
    enabledSessions,
    enabledKillZones,
    sessionColors,
    killZoneColors,
    showHighLow: settings.showHighLow,
    showSweeps: settings.showSweeps,
  };
}

export class SessionsPrimitive implements ISeriesPrimitive {
  private attachedParam: SeriesAttachedParameter | null = null;
  private readonly paneViewsList: readonly IPrimitivePaneView[];
  private config: SessionsRenderConfig = {
    enabled: false,
    bands: [],
    killZones: [],
    levels: [],
    sweeps: [],
    enabledSessions: new Set(),
    enabledKillZones: new Set(),
    sessionColors: {
      asia: "#26a69a",
      london: "#2962ff",
      newYork: "#ab47bc",
    },
    killZoneColors: {
      londonKz: "#42a5f5",
      nyAmKz: "#ffa726",
      londonCloseKz: "#ec407a",
    },
    showHighLow: true,
    showSweeps: true,
  };

  constructor() {
    this.paneViewsList = [new SessionsPaneView(this)];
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

  setSessions(next: SessionsRenderConfig): void {
    this.config = next;
    this.attachedParam?.requestUpdate();
  }

  computePrimitives(): {
    sessionRects: BandRect[];
    killZoneRects: BandRect[];
    levels: LevelLine[];
    sweeps: SweepMarker[];
  } {
    if (!this.attachedParam || !this.config.enabled) {
      return { sessionRects: [], killZoneRects: [], levels: [], sweeps: [] };
    }

    const { chart, series } = this.attachedParam;
    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    if (chartWidth <= 0) {
      return { sessionRects: [], killZoneRects: [], levels: [], sweeps: [] };
    }

    const visibleRange = timeScale.getVisibleRange();
    const firstVisible =
      visibleRange && typeof visibleRange.from === "number"
        ? visibleRange.from
        : undefined;
    const lastVisible =
      visibleRange && typeof visibleRange.to === "number"
        ? visibleRange.to
        : undefined;

    const barSpacing = Math.max(4, timeScale.options().barSpacing);

    const resolveBandCoords = (
      startTime: number,
      endTime: number,
      closedAt: number | undefined
    ): { x1: number; x2: number } | null => {
      if (firstVisible !== undefined && endTime < firstVisible) return null;
      if (lastVisible !== undefined && startTime > lastVisible) return null;

      const c1 = timeScale.timeToCoordinate(startTime as UTCTimestamp);
      const x1: number = c1 !== null ? c1 : 0;

      let x2: number | null = null;
      if (closedAt !== undefined) {
        const cClose = timeScale.timeToCoordinate(closedAt as UTCTimestamp);
        if (cClose !== null) {
          x2 = cClose;
        }
      }
      if (x2 === null) {
        const cEnd = timeScale.timeToCoordinate(endTime as UTCTimestamp);
        x2 = cEnd !== null ? cEnd + barSpacing : chartWidth;
      }

      return { x1, x2: Math.max(x1 + barSpacing, x2) };
    };

    const sessionRects: BandRect[] = [];
    for (const band of this.config.bands) {
      if (!this.config.enabledSessions.has(band.kind)) continue;
      const coords = resolveBandCoords(
        band.startTime,
        band.endTime,
        band.closedAt
      );
      if (!coords) continue;
      sessionRects.push({
        x1: coords.x1,
        x2: coords.x2,
        color: this.config.sessionColors[band.kind],
        label: SESSION_SHORT[band.kind],
      });
    }

    const killZoneRects: BandRect[] = [];
    for (const kz of this.config.killZones) {
      if (!this.config.enabledKillZones.has(kz.kind)) continue;
      const coords = resolveBandCoords(kz.startTime, kz.endTime, kz.closedAt);
      if (!coords) continue;
      killZoneRects.push({
        x1: coords.x1,
        x2: coords.x2,
        color: this.config.killZoneColors[kz.kind],
        label: KILL_ZONE_SHORT[kz.kind],
      });
    }

    const levels: LevelLine[] = [];
    if (this.config.showHighLow) {
      for (const lvl of this.config.levels) {
        if (!this.config.enabledSessions.has(lvl.sessionKind)) continue;
        if (lvl.status === "consumed") continue;
        if (lastVisible !== undefined && lvl.startTime > lastVisible) continue;

        const y = series.priceToCoordinate(lvl.price);
        if (y === null) continue;
        const c1 = timeScale.timeToCoordinate(lvl.startTime as UTCTimestamp);
        const x1: number = c1 !== null ? c1 : 0;

        levels.push({
          x1,
          x2: chartWidth,
          y,
          color: this.config.sessionColors[lvl.sessionKind],
          dashed: lvl.status === "swept",
          label: `${SESSION_SHORT[lvl.sessionKind]} ${lvl.side === "high" ? "H" : "L"}${lvl.status === "swept" ? " (swept)" : ""}`,
        });
      }
    }

    const sweeps: SweepMarker[] = [];
    if (this.config.showSweeps) {
      for (const sw of this.config.sweeps) {
        if (!this.config.enabledSessions.has(sw.sessionKind)) continue;
        if (
          (firstVisible !== undefined && sw.time < firstVisible) ||
          (lastVisible !== undefined && sw.levelStartTime > lastVisible)
        ) {
          continue;
        }
        const y = series.priceToCoordinate(sw.price);
        if (y === null) continue;
        const c1 = timeScale.timeToCoordinate(sw.levelStartTime as UTCTimestamp);
        const c2 = timeScale.timeToCoordinate(sw.time as UTCTimestamp);
        if (c2 === null && lastVisible !== undefined && sw.time > lastVisible) {
          continue;
        }
        sweeps.push({
          x1: c1 !== null ? c1 : 0,
          x2: c2 !== null ? c2 : chartWidth,
          y,
          side: sw.side,
          color: this.config.sessionColors[sw.sessionKind],
          label: `${SESSION_LABELS[sw.sessionKind]} ${sw.side} swept`,
        });
      }
    }

    return { sessionRects, killZoneRects, levels, sweeps };
  }
}
