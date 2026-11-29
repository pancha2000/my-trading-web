import { describe, expect, it } from "vitest";
import { TIMEFRAMES } from "../src/index.js";

describe("@trading-app/engine", () => {
  it("exports the 12 supported timeframes", () => {
    expect(TIMEFRAMES).toEqual([
      "1m",
      "3m",
      "5m",
      "15m",
      "30m",
      "1h",
      "2h",
      "4h",
      "6h",
      "8h",
      "12h",
      "1d",
    ]);
  });
});
