import { describe, expect, it } from "vitest";
import type { SwingPoint } from "../src/types.js";
import {
  detectMarketStructure,
  getCurrentMarketTrend,
} from "../src/structure.js";

function swing(
  idx: number,
  type: "high" | "low",
  price: number,
  n = 10
): SwingPoint {
  return {
    id: `swing:major:${type}:${String(1000 + idx * 60)}`,
    scope: "major",
    type,
    price,
    pivotTime: 1000 + idx * 60,
    pivotIndex: idx,
    formedAt: 1000 + (idx + n) * 60,
    confirmIndex: idx + n,
    status: "active",
  };
}

describe("detectMarketStructure", () => {
  it("labels HH/HL after alternating swings and detects bullish trend", () => {
    const swings = [
      swing(10, "low", 100),
      swing(20, "high", 120),
      swing(30, "low", 105),
      swing(40, "high", 130),
    ];

    const res = detectMarketStructure(swings);
    expect(res.labels.map((l) => [l.label, l.status])).toEqual([
      ["HL", "active"],
      ["HH", "active"],
    ]);
    expect(res.trend).toBe("bullish");
  });

  it("labels LH/LL and detects bearish trend", () => {
    const swings = [
      swing(10, "high", 130),
      swing(20, "low", 105),
      swing(30, "high", 120),
      swing(40, "low", 95),
    ];

    const res = detectMarketStructure(swings);
    expect(res.labels.map((l) => [l.label, l.status])).toEqual([
      ["LH", "active"],
      ["LL", "active"],
    ]);
    expect(res.trend).toBe("bearish");
  });

  it("collapses consecutive same-type pivots to the more extreme one and marks superseded", () => {
    const swings = [
      swing(10, "low", 100),
      swing(20, "high", 120),
      swing(30, "low", 105), // HL
      swing(40, "high", 115), // LH (since < 120)
      swing(50, "high", 125), // higher consecutive high -> supersedes LH(115) and becomes HH vs 120
    ];

    const res = detectMarketStructure(swings);
    expect(res.labels).toHaveLength(3);
    expect(res.labels[0]?.label).toBe("HL");
    expect(res.labels[0]?.status).toBe("active");
    expect(res.labels[1]?.label).toBe("LH");
    expect(res.labels[1]?.status).toBe("superseded");
    expect(res.labels[1]?.supersededAt).toBe(swings[4]?.formedAt);
    expect(res.labels[2]?.label).toBe("HH");
    expect(res.labels[2]?.status).toBe("active");
    expect(res.trend).toBe("bullish");
  });

  it("ignores less extreme consecutive same-type pivots", () => {
    const swings = [
      swing(10, "low", 100),
      swing(20, "high", 120),
      swing(30, "low", 105), // HL
      swing(40, "high", 130), // HH
      swing(50, "high", 122), // consecutive high <= 130 -> ignored
    ];

    const res = detectMarketStructure(swings);
    expect(res.labels.map((l) => [l.label, l.price, l.status])).toEqual([
      ["HL", 105, "active"],
      ["HH", 130, "active"],
    ]);
    expect(res.trend).toBe("bullish");
  });

  it("returns ranging when structure is mixed or insufficient", () => {
    const swings = [
      swing(10, "low", 100),
      swing(20, "high", 120),
      swing(30, "low", 105), // HL
      swing(40, "high", 115), // LH
    ];

    const res = detectMarketStructure(swings);
    expect(res.trend).toBe("ranging");
  });
});

describe("getCurrentMarketTrend", () => {
  it("returns latest major BOS/CHoCH trendAfter over lagging structure.trend and falls back cleanly", () => {
    expect(getCurrentMarketTrend(null)).toBe("ranging");

    // Fallback to structure.trend when no major breaks exist
    expect(
      getCurrentMarketTrend({
        structure: { labels: [], trend: "bullish" },
        structureBreaks: { internal: [], major: [] },
      })
    ).toBe("bullish");

    // Uses latest major break by formedAt (tie-broken by last array order) even while structure.trend lags
    expect(
      getCurrentMarketTrend({
        structure: { labels: [], trend: "bullish" },
        structureBreaks: {
          internal: [],
          major: [
            {
              id: "brk:1",
              type: "BOS",
              direction: "bullish",
              level: 110,
              pivotTime: 1000,
              breakTime: 2000,
              scope: "major",
              trendBefore: "none",
              trendAfter: "bullish",
              formedAt: 2000,
              status: "active",
            },
            {
              id: "brk:2",
              type: "CHoCH",
              direction: "bearish",
              level: 95,
              pivotTime: 2500,
              breakTime: 3000,
              scope: "major",
              trendBefore: "bullish",
              trendAfter: "bearish",
              formedAt: 3000,
              status: "active",
            },
          ],
        },
      })
    ).toBe("bearish");
  });
});
