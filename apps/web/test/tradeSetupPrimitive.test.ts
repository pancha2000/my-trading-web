import { describe, expect, it } from "vitest";
import type { TradeSetup } from "@trading-app/engine";
import { formatSetupRBadge } from "../src/chart/tradeSetupPrimitive.js";

function makeSetup(overrides: Partial<TradeSetup>): TradeSetup {
  return {
    id: "s1",
    direction: "long",
    poiKind: "ob",
    poiId: "ob:1",
    poiLow: 95,
    poiHigh: 105,
    entry: 100,
    effectiveEntry: 100,
    stopLoss: 90,
    tp1: 120,
    tp2: 140,
    risk: 10,
    tp1Rr: 2,
    tp2Rr: 4,
    rewardRisk: 4,
    score: 75,
    reasons: ["Valid OB", "Discount"],
    reasonsLine: "Valid OB · Discount",
    htfAligned: false,
    hasSweep: false,
    hasValidPoiBonus: true,
    inPdZone: true,
    inKillZone: false,
    hasDisplacement: false,
    dcaEnabled: false,
    dcaAdds: [],
    strictMode: true,
    inOteZone: false,
    riskTier: "half",
    riskMultiplier: 0.5,
    hasVpConfluence: false,
    hasSrConfluence: false,
    hasAbsorption: false,
    formedAt: 1000,
    formIndex: 10,
    status: "pending",
    realizedR: null,
    ...overrides,
  };
}

describe("formatSetupRBadge", () => {
  it("displays exact -1R when stopped and realizedR when resolved as tp1 or tp2", () => {
    expect(
      formatSetupRBadge(makeSetup({ status: "stopped", realizedR: -1 }))
    ).toBe("-1R");
    expect(
      formatSetupRBadge(makeSetup({ status: "tp1", realizedR: 2.34 }))
    ).toBe("+2.3R");
    expect(
      formatSetupRBadge(makeSetup({ status: "tp2", realizedR: 4.0 }))
    ).toBe("+4.0R");
    expect(
      formatSetupRBadge(makeSetup({ status: "pending", realizedR: null }))
    ).toBe("4.0R");
  });
});
