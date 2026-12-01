import { describe, expect, it } from "vitest";
import {
  computeScaledPriceRange,
  DEFAULT_RIGHT_OFFSET_BARS,
  isAwayFromLatestPosition,
} from "../src/chart/navigation.js";

describe("chart navigation helpers", () => {
  it("detects when viewport is away from the resting right margin", () => {
    expect(isAwayFromLatestPosition(DEFAULT_RIGHT_OFFSET_BARS)).toBe(false);
    expect(isAwayFromLatestPosition(0)).toBe(false);
    expect(isAwayFromLatestPosition(-8)).toBe(false);
    expect(isAwayFromLatestPosition(35)).toBe(false);

    // Scrolled into history
    expect(isAwayFromLatestPosition(-9)).toBe(true);
    expect(isAwayFromLatestPosition(-250)).toBe(true);

    // Dragged far right leaving wide empty space on the right
    expect(isAwayFromLatestPosition(36)).toBe(true);
    expect(isAwayFromLatestPosition(140)).toBe(true);
    expect(isAwayFromLatestPosition(60, 400)).toBe(false);
    expect(isAwayFromLatestPosition(120, 400)).toBe(true);
  });

  it("scales visible price range symmetrically in linear and log modes", () => {
    const linear = { from: 90_000, to: 100_000 };
    const zoomedIn = computeScaledPriceRange(linear, -100, false);
    expect(zoomedIn).not.toBeNull();
    if (!zoomedIn) throw new Error("Expected zoomedIn range");
    expect(zoomedIn.to - zoomedIn.from).toBeLessThan(linear.to - linear.from);
    expect((zoomedIn.from + zoomedIn.to) / 2).toBeCloseTo(95_000, 6);

    const zoomedOut = computeScaledPriceRange(linear, 100, false);
    expect(zoomedOut).not.toBeNull();
    if (!zoomedOut) throw new Error("Expected zoomedOut range");
    expect(zoomedOut.to - zoomedOut.from).toBeGreaterThan(
      linear.to - linear.from
    );
    expect((zoomedOut.from + zoomedOut.to) / 2).toBeCloseTo(95_000, 6);

    const logRange = { from: 10_000, to: 100_000 };
    const logScaled = computeScaledPriceRange(logRange, -100, true);
    expect(logScaled).not.toBeNull();
    if (!logScaled) throw new Error("Expected logScaled range");
    expect(logScaled.from).toBeGreaterThan(logRange.from);
    expect(logScaled.to).toBeLessThan(logRange.to);
    expect(Math.sqrt(logScaled.from * logScaled.to)).toBeCloseTo(
      Math.sqrt(10_000 * 100_000),
      4
    );
  });
});
