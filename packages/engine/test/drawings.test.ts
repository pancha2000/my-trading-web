import { describe, expect, it } from "vitest";
import {
  computePositionMetrics,
  isDrawingVisibleOnTimeframe,
} from "../src/drawings.js";

describe("manual drawings helpers", () => {
  it("evaluates timeframe visibility for 'all' and 'downward' modes", () => {
    expect(
      isDrawingVisibleOnTimeframe({ sourceTf: "15m", visibility: "all" }, "1d")
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe({ sourceTf: "4h", visibility: "all" }, "1m")
    ).toBe(true);

    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "4h"
      )
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "1h"
      )
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "15m"
      )
    ).toBe(true);
    expect(
      isDrawingVisibleOnTimeframe(
        { sourceTf: "4h", visibility: "downward" },
        "1d"
      )
    ).toBe(false);
  });

  it("computes riskPct, rewardPct, and R:R cleanly for long and short positions", () => {
    const longOk = computePositionMetrics("long_position", 100, 95, 115);
    expect(longOk.valid).toBe(true);
    expect(longOk.riskPct).toBeCloseTo(5, 4);
    expect(longOk.rewardPct).toBeCloseTo(15, 4);
    expect(longOk.rr).toBeCloseTo(3, 4);

    const shortOk = computePositionMetrics("short_position", 100, 105, 90);
    expect(shortOk.valid).toBe(true);
    expect(shortOk.riskPct).toBeCloseTo(5, 4);
    expect(shortOk.rewardPct).toBeCloseTo(10, 4);
    expect(shortOk.rr).toBeCloseTo(2, 4);

    expect(computePositionMetrics("long_position", 100, 102, 110).valid).toBe(
      false
    );
    expect(computePositionMetrics("long_position", 100, 95, 99).valid).toBe(
      false
    );
    expect(computePositionMetrics("short_position", 100, 98, 90).valid).toBe(
      false
    );
    expect(computePositionMetrics("short_position", 100, 105, 102).valid).toBe(
      false
    );
    expect(computePositionMetrics("long_position", 0, -5, 10).valid).toBe(
      false
    );
  });
});
