import { describe, expect, it } from "vitest";
import { analyze } from "../src/analyze.js";
import { buildScenarioMap } from "../src/scenarioMap.js";
import { DEFAULT_ENGINE_CONFIG, type AnalysisResult } from "../src/types.js";

describe("buildScenarioMap", () => {
  it("extracts nearest upside/downside liquidity magnets, conditional If-Then scenarios, and macro invalidation", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const d1Analysis: AnalysisResult = {
      ...empty,
      structure: { labels: [], trend: "bullish" },
      swings: {
        internal: [],
        major: [
          {
            id: "sw:hl",
            scope: "major",
            type: "low",
            price: 92,
            pivotTime: 1000,
            pivotIndex: 5,
            formedAt: 2000,
            confirmIndex: 15,
            status: "active",
          },
        ],
      },
      srZones: [
        {
          id: "sr:sup:1",
          low: 96,
          high: 98,
          mid: 97,
          formedAt: 1000,
          formIndex: 2,
          startTime: 500,
          lastPivotTime: 1000,
          lastPivotIndex: 2,
          pivotCount: 2,
          touchCount: 1,
          qualityTouchCount: 1,
          flipCount: 0,
          strength: 4,
          role: "support",
          status: "active",
        },
        {
          id: "sr:res:1",
          low: 108,
          high: 110,
          mid: 109,
          formedAt: 1000,
          formIndex: 2,
          startTime: 500,
          lastPivotTime: 1000,
          lastPivotIndex: 2,
          pivotCount: 2,
          touchCount: 1,
          qualityTouchCount: 1,
          flipCount: 0,
          strength: 4,
          role: "resistance",
          status: "active",
        },
      ],
      liquidity: {
        levels: [
          {
            id: "liq:eqh",
            kind: "EQH",
            side: "high",
            price: 112,
            startTime: 100,
            formedAt: 1000,
            formIndex: 3,
            pivotCount: 2,
            status: "active",
          },
          {
            id: "liq:pdl",
            kind: "PDL",
            side: "low",
            price: 94,
            startTime: 100,
            formedAt: 1000,
            formIndex: 3,
            pivotCount: 1,
            status: "active",
          },
        ],
        sweeps: [],
      },
    };

    const h4Analysis: AnalysisResult = {
      ...empty,
      fvgs: [
        {
          id: "fvg:up",
          direction: "bearish",
          initialLow: 105,
          initialHigh: 106,
          low: 105,
          high: 106,
          formedAt: 2000,
          formIndex: 10,
          startTime: 1500,
          status: "open",
        },
      ],
    };

    const map = buildScenarioMap({
      symbol: "BTCUSDT",
      currentPrice: 102,
      d1Analysis,
      h4Analysis,
      w1HighLow: { high: 120, low: 88 },
    });

    expect(map.upsideMagnets.length).toBeGreaterThan(0);
    expect(map.upsideMagnets.every((m) => m.price > 102)).toBe(true);
    expect(map.upsideMagnets[0]?.price).toBeLessThanOrEqual(
      map.upsideMagnets[1]?.price ?? Infinity
    );

    expect(map.downsideMagnets.length).toBeGreaterThan(0);
    expect(map.downsideMagnets.every((m) => m.price < 102)).toBe(true);
    expect(map.downsideMagnets[0]?.price).toBeGreaterThanOrEqual(
      map.downsideMagnets[1]?.price ?? 0
    );

    expect(map.bullishScenario).not.toBeNull();
    expect(map.bullishScenario?.zoneLow).toBe(96);
    expect(map.bullishScenario?.zoneHigh).toBe(98);
    expect(map.bullishScenario?.targetPrice).toBeGreaterThan(102);

    expect(map.bearishScenario).not.toBeNull();
    expect(map.bearishScenario?.zoneLow).toBe(105);
    expect(map.bearishScenario?.zoneHigh).toBe(106);

    expect(map.invalidationLevel).toBe(92);
    expect(map.summaryLines.length).toBeGreaterThan(0);
    expect(map.bullishScenario?.invalidation ?? Infinity).toBeLessThan(
      map.bullishScenario?.zoneLow ?? -Infinity
    );
    expect(map.bearishScenario?.invalidation ?? -Infinity).toBeGreaterThan(
      map.bearishScenario?.zoneHigh ?? Infinity
    );
  });

  it("buffers scenario invalidation beyond zero-width sub-penny FVG edges so Inv never matches the zone edge", () => {
    const empty = analyze([], DEFAULT_ENGINE_CONFIG);
    const h4WithThinSubPennyFvg: AnalysisResult = {
      ...empty,
      fvgs: [
        {
          id: "fvg:thin:pepe",
          direction: "bearish",
          initialLow: 0.0036125,
          initialHigh: 0.0036125,
          low: 0.0036125,
          high: 0.0036125,
          formedAt: 2000,
          formIndex: 10,
          startTime: 1500,
          status: "open",
        },
      ],
    };
    const subPennyMap = buildScenarioMap({
      symbol: "1000PEPEUSDT",
      currentPrice: 0.0035,
      d1Analysis: empty,
      h4Analysis: h4WithThinSubPennyFvg,
    });
    expect(subPennyMap.bearishScenario).not.toBeNull();
    expect(subPennyMap.bearishScenario?.invalidation ?? 0).toBeGreaterThan(
      subPennyMap.bearishScenario?.zoneHigh ?? Infinity
    );
    const joined = subPennyMap.summaryLines.join("\n");
    expect(joined).toContain("0.0036125-0.0036125");
    expect(joined).not.toContain("Inv > 0.0036125");
  });
});
