import { computeAtr } from "./atr.js";
import { detectStructureBreaks } from "./bosChoch.js";
import { detectBreakers } from "./breaker.js";
import { detectDisplacements } from "./displacement.js";
import { detectFvgs } from "./fvg.js";
import { detectIfvgs } from "./ifvg.js";
import { detectInducements } from "./inducement.js";
import { detectLiquidity } from "./liquidity.js";
import { detectOrderBlocks } from "./ob.js";
import { detectPremiumDiscount } from "./premiumDiscount.js";
import {
  createIntlNyTimeResolver,
  detectSessions,
  type NyTimeResolver,
} from "./sessions.js";
import { detectSrZones } from "./sr.js";
import { detectMarketStructure } from "./structure.js";
import { detectSwings } from "./swings.js";
import {
  detectTradeSetups,
  type TradeSetupHtfContext,
} from "./tradeSetup.js";
import { detectOrderFlow } from "./orderFlow.js";
import { detectVolumeProfile } from "./volumeProfile.js";
import { detectEstimatedLiquidations } from "./liquidations.js";
import { detectTrendlines } from "./trendlines.js";
import {
  DEFAULT_ENGINE_CONFIG,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
  type TradeSetupDerivativesContext,
} from "./types.js";

/**
 * Runs deterministic, causal SMC/ICT analysis over closed candles (oldest first).
 */
export function analyze(
  candles: readonly Candle[],
  config: EngineConfig = DEFAULT_ENGINE_CONFIG,
  nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver(),
  htfContext?: TradeSetupHtfContext,
  derivatives?: TradeSetupDerivativesContext
): AnalysisResult {
  const atr = computeAtr(candles, 14);
  const internalSwings = detectSwings(
    candles,
    config.internalSwingN,
    "internal"
  );
  const majorSwings = detectSwings(candles, config.majorSwingN, "major");
  const structure = detectMarketStructure(majorSwings);
  const internalBreaks = detectStructureBreaks(
    candles,
    internalSwings,
    "internal"
  );
  const majorBreaks = detectStructureBreaks(candles, majorSwings, "major");
  const srZones = detectSrZones(candles, majorSwings, atr, config);
  const fvgs = detectFvgs(candles, atr, config);
  const ifvgs = detectIfvgs(candles, fvgs);
  const internalObs = detectOrderBlocks(
    candles,
    internalBreaks.breaks,
    fvgs,
    config
  );
  const majorObs = detectOrderBlocks(candles, majorBreaks.breaks, fvgs, config);
  const internalBreakers = detectBreakers(
    candles,
    internalObs,
    internalBreaks.breaks
  );
  const majorBreakers = detectBreakers(candles, majorObs, majorBreaks.breaks);
  const liqSwings =
    config.liquidityScope === "internal" ? internalSwings : majorSwings;
  const liquidity = detectLiquidity(candles, liqSwings, atr, config);
  const premiumDiscount = detectPremiumDiscount(majorSwings);
  const sessions = detectSessions(candles, nyTimeResolver);
  const displacements = detectDisplacements(candles, atr, fvgs, config);
  const inducements = detectInducements(
    candles,
    majorBreaks.breaks,
    internalSwings
  );
  const orderFlow = detectOrderFlow(candles, atr, config);
  const volumeProfile = detectVolumeProfile(candles, config);
  const estimatedLiquidations = detectEstimatedLiquidations(
    candles,
    majorSwings,
    atr
  );
  const trendlines = detectTrendlines(candles, majorSwings, atr);
  const tradeSetups = detectTradeSetups(
    {
      candles,
      atr,
      majorSwings,
      internalSwings,
      structureLabels: structure.labels,
      majorBreaks: majorBreaks.breaks,
      internalBreaks: internalBreaks.breaks,
      majorSweeps: majorBreaks.sweeps,
      internalSweeps: internalBreaks.sweeps,
      fvgs,
      ifvgs,
      orderBlocks: [...internalObs, ...majorObs],
      breakers: [...internalBreakers, ...majorBreakers],
      liquidityLevels: liquidity.levels,
      liquiditySweeps: liquidity.sweeps,
      sessionLevels: sessions.levels,
      sessionSweeps: sessions.sweeps,
      killZones: sessions.killZones,
      inducements,
      premiumDiscount,
      displacements,
      srZones,
      orderFlow,
      ...(derivatives !== undefined ? { derivatives } : {}),
    },
    htfContext ? { ...config, htfContext } : config
  );
  const lastCandle = candles[candles.length - 1];

  return {
    atr,
    swings: {
      internal: internalSwings,
      major: majorSwings,
    },
    structure: {
      labels: structure.labels,
      trend: structure.trend,
    },
    structureBreaks: {
      internal: internalBreaks.breaks,
      major: majorBreaks.breaks,
    },
    sweeps: {
      internal: internalBreaks.sweeps,
      major: majorBreaks.sweeps,
    },
    srZones,
    fvgs,
    ifvgs,
    orderBlocks: {
      internal: internalObs,
      major: majorObs,
    },
    breakers: {
      internal: internalBreakers,
      major: majorBreakers,
    },
    liquidity,
    premiumDiscount,
    sessions,
    displacements,
    inducements,
    tradeSetups,
    orderFlow,
    volumeProfile,
    estimatedLiquidations,
    trendlines,
    lastClosedTime: lastCandle ? lastCandle.time : null,
  };
}
