import { describe, expect, it } from "vitest";
import {
  detectEstimatedLiquidations,
  selectEstimatedLiquidations,
} from "../src/liquidations.js";
import type { Candle, SwingPoint } from "../src/types.js";

function liqCandle(
  idx: number,
  open: number,
  high: number,
  low: number,
  close: number
): Candle {
  return {
    time: 1_700_000_000 + idx * 900,
    open,
    high,
    low,
    close,
    volume: 100,
  };
}

function majorSwing(
  idx: number,
  type: "high" | "low",
  price: number,
  n = 2
): SwingPoint {
  return {
    id: `sw:${type}:${String(idx)}`,
    scope: "major",
    type,
    price,
    pivotTime: 1_700_000_000 + idx * 900,
    pivotIndex: idx,
    formedAt: 1_700_000_000 + (idx + n) * 900,
    confirmIndex: idx + n,
    status: "active",
  };
}

describe("detectEstimatedLiquidations", () => {
  it("projects 10x/25x/50x clusters causally, merges nearby clusters, and marks consumed on trade-through", () => {
    // Swing low 1000 confirms at bar 4 -> projects long_liq at 981 (50x), 962 (25x), 905 (10x)
    // Second swing low 1000.2 confirms at bar 8 (ATR = 50 -> 0.5*ATR=25) -> merges into same clusters (weight=2)!
    // Bar 10 drops to low 975 -> consumes 50x (981), keeps 25x (962) and 10x (905) active!
    const candles: Candle[] = Array.from({ length: 12 }, (_, i) =>
      i === 10
        ? liqCandle(i, 995, 998, 975, 985)
        : liqCandle(i, 1005, 1015, 995, 1008)
    );
    const atr = candles.map(() => 50);
    const swings: SwingPoint[] = [
      majorSwing(2, "low", 1000, 2), // confirmIndex = 4
      majorSwing(6, "low", 1000.2, 2), // confirmIndex = 8
      majorSwing(3, "high", 1200, 2), // confirmIndex = 5 -> short_liq at 1222.8, 1245.6, 1314
    ];

    const clusters = detectEstimatedLiquidations(candles, swings, atr);

    // 3 clusters from swing 1 + 3 short clusters from swing 2; swing 3 merged into swing 1's 3 active clusters!
    expect(clusters).toHaveLength(6);

    const fiftyX = clusters.find(
      (c) => c.side === "long_liq" && c.leverageTier === 50
    );
    expect(fiftyX?.price).toBeCloseTo(1000 * (1 - 0.019), 6);
    expect(fiftyX?.weight).toBe(2);
    expect(fiftyX?.status).toBe("consumed");
    expect(fiftyX?.consumedAt).toBe(candles[10]?.time);
    expect(fiftyX?.estimated).toBe(true);

    const twentyFiveX = clusters.find(
      (c) => c.side === "long_liq" && c.leverageTier === 25
    );
    expect(twentyFiveX?.status).toBe("active");
    expect(twentyFiveX?.weight).toBe(2);

    const activeSelected = selectEstimatedLiquidations(clusters, 990, 3);
    expect(activeSelected.every((c) => c.status === "active")).toBe(true);
    expect(activeSelected).toHaveLength(3);
  });
});
