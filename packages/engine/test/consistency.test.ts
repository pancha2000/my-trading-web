import { describe, expect, it } from "vitest";
import {
  analyze,
  CONFIRM_TRAIL_STRATEGY_CONFIG,
  computeConfigHash,
  DEFAULT_ENGINE_CONFIG,
  evaluateMtfLiveEntries,
  getStrategyProfile,
  IncrementalEngineSession,
  isStrategyProfileName,
  migrateLegacyTradeHtfMode,
  QUALITY1H_KILLZONE_CONFIG_HASH,
  QUALITY1H_KILLZONE_STRATEGY_CONFIG,
  QUALITY1H_KILLZONE_STRATEGY_PROFILE,
  QUALITY93B_STRATEGY_CONFIG,
  runBacktest,
  STRATEGY_PROFILE_NAMES,
  TRAIL_ATR_STRATEGY_CONFIG,
  type Candle,
  type DailyBtcBiasResult,
  type TradeSetupHtfContext,
} from "../src/index.js";

function generateStructuredSeries(length: number, stepSec: number): Candle[] {
  const out: Candle[] = [];
  let price = 30000;
  for (let i = 0; i < length; i++) {
    const macroWave = Math.sin(i / 28) * 1400;
    const midWave = Math.cos(i / 11) * 520 + Math.sin(i / 5) * 260;
    const drift = i * 3.5;
    const open = price;
    const close = 30000 + drift + macroWave + midWave;
    const wickUp = 90 + ((i * 29) % 110);
    const wickDown = 90 + ((i * 37) % 110);
    const high = Math.max(open, close) + wickUp;
    const low = Math.min(open, close) - wickDown;
    out.push({
      time: 1_700_000_000 + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 200 + (i % 50) * 15,
      takerBuyVolume: close >= open ? 130 + (i % 50) * 9 : 70 + (i % 50) * 6,
    });
    price = close;
  }
  return out;
}

describe("F1/F9/F10 strategy profiles, legacy migration, and cross-path consistency", () => {
  it("exposes named strategy profiles with stable config hashes and HTF migration", () => {
    expect(STRATEGY_PROFILE_NAMES).toEqual([
      "default",
      "quality93b",
      "confirm_trail",
      "trail_atr",
      "quality1hKillzone",
    ]);
    expect(isStrategyProfileName("confirm_trail")).toBe(true);
    expect(isStrategyProfileName("trail_atr")).toBe(true);
    expect(isStrategyProfileName("quality1hKillzone")).toBe(true);
    expect(isStrategyProfileName("unknown_profile")).toBe(false);

    const def = getStrategyProfile("default");
    expect(def.name).toBe("default");
    expect(def.config).toEqual(DEFAULT_ENGINE_CONFIG);

    const q = getStrategyProfile("quality93b");
    expect(q.name).toBe("quality93b");
    expect(q.config).toEqual(QUALITY93B_STRATEGY_CONFIG);
    expect(q.config.setupStrictMode).toBe(true);
    expect(q.config.setupHtfMode).toBe("required");
    expect(q.config.setupMinScore).toBe(60);
    expect(q.config.setupTwoZoneSplit).toBe(true);
    expect(q.config.setupRequireRejectionBody).toBe(true);
    expect(q.config.setupSlAtrBuffer).toBe(0.25);
    expect(q.config.setupShockGuard).toBe(true);
    expect(q.config.setupUseHybridConfluence).toBe(true);

    // confirm_trail matches COMBO_H1b_H5a overrides on top of quality93b
    const ct = getStrategyProfile("confirm_trail");
    expect(ct.name).toBe("confirm_trail");
    expect(ct.config).toEqual(CONFIRM_TRAIL_STRATEGY_CONFIG);
    expect(ct.config).toEqual({
      ...QUALITY93B_STRATEGY_CONFIG,
      setupConfirmEntryMode: "micro_bos",
      setupExitMode: "structureBe",
      setupTrailRunnerOnSwing: true,
      setupExcludeInternalSwingTargets: true,
    });

    // trail_atr matches COMBO_H5a_H4a overrides on top of quality93b
    const ta = getStrategyProfile("trail_atr");
    expect(ta.name).toBe("trail_atr");
    expect(ta.config).toEqual(TRAIL_ATR_STRATEGY_CONFIG);
    expect(ta.config).toEqual({
      ...QUALITY93B_STRATEGY_CONFIG,
      setupExitMode: "structureBe",
      setupTrailRunnerOnSwing: true,
      setupExcludeInternalSwingTargets: true,
      setupMinAtrPct: 0.0025,
      setupMaxBarRangeAtr: 2.5,
    });

    // quality1hKillzone matches quality93b + setupRequireKillZone=true with all other research flags OFF
    const q1h = getStrategyProfile("quality1hKillzone");
    expect(q1h).toBe(QUALITY1H_KILLZONE_STRATEGY_PROFILE);
    expect(q1h.name).toBe("quality1hKillzone");
    expect(q1h.targetTimeframe).toBe("1h");
    expect(q1h.configHash).toBe(QUALITY1H_KILLZONE_CONFIG_HASH);
    expect(q1h.config).toEqual(QUALITY1H_KILLZONE_STRATEGY_CONFIG);
    expect(q1h.config).toEqual({
      ...QUALITY93B_STRATEGY_CONFIG,
      setupRequireKillZone: true,
    });
    expect(q1h.config.setupCrowdingFilter).toBe("off");
    expect(q1h.config.setupFamilies).toEqual(["poi_rejection"]);

    expect(computeConfigHash(def.config)).toBe(computeConfigHash(DEFAULT_ENGINE_CONFIG));
    expect(computeConfigHash(q.config)).not.toBe(computeConfigHash(def.config));
    expect(computeConfigHash(ct.config)).not.toBe(computeConfigHash(q.config));
    expect(computeConfigHash(ta.config)).not.toBe(computeConfigHash(q.config));
    expect(computeConfigHash(ct.config)).not.toBe(computeConfigHash(ta.config));
    expect(computeConfigHash(q1h.config)).toBe(QUALITY1H_KILLZONE_CONFIG_HASH);
    expect(computeConfigHash(q1h.config)).not.toBe(computeConfigHash(q.config));

    expect(migrateLegacyTradeHtfMode({ htfMode: "score", setupRequireHtf: true })).toBe(
      "score"
    );
    expect(migrateLegacyTradeHtfMode({ setupRequireHtf: true })).toBe("required");
    expect(migrateLegacyTradeHtfMode({ setupRequireHtf: false })).toBe("score");
    expect(migrateLegacyTradeHtfMode({ htfMode: "required", requireHtf: false })).toBe(
      "required"
    );
    expect(migrateLegacyTradeHtfMode({ requireHtf: true })).toBe("required");
    expect(migrateLegacyTradeHtfMode({ requireHtf: false })).toBe("score");
  });

  for (const profileName of STRATEGY_PROFILE_NAMES) {
    it(`produces identical causal setups across chart, incremental worker, backtest, and scanner for profile "${profileName}"`, () => {
      const cfg = getStrategyProfile(profileName).config;
      const m15Candles = generateStructuredSeries(420, 900);
      const h1Candles = generateStructuredSeries(140, 3600);
      const h4Candles = generateStructuredSeries(100, 14400);
      const d1Candles = generateStructuredSeries(60, 86400);

      const d1Raw = analyze(d1Candles, cfg);
      const h4Raw = analyze(h4Candles, cfg, undefined, {
        overlays: [{ htf: "1d", rawAnalysis: d1Raw }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });
      const h1Raw = analyze(h1Candles, cfg, undefined, {
        overlays: [{ htf: "4h", rawAnalysis: h4Raw }],
        enabled: true,
        mode: cfg.setupHtfMode,
      });

      const htfContext: TradeSetupHtfContext = {
        overlays: [
          { htf: "4h", rawAnalysis: h4Raw },
          { htf: "1h", rawAnalysis: h1Raw },
        ],
        enabled: true,
        mode: cfg.setupHtfMode,
      };

      // 1. Chart path: analyze() with unified htfContext
      const chartResult = analyze(m15Candles, cfg, undefined, htfContext);

      // 2. Worker / incremental session path with unified htfContext
      const session = new IncrementalEngineSession();
      const workerResult = session.reset(m15Candles, cfg, htfContext);
      expect(workerResult.tradeSetups).toEqual(chartResult.tradeSetups);

      // 3. Backtest path using the exact same profile config + HTF series
      const btResult = runBacktest(
        m15Candles,
        {},
        cfg,
        undefined,
        [
          { htf: "4h", candles: h4Candles },
          { htf: "1h", candles: h1Candles },
        ]
      );
      expect(btResult.setups).toEqual(chartResult.tradeSetups);

      // 4. Scanner path using analyze(m15, cfg, undefined, htfContext) -> evaluateMtfLiveEntries
      const m15ForScanner = analyze(m15Candles, cfg, undefined, htfContext);
      expect(m15ForScanner.tradeSetups).toEqual(chartResult.tradeSetups);

      const dummyBias: DailyBtcBiasResult = {
        dayKey: "2026-12-13",
        bias: "BUY",
        btcPrice: 50000,
        d1Trend: "bullish",
        h4Trend: "bullish",
        inDiscount: true,
        inPremium: false,
        pdhSwept: false,
        pdlSwept: false,
        prevWeekHigh: null,
        prevWeekLow: null,
        prevMonthHigh: null,
        prevMonthLow: null,
        keyLevels: [],
        reasons: ["test"],
        computedAt: Date.now(),
      };

      const scannerEntries = evaluateMtfLiveEntries({
        symbol: "BTCUSDT",
        profile: profileName,
        config: cfg,
        d1Analysis: d1Raw,
        h4Analysis: h4Raw,
        h1Analysis: h1Raw,
        m15Analysis: m15ForScanner,
        dailyBtcBias: dummyBias,
      });

      const scanner15mIds = scannerEntries
        .filter((e) => e.sourceTf === "15m")
        .map((e) => e.setup.id);
      const expectedActiveIds = chartResult.tradeSetups
        .filter(
          (s) =>
            (s.status === "active" || s.status === "pending") &&
            (cfg.setupHtfMode !== "required" || s.htfAligned)
        )
        .map((s) => s.id);
      expect(scanner15mIds).toEqual(expectedActiveIds);
    });
  }
});
