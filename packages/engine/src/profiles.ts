import {
  DEFAULT_ENGINE_CONFIG,
  type EngineConfig,
  type TradeHtfMode,
} from "./types.js";

export type StrategyProfileName = "default" | "quality93b";

export interface StrategyProfile {
  readonly name: StrategyProfileName;
  readonly label: string;
  readonly description: string;
  readonly config: EngineConfig;
}

export const STRATEGY_PROFILE_NAMES: readonly StrategyProfileName[] = [
  "default",
  "quality93b",
];

export const DEFAULT_STRATEGY_CONFIG: EngineConfig = DEFAULT_ENGINE_CONFIG;

export const QUALITY93B_STRATEGY_CONFIG: EngineConfig = {
  ...DEFAULT_ENGINE_CONFIG,
  setupStrictMode: true,
  setupHtfMode: "required",
  setupShockGuard: true,
  setupUseHybridConfluence: true,
  setupTwoZoneSplit: true,
  setupExitMode: "singleTp",
  setupSlAtrBuffer: 0.25,
  setupRequireRejectionBody: true,
  setupMinScore: 60,
  setupMinRr: 2,
};

export const DEFAULT_STRATEGY_PROFILE: StrategyProfile = {
  name: "default",
  label: "Default",
  description:
    "Standard engine defaults (0.1 ATR SL buffer, min score 0, single entry)",
  config: DEFAULT_STRATEGY_CONFIG,
};

export const QUALITY93B_STRATEGY_PROFILE: StrategyProfile = {
  name: "quality93b",
  label: "Quality 9.3b",
  description:
    "Phase 9.3b config (HTF required, score >= 60, 0.25 ATR SL buffer, rejection body, two-zone split)",
  config: QUALITY93B_STRATEGY_CONFIG,
};

export const STRATEGY_PROFILES: Record<StrategyProfileName, StrategyProfile> = {
  default: DEFAULT_STRATEGY_PROFILE,
  quality93b: QUALITY93B_STRATEGY_PROFILE,
};

export function isStrategyProfileName(
  val: unknown
): val is StrategyProfileName {
  return val === "default" || val === "quality93b";
}

export function getStrategyProfile(name?: unknown): StrategyProfile {
  if (isStrategyProfileName(name)) {
    return STRATEGY_PROFILES[name];
  }
  return DEFAULT_STRATEGY_PROFILE;
}

/**
 * Migrates legacy boolean HTF flags (`setupRequireHtf`, `requireHtf`) into `TradeHtfMode`.
 */
export function migrateLegacyTradeHtfMode(
  input: {
    readonly htfMode?: unknown;
    readonly setupRequireHtf?: unknown;
    readonly requireHtf?: unknown;
  } | null | undefined,
  fallback: TradeHtfMode = DEFAULT_ENGINE_CONFIG.setupHtfMode
): TradeHtfMode {
  if (input?.htfMode === "required" || input?.htfMode === "score") {
    return input.htfMode;
  }
  if (typeof input?.setupRequireHtf === "boolean") {
    return input.setupRequireHtf ? "required" : "score";
  }
  if (typeof input?.requireHtf === "boolean") {
    return input.requireHtf ? "required" : "score";
  }
  return fallback;
}

/**
 * Returns a deterministic canonical JSON string + short hash for an EngineConfig.
 */
export function serializeEngineConfig(config: EngineConfig): string {
  const keys = Object.keys(config).sort() as (keyof EngineConfig)[];
  const ordered: Record<string, unknown> = {};
  for (const key of keys) {
    ordered[key] = config[key];
  }
  return JSON.stringify(ordered);
}

export function computeConfigHash(config: EngineConfig): string {
  const canonical = serializeEngineConfig(config);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i += 1) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
