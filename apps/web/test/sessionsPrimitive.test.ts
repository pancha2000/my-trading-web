import { describe, expect, it } from "vitest";
import { analyze, DEFAULT_ENGINE_CONFIG, type Candle } from "@trading-app/engine";
import {
  buildSessionsRenderConfig,
  isIntradayTimeframe,
} from "../src/chart/sessionsPrimitive.js";
import { DEFAULT_LAYER_SETTINGS } from "../src/store/useChartStore.js";

describe("sessions primitive helpers", () => {
  it("shows sessions only on intraday timeframes (1m through 4h) and hides 6h+", () => {
    expect(isIntradayTimeframe("1m")).toBe(true);
    expect(isIntradayTimeframe("15m")).toBe(true);
    expect(isIntradayTimeframe("1h")).toBe(true);
    expect(isIntradayTimeframe("4h")).toBe(true);
    expect(isIntradayTimeframe("6h")).toBe(false);
    expect(isIntradayTimeframe("8h")).toBe(false);
    expect(isIntradayTimeframe("12h")).toBe(false);
    expect(isIntradayTimeframe("1d")).toBe(false);
  });

  it("disables session geometry on 6h+ and respects per-session/sweep toggles", () => {
    const startSec = Math.floor(Date.parse("2025-04-01T00:00:00Z") / 1000);
    const candles: Candle[] = [];
    for (let h = 0; h < 12; h++) {
      candles.push({
        time: startSec + h * 3600,
        open: 100,
        high: h === 2 ? 120 : h === 9 ? 122 : 110,
        low: 90,
        close: h === 9 ? 118 : 100,
        volume: 100,
      });
    }
    const analysis = analyze(candles, DEFAULT_ENGINE_CONFIG);

    const enabledSessions = {
      ...DEFAULT_LAYER_SETTINGS.sessions,
      enabled: true,
    };
    const on1h = buildSessionsRenderConfig(
      analysis,
      "1h",
      enabledSessions,
      118
    );
    expect(on1h.enabled).toBe(true);
    expect(on1h.bands.length).toBeGreaterThan(0);
    expect(on1h.levels.length).toBeGreaterThan(0);
    expect(on1h.sweeps.length).toBeGreaterThan(0);

    const on6h = buildSessionsRenderConfig(
      analysis,
      "6h",
      enabledSessions,
      118
    );
    expect(on6h.enabled).toBe(false);
    expect(on6h.bands).toHaveLength(0);
    expect(on6h.levels).toHaveLength(0);

    const noSweepsOrAsia = buildSessionsRenderConfig(
      analysis,
      "1h",
      {
        ...enabledSessions,
        showAsia: false,
        showHighLow: false,
        showSweeps: false,
      },
      118
    );
    expect(noSweepsOrAsia.enabled).toBe(true);
    expect(noSweepsOrAsia.levels).toHaveLength(0);
    expect(noSweepsOrAsia.sweeps).toHaveLength(0);
    expect(noSweepsOrAsia.enabledSessions.has("asia")).toBe(false);
  });
});
