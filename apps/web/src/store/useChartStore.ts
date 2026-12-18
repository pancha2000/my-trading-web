import { create } from "zustand";
import {
  DEFAULT_ENGINE_CONFIG,
  STRATEGY_PROFILES,
  STRATEGY_PROFILE_NAMES,
  getStrategyProfile,
  isStrategyProfileName,
  isTimeframe,
  migrateLegacyTradeHtfMode,
  type AnalysisResult,
  type EngineConfig,
  type EvaluatedPinnedItem,
  type HtfMode,
  type HtfOverlayResult,
  type ManualDrawing,
  type ManualDrawingKind,
  type MtfLiveEntry,
  type ObInvalidateMode,
  type PinnedItem,
  type StrategyProfileName,
  type StructureBreakScopeSetting,
  type SwingScope,
  type Timeframe,
  type TradeConfirmEntryMode,
  type TradeEntryMode,
  type TradeExitMode,
  type TradeHtfMode,
} from "@trading-app/engine";
import {
  clearDrawings as apiClearDrawings,
  deleteDrawing as apiDeleteDrawing,
  deletePinById,
  deletePinsBySymbol,
  fetchAuthStatus,
  fetchDrawings,
  fetchPins,
  loginOwner as apiLoginOwner,
  logoutOwner as apiLogoutOwner,
  saveDrawing as apiSaveDrawing,
  updateDrawing as apiUpdateDrawing,
  upsertPin,
  type AuthStatusResponse,
  type DrawingUpsertInput,
  type PinUpsertInput,
} from "../lib/api.js";
import type { ConnectionStatus, SymbolInfo } from "../types.js";

export const SETTINGS_SCHEMA_VERSION = 22;
const STORAGE_KEY = "trading-app:settings:v22";
const LEGACY_STORAGE_KEYS = [
  "trading-app:settings:v21",
  "trading-app:settings:v20",
  "trading-app:settings:v19",
  "trading-app:settings:v18",
  "trading-app:settings:v17",
  "trading-app:settings:v16",
  "trading-app:settings:v15",
  "trading-app:settings:v14",
  "trading-app:settings:v13",
  "trading-app:settings:v12",
  "trading-app:settings:v11",
  "trading-app:settings:v10",
  "trading-app:settings:v9",
  "trading-app:settings:v8",
  "trading-app:settings:v7",
  "trading-app:settings:v6",
  "trading-app:settings:v5",
  "trading-app:settings:v4",
  "trading-app:settings:v3",
  "trading-app:settings:v2",
];

export interface LayerSettings {
  swings: {
    enabled: boolean;
    internalColor: string;
    majorColor: string;
    internalN: number;
    majorN: number;
  };
  structure: {
    enabled: boolean;
    bullishColor: string;
    bearishColor: string;
  };
  bosChoch: {
    enabled: boolean;
    scope: StructureBreakScopeSetting;
    showLabels: boolean;
    maxEvents: number;
    bullishColor: string;
    bearishColor: string;
  };
  fvg: {
    enabled: boolean;
    bullishColor: string;
    bearishColor: string;
    minAtrMultiple: number;
    maxAgeCandles: number;
    hideFilled: boolean;
    maxItems: number;
  };
  ifvg: {
    enabled: boolean;
    bullishColor: string;
    bearishColor: string;
    hideInvalidated: boolean;
    maxItems: number;
  };
  ob: {
    enabled: boolean;
    bullishColor: string;
    bearishColor: string;
    useWick: boolean;
    requireFvg: boolean;
    invalidateMode: ObInvalidateMode;
    hideWeak: boolean;
    maxItems: number;
  };
  breakers: {
    enabled: boolean;
    bullishColor: string;
    bearishColor: string;
    hideWeak: boolean;
    hideInvalidated: boolean;
    maxItems: number;
  };
  liquidity: {
    enabled: boolean;
    scope: SwingScope;
    atrTolerance: number;
    showSweeps: boolean;
    showPdhPdl: boolean;
    maxItems: number;
    maxSweeps: number;
    eqhColor: string;
    eqlColor: string;
    pdColor: string;
    sweepColor: string;
  };
  premiumDiscount: {
    enabled: boolean;
    showOte: boolean;
    premiumColor: string;
    discountColor: string;
  };
  sr: {
    enabled: boolean;
    supportColor: string;
    resistanceColor: string;
    lookbackCandles: number;
    atrTolerance: number;
    maxZones: number;
  };
  htf: {
    enabled: boolean;
    mode: HtfMode;
    htf1: Timeframe | null;
    htf2: Timeframe | null;
    showOb: boolean;
    showFvg: boolean;
    showLiquidity: boolean;
    showIfvg: boolean;
    showBreakers: boolean;
  };
  sessions: {
    enabled: boolean;
    showAsia: boolean;
    asiaColor: string;
    showLondon: boolean;
    londonColor: string;
    showNewYork: boolean;
    newYorkColor: string;
    showLondonKz: boolean;
    londonKzColor: string;
    showNyAmKz: boolean;
    nyAmKzColor: string;
    showLondonCloseKz: boolean;
    londonCloseKzColor: string;
    showHighLow: boolean;
    showSweeps: boolean;
  };
  displacement: {
    enabled: boolean;
    onlyWithFvg: boolean;
    bullishColor: string;
    bearishColor: string;
    maxItems: number;
  };
  inducement: {
    enabled: boolean;
    activeColor: string;
    takenColor: string;
    maxItems: number;
  };
  tradeSetup: {
    enabled: boolean;
    strictMode: boolean;
    exitMode: TradeExitMode;
    triggerLookbackBars: number;
    htfMode: TradeHtfMode;
    entryMode: TradeEntryMode;
    minRr: number;
    slAtrBuffer: number;
    maxRiskAtr: number;
    minRiskPct: number;
    minScore: number;
    requireRejectionBody: boolean;
    dcaEnabled: boolean;
    shockGuard: boolean;
    useHybridConfluence: boolean;
    twoZoneSplit: boolean;
    fvgMaxMitigationPct: number;
    confirmEntryMode: TradeConfirmEntryMode;
    minAtrPct: number;
    maxBarRangeAtr: number;
    trailRunnerOnSwing: boolean;
    excludeInternalSwingTargets: boolean;
    showHistory: boolean;
    maxItems: number;
    entryColor: string;
    slColor: string;
    tpColor: string;
  };
  volumeProfile: {
    enabled: boolean;
    lookbackCandles: number;
    bins: number;
    showHistogram: boolean;
    showValueArea: boolean;
  };
  orderFlow: {
    enabled: boolean;
    showAbsorption: boolean;
    showShocks: boolean;
    showEstLiq: boolean;
  };
  trendlines: {
    enabled: boolean;
    supportColor: string;
    resistanceColor: string;
    maxLines: number;
    showBroken: boolean;
  };
}

export const DEFAULT_LAYER_SETTINGS: LayerSettings = {
  swings: {
    enabled: false,
    internalColor: "#f7a600",
    majorColor: "#2962ff",
    internalN: DEFAULT_ENGINE_CONFIG.internalSwingN,
    majorN: DEFAULT_ENGINE_CONFIG.majorSwingN,
  },
  structure: {
    enabled: false,
    bullishColor: "#26a69a",
    bearishColor: "#ef5350",
  },
  bosChoch: {
    enabled: true,
    scope: "both",
    showLabels: true,
    maxEvents: 50,
    bullishColor: "#26a69a",
    bearishColor: "#ef5350",
  },
  fvg: {
    enabled: true,
    bullishColor: "#26a69a",
    bearishColor: "#ef5350",
    minAtrMultiple: DEFAULT_ENGINE_CONFIG.fvgMinAtrMultiple,
    maxAgeCandles: DEFAULT_ENGINE_CONFIG.fvgMaxAgeCandles,
    hideFilled: true,
    maxItems: 10,
  },
  ifvg: {
    enabled: false,
    bullishColor: "#00bcd4",
    bearishColor: "#ff7043",
    hideInvalidated: true,
    maxItems: 10,
  },
  ob: {
    enabled: true,
    bullishColor: "#2962ff",
    bearishColor: "#f7525f",
    useWick: DEFAULT_ENGINE_CONFIG.obUseWick,
    requireFvg: DEFAULT_ENGINE_CONFIG.obRequireFvg,
    invalidateMode: DEFAULT_ENGINE_CONFIG.obInvalidateMode,
    hideWeak: false,
    maxItems: 10,
  },
  breakers: {
    enabled: false,
    bullishColor: "#4caf50",
    bearishColor: "#ab47bc",
    hideWeak: false,
    hideInvalidated: true,
    maxItems: 10,
  },
  liquidity: {
    enabled: false,
    scope: DEFAULT_ENGINE_CONFIG.liquidityScope,
    atrTolerance: DEFAULT_ENGINE_CONFIG.liquidityAtrTolerance,
    showSweeps: true,
    showPdhPdl: true,
    maxItems: 10,
    maxSweeps: 20,
    eqhColor: "#ef5350",
    eqlColor: "#26a69a",
    pdColor: "#9598a1",
    sweepColor: "#f7a600",
  },
  premiumDiscount: {
    enabled: false,
    showOte: false,
    premiumColor: "#ef5350",
    discountColor: "#26a69a",
  },
  sr: {
    enabled: true,
    supportColor: "#26a69a",
    resistanceColor: "#ef5350",
    lookbackCandles: DEFAULT_ENGINE_CONFIG.srLookbackCandles,
    atrTolerance: DEFAULT_ENGINE_CONFIG.srAtrTolerance,
    maxZones: DEFAULT_ENGINE_CONFIG.srMaxZones,
  },
  htf: {
    enabled: false,
    mode: "auto",
    htf1: "4h",
    htf2: null,
    showOb: true,
    showFvg: true,
    showLiquidity: true,
    showIfvg: true,
    showBreakers: true,
  },
  sessions: {
    enabled: false,
    showAsia: true,
    asiaColor: "#26a69a",
    showLondon: true,
    londonColor: "#2962ff",
    showNewYork: true,
    newYorkColor: "#ab47bc",
    showLondonKz: true,
    londonKzColor: "#42a5f5",
    showNyAmKz: true,
    nyAmKzColor: "#ffa726",
    showLondonCloseKz: true,
    londonCloseKzColor: "#ec407a",
    showHighLow: true,
    showSweeps: true,
  },
  displacement: {
    enabled: false,
    onlyWithFvg: DEFAULT_ENGINE_CONFIG.displacementOnlyWithFvg,
    bullishColor: "#26a69a",
    bearishColor: "#ef5350",
    maxItems: 25,
  },
  inducement: {
    enabled: false,
    activeColor: "#f7a600",
    takenColor: "#9598a1",
    maxItems: 10,
  },
  tradeSetup: {
    enabled: false,
    strictMode: DEFAULT_ENGINE_CONFIG.setupStrictMode,
    exitMode: DEFAULT_ENGINE_CONFIG.setupExitMode,
    triggerLookbackBars: DEFAULT_ENGINE_CONFIG.triggerLookbackBars,
    htfMode: DEFAULT_ENGINE_CONFIG.setupHtfMode,
    entryMode: DEFAULT_ENGINE_CONFIG.setupEntryMode,
    minRr: DEFAULT_ENGINE_CONFIG.setupMinRr,
    slAtrBuffer: DEFAULT_ENGINE_CONFIG.setupSlAtrBuffer,
    maxRiskAtr: DEFAULT_ENGINE_CONFIG.setupMaxRiskAtr,
    minRiskPct: DEFAULT_ENGINE_CONFIG.setupMinRiskPct,
    minScore: DEFAULT_ENGINE_CONFIG.setupMinScore,
    requireRejectionBody: DEFAULT_ENGINE_CONFIG.setupRequireRejectionBody,
    dcaEnabled: DEFAULT_ENGINE_CONFIG.setupDcaEnabled,
    shockGuard: DEFAULT_ENGINE_CONFIG.setupShockGuard,
    useHybridConfluence: DEFAULT_ENGINE_CONFIG.setupUseHybridConfluence,
    twoZoneSplit: DEFAULT_ENGINE_CONFIG.setupTwoZoneSplit,
    fvgMaxMitigationPct: DEFAULT_ENGINE_CONFIG.setupFvgMaxMitigationPct,
    confirmEntryMode: DEFAULT_ENGINE_CONFIG.setupConfirmEntryMode,
    minAtrPct: DEFAULT_ENGINE_CONFIG.setupMinAtrPct,
    maxBarRangeAtr: DEFAULT_ENGINE_CONFIG.setupMaxBarRangeAtr,
    trailRunnerOnSwing: DEFAULT_ENGINE_CONFIG.setupTrailRunnerOnSwing,
    excludeInternalSwingTargets:
      DEFAULT_ENGINE_CONFIG.setupExcludeInternalSwingTargets,
    showHistory: false,
    maxItems: 5,
    entryColor: "#2962ff",
    slColor: "#ef5350",
    tpColor: "#26a69a",
  },
  volumeProfile: {
    enabled: false,
    lookbackCandles: DEFAULT_ENGINE_CONFIG.vpLookbackCandles,
    bins: DEFAULT_ENGINE_CONFIG.vpBins,
    showHistogram: true,
    showValueArea: true,
  },
  orderFlow: {
    enabled: false,
    showAbsorption: true,
    showShocks: true,
    showEstLiq: false,
  },
  trendlines: {
    enabled: false,
    supportColor: "#f7a600",
    resistanceColor: "#ef5350",
    maxLines: DEFAULT_ENGINE_CONFIG.trendlineMaxLines,
    showBroken: false,
  },
};

export interface PersistedSettings {
  version: number;
  symbol: string;
  timeframe: Timeframe;
  logScale: boolean;
  autoScale: boolean;
  strategyProfile: StrategyProfileName | "custom";
  layers: LayerSettings;
}

const DEFAULT_SETTINGS: PersistedSettings = {
  version: SETTINGS_SCHEMA_VERSION,
  symbol: "BTCUSDT",
  timeframe: "15m",
  logScale: false,
  autoScale: true,
  strategyProfile: "default",
  layers: DEFAULT_LAYER_SETTINGS,
};

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function clampFloat(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

function pickColor(val: unknown, fallback: string): string {
  return typeof val === "string" && /^#[0-9a-fA-F]{6}$/.test(val) ? val : fallback;
}

function pickScope(
  val: unknown,
  fallback: StructureBreakScopeSetting
): StructureBreakScopeSetting {
  return val === "internal" || val === "major" || val === "both"
    ? val
    : fallback;
}

function pickOptionalTimeframe(
  val: unknown,
  fallback: Timeframe | null
): Timeframe | null {
  if (val === null || val === "") return null;
  if (typeof val === "string" && isTimeframe(val)) return val;
  return fallback;
}

function mergeLayerSettings(
  raw: unknown,
  preserveVisibility: boolean = true,
  migrateLegacySrDefaults: boolean = false,
  resetTradeSetupEnabled: boolean = false
): LayerSettings {
  if (typeof raw !== "object" || raw === null) return DEFAULT_LAYER_SETTINGS;
  const pickEnabled = (val: unknown, fallback: boolean): boolean =>
    preserveVisibility && typeof val === "boolean" ? val : fallback;
  const r = raw as Partial<LayerSettings>;
  const sw = r.swings;
  const st = r.structure;
  const bc = r.bosChoch;
  const fvg = r.fvg;
  const ifvg = r.ifvg;
  const ob = r.ob;
  const brk = r.breakers;
  const liq = r.liquidity;
  const pd = r.premiumDiscount;
  const sr = r.sr;
  const htf = r.htf;
  const sess = r.sessions;
  const disp = r.displacement;
  const idm = r.inducement;
  const setup = r.tradeSetup;
  const vp = r.volumeProfile;
  const of = r.orderFlow;
  const tl = r.trendlines;
  return {
    swings: {
      enabled: pickEnabled(
        sw?.enabled,
        DEFAULT_LAYER_SETTINGS.swings.enabled
      ),
      internalColor: pickColor(
        sw?.internalColor,
        DEFAULT_LAYER_SETTINGS.swings.internalColor
      ),
      majorColor: pickColor(
        sw?.majorColor,
        DEFAULT_LAYER_SETTINGS.swings.majorColor
      ),
      internalN: clampInt(
        sw?.internalN,
        1,
        20,
        DEFAULT_LAYER_SETTINGS.swings.internalN
      ),
      majorN: clampInt(
        sw?.majorN,
        2,
        50,
        DEFAULT_LAYER_SETTINGS.swings.majorN
      ),
    },
    structure: {
      enabled: pickEnabled(
        st?.enabled,
        DEFAULT_LAYER_SETTINGS.structure.enabled
      ),
      bullishColor: pickColor(
        st?.bullishColor,
        DEFAULT_LAYER_SETTINGS.structure.bullishColor
      ),
      bearishColor: pickColor(
        st?.bearishColor,
        DEFAULT_LAYER_SETTINGS.structure.bearishColor
      ),
    },
    bosChoch: {
      enabled: pickEnabled(
        bc?.enabled,
        DEFAULT_LAYER_SETTINGS.bosChoch.enabled
      ),
      scope: pickScope(bc?.scope, DEFAULT_LAYER_SETTINGS.bosChoch.scope),
      showLabels:
        typeof bc?.showLabels === "boolean"
          ? bc.showLabels
          : DEFAULT_LAYER_SETTINGS.bosChoch.showLabels,
      maxEvents: clampInt(
        bc?.maxEvents,
        0,
        500,
        DEFAULT_LAYER_SETTINGS.bosChoch.maxEvents
      ),
      bullishColor: pickColor(
        bc?.bullishColor,
        DEFAULT_LAYER_SETTINGS.bosChoch.bullishColor
      ),
      bearishColor: pickColor(
        bc?.bearishColor,
        DEFAULT_LAYER_SETTINGS.bosChoch.bearishColor
      ),
    },
    fvg: {
      enabled: pickEnabled(
        fvg?.enabled,
        DEFAULT_LAYER_SETTINGS.fvg.enabled
      ),
      bullishColor: pickColor(
        fvg?.bullishColor,
        DEFAULT_LAYER_SETTINGS.fvg.bullishColor
      ),
      bearishColor: pickColor(
        fvg?.bearishColor,
        DEFAULT_LAYER_SETTINGS.fvg.bearishColor
      ),
      minAtrMultiple: clampFloat(
        fvg?.minAtrMultiple,
        0,
        3.0,
        DEFAULT_LAYER_SETTINGS.fvg.minAtrMultiple
      ),
      maxAgeCandles: clampInt(
        fvg?.maxAgeCandles,
        0,
        10000,
        DEFAULT_LAYER_SETTINGS.fvg.maxAgeCandles
      ),
      hideFilled:
        typeof fvg?.hideFilled === "boolean"
          ? fvg.hideFilled
          : DEFAULT_LAYER_SETTINGS.fvg.hideFilled,
      maxItems: clampInt(
        fvg?.maxItems,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.fvg.maxItems
      ),
    },
    ifvg: {
      enabled: pickEnabled(
        ifvg?.enabled,
        DEFAULT_LAYER_SETTINGS.ifvg.enabled
      ),
      bullishColor: pickColor(
        ifvg?.bullishColor,
        DEFAULT_LAYER_SETTINGS.ifvg.bullishColor
      ),
      bearishColor: pickColor(
        ifvg?.bearishColor,
        DEFAULT_LAYER_SETTINGS.ifvg.bearishColor
      ),
      hideInvalidated:
        typeof ifvg?.hideInvalidated === "boolean"
          ? ifvg.hideInvalidated
          : DEFAULT_LAYER_SETTINGS.ifvg.hideInvalidated,
      maxItems: clampInt(
        ifvg?.maxItems,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.ifvg.maxItems
      ),
    },
    ob: {
      enabled: pickEnabled(
        ob?.enabled,
        DEFAULT_LAYER_SETTINGS.ob.enabled
      ),
      bullishColor: pickColor(
        ob?.bullishColor,
        DEFAULT_LAYER_SETTINGS.ob.bullishColor
      ),
      bearishColor: pickColor(
        ob?.bearishColor,
        DEFAULT_LAYER_SETTINGS.ob.bearishColor
      ),
      useWick:
        typeof ob?.useWick === "boolean"
          ? ob.useWick
          : DEFAULT_LAYER_SETTINGS.ob.useWick,
      requireFvg:
        typeof ob?.requireFvg === "boolean"
          ? ob.requireFvg
          : DEFAULT_LAYER_SETTINGS.ob.requireFvg,
      invalidateMode:
        ob?.invalidateMode === "wick" || ob?.invalidateMode === "body"
          ? ob.invalidateMode
          : DEFAULT_LAYER_SETTINGS.ob.invalidateMode,
      hideWeak:
        typeof ob?.hideWeak === "boolean"
          ? ob.hideWeak
          : DEFAULT_LAYER_SETTINGS.ob.hideWeak,
      maxItems: clampInt(
        ob?.maxItems,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.ob.maxItems
      ),
    },
    breakers: {
      enabled: pickEnabled(
        brk?.enabled,
        DEFAULT_LAYER_SETTINGS.breakers.enabled
      ),
      bullishColor: pickColor(
        brk?.bullishColor,
        DEFAULT_LAYER_SETTINGS.breakers.bullishColor
      ),
      bearishColor: pickColor(
        brk?.bearishColor,
        DEFAULT_LAYER_SETTINGS.breakers.bearishColor
      ),
      hideWeak:
        typeof brk?.hideWeak === "boolean"
          ? brk.hideWeak
          : DEFAULT_LAYER_SETTINGS.breakers.hideWeak,
      hideInvalidated:
        typeof brk?.hideInvalidated === "boolean"
          ? brk.hideInvalidated
          : DEFAULT_LAYER_SETTINGS.breakers.hideInvalidated,
      maxItems: clampInt(
        brk?.maxItems,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.breakers.maxItems
      ),
    },
    liquidity: {
      enabled: pickEnabled(
        liq?.enabled,
        DEFAULT_LAYER_SETTINGS.liquidity.enabled
      ),
      scope:
        liq?.scope === "internal" || liq?.scope === "major"
          ? liq.scope
          : DEFAULT_LAYER_SETTINGS.liquidity.scope,
      atrTolerance: clampFloat(
        liq?.atrTolerance,
        0.02,
        2.0,
        DEFAULT_LAYER_SETTINGS.liquidity.atrTolerance
      ),
      showSweeps:
        typeof liq?.showSweeps === "boolean"
          ? liq.showSweeps
          : DEFAULT_LAYER_SETTINGS.liquidity.showSweeps,
      showPdhPdl:
        typeof liq?.showPdhPdl === "boolean"
          ? liq.showPdhPdl
          : DEFAULT_LAYER_SETTINGS.liquidity.showPdhPdl,
      maxItems: clampInt(
        liq?.maxItems,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.liquidity.maxItems
      ),
      maxSweeps: clampInt(
        liq?.maxSweeps,
        0,
        500,
        DEFAULT_LAYER_SETTINGS.liquidity.maxSweeps
      ),
      eqhColor: pickColor(
        liq?.eqhColor,
        DEFAULT_LAYER_SETTINGS.liquidity.eqhColor
      ),
      eqlColor: pickColor(
        liq?.eqlColor,
        DEFAULT_LAYER_SETTINGS.liquidity.eqlColor
      ),
      pdColor: pickColor(
        liq?.pdColor,
        DEFAULT_LAYER_SETTINGS.liquidity.pdColor
      ),
      sweepColor: pickColor(
        liq?.sweepColor,
        DEFAULT_LAYER_SETTINGS.liquidity.sweepColor
      ),
    },
    premiumDiscount: {
      enabled: pickEnabled(
        pd?.enabled,
        DEFAULT_LAYER_SETTINGS.premiumDiscount.enabled
      ),
      showOte:
        typeof pd?.showOte === "boolean"
          ? pd.showOte
          : DEFAULT_LAYER_SETTINGS.premiumDiscount.showOte,
      premiumColor: pickColor(
        pd?.premiumColor,
        DEFAULT_LAYER_SETTINGS.premiumDiscount.premiumColor
      ),
      discountColor: pickColor(
        pd?.discountColor,
        DEFAULT_LAYER_SETTINGS.premiumDiscount.discountColor
      ),
    },
    sr: {
      enabled: pickEnabled(
        sr?.enabled,
        DEFAULT_LAYER_SETTINGS.sr.enabled
      ),
      supportColor: pickColor(
        sr?.supportColor,
        DEFAULT_LAYER_SETTINGS.sr.supportColor
      ),
      resistanceColor: pickColor(
        sr?.resistanceColor,
        DEFAULT_LAYER_SETTINGS.sr.resistanceColor
      ),
      lookbackCandles: clampInt(
        migrateLegacySrDefaults && sr?.lookbackCandles === 500
          ? 1500
          : sr?.lookbackCandles,
        0,
        5000,
        DEFAULT_LAYER_SETTINGS.sr.lookbackCandles
      ),
      atrTolerance: clampFloat(
        migrateLegacySrDefaults && sr?.atrTolerance === 0.5
          ? 0.75
          : sr?.atrTolerance,
        0.1,
        3.0,
        DEFAULT_LAYER_SETTINGS.sr.atrTolerance
      ),
      maxZones: clampInt(
        sr?.maxZones,
        1,
        20,
        DEFAULT_LAYER_SETTINGS.sr.maxZones
      ),
    },
    htf: {
      enabled: pickEnabled(
        htf?.enabled,
        DEFAULT_LAYER_SETTINGS.htf.enabled
      ),
      mode:
        htf?.mode === "auto" || htf?.mode === "manual"
          ? htf.mode
          : DEFAULT_LAYER_SETTINGS.htf.mode,
      htf1: pickOptionalTimeframe(htf?.htf1, DEFAULT_LAYER_SETTINGS.htf.htf1),
      htf2: pickOptionalTimeframe(htf?.htf2, DEFAULT_LAYER_SETTINGS.htf.htf2),
      showOb:
        typeof htf?.showOb === "boolean"
          ? htf.showOb
          : DEFAULT_LAYER_SETTINGS.htf.showOb,
      showFvg:
        typeof htf?.showFvg === "boolean"
          ? htf.showFvg
          : DEFAULT_LAYER_SETTINGS.htf.showFvg,
      showLiquidity:
        typeof htf?.showLiquidity === "boolean"
          ? htf.showLiquidity
          : DEFAULT_LAYER_SETTINGS.htf.showLiquidity,
      showIfvg:
        typeof htf?.showIfvg === "boolean"
          ? htf.showIfvg
          : DEFAULT_LAYER_SETTINGS.htf.showIfvg,
      showBreakers:
        typeof htf?.showBreakers === "boolean"
          ? htf.showBreakers
          : DEFAULT_LAYER_SETTINGS.htf.showBreakers,
    },
    sessions: {
      enabled: pickEnabled(
        sess?.enabled,
        DEFAULT_LAYER_SETTINGS.sessions.enabled
      ),
      showAsia:
        typeof sess?.showAsia === "boolean"
          ? sess.showAsia
          : DEFAULT_LAYER_SETTINGS.sessions.showAsia,
      asiaColor: pickColor(
        sess?.asiaColor,
        DEFAULT_LAYER_SETTINGS.sessions.asiaColor
      ),
      showLondon:
        typeof sess?.showLondon === "boolean"
          ? sess.showLondon
          : DEFAULT_LAYER_SETTINGS.sessions.showLondon,
      londonColor: pickColor(
        sess?.londonColor,
        DEFAULT_LAYER_SETTINGS.sessions.londonColor
      ),
      showNewYork:
        typeof sess?.showNewYork === "boolean"
          ? sess.showNewYork
          : DEFAULT_LAYER_SETTINGS.sessions.showNewYork,
      newYorkColor: pickColor(
        sess?.newYorkColor,
        DEFAULT_LAYER_SETTINGS.sessions.newYorkColor
      ),
      showLondonKz:
        typeof sess?.showLondonKz === "boolean"
          ? sess.showLondonKz
          : DEFAULT_LAYER_SETTINGS.sessions.showLondonKz,
      londonKzColor: pickColor(
        sess?.londonKzColor,
        DEFAULT_LAYER_SETTINGS.sessions.londonKzColor
      ),
      showNyAmKz:
        typeof sess?.showNyAmKz === "boolean"
          ? sess.showNyAmKz
          : DEFAULT_LAYER_SETTINGS.sessions.showNyAmKz,
      nyAmKzColor: pickColor(
        sess?.nyAmKzColor,
        DEFAULT_LAYER_SETTINGS.sessions.nyAmKzColor
      ),
      showLondonCloseKz:
        typeof sess?.showLondonCloseKz === "boolean"
          ? sess.showLondonCloseKz
          : DEFAULT_LAYER_SETTINGS.sessions.showLondonCloseKz,
      londonCloseKzColor: pickColor(
        sess?.londonCloseKzColor,
        DEFAULT_LAYER_SETTINGS.sessions.londonCloseKzColor
      ),
      showHighLow:
        typeof sess?.showHighLow === "boolean"
          ? sess.showHighLow
          : DEFAULT_LAYER_SETTINGS.sessions.showHighLow,
      showSweeps:
        typeof sess?.showSweeps === "boolean"
          ? sess.showSweeps
          : DEFAULT_LAYER_SETTINGS.sessions.showSweeps,
    },
    displacement: {
      enabled: pickEnabled(
        disp?.enabled,
        DEFAULT_LAYER_SETTINGS.displacement.enabled
      ),
      onlyWithFvg:
        typeof disp?.onlyWithFvg === "boolean"
          ? disp.onlyWithFvg
          : DEFAULT_LAYER_SETTINGS.displacement.onlyWithFvg,
      bullishColor: pickColor(
        disp?.bullishColor,
        DEFAULT_LAYER_SETTINGS.displacement.bullishColor
      ),
      bearishColor: pickColor(
        disp?.bearishColor,
        DEFAULT_LAYER_SETTINGS.displacement.bearishColor
      ),
      maxItems: clampInt(
        disp?.maxItems,
        1,
        200,
        DEFAULT_LAYER_SETTINGS.displacement.maxItems
      ),
    },
    inducement: {
      enabled: pickEnabled(
        idm?.enabled,
        DEFAULT_LAYER_SETTINGS.inducement.enabled
      ),
      activeColor: pickColor(
        idm?.activeColor,
        DEFAULT_LAYER_SETTINGS.inducement.activeColor
      ),
      takenColor: pickColor(
        idm?.takenColor,
        DEFAULT_LAYER_SETTINGS.inducement.takenColor
      ),
      maxItems: clampInt(
        idm?.maxItems,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.inducement.maxItems
      ),
    },
    tradeSetup: {
      enabled: resetTradeSetupEnabled
        ? false
        : pickEnabled(
            setup?.enabled,
            DEFAULT_LAYER_SETTINGS.tradeSetup.enabled
          ),
      strictMode:
        typeof setup?.strictMode === "boolean"
          ? setup.strictMode
          : DEFAULT_LAYER_SETTINGS.tradeSetup.strictMode,
      exitMode:
        setup?.exitMode === "singleTp" ||
        setup?.exitMode === "partialBe" ||
        setup?.exitMode === "structureBe"
          ? setup.exitMode
          : DEFAULT_LAYER_SETTINGS.tradeSetup.exitMode,
      triggerLookbackBars: clampInt(
        setup?.triggerLookbackBars,
        1,
        50,
        DEFAULT_LAYER_SETTINGS.tradeSetup.triggerLookbackBars
      ),
      htfMode: migrateLegacyTradeHtfMode(
        setup,
        DEFAULT_LAYER_SETTINGS.tradeSetup.htfMode
      ),
      entryMode:
        setup?.entryMode === "midpoint" || setup?.entryMode === "nearEdge"
          ? setup.entryMode
          : DEFAULT_LAYER_SETTINGS.tradeSetup.entryMode,
      minRr: clampFloat(
        setup?.minRr,
        1.0,
        10.0,
        DEFAULT_LAYER_SETTINGS.tradeSetup.minRr
      ),
      slAtrBuffer: clampFloat(
        setup?.slAtrBuffer,
        0.0,
        1.0,
        DEFAULT_LAYER_SETTINGS.tradeSetup.slAtrBuffer
      ),
      maxRiskAtr: clampFloat(
        setup?.maxRiskAtr,
        0.5,
        10.0,
        DEFAULT_LAYER_SETTINGS.tradeSetup.maxRiskAtr
      ),
      minRiskPct: clampFloat(
        setup?.minRiskPct,
        0.0,
        0.05,
        DEFAULT_LAYER_SETTINGS.tradeSetup.minRiskPct
      ),
      minScore: clampInt(
        setup?.minScore,
        0,
        100,
        DEFAULT_LAYER_SETTINGS.tradeSetup.minScore
      ),
      requireRejectionBody:
        typeof setup?.requireRejectionBody === "boolean"
          ? setup.requireRejectionBody
          : DEFAULT_LAYER_SETTINGS.tradeSetup.requireRejectionBody,
      dcaEnabled:
        typeof setup?.dcaEnabled === "boolean"
          ? setup.dcaEnabled
          : DEFAULT_LAYER_SETTINGS.tradeSetup.dcaEnabled,
      shockGuard:
        typeof setup?.shockGuard === "boolean"
          ? setup.shockGuard
          : DEFAULT_LAYER_SETTINGS.tradeSetup.shockGuard,
      useHybridConfluence:
        typeof setup?.useHybridConfluence === "boolean"
          ? setup.useHybridConfluence
          : DEFAULT_LAYER_SETTINGS.tradeSetup.useHybridConfluence,
      twoZoneSplit:
        typeof setup?.twoZoneSplit === "boolean"
          ? setup.twoZoneSplit
          : DEFAULT_LAYER_SETTINGS.tradeSetup.twoZoneSplit,
      fvgMaxMitigationPct: clampFloat(
        setup?.fvgMaxMitigationPct,
        0.0,
        1.0,
        DEFAULT_LAYER_SETTINGS.tradeSetup.fvgMaxMitigationPct
      ),
      confirmEntryMode:
        setup?.confirmEntryMode === "none" ||
        setup?.confirmEntryMode === "engulfing" ||
        setup?.confirmEntryMode === "micro_bos"
          ? setup.confirmEntryMode
          : DEFAULT_LAYER_SETTINGS.tradeSetup.confirmEntryMode,
      minAtrPct: clampFloat(
        setup?.minAtrPct,
        0.0,
        0.2,
        DEFAULT_LAYER_SETTINGS.tradeSetup.minAtrPct
      ),
      maxBarRangeAtr: clampFloat(
        setup?.maxBarRangeAtr,
        0.0,
        20.0,
        DEFAULT_LAYER_SETTINGS.tradeSetup.maxBarRangeAtr
      ),
      trailRunnerOnSwing:
        typeof setup?.trailRunnerOnSwing === "boolean"
          ? setup.trailRunnerOnSwing
          : DEFAULT_LAYER_SETTINGS.tradeSetup.trailRunnerOnSwing,
      excludeInternalSwingTargets:
        typeof setup?.excludeInternalSwingTargets === "boolean"
          ? setup.excludeInternalSwingTargets
          : DEFAULT_LAYER_SETTINGS.tradeSetup.excludeInternalSwingTargets,
      showHistory: pickEnabled(
        setup?.showHistory,
        DEFAULT_LAYER_SETTINGS.tradeSetup.showHistory
      ),
      maxItems: clampInt(
        setup?.maxItems,
        1,
        30,
        DEFAULT_LAYER_SETTINGS.tradeSetup.maxItems
      ),
      entryColor: pickColor(
        setup?.entryColor,
        DEFAULT_LAYER_SETTINGS.tradeSetup.entryColor
      ),
      slColor: pickColor(
        setup?.slColor,
        DEFAULT_LAYER_SETTINGS.tradeSetup.slColor
      ),
      tpColor: pickColor(
        setup?.tpColor,
        DEFAULT_LAYER_SETTINGS.tradeSetup.tpColor
      ),
    },
    volumeProfile: {
      enabled: pickEnabled(
        vp?.enabled,
        DEFAULT_LAYER_SETTINGS.volumeProfile.enabled
      ),
      lookbackCandles: clampInt(
        vp?.lookbackCandles,
        20,
        2000,
        DEFAULT_LAYER_SETTINGS.volumeProfile.lookbackCandles
      ),
      bins: clampInt(
        vp?.bins,
        12,
        120,
        DEFAULT_LAYER_SETTINGS.volumeProfile.bins
      ),
      showHistogram:
        typeof vp?.showHistogram === "boolean"
          ? vp.showHistogram
          : DEFAULT_LAYER_SETTINGS.volumeProfile.showHistogram,
      showValueArea:
        typeof vp?.showValueArea === "boolean"
          ? vp.showValueArea
          : DEFAULT_LAYER_SETTINGS.volumeProfile.showValueArea,
    },
    orderFlow: {
      enabled: pickEnabled(
        of?.enabled,
        DEFAULT_LAYER_SETTINGS.orderFlow.enabled
      ),
      showAbsorption:
        typeof of?.showAbsorption === "boolean"
          ? of.showAbsorption
          : DEFAULT_LAYER_SETTINGS.orderFlow.showAbsorption,
      showShocks:
        typeof of?.showShocks === "boolean"
          ? of.showShocks
          : DEFAULT_LAYER_SETTINGS.orderFlow.showShocks,
      showEstLiq:
        typeof of?.showEstLiq === "boolean"
          ? of.showEstLiq
          : DEFAULT_LAYER_SETTINGS.orderFlow.showEstLiq,
    },
    trendlines: {
      enabled: pickEnabled(
        tl?.enabled,
        DEFAULT_LAYER_SETTINGS.trendlines.enabled
      ),
      supportColor: pickColor(
        tl?.supportColor,
        DEFAULT_LAYER_SETTINGS.trendlines.supportColor
      ),
      resistanceColor: pickColor(
        tl?.resistanceColor,
        DEFAULT_LAYER_SETTINGS.trendlines.resistanceColor
      ),
      maxLines: clampInt(
        tl?.maxLines,
        1,
        10,
        DEFAULT_LAYER_SETTINGS.trendlines.maxLines
      ),
      showBroken:
        typeof tl?.showBroken === "boolean"
          ? tl.showBroken
          : DEFAULT_LAYER_SETTINGS.trendlines.showBroken,
    },
  };
}

export function inferStrategyProfileFromLayers(
  layers: LayerSettings
): StrategyProfileName | "custom" {
  const ts = layers.tradeSetup;
  for (const name of STRATEGY_PROFILE_NAMES) {
    const cfg = STRATEGY_PROFILES[name].config;
    if (
      ts.strictMode === cfg.setupStrictMode &&
      ts.exitMode === cfg.setupExitMode &&
      ts.triggerLookbackBars === cfg.triggerLookbackBars &&
      ts.htfMode === cfg.setupHtfMode &&
      ts.entryMode === cfg.setupEntryMode &&
      ts.minRr === cfg.setupMinRr &&
      ts.slAtrBuffer === cfg.setupSlAtrBuffer &&
      ts.maxRiskAtr === cfg.setupMaxRiskAtr &&
      ts.minRiskPct === cfg.setupMinRiskPct &&
      ts.minScore === cfg.setupMinScore &&
      ts.requireRejectionBody === cfg.setupRequireRejectionBody &&
      ts.dcaEnabled === cfg.setupDcaEnabled &&
      ts.shockGuard === cfg.setupShockGuard &&
      ts.useHybridConfluence === cfg.setupUseHybridConfluence &&
      ts.twoZoneSplit === cfg.setupTwoZoneSplit &&
      ts.fvgMaxMitigationPct === cfg.setupFvgMaxMitigationPct &&
      ts.confirmEntryMode === cfg.setupConfirmEntryMode &&
      ts.minAtrPct === cfg.setupMinAtrPct &&
      ts.maxBarRangeAtr === cfg.setupMaxBarRangeAtr &&
      ts.trailRunnerOnSwing === cfg.setupTrailRunnerOnSwing &&
      ts.excludeInternalSwingTargets === cfg.setupExcludeInternalSwingTargets
    ) {
      return name;
    }
  }
  return "custom";
}

export function migratePersistedSettings(
  rawObj: unknown,
  legacyKey?: string
): PersistedSettings {
  if (typeof rawObj !== "object" || rawObj === null) {
    return DEFAULT_SETTINGS;
  }
  const parsed = rawObj as Partial<PersistedSettings>;
  const isV21OrNewer =
    parsed.version === SETTINGS_SCHEMA_VERSION ||
    legacyKey === "trading-app:settings:v21";
  const preserveVisibility =
    isV21OrNewer ||
    legacyKey === "trading-app:settings:v20" ||
    legacyKey === "trading-app:settings:v19" ||
    legacyKey === "trading-app:settings:v18" ||
    legacyKey === "trading-app:settings:v17";
  const migrateLegacySrDefaults =
    !isV21OrNewer &&
    legacyKey !== "trading-app:settings:v20" &&
    legacyKey !== "trading-app:settings:v19" &&
    legacyKey !== "trading-app:settings:v18";
  const resetTradeSetupEnabled =
    !isV21OrNewer && legacyKey !== "trading-app:settings:v20";

  const layers = mergeLayerSettings(
    parsed.layers,
    preserveVisibility,
    migrateLegacySrDefaults,
    resetTradeSetupEnabled
  );
  const strategyProfile =
    isStrategyProfileName(parsed.strategyProfile) ||
    parsed.strategyProfile === "custom"
      ? parsed.strategyProfile
      : inferStrategyProfileFromLayers(layers);

  return {
    version: SETTINGS_SCHEMA_VERSION,
    symbol:
      typeof parsed.symbol === "string" && parsed.symbol.length > 0
        ? parsed.symbol.toUpperCase()
        : DEFAULT_SETTINGS.symbol,
    timeframe:
      typeof parsed.timeframe === "string" && isTimeframe(parsed.timeframe)
        ? parsed.timeframe
        : DEFAULT_SETTINGS.timeframe,
    logScale:
      typeof parsed.logScale === "boolean"
        ? parsed.logScale
        : DEFAULT_SETTINGS.logScale,
    autoScale:
      typeof parsed.autoScale === "boolean"
        ? parsed.autoScale
        : DEFAULT_SETTINGS.autoScale,
    strategyProfile,
    layers,
  };
}

export function loadPersistedSettings(
  storage: Pick<Storage, "getItem"> | undefined =
    typeof window !== "undefined" ? window.localStorage : undefined
): PersistedSettings {
  try {
    if (!storage) return DEFAULT_SETTINGS;
    let raw = storage.getItem(STORAGE_KEY);
    let legacyKeyFound: string | undefined;
    if (!raw) {
      for (const legacyKey of LEGACY_STORAGE_KEYS) {
        raw = storage.getItem(legacyKey);
        if (raw) {
          legacyKeyFound = legacyKey;
          break;
        }
      }
    }
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as unknown;
    return migratePersistedSettings(parsed, legacyKeyFound);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function savePersistedSettings(
  settings: PersistedSettings,
  storage: Pick<Storage, "setItem"> | undefined =
    typeof window !== "undefined" ? window.localStorage : undefined
): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

export type LayerPreset = "clean" | "full" | "minimal";

const PRESET_LAYERS: Record<LayerPreset, Record<keyof LayerSettings, boolean>> = {
  clean: {
    swings: false,
    structure: false,
    bosChoch: true,
    fvg: true,
    ifvg: false,
    ob: true,
    breakers: false,
    liquidity: false,
    premiumDiscount: false,
    sr: true,
    htf: false,
    sessions: false,
    displacement: false,
    inducement: false,
    tradeSetup: false,
    volumeProfile: false,
    orderFlow: false,
    trendlines: false,
  },
  full: {
    swings: true,
    structure: true,
    bosChoch: true,
    fvg: true,
    ifvg: true,
    ob: true,
    breakers: true,
    liquidity: true,
    premiumDiscount: true,
    sr: true,
    htf: true,
    sessions: true,
    displacement: true,
    inducement: true,
    tradeSetup: true,
    volumeProfile: true,
    orderFlow: true,
    trendlines: true,
  },
  minimal: {
    swings: false,
    structure: true,
    bosChoch: false,
    fvg: false,
    ifvg: false,
    ob: false,
    breakers: false,
    liquidity: false,
    premiumDiscount: false,
    sr: false,
    htf: false,
    sessions: false,
    displacement: false,
    inducement: false,
    tradeSetup: false,
    volumeProfile: false,
    orderFlow: false,
    trendlines: false,
  },
};

export function applyLayerPreset(
  prev: LayerSettings,
  preset: LayerPreset
): LayerSettings {
  const flags = PRESET_LAYERS[preset];
  return {
    swings: { ...prev.swings, enabled: flags.swings },
    structure: { ...prev.structure, enabled: flags.structure },
    bosChoch: { ...prev.bosChoch, enabled: flags.bosChoch },
    fvg: { ...prev.fvg, enabled: flags.fvg },
    ifvg: { ...prev.ifvg, enabled: flags.ifvg },
    ob: { ...prev.ob, enabled: flags.ob },
    breakers: { ...prev.breakers, enabled: flags.breakers },
    liquidity: { ...prev.liquidity, enabled: flags.liquidity },
    premiumDiscount: {
      ...prev.premiumDiscount,
      enabled: flags.premiumDiscount,
    },
    sr: { ...prev.sr, enabled: flags.sr },
    htf: { ...prev.htf, enabled: flags.htf },
    sessions: { ...prev.sessions, enabled: flags.sessions },
    displacement: { ...prev.displacement, enabled: flags.displacement },
    inducement: { ...prev.inducement, enabled: flags.inducement },
    tradeSetup: { ...prev.tradeSetup, enabled: flags.tradeSetup },
    volumeProfile: { ...prev.volumeProfile, enabled: flags.volumeProfile },
    orderFlow: { ...prev.orderFlow, enabled: flags.orderFlow },
    trendlines: { ...prev.trendlines, enabled: flags.trendlines },
  };
}

export function detectLayerPreset(layers: LayerSettings): LayerPreset | null {
  for (const preset of ["clean", "full", "minimal"] as const) {
    const flags = PRESET_LAYERS[preset];
    if (
      layers.swings.enabled === flags.swings &&
      layers.structure.enabled === flags.structure &&
      layers.bosChoch.enabled === flags.bosChoch &&
      layers.fvg.enabled === flags.fvg &&
      layers.ifvg.enabled === flags.ifvg &&
      layers.ob.enabled === flags.ob &&
      layers.breakers.enabled === flags.breakers &&
      layers.liquidity.enabled === flags.liquidity &&
      layers.premiumDiscount.enabled === flags.premiumDiscount &&
      layers.sr.enabled === flags.sr &&
      layers.htf.enabled === flags.htf &&
      layers.sessions.enabled === flags.sessions &&
      layers.displacement.enabled === flags.displacement &&
      layers.inducement.enabled === flags.inducement &&
      layers.tradeSetup.enabled === flags.tradeSetup &&
      layers.volumeProfile.enabled === flags.volumeProfile &&
      layers.orderFlow.enabled === flags.orderFlow &&
      layers.trendlines.enabled === flags.trendlines
    ) {
      return preset;
    }
  }
  return null;
}

export function layersToEngineConfig(layers: LayerSettings): EngineConfig {
  return {
    internalSwingN: layers.swings.internalN,
    majorSwingN: layers.swings.majorN,
    srLookbackCandles: layers.sr.lookbackCandles,
    srAtrTolerance: layers.sr.atrTolerance,
    srMaxZones: layers.sr.maxZones,
    fvgMinAtrMultiple: layers.fvg.minAtrMultiple,
    fvgMaxAgeCandles: layers.fvg.maxAgeCandles,
    obUseWick: layers.ob.useWick,
    obRequireFvg: layers.ob.requireFvg,
    obInvalidateMode: layers.ob.invalidateMode,
    liquidityScope: layers.liquidity.scope,
    liquidityAtrTolerance: layers.liquidity.atrTolerance,
    displacementOnlyWithFvg: layers.displacement.onlyWithFvg,
    setupStrictMode: layers.tradeSetup.strictMode,
    setupExitMode: layers.tradeSetup.exitMode,
    triggerLookbackBars: layers.tradeSetup.triggerLookbackBars,
    setupHtfMode: layers.tradeSetup.htfMode,
    setupEntryMode: layers.tradeSetup.entryMode,
    setupMinRr: layers.tradeSetup.minRr,
    setupSlAtrBuffer: layers.tradeSetup.slAtrBuffer,
    setupMaxRiskAtr: layers.tradeSetup.maxRiskAtr,
    setupMinRiskPct: layers.tradeSetup.minRiskPct,
    setupMinScore: layers.tradeSetup.minScore,
    setupRequireRejectionBody: layers.tradeSetup.requireRejectionBody,
    setupRequireKillZone: DEFAULT_ENGINE_CONFIG.setupRequireKillZone,
    setupDcaEnabled: layers.tradeSetup.dcaEnabled,
    setupMaxConcurrentTrades: DEFAULT_ENGINE_CONFIG.setupMaxConcurrentTrades,
    setupShockGuard: layers.tradeSetup.shockGuard,
    setupUseHybridConfluence: layers.tradeSetup.useHybridConfluence,
    setupTwoZoneSplit: layers.tradeSetup.twoZoneSplit,
    setupFvgMaxMitigationPct: layers.tradeSetup.fvgMaxMitigationPct,
    setupTpTradeThroughAtr: DEFAULT_ENGINE_CONFIG.setupTpTradeThroughAtr,
    setupTpTradeThroughTick: DEFAULT_ENGINE_CONFIG.setupTpTradeThroughTick,
    setupConfirmEntryMode: layers.tradeSetup.confirmEntryMode,
    setupMinNetRr: DEFAULT_ENGINE_CONFIG.setupMinNetRr,
    setupTriggerScope: DEFAULT_ENGINE_CONFIG.setupTriggerScope,
    setupMinAtrPct: layers.tradeSetup.minAtrPct,
    setupMaxAtrPct: DEFAULT_ENGINE_CONFIG.setupMaxAtrPct,
    setupMaxBarRangeAtr: layers.tradeSetup.maxBarRangeAtr,
    setupTrailRunnerOnSwing: layers.tradeSetup.trailRunnerOnSwing,
    setupExcludeInternalSwingTargets:
      layers.tradeSetup.excludeInternalSwingTargets,
    setupHtfEmaPeriod: DEFAULT_ENGINE_CONFIG.setupHtfEmaPeriod,
    setupPoiMaxAgeBars: DEFAULT_ENGINE_CONFIG.setupPoiMaxAgeBars,
    setupFvgPoiMinAtr: DEFAULT_ENGINE_CONFIG.setupFvgPoiMinAtr,
    setupMaxConsecutiveLosses:
      DEFAULT_ENGINE_CONFIG.setupMaxConsecutiveLosses,
    setupLossCooldownBars: DEFAULT_ENGINE_CONFIG.setupLossCooldownBars,
    setupDailyLossLimitR: DEFAULT_ENGINE_CONFIG.setupDailyLossLimitR,
    setupRegimeFilter: DEFAULT_ENGINE_CONFIG.setupRegimeFilter,
    setupRegimeAdxPeriod: DEFAULT_ENGINE_CONFIG.setupRegimeAdxPeriod,
    setupRegimeAdxMin: DEFAULT_ENGINE_CONFIG.setupRegimeAdxMin,
    setupRegimeAtrWindow: DEFAULT_ENGINE_CONFIG.setupRegimeAtrWindow,
    setupRegimeAtrMinPct: DEFAULT_ENGINE_CONFIG.setupRegimeAtrMinPct,
    setupFamilies: DEFAULT_ENGINE_CONFIG.setupFamilies,
    setupUseIfvgPoi: DEFAULT_ENGINE_CONFIG.setupUseIfvgPoi,
    setupIfvgConfluenceScore: DEFAULT_ENGINE_CONFIG.setupIfvgConfluenceScore,
    setupMinRelVolume: DEFAULT_ENGINE_CONFIG.setupMinRelVolume,
    setupVpConfluence: DEFAULT_ENGINE_CONFIG.setupVpConfluence,
    setupVpConfluenceScore: DEFAULT_ENGINE_CONFIG.setupVpConfluenceScore,
    setupAvoidLowVolumeNodeTp: DEFAULT_ENGINE_CONFIG.setupAvoidLowVolumeNodeTp,
    setupPartial1rBe: DEFAULT_ENGINE_CONFIG.setupPartial1rBe,
    setupTrailStructureAfterTp1:
      DEFAULT_ENGINE_CONFIG.setupTrailStructureAfterTp1,
    setupTimeStopBars: DEFAULT_ENGINE_CONFIG.setupTimeStopBars,
    setupShockBlackoutAtrMult: DEFAULT_ENGINE_CONFIG.setupShockBlackoutAtrMult,
    setupShockBlackoutBars: DEFAULT_ENGINE_CONFIG.setupShockBlackoutBars,
    newsBlackoutWindowsUtc: DEFAULT_ENGINE_CONFIG.newsBlackoutWindowsUtc,
    newsBlackoutMinutes: DEFAULT_ENGINE_CONFIG.newsBlackoutMinutes,
    setupCrowdingFilter: DEFAULT_ENGINE_CONFIG.setupCrowdingFilter,
    setupCrowdingFundingWindowDays:
      DEFAULT_ENGINE_CONFIG.setupCrowdingFundingWindowDays,
    setupCrowdingFundingHighPct:
      DEFAULT_ENGINE_CONFIG.setupCrowdingFundingHighPct,
    setupCrowdingFundingLowPct:
      DEFAULT_ENGINE_CONFIG.setupCrowdingFundingLowPct,
    setupCrowdingOiMode: DEFAULT_ENGINE_CONFIG.setupCrowdingOiMode,
    setupCrowdingOiLookbackBars:
      DEFAULT_ENGINE_CONFIG.setupCrowdingOiLookbackBars,
    vpLookbackCandles: layers.volumeProfile.lookbackCandles,
    vpBins: layers.volumeProfile.bins,
    shockAtrMultiple: DEFAULT_ENGINE_CONFIG.shockAtrMultiple,
    shockVolMultiple: DEFAULT_ENGINE_CONFIG.shockVolMultiple,
    shockCooldownBars: DEFAULT_ENGINE_CONFIG.shockCooldownBars,
    trendlineMaxLines: layers.trendlines.maxLines,
  };
}

export type ChartMode = "manual" | "inspect";

export interface InspectLayerToggles {
  readonly srZone: boolean;
  readonly trendline: boolean;
  readonly vp: boolean;
  readonly poi: boolean;
  readonly trigger: boolean;
  readonly setupBox: boolean;
}

export interface InspectModeState {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly entry: MtfLiveEntry;
  readonly toggles: InspectLayerToggles;
}

interface ChartState extends PersistedSettings {
  symbols: readonly SymbolInfo[];
  symbolsLoading: boolean;
  symbolsError: string | null;
  connectionStatus: ConnectionStatus;
  serverTimeOffsetMs: number;
  analysisResult: AnalysisResult | null;
  htfOverlays: readonly HtfOverlayResult[];
  showPinned: boolean;
  pinnedItems: readonly PinnedItem[];
  evaluatedPinnedItems: readonly EvaluatedPinnedItem[];
  pinError: string | null;
  authStatus: AuthStatusResponse;
  chartMode: ChartMode;
  inspectState: InspectModeState | null;
  enterInspectMode: (
    symbol: string,
    timeframe: Timeframe,
    entry: MtfLiveEntry
  ) => void;
  toggleInspectLayer: (key: keyof InspectLayerToggles) => void;
  exitInspectMode: () => void;
  setSymbol: (symbol: string) => void;
  setTimeframe: (timeframe: Timeframe) => void;
  toggleLogScale: () => void;
  toggleAutoScale: () => void;
  setAutoScale: (autoScale: boolean) => void;
  updateLayers: (updater: (prev: LayerSettings) => LayerSettings) => void;
  applyStrategyProfile: (profile: StrategyProfileName) => void;
  applyPreset: (preset: LayerPreset) => void;
  setSymbols: (symbols: readonly SymbolInfo[]) => void;
  setSymbolsLoading: (loading: boolean) => void;
  setSymbolsError: (error: string | null) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setServerTimeOffsetMs: (offsetMs: number) => void;
  setAnalysisResult: (result: AnalysisResult | null) => void;
  setHtfOverlays: (overlays: readonly HtfOverlayResult[]) => void;
  setShowPinned: (showPinned: boolean) => void;
  setEvaluatedPinnedItems: (items: readonly EvaluatedPinnedItem[]) => void;
  clearPinError: () => void;
  loadAuthStatus: () => Promise<void>;
  loginOwner: (password: string) => Promise<boolean>;
  logoutOwner: () => Promise<void>;
  loadPins: (symbol?: string) => Promise<void>;
  pinItem: (input: PinUpsertInput) => Promise<boolean>;
  unpinItem: (id: string) => Promise<void>;
  clearPins: (symbol?: string, ids?: readonly string[]) => Promise<void>;
  activeTool: "pointer" | ManualDrawingKind | "measure";
  manualDrawings: readonly ManualDrawing[];
  selectedDrawingId: string | null;
  drawingError: string | null;
  magnetEnabled: boolean;
  setActiveTool: (tool: "pointer" | ManualDrawingKind | "measure") => void;
  setSelectedDrawingId: (id: string | null) => void;
  clearDrawingError: () => void;
  toggleMagnet: () => void;
  loadDrawings: (symbol?: string) => Promise<void>;
  createDrawing: (input: DrawingUpsertInput) => Promise<ManualDrawing | null>;
  updateDrawing: (
    id: string,
    input: DrawingUpsertInput
  ) => Promise<ManualDrawing | null>;
  removeDrawing: (id: string) => Promise<void>;
  clearSymbolDrawings: (symbol?: string) => Promise<void>;
}

const initial = loadPersistedSettings();

function persistFromState(s: ChartState): void {
  savePersistedSettings({
    version: SETTINGS_SCHEMA_VERSION,
    symbol: s.symbol,
    timeframe: s.timeframe,
    logScale: s.logScale,
    autoScale: s.autoScale,
    strategyProfile: s.strategyProfile,
    layers: s.layers,
  });
}

export const useChartStore = create<ChartState>((set, get) => ({
  ...initial,
  symbols: [],
  symbolsLoading: true,
  symbolsError: null,
  connectionStatus: "connecting",
  serverTimeOffsetMs: 0,
  analysisResult: null,
  htfOverlays: [],
  showPinned: true,
  pinnedItems: [],
  evaluatedPinnedItems: [],
  pinError: null,
  authStatus: { authRequired: false, authenticated: true },
  chartMode: "manual",
  inspectState: null,
  activeTool: "pointer",
  manualDrawings: [],
  selectedDrawingId: null,
  drawingError: null,
  magnetEnabled: false,

  setActiveTool: (activeTool) => {
    set({ activeTool });
  },

  setSelectedDrawingId: (selectedDrawingId) => {
    set({ selectedDrawingId });
  },

  clearDrawingError: () => {
    set({ drawingError: null });
  },

  toggleMagnet: () => {
    set({ magnetEnabled: !get().magnetEnabled });
  },

  enterInspectMode: (symbolArg, timeframeArg, entry) => {
    const cleanSymbol = symbolArg.trim().toUpperCase();
    const prevSymbol = get().symbol;
    const prevTf = get().timeframe;
    const changed = prevSymbol !== cleanSymbol || prevTf !== timeframeArg;
    set({
      symbol: cleanSymbol,
      timeframe: timeframeArg,
      ...(changed
        ? {
            analysisResult: null,
            htfOverlays: [],
            ...(prevSymbol !== cleanSymbol
              ? {
                  pinnedItems: [],
                  evaluatedPinnedItems: [],
                  manualDrawings: [],
                  selectedDrawingId: null,
                }
              : {}),
          }
        : {}),
      pinError: null,
      chartMode: "inspect",
      inspectState: {
        symbol: cleanSymbol,
        timeframe: timeframeArg,
        entry,
        toggles: {
          srZone: true,
          trendline: true,
          vp: true,
          poi: true,
          trigger: true,
          setupBox: true,
        },
      },
    });
  },

  toggleInspectLayer: (key) => {
    const cur = get().inspectState;
    if (!cur) return;
    set({
      inspectState: {
        ...cur,
        toggles: {
          ...cur.toggles,
          [key]: !cur.toggles[key],
        },
      },
    });
  },

  exitInspectMode: () => {
    set({
      chartMode: "manual",
      inspectState: null,
    });
  },

  setSymbol: (symbol) => {
    const nextSymbol = symbol.toUpperCase();
    set({
      symbol: nextSymbol,
      analysisResult: null,
      htfOverlays: [],
      pinnedItems: [],
      evaluatedPinnedItems: [],
      pinError: null,
    });
    persistFromState(get());
  },

  setTimeframe: (timeframe) => {
    set({ timeframe, analysisResult: null, htfOverlays: [] });
    persistFromState(get());
  },

  toggleLogScale: () => {
    set({ logScale: !get().logScale });
    persistFromState(get());
  },

  toggleAutoScale: () => {
    set({ autoScale: !get().autoScale });
    persistFromState(get());
  },

  setAutoScale: (autoScale) => {
    if (get().autoScale === autoScale) return;
    set({ autoScale });
    persistFromState(get());
  },

  updateLayers: (updater) => {
    const nextLayers = updater(get().layers);
    set({
      layers: nextLayers,
      strategyProfile: inferStrategyProfileFromLayers(nextLayers),
    });
    persistFromState(get());
  },

  applyStrategyProfile: (profile) => {
    const cfg = getStrategyProfile(profile).config;
    const prev = get().layers;
    const nextLayers: LayerSettings = {
      ...prev,
      tradeSetup: {
        ...prev.tradeSetup,
        strictMode: cfg.setupStrictMode,
        exitMode: cfg.setupExitMode,
        triggerLookbackBars: cfg.triggerLookbackBars,
        htfMode: cfg.setupHtfMode,
        entryMode: cfg.setupEntryMode,
        minRr: cfg.setupMinRr,
        slAtrBuffer: cfg.setupSlAtrBuffer,
        maxRiskAtr: cfg.setupMaxRiskAtr,
        minRiskPct: cfg.setupMinRiskPct,
        minScore: cfg.setupMinScore,
        requireRejectionBody: cfg.setupRequireRejectionBody,
        dcaEnabled: cfg.setupDcaEnabled,
        shockGuard: cfg.setupShockGuard,
        useHybridConfluence: cfg.setupUseHybridConfluence,
        twoZoneSplit: cfg.setupTwoZoneSplit,
        fvgMaxMitigationPct: cfg.setupFvgMaxMitigationPct,
        confirmEntryMode: cfg.setupConfirmEntryMode,
        minAtrPct: cfg.setupMinAtrPct,
        maxBarRangeAtr: cfg.setupMaxBarRangeAtr,
        trailRunnerOnSwing: cfg.setupTrailRunnerOnSwing,
        excludeInternalSwingTargets: cfg.setupExcludeInternalSwingTargets,
      },
    };
    set({ layers: nextLayers, strategyProfile: profile });
    persistFromState(get());
  },

  applyPreset: (preset) => {
    const nextLayers = applyLayerPreset(get().layers, preset);
    set({
      layers: nextLayers,
      strategyProfile: inferStrategyProfileFromLayers(nextLayers),
    });
    persistFromState(get());
  },

  setSymbols: (symbols) => {
    set({ symbols });
  },
  setSymbolsLoading: (symbolsLoading) => {
    set({ symbolsLoading });
  },
  setSymbolsError: (symbolsError) => {
    set({ symbolsError });
  },
  setConnectionStatus: (connectionStatus) => {
    set({ connectionStatus });
  },
  setServerTimeOffsetMs: (serverTimeOffsetMs) => {
    set({ serverTimeOffsetMs });
  },
  setAnalysisResult: (analysisResult) => {
    set({ analysisResult });
  },
  setHtfOverlays: (htfOverlays) => {
    set({ htfOverlays });
  },
  setShowPinned: (showPinned) => {
    set({ showPinned });
  },
  setEvaluatedPinnedItems: (evaluatedPinnedItems) => {
    set({ evaluatedPinnedItems });
  },
  clearPinError: () => {
    set({ pinError: null });
  },
  loadAuthStatus: async () => {
    try {
      const authStatus = await fetchAuthStatus();
      set({ authStatus });
    } catch {
      // Preserve existing auth state if status endpoint unavailable
    }
  },
  loginOwner: async (password) => {
    const ok = await apiLoginOwner(password);
    if (ok) {
      set({
        authStatus: { authRequired: true, authenticated: true },
        pinError: null,
      });
    }
    return ok;
  },
  logoutOwner: async () => {
    try {
      const authStatus = await apiLogoutOwner();
      set({ authStatus });
    } catch {
      // Ignore transient error
    }
  },
  loadPins: async (symbolArg) => {
    const targetSymbol = (symbolArg ?? get().symbol).toUpperCase();
    try {
      const pins = await fetchPins(targetSymbol);
      if (get().symbol === targetSymbol) {
        set({ pinnedItems: pins, pinError: null });
      }
    } catch (err) {
      set({
        pinError: err instanceof Error ? err.message : "Failed to load pins",
      });
    }
  },
  pinItem: async (input) => {
    try {
      const saved = await upsertPin(input);
      if (get().symbol === saved.symbol) {
        const filtered = get().pinnedItems.filter((p) => p.id !== saved.id);
        set({ pinnedItems: [saved, ...filtered], pinError: null });
      }
      return true;
    } catch (err) {
      set({
        pinError: err instanceof Error ? err.message : "Failed to save pin",
      });
      return false;
    }
  },
  unpinItem: async (id) => {
    try {
      await deletePinById(id);
      set({
        pinnedItems: get().pinnedItems.filter((p) => p.id !== id),
        pinError: null,
      });
    } catch (err) {
      set({
        pinError: err instanceof Error ? err.message : "Failed to remove pin",
      });
    }
  },
  clearPins: async (symbolArg, ids) => {
    const targetSymbol = (symbolArg ?? get().symbol).toUpperCase();
    try {
      await deletePinsBySymbol(targetSymbol, ids);
      if (get().symbol === targetSymbol) {
        if (ids && ids.length > 0) {
          const dropSet = new Set(ids);
          set({
            pinnedItems: get().pinnedItems.filter((p) => !dropSet.has(p.id)),
            pinError: null,
          });
        } else {
          set({ pinnedItems: [], pinError: null });
        }
      }
    } catch (err) {
      set({
        pinError: err instanceof Error ? err.message : "Failed to clear pins",
      });
    }
  },
  loadDrawings: async (symbolArg) => {
    const targetSymbol = (symbolArg ?? get().symbol).toUpperCase();
    try {
      const drawings = await fetchDrawings(targetSymbol);
      if (get().symbol === targetSymbol) {
        set({ manualDrawings: drawings, drawingError: null });
      }
    } catch (err) {
      set({
        drawingError:
          err instanceof Error ? err.message : "Failed to load drawings",
      });
    }
  },
  createDrawing: async (input) => {
    try {
      const created = await apiSaveDrawing(input);
      if (get().symbol === created.symbol) {
        const filtered = get().manualDrawings.filter((d) => d.id !== created.id);
        set({ manualDrawings: [...filtered, created], drawingError: null });
      }
      return created;
    } catch (err) {
      set({
        drawingError:
          err instanceof Error ? err.message : "Failed to save drawing",
      });
      return null;
    }
  },
  updateDrawing: async (id, input) => {
    try {
      const updated = await apiUpdateDrawing(id, input);
      if (get().symbol === updated.symbol) {
        set({
          manualDrawings: get().manualDrawings.map((d) =>
            d.id === id ? updated : d
          ),
          drawingError: null,
        });
      }
      return updated;
    } catch (err) {
      set({
        drawingError:
          err instanceof Error ? err.message : "Failed to update drawing",
      });
      return null;
    }
  },
  removeDrawing: async (id) => {
    try {
      await apiDeleteDrawing(id);
      set({
        manualDrawings: get().manualDrawings.filter((d) => d.id !== id),
        selectedDrawingId:
          get().selectedDrawingId === id ? null : get().selectedDrawingId,
        drawingError: null,
      });
    } catch (err) {
      set({
        drawingError:
          err instanceof Error ? err.message : "Failed to remove drawing",
      });
    }
  },
  clearSymbolDrawings: async (symbolArg) => {
    const targetSymbol = (symbolArg ?? get().symbol).toUpperCase();
    try {
      await apiClearDrawings(targetSymbol);
      if (get().symbol === targetSymbol) {
        set({
          manualDrawings: [],
          selectedDrawingId: null,
          drawingError: null,
        });
      }
    } catch (err) {
      set({
        drawingError:
          err instanceof Error ? err.message : "Failed to clear drawings",
      });
    }
  },
}));
