import type { SeriesMarker, Time, UTCTimestamp } from "lightweight-charts";
import {
  selectLiquiditySweeps,
  type AnalysisResult,
} from "@trading-app/engine";
import type { LayerSettings } from "../store/useChartStore.js";

function toTime(sec: number): UTCTimestamp {
  return sec as UTCTimestamp;
}

/**
 * Builds lightweight-charts SeriesMarker[] sorted ascending by time for the
 * currently enabled Swings, Market Structure, and Liquidity Sweep markers.
 */
export function buildChartMarkers(
  result: AnalysisResult | null,
  layers: LayerSettings
): SeriesMarker<Time>[] {
  if (!result) return [];

  const markers: SeriesMarker<Time>[] = [];
  const structureSwingIds = new Set<string>();

  if (layers.structure.enabled) {
    for (const label of result.structure.labels) {
      if (label.status !== "active") continue;
      structureSwingIds.add(label.swingId);
      const isBullish = label.label === "HH" || label.label === "HL";
      markers.push({
        time: toTime(label.pivotTime),
        position: label.type === "high" ? "aboveBar" : "belowBar",
        color: isBullish
          ? layers.structure.bullishColor
          : layers.structure.bearishColor,
        shape: label.type === "high" ? "arrowDown" : "arrowUp",
        text: label.label,
        size: 1,
      });
    }
  }

  if (layers.swings.enabled) {
    for (const sw of result.swings.internal) {
      markers.push({
        time: toTime(sw.pivotTime),
        position: sw.type === "high" ? "aboveBar" : "belowBar",
        color: layers.swings.internalColor,
        shape: "circle",
        size: 0.4,
      });
    }

    for (const sw of result.swings.major) {
      if (structureSwingIds.has(sw.id)) continue;
      markers.push({
        time: toTime(sw.pivotTime),
        position: sw.type === "high" ? "aboveBar" : "belowBar",
        color: layers.swings.majorColor,
        shape: "circle",
        size: 0.9,
      });
    }
  }

  if (layers.liquidity.enabled && layers.liquidity.showSweeps) {
    const sweeps = selectLiquiditySweeps(
      result.liquidity.sweeps,
      layers.liquidity.showPdhPdl,
      25
    );
    const seenSweepCandles = new Set<string>();
    for (const sw of sweeps) {
      const key = `${String(sw.time)}:${sw.side}`;
      if (seenSweepCandles.has(key)) continue;
      seenSweepCandles.add(key);
      markers.push({
        time: toTime(sw.time),
        position: sw.side === "high" ? "aboveBar" : "belowBar",
        color: layers.liquidity.sweepColor,
        shape: "circle",
        text: "Sweep",
        size: 0.5,
      });
    }
  }

  markers.sort((a, b) => (a.time as number) - (b.time as number));
  return markers;
}
