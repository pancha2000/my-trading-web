import { describe, expect, it } from "vitest";
import {
  computeSafeLeverage,
  formatSignalPrice,
  formatTradeSignalMessage,
  formatTradeUpdateMessage,
} from "../src/signalFormatter.js";
import type { TrackedTrade } from "../src/tradeMonitor.js";

describe("Phase 10 signalFormatter", () => {
  it("computes safe leverage bounded [2, maxLeverage] from SL percentage", () => {
    // 0.5% SL -> floor(65 / 0.5) = 130 -> clamped to 30
    expect(computeSafeLeverage(100, 99.5)).toBe(30);
    // 5% SL -> floor(65 / 5) = 13
    expect(computeSafeLeverage(100, 95)).toBe(13);
    // 40% SL -> floor(65 / 40) = 1 -> clamped to 2
    expect(computeSafeLeverage(100, 60)).toBe(2);
    // Tiny SL < 0.25% uses 0.25% floor -> max 30 (or custom maxLeverage 20)
    expect(computeSafeLeverage(100, 99.9, 20)).toBe(20);
  });

  it("formats long and short signal cards with 4 leveraged ROI targets and half-risk wallet sizing", () => {
    const longCard = formatTradeSignalMessage({
      symbol: "BTCUSDT",
      direction: "long",
      entry1: 60000,
      entryMode: "limit",
      zone2Entry: 58500,
      stopLoss: 57000, // 5% SL -> 13x leverage
      tp1: 66000,
      tp2: 72000,
      riskMultiplier: 0.5, // Half risk -> 1.5% wallet size
      tradeId: "trade:abc12345",
      timeframe: "4h",
      profileTag: "KZ",
      score: 88,
      warnings: ["BTC Intraday Caution active"],
    });
    expect(longCard.text).toContain("*BTCUSDT LONG 📈* [4h · KZ] · Score 88/100");

    expect(longCard.leverage).toBe(13);
    expect(longCard.walletPct).toBeCloseTo(1.5, 2);
    expect(longCard.targets).toHaveLength(4);
    expect(longCard.targets[0]?.roiPct).toBe(50);
    // +50% ROI at 13x = +3.84615% -> 60000 * (1 + 0.5/13) = 62307.69
    expect(longCard.targets[0]?.price).toBeCloseTo(60000 * (1 + 0.5 / 13), 1);
    expect(longCard.targets[3]?.roiPct).toBe(200);
    expect(longCard.text).toContain("BTCUSDT");
    expect(longCard.text).toContain("LONG 📈");
    expect(longCard.text).toContain("Leverage 13x (Cross)");
    expect(longCard.text).toContain("58500");
    expect(longCard.text).toContain(
      "⚠️ HALF RISK · Use Half Wallet Size (1.5% vs 3% normal)"
    );
    expect(longCard.text).not.toContain("\nUse 1.5% Wallet Size");
    expect(longCard.text).toContain("ID: trade:abc12345");
    expect(longCard.text).toContain("Manage Your Risk");

    const explicitHalfTier = formatTradeSignalMessage({
      symbol: "1000PEPEUSDT",
      direction: "short",
      entry1: 0.0036125,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 0.00375,
      tp1: 0.003105,
      tp2: null,
      riskTier: "half",
      riskMultiplier: 1,
      tradeId: "setup:short:pepe:1",
    });
    expect(explicitHalfTier.walletPct).toBeCloseTo(1.5, 2);
    expect(explicitHalfTier.text).toContain("Entry (LIMIT): 0.0036125");
    expect(explicitHalfTier.text).toContain("Stop Loss: 0.003750");
    expect(explicitHalfTier.text).toContain("Structural TP1: 0.003105");
    expect(explicitHalfTier.text).toContain(
      "⚠️ HALF RISK · Use Half Wallet Size (1.5% vs 3% normal)"
    );
    expect(explicitHalfTier.text).not.toContain("\nUse 1.5% Wallet Size");

    const prefixedSignal = formatTradeSignalMessage({
      symbol: "ETHUSDT",
      direction: "long",
      entry1: 3000,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 2900,
      tp1: 3300,
      tp2: null,
      riskTier: "full",
      riskMultiplier: 1,
      tradeId: "trade:live:ETHUSDT:1700000000:abcd",
    });
    expect(prefixedSignal.text).not.toContain("HALF RISK");
    expect(prefixedSignal.text).toContain(
      "ID: trade:live:ETHUSDT:1700000000:abcd"
    );

    const shortCard = formatTradeSignalMessage({
      symbol: "SOLUSDT",
      direction: "short",
      entry1: 200,
      entryMode: "market",
      zone2Entry: null,
      stopLoss: 210, // 5% SL -> uncapped 13x -> altcoin cap 10x
      tp1: 180,
      tp2: null,
      riskMultiplier: 1,
    });
    expect(shortCard.leverage).toBe(10);
    expect(shortCard.targets[0]?.price).toBeCloseTo(200 * (1 - 0.5 / 10), 2);
    expect(shortCard.text).toContain("SHORT 📉");
    expect(shortCard.text).toContain("Use 3% Wallet Size");

    // Conservative default leverage caps: 15x BTC/ETH, 10x altcoins, wider stops keep lower leverage
    const tightBtc = formatTradeSignalMessage({
      symbol: "BTCUSDT",
      direction: "long",
      entry1: 60000,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 59700, // 0.5% SL -> uncapped would be 130x -> capped 15x
      tp1: 63000,
      tp2: null,
      riskMultiplier: 1,
    });
    expect(tightBtc.leverage).toBe(15);

    const tightEth = formatTradeSignalMessage({
      symbol: "ETHUSDT",
      direction: "long",
      entry1: 3000,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 2985, // 0.5% SL -> capped 15x
      tp1: 3150,
      tp2: null,
      riskMultiplier: 1,
    });
    expect(tightEth.leverage).toBe(15);

    const tightAlt = formatTradeSignalMessage({
      symbol: "1000PEPEUSDT",
      direction: "short",
      entry1: 0.004,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 0.00402, // 0.5% SL -> capped 10x
      tp1: 0.0038,
      tp2: null,
      riskMultiplier: 1,
    });
    expect(tightAlt.leverage).toBe(10);

    const wideAlt = formatTradeSignalMessage({
      symbol: "SOLUSDT",
      direction: "long",
      entry1: 100,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 90, // 10% SL -> floor(65/10) = 6x (< 10x cap)
      tp1: 125,
      tp2: null,
      riskMultiplier: 1,
    });
    expect(wideAlt.leverage).toBe(6);
  });

  it("formats prices across magnitudes including sub-penny tokens", () => {
    expect(formatSignalPrice(0.00001234)).toBe("0.00001234");
    expect(formatSignalPrice(0.00005)).toBe("0.00005");
    expect(formatSignalPrice(0.0036125)).toBe("0.0036125");
    expect(formatSignalPrice(0.003612)).toBe("0.003612");
    expect(formatSignalPrice(0.0036)).toBe("0.003600");
    expect(formatSignalPrice(0.45128)).toBe("0.45128");
    expect(formatSignalPrice(0.45)).toBe("0.4500");
    expect(formatSignalPrice(12.3456)).toBe("12.3456");
    expect(formatSignalPrice(12.3)).toBe("12.300");
    expect(formatSignalPrice(250.5)).toBe("250.50");
    expect(formatSignalPrice(65123.456)).toBe("65123.46");
  });

  it("formats actionable live trade update notifications", () => {
    const baseTrade: TrackedTrade = {
      id: "trade:BTCUSDT:1700000000",
      symbol: "BTCUSDT",
      timeframe: "4h",
      source: "scanner_live",
      mode: "paper",
      direction: "long",
      status: "active",
      entry1: 60000,
      zone2Entry: 58500,
      zone2Filled: false,
      zone2Skipped: false,
      filledRiskUnits: 0.5,
      effectiveEntry: 60000,
      initialStopLoss: 57000,
      currentStopLoss: 60000,
      tp1: 66000,
      tp2: 72000,
      tp1Hit: true,
      tp2Hit: false,
      remainingPct: 50,
      realizedR: 1.0,
      unrealizedR: 0.9,
      riskMultiplier: 1,
      alerts: [],
      notes: "",
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_900_000,
      filledAt: 1_700_000_300_000,
      closedAt: null,
      closeReason: null,
      lastEvaluatedBarTime: 1_700_000_900,
    };

    const tp1Msg = formatTradeUpdateMessage(baseTrade, {
      code: "TP1_HIT",
      severity: "info",
      message: "TP1 hit",
      at: 1_700_000_900_000,
    });
    expect(tp1Msg).toContain("BTCUSDT");
    expect(tp1Msg).toContain("TP1 HIT");

    const skipMsg = formatTradeUpdateMessage(baseTrade, {
      code: "SKIP_ZONE_2",
      severity: "warn",
      message: "Shock",
      at: 1_700_000_900_000,
    });
    expect(skipMsg).toContain("Cancel 2nd Entry");

    const weakMsg = formatTradeUpdateMessage(baseTrade, {
      code: "WEAKENING",
      severity: "warn",
      message: "Opp abs",
      at: 1_700_000_900_000,
    });
    expect(weakMsg).toContain("early");
    expect(weakMsg).toContain("ID: trade:BTCUSDT:1700000000");

    const watchCancelTrade: TrackedTrade = {
      ...baseTrade,
      id: "trade:watch:1000PEPEUSDT:1700000000",
      symbol: "1000PEPEUSDT",
      status: "cancelled",
      closeReason: "Volatility shock guard",
    };
    const cancelMsg = formatTradeUpdateMessage(watchCancelTrade, {
      code: "CANCEL_SHOCK",
      severity: "warn",
      message: "Volatility shock guard",
      at: 1_700_001_200_000,
    });
    expect(cancelMsg).toContain("ID: trade:watch:1000PEPEUSDT:1700000000");

    const setupWeakTrade: TrackedTrade = {
      ...baseTrade,
      id: "setup:short:BNBUSDT:1700000500",
      symbol: "BNBUSDT",
      direction: "short",
    };
    const setupWeakMsg = formatTradeUpdateMessage(setupWeakTrade, {
      code: "WEAKENING",
      severity: "warn",
      message: "Opposing momentum",
      at: 1_700_001_300_000,
    });
    expect(setupWeakMsg).toContain("ID: setup:short:BNBUSDT:1700000500");

    const slClosed: TrackedTrade = {
      ...baseTrade,
      status: "closed",
      realizedR: -1.0,
      closeReason: "SL Hit",
    };
    const slMsg = formatTradeUpdateMessage(slClosed, {
      code: "SL_HIT",
      severity: "danger",
      message: "SL Hit",
      at: 1_700_001_800_000,
    });
    expect(slMsg).toContain("-1.00R");
  });

  it("labels Watch Plan cards with UNCONFIRMED WATCH LIMIT while leaving confirmed setups clean", () => {
    const watchByCategory = formatTradeSignalMessage({
      symbol: "ETHUSDT",
      direction: "short",
      entry1: 3200,
      entryMode: "limit",
      zone2Entry: 3250,
      stopLoss: 3310,
      tp1: 2950,
      tp2: 2800,
      riskTier: "full",
      riskMultiplier: 1,
      category: "Watch Plan",
      tradeId: "custom-watch-1",
      timeframe: "4h",
      score: 84,
    });
    expect(watchByCategory.text).toContain("⚠️ UNCONFIRMED WATCH LIMIT (Pre-Entry)");

    const watchById = formatTradeSignalMessage({
      symbol: "SOLUSDT",
      direction: "long",
      entry1: 150,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 145,
      tp1: 165,
      tp2: null,
      riskTier: "full",
      riskMultiplier: 1,
      tradeId: "watch:4h:ob:sol:1",
    });
    expect(watchById.text).toContain("⚠️ UNCONFIRMED WATCH LIMIT (Pre-Entry)");

    const confirmedSetup = formatTradeSignalMessage({
      symbol: "SOLUSDT",
      direction: "long",
      entry1: 150,
      entryMode: "limit",
      zone2Entry: null,
      stopLoss: 145,
      tp1: 165,
      tp2: null,
      riskTier: "full",
      riskMultiplier: 1,
      category: "Swing",
      tradeId: "setup:long:sol:1",
    });
    expect(confirmedSetup.text).not.toContain("UNCONFIRMED WATCH LIMIT");
  });
});
