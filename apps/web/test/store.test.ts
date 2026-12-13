import { describe, expect, it } from "vitest";
import {
  applyLayerPreset,
  DEFAULT_LAYER_SETTINGS,
  detectLayerPreset,
  inferStrategyProfileFromLayers,
  loadPersistedSettings,
  migratePersistedSettings,
  savePersistedSettings,
  SETTINGS_SCHEMA_VERSION,
  useChartStore,
  type LayerSettings,
} from "../src/store/useChartStore.js";

function createMemoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("useChartStore persistence and presets", () => {
  it("persists and restores every layer setting and chart state", () => {
    const storage = createMemoryStorage();

    const customLayers: LayerSettings = {
      swings: {
        enabled: false,
        internalColor: "#112233",
        majorColor: "#445566",
        internalN: 5,
        majorN: 14,
      },
      structure: {
        enabled: false,
        bullishColor: "#101010",
        bearishColor: "#202020",
      },
      bosChoch: {
        enabled: false,
        scope: "major",
        showLabels: false,
        maxEvents: 75,
        bullishColor: "#303030",
        bearishColor: "#404040",
      },
      fvg: {
        enabled: false,
        bullishColor: "#505050",
        bearishColor: "#606060",
        minAtrMultiple: 0.4,
        maxAgeCandles: 350,
        hideFilled: false,
        maxItems: 15,
      },
      ifvg: {
        enabled: false,
        bullishColor: "#515151",
        bearishColor: "#616161",
        hideInvalidated: false,
        maxItems: 14,
      },
      ob: {
        enabled: false,
        bullishColor: "#707070",
        bearishColor: "#808080",
        useWick: true,
        requireFvg: false,
        invalidateMode: "body",
        hideWeak: true,
        maxItems: 12,
      },
      breakers: {
        enabled: false,
        bullishColor: "#717171",
        bearishColor: "#818181",
        hideWeak: true,
        hideInvalidated: false,
        maxItems: 13,
      },
      liquidity: {
        enabled: false,
        scope: "internal",
        atrTolerance: 0.25,
        showSweeps: false,
        showPdhPdl: false,
        maxItems: 18,
        maxSweeps: 30,
        eqhColor: "#909090",
        eqlColor: "#a0a0a0",
        pdColor: "#b0b0b0",
        sweepColor: "#c0c0c0",
      },
      premiumDiscount: {
        enabled: false,
        showOte: true,
        premiumColor: "#d0d0d0",
        discountColor: "#e0e0e0",
      },
      sr: {
        enabled: false,
        supportColor: "#010203",
        resistanceColor: "#040506",
        lookbackCandles: 800,
        atrTolerance: 0.75,
        maxZones: 8,
      },
      htf: {
        enabled: false,
        mode: "manual",
        htf1: "4h",
        htf2: "1d",
        showOb: false,
        showFvg: true,
        showLiquidity: false,
        showIfvg: true,
        showBreakers: false,
      },
      sessions: {
        enabled: false,
        showAsia: false,
        asiaColor: "#121212",
        showLondon: true,
        londonColor: "#232323",
        showNewYork: false,
        newYorkColor: "#343434",
        showLondonKz: false,
        londonKzColor: "#454545",
        showNyAmKz: true,
        nyAmKzColor: "#565656",
        showLondonCloseKz: false,
        londonCloseKzColor: "#676767",
        showHighLow: false,
        showSweeps: false,
      },
      displacement: {
        enabled: false,
        onlyWithFvg: false,
        bullishColor: "#111111",
        bearishColor: "#222222",
        maxItems: 40,
      },
      inducement: {
        enabled: false,
        activeColor: "#333333",
        takenColor: "#444444",
        maxItems: 15,
      },
      tradeSetup: {
        enabled: false,
        strictMode: false,
        exitMode: "partialBe",
        triggerLookbackBars: 10,
        htfMode: "score",
        entryMode: "nearEdge",
        minRr: 2.5,
        slAtrBuffer: 0.2,
        maxRiskAtr: 4.5,
        minRiskPct: 0.006,
        requireRejectionBody: false,
        dcaEnabled: true,
        minScore: 65,
        shockGuard: false,
        useHybridConfluence: false,
        twoZoneSplit: true,
        fvgMaxMitigationPct: 0.65,
        confirmEntryMode: "micro_bos",
        minAtrPct: 0.0025,
        maxBarRangeAtr: 2.5,
        trailRunnerOnSwing: true,
        excludeInternalSwingTargets: true,
        showHistory: true,
        maxItems: 8,
        entryColor: "#555555",
        slColor: "#666666",
        tpColor: "#777777",
      },
      volumeProfile: {
        enabled: true,
        lookbackCandles: 300,
        bins: 60,
        showHistogram: false,
        showValueArea: true,
      },
      orderFlow: {
        enabled: true,
        showAbsorption: false,
        showShocks: true,
        showEstLiq: true,
      },
      trendlines: {
        enabled: true,
        supportColor: "#123456",
        resistanceColor: "#654321",
        maxLines: 5,
        showBroken: true,
      },
    };

    savePersistedSettings(
      {
        version: SETTINGS_SCHEMA_VERSION,
        symbol: "ETHUSDT",
        timeframe: "1h",
        logScale: true,
        autoScale: false,
        strategyProfile: "custom",
        layers: customLayers,
      },
      storage
    );

    const loaded = loadPersistedSettings(storage);
    expect(loaded).toEqual({
      version: SETTINGS_SCHEMA_VERSION,
      symbol: "ETHUSDT",
      timeframe: "1h",
      logScale: true,
      autoScale: false,
      strategyProfile: "custom",
      layers: customLayers,
    });
  });

  it("applies Clean, Full, and Minimal presets while preserving sub-settings", () => {
    const base: LayerSettings = {
      ...DEFAULT_LAYER_SETTINGS,
      fvg: { ...DEFAULT_LAYER_SETTINGS.fvg, maxItems: 22 },
      liquidity: { ...DEFAULT_LAYER_SETTINGS.liquidity, showPdhPdl: false },
    };

    expect(DEFAULT_LAYER_SETTINGS.sr.lookbackCandles).toBe(1500);
    expect(DEFAULT_LAYER_SETTINGS.sr.atrTolerance).toBe(0.75);
    expect(DEFAULT_LAYER_SETTINGS.sr.maxZones).toBe(4);
    expect(DEFAULT_LAYER_SETTINGS.htf.enabled).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.tradeSetup.enabled).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.tradeSetup.minScore).toBe(0);
    expect(DEFAULT_LAYER_SETTINGS.tradeSetup.shockGuard).toBe(true);
    expect(DEFAULT_LAYER_SETTINGS.tradeSetup.useHybridConfluence).toBe(true);
    expect(DEFAULT_LAYER_SETTINGS.tradeSetup.twoZoneSplit).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.tradeSetup.showHistory).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.volumeProfile.enabled).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.orderFlow.enabled).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.trendlines.enabled).toBe(false);
    expect(DEFAULT_LAYER_SETTINGS.trendlines.maxLines).toBe(3);
    expect(DEFAULT_LAYER_SETTINGS.trendlines.showBroken).toBe(false);

    const clean = applyLayerPreset(base, "clean");
    expect(detectLayerPreset(clean)).toBe("clean");
    expect(clean.bosChoch.enabled).toBe(true);
    expect(clean.fvg.enabled).toBe(true);
    expect(clean.ob.enabled).toBe(true);
    expect(clean.sr.enabled).toBe(true);
    expect(clean.tradeSetup.enabled).toBe(false);
    expect(clean.swings.enabled).toBe(false);
    expect(clean.structure.enabled).toBe(false);
    expect(clean.liquidity.enabled).toBe(false);
    expect(clean.premiumDiscount.enabled).toBe(false);
    expect(clean.htf.enabled).toBe(false);
    expect(clean.sessions.enabled).toBe(false);
    expect(clean.displacement.enabled).toBe(false);
    expect(clean.inducement.enabled).toBe(false);
    expect(clean.fvg.maxItems).toBe(22);

    const minimal = applyLayerPreset(clean, "minimal");
    expect(detectLayerPreset(minimal)).toBe("minimal");
    expect(minimal.structure.enabled).toBe(true);
    expect(minimal.bosChoch.enabled).toBe(false);
    expect(minimal.ob.enabled).toBe(false);
    expect(minimal.fvg.enabled).toBe(false);

    const full = applyLayerPreset(minimal, "full");
    expect(detectLayerPreset(full)).toBe("full");
    expect(
      [
        full.swings,
        full.structure,
        full.bosChoch,
        full.fvg,
        full.ifvg,
        full.ob,
        full.breakers,
        full.liquidity,
        full.premiumDiscount,
        full.sr,
        full.htf,
        full.sessions,
        full.displacement,
        full.inducement,
        full.tradeSetup,
        full.volumeProfile,
        full.orderFlow,
        full.trendlines,
      ].every((layer) => layer.enabled)
    ).toBe(true);
    expect(full.liquidity.showPdhPdl).toBe(false);
  });

  it("migrates symbol/timeframe/colors from v16 while resetting visibility flags to v17 clean defaults", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      "trading-app:settings:v16",
      JSON.stringify({
        symbol: "SOLUSDT",
        timeframe: "4h",
        logScale: true,
        autoScale: false,
        layers: {
          ...DEFAULT_LAYER_SETTINGS,
          htf: { ...DEFAULT_LAYER_SETTINGS.htf, enabled: true },
          sessions: { ...DEFAULT_LAYER_SETTINGS.sessions, enabled: true },
          sr: {
            ...DEFAULT_LAYER_SETTINGS.sr,
            supportColor: "#112233",
            lookbackCandles: 500,
            atrTolerance: 0.5,
            maxZones: 5,
          },
          tradeSetup: { ...DEFAULT_LAYER_SETTINGS.tradeSetup, showHistory: true },
        },
      })
    );

    const loaded = loadPersistedSettings(storage);
    expect(loaded.symbol).toBe("SOLUSDT");
    expect(loaded.timeframe).toBe("4h");
    expect(loaded.logScale).toBe(true);
    expect(loaded.autoScale).toBe(false);
    expect(loaded.layers.sr.supportColor).toBe("#112233");
    expect(loaded.layers.sr.lookbackCandles).toBe(1500);
    expect(loaded.layers.sr.atrTolerance).toBe(0.75);
    expect(loaded.layers.sr.maxZones).toBe(5);
    expect(loaded.layers.htf.enabled).toBe(false);
    expect(loaded.layers.sessions.enabled).toBe(false);
    expect(loaded.layers.tradeSetup.showHistory).toBe(false);
    expect(loaded.layers.bosChoch.enabled).toBe(true);
    expect(loaded.layers.sr.enabled).toBe(true);
  });

  it("migrates v17 settings to v18 updating only old SR defaults while preserving visibility and custom values", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      "trading-app:settings:v17",
      JSON.stringify({
        symbol: "BTCUSDT",
        timeframe: "1d",
        logScale: false,
        autoScale: true,
        layers: {
          ...DEFAULT_LAYER_SETTINGS,
          sessions: { ...DEFAULT_LAYER_SETTINGS.sessions, enabled: true },
          sr: {
            ...DEFAULT_LAYER_SETTINGS.sr,
            lookbackCandles: 500,
            atrTolerance: 0.5,
          },
        },
      })
    );

    const migrated = loadPersistedSettings(storage);
    expect(migrated.layers.sessions.enabled).toBe(true);
    expect(migrated.layers.sr.lookbackCandles).toBe(1500);
    expect(migrated.layers.sr.atrTolerance).toBe(0.75);

    // Custom non-default values in v17 are preserved
    storage.setItem(
      "trading-app:settings:v17",
      JSON.stringify({
        symbol: "BTCUSDT",
        timeframe: "1d",
        logScale: false,
        autoScale: true,
        layers: {
          ...DEFAULT_LAYER_SETTINGS,
          sr: {
            ...DEFAULT_LAYER_SETTINGS.sr,
            lookbackCandles: 800,
            atrTolerance: 1.1,
          },
        },
      })
    );
    const preserved = loadPersistedSettings(storage);
    expect(preserved.layers.sr.lookbackCandles).toBe(800);
    expect(preserved.layers.sr.atrTolerance).toBe(1.1);
  });

  it("migrates v19 to v20 resetting tradeSetup.enabled to false while preserving other layer visibility", () => {
    const storage = createMemoryStorage();
    storage.setItem(
      "trading-app:settings:v19",
      JSON.stringify({
        symbol: "BTCUSDT",
        timeframe: "4h",
        logScale: false,
        autoScale: true,
        layers: {
          ...DEFAULT_LAYER_SETTINGS,
          volumeProfile: { ...DEFAULT_LAYER_SETTINGS.volumeProfile, enabled: true },
          tradeSetup: { ...DEFAULT_LAYER_SETTINGS.tradeSetup, enabled: true, exitMode: "structureBe" },
        },
      })
    );

    const loaded = loadPersistedSettings(storage);
    expect(loaded.layers.volumeProfile.enabled).toBe(true);
    expect(loaded.layers.tradeSetup.enabled).toBe(false);
    expect(loaded.layers.tradeSetup.exitMode).toBe("structureBe");
  });

  it("manages runtime-only chartMode (manual vs inspect) without persisting inspect mode to storage", () => {
    const storage = createMemoryStorage();
    const state = useChartStore.getState();
    expect(state.chartMode).toBe("manual");
    expect(state.inspectState).toBeNull();

    state.enterInspectMode("ETHUSDT", "4h", {
      id: "entry:inspect:1",
      category: "Swing",
      sourceTf: "4h",
      htfAlignedWith: ["1d"],
      setup: {
        id: "setup:inspect:1",
        direction: "long",
        poiKind: "ob",
        poiId: "ob:1",
        poiLow: 3000,
        poiHigh: 3100,
        entry: 3050,
        effectiveEntry: 3050,
        stopLoss: 2950,
        tp1: 3250,
        tp2: null,
        risk: 100,
        tp1Rr: 2,
        tp2Rr: null,
        rewardRisk: 2,
        score: 80,
        reasons: ["HTF aligned", "Valid OB"],
        reasonsLine: "HTF aligned · Valid OB",
        strictMode: true,
        htfAligned: true,
        hasSweep: true,
        hasValidPoiBonus: true,
        inPdZone: true,
        inOteZone: false,
        inKillZone: false,
        hasDisplacement: false,
        dcaEnabled: false,
        dcaAdds: [],
        riskTier: "full",
        riskMultiplier: 1,
        hasVpConfluence: false,
        hasSrConfluence: false,
        hasAbsorption: false,
        formedAt: 1_700_000_000,
        formIndex: 10,
        status: "pending",
        realizedR: null,
      },
      riskTier: "full",
      riskMultiplier: 1,
      chaseStatus: "fresh",
      progressToTp1Pct: 0,
      warnings: [],
      inspectArtifacts: {
        poi: {
          kind: "ob",
          low: 3000,
          high: 3100,
          startTime: 1_699_990_000,
          formedAt: 1_700_000_000,
          direction: "bullish",
          label: "4h Bull OB",
        },
        confirmations: [{ id: "htf", label: "HTF Aligned", passed: true }],
      },
    });

    const inspecting = useChartStore.getState();
    expect(inspecting.chartMode).toBe("inspect");
    expect(inspecting.symbol).toBe("ETHUSDT");
    expect(inspecting.timeframe).toBe("4h");
    expect(inspecting.inspectState?.toggles.poi).toBe(true);

    inspecting.toggleInspectLayer("poi");
    expect(useChartStore.getState().inspectState?.toggles.poi).toBe(false);

    // Refresh (loading from storage) stays in manual mode and does not read inspectState
    const loadedFromStorage = loadPersistedSettings(storage);
    expect("chartMode" in loadedFromStorage).toBe(false);

    useChartStore.getState().exitInspectMode();
    expect(useChartStore.getState().chartMode).toBe("manual");
    expect(useChartStore.getState().inspectState).toBeNull();
  });

  it("migrates legacy v21 settings with setupRequireHtf/requireHtf to v22 htfMode and tracks strategyProfile", () => {
    const storage = createMemoryStorage();
    expect(SETTINGS_SCHEMA_VERSION).toBe(22);

    storage.setItem(
      "trading-app:settings:v21",
      JSON.stringify({
        symbol: "solusdt",
        timeframe: "4h",
        logScale: false,
        autoScale: true,
        layers: {
          tradeSetup: {
            requireHtf: true,
            minScore: 60,
          },
        },
      })
    );

    const migrated = loadPersistedSettings(storage);
    expect(migrated.version).toBe(22);
    expect(migrated.symbol).toBe("SOLUSDT");
    expect(migrated.layers.tradeSetup.htfMode).toBe("required");
    expect("requireHtf" in migrated.layers.tradeSetup).toBe(false);

    const migratedLegacyFalse = migratePersistedSettings(
      {
        layers: {
          tradeSetup: {
            setupRequireHtf: false,
          },
        },
      },
      "trading-app:settings:v21"
    );
    expect(migratedLegacyFalse.layers.tradeSetup.htfMode).toBe("score");

    useChartStore.getState().applyStrategyProfile("quality93b");
    const qState = useChartStore.getState();
    expect(qState.strategyProfile).toBe("quality93b");
    expect(qState.layers.tradeSetup.minScore).toBe(60);
    expect(qState.layers.tradeSetup.twoZoneSplit).toBe(true);
    expect(inferStrategyProfileFromLayers(qState.layers)).toBe("quality93b");

    useChartStore.getState().applyStrategyProfile("default");
    expect(useChartStore.getState().strategyProfile).toBe("default");
    expect(
      inferStrategyProfileFromLayers(useChartStore.getState().layers)
    ).toBe("default");

    useChartStore.getState().applyStrategyProfile("confirm_trail");
    const ctState = useChartStore.getState();
    expect(ctState.strategyProfile).toBe("confirm_trail");
    expect(ctState.layers.tradeSetup.confirmEntryMode).toBe("micro_bos");
    expect(ctState.layers.tradeSetup.exitMode).toBe("structureBe");
    expect(ctState.layers.tradeSetup.trailRunnerOnSwing).toBe(true);
    expect(ctState.layers.tradeSetup.excludeInternalSwingTargets).toBe(true);
    expect(inferStrategyProfileFromLayers(ctState.layers)).toBe("confirm_trail");

    useChartStore.getState().applyStrategyProfile("trail_atr");
    const taState = useChartStore.getState();
    expect(taState.strategyProfile).toBe("trail_atr");
    expect(taState.layers.tradeSetup.minAtrPct).toBe(0.0025);
    expect(taState.layers.tradeSetup.maxBarRangeAtr).toBe(2.5);
    expect(taState.layers.tradeSetup.trailRunnerOnSwing).toBe(true);
    expect(taState.layers.tradeSetup.excludeInternalSwingTargets).toBe(true);
    expect(inferStrategyProfileFromLayers(taState.layers)).toBe("trail_atr");
  });
});
