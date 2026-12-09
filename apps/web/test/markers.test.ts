import { describe, expect, it } from "vitest";
import { analyze, type Candle } from "@trading-app/engine";
import { buildChartMarkers } from "../src/chart/markers.js";
import {
  applyLayerPreset,
  DEFAULT_LAYER_SETTINGS,
} from "../src/store/useChartStore.js";

describe("buildChartMarkers", () => {
  it("returns time-sorted markers and respects layer toggles", () => {
    const candles: Candle[] = Array.from({ length: 120 }, (_, i) => {
      const wave = Math.sin(i / 4) * 50 + Math.cos(i / 11) * 100;
      const close = 1000 + wave;
      return {
        time: 1000 + i * 60,
        open: close - 2,
        high: close + 10,
        low: close - 10,
        close,
        volume: 10,
      };
    });

    const result = analyze(candles);
    const allEnabled = applyLayerPreset(DEFAULT_LAYER_SETTINGS, "full");
    const allMarkers = buildChartMarkers(result, allEnabled);
    expect(allMarkers.length).toBeGreaterThan(0);

    for (let i = 1; i < allMarkers.length; i++) {
      const prev = allMarkers[i - 1];
      const curr = allMarkers[i];
      expect((curr?.time as number) >= (prev?.time as number)).toBe(true);
    }

    const disabled = buildChartMarkers(result, {
      ...allEnabled,
      swings: { ...allEnabled.swings, enabled: false },
      structure: { ...allEnabled.structure, enabled: false },
      displacement: { ...allEnabled.displacement, enabled: false },
    });
    expect(disabled).toEqual([]);
  });
});
