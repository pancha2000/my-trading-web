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
import { detectSwingAt, detectSwings } from "./swings.js";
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
  type BreakerBlock,
  type Candle,
  type DisplacementCandle,
  type EngineConfig,
  type EstimatedLiqCluster,
  type FvgZone,
  type IfvgZone,
  type InducementPoint,
  type LiquidityLevel,
  type LiquidityLevelSweep,
  type LiquiditySweepRecord,
  type OrderBlock,
  type OrderFlowResult,
  type PremiumDiscountRange,
  type SessionsResult,
  type SrZone,
  type StructureBreak,
  type StructureLabel,
  type SwingPoint,
  type TradeSetup,
  type TradeSetupDerivativesContext,
  type TrendDirection,
  type Trendline,
  type VolumeProfileResult,
} from "./types.js";

const ATR_PERIOD = 14;
const DEFAULT_MAX_CANDLES = 10_000;

function candleTrueRange(curr: Candle, prev: Candle | undefined): number {
  if (!prev) return curr.high - curr.low;
  return Math.max(
    curr.high - curr.low,
    Math.abs(curr.high - prev.close),
    Math.abs(curr.low - prev.close)
  );
}

/**
 * Stateful incremental analysis runner that caches upstream engine stages
 * (ATR, fractal swings, market structure, FVG, OB, S/R, liquidity, P/D) across
 * live candle closes and localized setting changes without altering outputs vs `analyze()`.
 */
export class IncrementalEngineSession {
  private readonly maxCandles: number;
  private readonly nyTimeResolver: NyTimeResolver;
  private candles: Candle[] = [];
  private config: EngineConfig = DEFAULT_ENGINE_CONFIG;
  private htfContext: TradeSetupHtfContext | undefined;
  private derivatives: TradeSetupDerivativesContext | undefined;
  private hasState = false;

  private atr: number[] = [];
  private initialTrSum = 0;
  private internalSwings: SwingPoint[] = [];
  private majorSwings: SwingPoint[] = [];
  private structure: {
    readonly labels: readonly StructureLabel[];
    readonly trend: TrendDirection;
  } = {
    labels: [],
    trend: "ranging",
  };
  private internalBreaks: {
    readonly breaks: readonly StructureBreak[];
    readonly sweeps: readonly LiquiditySweepRecord[];
  } = { breaks: [], sweeps: [] };
  private majorBreaks: {
    readonly breaks: readonly StructureBreak[];
    readonly sweeps: readonly LiquiditySweepRecord[];
  } = { breaks: [], sweeps: [] };
  private srZones: SrZone[] = [];
  private fvgs: FvgZone[] = [];
  private ifvgs: IfvgZone[] = [];
  private internalObs: OrderBlock[] = [];
  private majorObs: OrderBlock[] = [];
  private internalBreakers: BreakerBlock[] = [];
  private majorBreakers: BreakerBlock[] = [];
  private liquidity: {
    readonly levels: readonly LiquidityLevel[];
    readonly sweeps: readonly LiquidityLevelSweep[];
  } = { levels: [], sweeps: [] };
  private premiumDiscount: PremiumDiscountRange[] = [];
  private sessions: SessionsResult = {
    bands: [],
    killZones: [],
    levels: [],
    sweeps: [],
  };
  private displacements: DisplacementCandle[] = [];
  private inducements: InducementPoint[] = [];
  private tradeSetups: TradeSetup[] = [];
  private orderFlow: OrderFlowResult = {
    deltas: [],
    absorptions: [],
    shocks: [],
  };
  private volumeProfile: VolumeProfileResult | null = null;
  private estimatedLiquidations: EstimatedLiqCluster[] = [];
  private trendlines: Trendline[] = [];

  constructor(
    maxCandles = DEFAULT_MAX_CANDLES,
    nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver()
  ) {
    this.maxCandles = Math.max(1, Math.floor(maxCandles));
    this.nyTimeResolver = nyTimeResolver;
  }

  /**
   * Replaces candle history and recomputes all engine stages.
   */
  reset(
    candles: readonly Candle[],
    config: EngineConfig = this.config,
    htfContext: TradeSetupHtfContext | undefined = this.htfContext,
    derivatives: TradeSetupDerivativesContext | undefined = this.derivatives
  ): AnalysisResult {
    const startIdx = Math.max(0, candles.length - this.maxCandles);
    this.candles = candles.slice(startIdx);
    this.config = config;
    this.htfContext = htfContext;
    this.derivatives = derivatives;

    this.atr = computeAtr(this.candles, ATR_PERIOD);
    this.initialTrSum = 0;
    const warmLimit = Math.min(this.candles.length, ATR_PERIOD);
    for (let i = 0; i < warmLimit; i++) {
      const c = this.candles[i];
      if (!c) continue;
      this.initialTrSum += candleTrueRange(
        c,
        i > 0 ? this.candles[i - 1] : undefined
      );
    }

    this.internalSwings = detectSwings(
      this.candles,
      config.internalSwingN,
      "internal"
    );
    this.majorSwings = detectSwings(this.candles, config.majorSwingN, "major");
    this.structure = detectMarketStructure(this.majorSwings);
    this.internalBreaks = detectStructureBreaks(
      this.candles,
      this.internalSwings,
      "internal"
    );
    this.majorBreaks = detectStructureBreaks(
      this.candles,
      this.majorSwings,
      "major"
    );
    this.srZones = detectSrZones(
      this.candles,
      this.majorSwings,
      this.atr,
      config
    );
    this.fvgs = detectFvgs(this.candles, this.atr, config);
    this.ifvgs = detectIfvgs(this.candles, this.fvgs);
    this.internalObs = detectOrderBlocks(
      this.candles,
      this.internalBreaks.breaks,
      this.fvgs,
      config
    );
    this.majorObs = detectOrderBlocks(
      this.candles,
      this.majorBreaks.breaks,
      this.fvgs,
      config
    );
    this.internalBreakers = detectBreakers(
      this.candles,
      this.internalObs,
      this.internalBreaks.breaks
    );
    this.majorBreakers = detectBreakers(
      this.candles,
      this.majorObs,
      this.majorBreaks.breaks
    );
    const liqSwings =
      config.liquidityScope === "internal"
        ? this.internalSwings
        : this.majorSwings;
    this.liquidity = detectLiquidity(this.candles, liqSwings, this.atr, config);
    this.premiumDiscount = detectPremiumDiscount(this.majorSwings);
    this.sessions = detectSessions(this.candles, this.nyTimeResolver);
    this.displacements = detectDisplacements(
      this.candles,
      this.atr,
      this.fvgs,
      config
    );
    this.inducements = detectInducements(
      this.candles,
      this.majorBreaks.breaks,
      this.internalSwings
    );
    this.orderFlow = detectOrderFlow(this.candles, this.atr, config);
    this.volumeProfile = detectVolumeProfile(this.candles, config);
    this.estimatedLiquidations = detectEstimatedLiquidations(
      this.candles,
      this.majorSwings,
      this.atr
    );
    this.trendlines = detectTrendlines(
      this.candles,
      this.majorSwings,
      this.atr
    );
    this.tradeSetups = this.computeTradeSetups();
    this.hasState = true;

    return this.buildResult();
  }

  /**
   * Re-evaluates only the stages affected by a change in `EngineConfig` or `htfContext`.
   */
  reconfig(
    config: EngineConfig,
    htfContext: TradeSetupHtfContext | undefined = this.htfContext,
    derivatives: TradeSetupDerivativesContext | undefined = this.derivatives
  ): AnalysisResult {
    if (!this.hasState) {
      return this.reset(this.candles, config, htfContext, derivatives);
    }

    const prev = this.config;
    const prevHtf = this.htfContext;
    const prevDerivatives = this.derivatives;
    this.config = config;
    this.htfContext = htfContext;
    this.derivatives = derivatives;
    const htfChanged = !htfContextsEqual(prevHtf, htfContext);
    const derivativesChanged = !derivativesContextsEqual(
      prevDerivatives,
      derivatives
    );

    const internalSwingChanged = config.internalSwingN !== prev.internalSwingN;
    const majorSwingChanged = config.majorSwingN !== prev.majorSwingN;

    if (internalSwingChanged) {
      this.internalSwings = detectSwings(
        this.candles,
        config.internalSwingN,
        "internal"
      );
      this.internalBreaks = detectStructureBreaks(
        this.candles,
        this.internalSwings,
        "internal"
      );
    }

    if (majorSwingChanged) {
      this.majorSwings = detectSwings(
        this.candles,
        config.majorSwingN,
        "major"
      );
      this.structure = detectMarketStructure(this.majorSwings);
      this.majorBreaks = detectStructureBreaks(
        this.candles,
        this.majorSwings,
        "major"
      );
      this.premiumDiscount = detectPremiumDiscount(this.majorSwings);
    }

    const srChanged =
      majorSwingChanged ||
      config.srLookbackCandles !== prev.srLookbackCandles ||
      config.srAtrTolerance !== prev.srAtrTolerance ||
      config.srMaxZones !== prev.srMaxZones;
    if (srChanged) {
      this.srZones = detectSrZones(
        this.candles,
        this.majorSwings,
        this.atr,
        config
      );
    }

    const fvgChanged =
      config.fvgMinAtrMultiple !== prev.fvgMinAtrMultiple ||
      config.fvgMaxAgeCandles !== prev.fvgMaxAgeCandles;
    if (fvgChanged) {
      this.fvgs = detectFvgs(this.candles, this.atr, config);
      this.ifvgs = detectIfvgs(this.candles, this.fvgs);
    }

    const displacementChanged =
      config.displacementOnlyWithFvg !== prev.displacementOnlyWithFvg ||
      (fvgChanged && config.displacementOnlyWithFvg);
    if (displacementChanged) {
      this.displacements = detectDisplacements(
        this.candles,
        this.atr,
        this.fvgs,
        config
      );
    }

    if (internalSwingChanged || majorSwingChanged) {
      this.inducements = detectInducements(
        this.candles,
        this.majorBreaks.breaks,
        this.internalSwings
      );
    }

    const obFlagsChanged =
      config.obUseWick !== prev.obUseWick ||
      config.obRequireFvg !== prev.obRequireFvg ||
      config.obInvalidateMode !== prev.obInvalidateMode;
    const fvgImpactsOb = fvgChanged && config.obRequireFvg;

    if (internalSwingChanged || obFlagsChanged || fvgImpactsOb) {
      this.internalObs = detectOrderBlocks(
        this.candles,
        this.internalBreaks.breaks,
        this.fvgs,
        config
      );
      this.internalBreakers = detectBreakers(
        this.candles,
        this.internalObs,
        this.internalBreaks.breaks
      );
    }

    if (majorSwingChanged || obFlagsChanged || fvgImpactsOb) {
      this.majorObs = detectOrderBlocks(
        this.candles,
        this.majorBreaks.breaks,
        this.fvgs,
        config
      );
      this.majorBreakers = detectBreakers(
        this.candles,
        this.majorObs,
        this.majorBreaks.breaks
      );
    }

    const liqSwingsChanged =
      config.liquidityScope !== prev.liquidityScope ||
      (config.liquidityScope === "internal"
        ? internalSwingChanged
        : majorSwingChanged);
    const liqChanged =
      liqSwingsChanged ||
      config.liquidityAtrTolerance !== prev.liquidityAtrTolerance;

    if (liqChanged) {
      const liqSwings =
        config.liquidityScope === "internal"
          ? this.internalSwings
          : this.majorSwings;
      this.liquidity = detectLiquidity(
        this.candles,
        liqSwings,
        this.atr,
        config
      );
    }

    const orderFlowChanged =
      config.shockAtrMultiple !== prev.shockAtrMultiple ||
      config.shockVolMultiple !== prev.shockVolMultiple ||
      config.shockCooldownBars !== prev.shockCooldownBars;
    if (orderFlowChanged) {
      this.orderFlow = detectOrderFlow(this.candles, this.atr, config);
    }

    const vpChanged =
      config.vpLookbackCandles !== prev.vpLookbackCandles ||
      config.vpBins !== prev.vpBins;
    if (vpChanged) {
      this.volumeProfile = detectVolumeProfile(this.candles, config);
    }

    const setupFlagsChanged =
      config.setupStrictMode !== prev.setupStrictMode ||
      config.setupExitMode !== prev.setupExitMode ||
      config.triggerLookbackBars !== prev.triggerLookbackBars ||
      config.setupHtfMode !== prev.setupHtfMode ||
      config.setupEntryMode !== prev.setupEntryMode ||
      config.setupMinRr !== prev.setupMinRr ||
      config.setupSlAtrBuffer !== prev.setupSlAtrBuffer ||
      config.setupMaxRiskAtr !== prev.setupMaxRiskAtr ||
      config.setupMinRiskPct !== prev.setupMinRiskPct ||
      config.setupMinScore !== prev.setupMinScore ||
      config.setupRequireRejectionBody !== prev.setupRequireRejectionBody ||
      config.setupRequireKillZone !== prev.setupRequireKillZone ||
      config.setupDcaEnabled !== prev.setupDcaEnabled ||
      config.setupMaxConcurrentTrades !== prev.setupMaxConcurrentTrades ||
      config.setupShockGuard !== prev.setupShockGuard ||
      config.setupUseHybridConfluence !== prev.setupUseHybridConfluence ||
      config.setupTwoZoneSplit !== prev.setupTwoZoneSplit ||
      config.setupFvgMaxMitigationPct !== prev.setupFvgMaxMitigationPct ||
      config.setupTpTradeThroughAtr !== prev.setupTpTradeThroughAtr ||
      config.setupTpTradeThroughTick !== prev.setupTpTradeThroughTick ||
      config.setupConfirmEntryMode !== prev.setupConfirmEntryMode ||
      config.setupMinNetRr !== prev.setupMinNetRr ||
      config.setupTriggerScope !== prev.setupTriggerScope ||
      config.setupMinAtrPct !== prev.setupMinAtrPct ||
      config.setupMaxAtrPct !== prev.setupMaxAtrPct ||
      config.setupMaxBarRangeAtr !== prev.setupMaxBarRangeAtr ||
      config.setupTrailRunnerOnSwing !== prev.setupTrailRunnerOnSwing ||
      config.setupExcludeInternalSwingTargets !==
        prev.setupExcludeInternalSwingTargets ||
      config.setupHtfEmaPeriod !== prev.setupHtfEmaPeriod ||
      config.setupPoiMaxAgeBars !== prev.setupPoiMaxAgeBars ||
      config.setupFvgPoiMinAtr !== prev.setupFvgPoiMinAtr ||
      config.setupMaxConsecutiveLosses !== prev.setupMaxConsecutiveLosses ||
      config.setupLossCooldownBars !== prev.setupLossCooldownBars ||
      config.setupDailyLossLimitR !== prev.setupDailyLossLimitR ||
      config.setupRegimeFilter !== prev.setupRegimeFilter ||
      config.setupRegimeAdxPeriod !== prev.setupRegimeAdxPeriod ||
      config.setupRegimeAdxMin !== prev.setupRegimeAdxMin ||
      config.setupRegimeAtrWindow !== prev.setupRegimeAtrWindow ||
      config.setupRegimeAtrMinPct !== prev.setupRegimeAtrMinPct ||
      !setupFamiliesEqual(config.setupFamilies, prev.setupFamilies) ||
      config.setupUseIfvgPoi !== prev.setupUseIfvgPoi ||
      config.setupIfvgConfluenceScore !== prev.setupIfvgConfluenceScore ||
      config.setupMinRelVolume !== prev.setupMinRelVolume ||
      config.setupVpConfluence !== prev.setupVpConfluence ||
      config.setupVpConfluenceScore !== prev.setupVpConfluenceScore ||
      config.setupAvoidLowVolumeNodeTp !== prev.setupAvoidLowVolumeNodeTp ||
      config.setupPartial1rBe !== prev.setupPartial1rBe ||
      config.setupTrailStructureAfterTp1 !== prev.setupTrailStructureAfterTp1 ||
      config.setupTimeStopBars !== prev.setupTimeStopBars ||
      config.setupShockBlackoutAtrMult !== prev.setupShockBlackoutAtrMult ||
      config.setupShockBlackoutBars !== prev.setupShockBlackoutBars ||
      !numberArraysEqual(
        config.newsBlackoutWindowsUtc,
        prev.newsBlackoutWindowsUtc
      ) ||
      config.newsBlackoutMinutes !== prev.newsBlackoutMinutes ||
      config.setupCrowdingFilter !== prev.setupCrowdingFilter ||
      config.setupCrowdingFundingWindowDays !==
        prev.setupCrowdingFundingWindowDays ||
      config.setupCrowdingFundingHighPct !== prev.setupCrowdingFundingHighPct ||
      config.setupCrowdingFundingLowPct !== prev.setupCrowdingFundingLowPct ||
      config.setupCrowdingOiMode !== prev.setupCrowdingOiMode ||
      config.setupCrowdingOiLookbackBars !== prev.setupCrowdingOiLookbackBars;
    if (
      internalSwingChanged ||
      majorSwingChanged ||
      srChanged ||
      fvgChanged ||
      displacementChanged ||
      obFlagsChanged ||
      liqChanged ||
      orderFlowChanged ||
      vpChanged ||
      setupFlagsChanged ||
      htfChanged ||
      derivativesChanged
    ) {
      this.tradeSetups = this.computeTradeSetups();
    }

    if (majorSwingChanged) {
      this.estimatedLiquidations = detectEstimatedLiquidations(
        this.candles,
        this.majorSwings,
        this.atr
      );
      this.trendlines = detectTrendlines(
        this.candles,
        this.majorSwings,
        this.atr
      );
    }

    return this.buildResult();
  }

  /**
   * Appends a single closed candle, updating ATR and swing pivots in O(1)/O(N_swing)
   * and avoiding structure / P-D recomputation when no new major swing confirms.
   */
  append(candle: Candle, config: EngineConfig = this.config): AnalysisResult {
    const last = this.candles[this.candles.length - 1];
    if (!this.hasState) {
      return this.reset([candle], config);
    }

    // Duplicate/in-place or out-of-order candle falls back cleanly to reset.
    if (last && candle.time <= last.time) {
      if (candle.time === last.time) {
        const nextCandles = this.candles.slice(0, -1);
        nextCandles.push(candle);
        return this.reset(nextCandles, config);
      }
      return this.reset([...this.candles, candle], config);
    }

    // If capped window slides and evicts candle[0], Wilder ATR and pivot indices shift.
    if (this.candles.length >= this.maxCandles) {
      const shifted = this.candles.slice(
        this.candles.length + 1 - this.maxCandles
      );
      shifted.push(candle);
      return this.reset(shifted, config);
    }

    const configChanged = config !== this.config && !configsEqual(config, this.config);
    if (configChanged) {
      this.reconfig(config);
    }

    const idx = this.candles.length;
    const tr = candleTrueRange(candle, last);
    this.candles.push(candle);

    if (idx < ATR_PERIOD) {
      this.initialTrSum += tr;
      this.atr.push(this.initialTrSum / (idx + 1));
    } else {
      const prevAtr = this.atr[idx - 1] ?? tr;
      this.atr.push((prevAtr * (ATR_PERIOD - 1) + tr) / ATR_PERIOD);
    }

    const safeInternalN = Math.max(1, Math.floor(this.config.internalSwingN));
    detectSwingAt(
      this.candles,
      idx - safeInternalN,
      safeInternalN,
      "internal",
      this.internalSwings
    );

    const safeMajorN = Math.max(1, Math.floor(this.config.majorSwingN));
    const addedMajor = detectSwingAt(
      this.candles,
      idx - safeMajorN,
      safeMajorN,
      "major",
      this.majorSwings
    );

    if (addedMajor) {
      this.structure = detectMarketStructure(this.majorSwings);
      this.premiumDiscount = detectPremiumDiscount(this.majorSwings);
    }

    this.internalBreaks = detectStructureBreaks(
      this.candles,
      this.internalSwings,
      "internal"
    );
    this.majorBreaks = detectStructureBreaks(
      this.candles,
      this.majorSwings,
      "major"
    );
    this.srZones = detectSrZones(
      this.candles,
      this.majorSwings,
      this.atr,
      this.config
    );
    this.fvgs = detectFvgs(this.candles, this.atr, this.config);
    this.ifvgs = detectIfvgs(this.candles, this.fvgs);
    this.internalObs = detectOrderBlocks(
      this.candles,
      this.internalBreaks.breaks,
      this.fvgs,
      this.config
    );
    this.majorObs = detectOrderBlocks(
      this.candles,
      this.majorBreaks.breaks,
      this.fvgs,
      this.config
    );
    this.internalBreakers = detectBreakers(
      this.candles,
      this.internalObs,
      this.internalBreaks.breaks
    );
    this.majorBreakers = detectBreakers(
      this.candles,
      this.majorObs,
      this.majorBreaks.breaks
    );
    const liqSwings =
      this.config.liquidityScope === "internal"
        ? this.internalSwings
        : this.majorSwings;
    this.liquidity = detectLiquidity(
      this.candles,
      liqSwings,
      this.atr,
      this.config
    );
    this.sessions = detectSessions(this.candles, this.nyTimeResolver);
    this.displacements = detectDisplacements(
      this.candles,
      this.atr,
      this.fvgs,
      this.config
    );
    this.inducements = detectInducements(
      this.candles,
      this.majorBreaks.breaks,
      this.internalSwings
    );
    this.orderFlow = detectOrderFlow(this.candles, this.atr, this.config);
    this.volumeProfile = detectVolumeProfile(this.candles, this.config);
    this.estimatedLiquidations = detectEstimatedLiquidations(
      this.candles,
      this.majorSwings,
      this.atr
    );
    this.trendlines = detectTrendlines(
      this.candles,
      this.majorSwings,
      this.atr
    );
    this.tradeSetups = this.computeTradeSetups();

    return this.buildResult();
  }

  setHtfContext(htfContext: TradeSetupHtfContext | undefined): AnalysisResult {
    return this.reconfig(this.config, htfContext, this.derivatives);
  }

  setDerivatives(
    derivatives: TradeSetupDerivativesContext | undefined
  ): AnalysisResult {
    return this.reconfig(this.config, this.htfContext, derivatives);
  }

  private computeTradeSetups(): TradeSetup[] {
    return detectTradeSetups(
      {
        candles: this.candles,
        atr: this.atr,
        majorSwings: this.majorSwings,
        internalSwings: this.internalSwings,
        structureLabels: this.structure.labels,
        majorBreaks: this.majorBreaks.breaks,
        internalBreaks: this.internalBreaks.breaks,
        majorSweeps: this.majorBreaks.sweeps,
        internalSweeps: this.internalBreaks.sweeps,
        fvgs: this.fvgs,
        ifvgs: this.ifvgs,
        orderBlocks: [...this.internalObs, ...this.majorObs],
        breakers: [...this.internalBreakers, ...this.majorBreakers],
        liquidityLevels: this.liquidity.levels,
        liquiditySweeps: this.liquidity.sweeps,
        sessionLevels: this.sessions.levels,
        sessionSweeps: this.sessions.sweeps,
        killZones: this.sessions.killZones,
        inducements: this.inducements,
        premiumDiscount: this.premiumDiscount,
        displacements: this.displacements,
        srZones: this.srZones,
        orderFlow: this.orderFlow,
        ...(this.derivatives !== undefined
          ? { derivatives: this.derivatives }
          : {}),
      },
      this.htfContext
        ? { ...this.config, htfContext: this.htfContext }
        : this.config
    );
  }

  getCandleCount(): number {
    return this.candles.length;
  }

  private buildResult(): AnalysisResult {
    const lastCandle = this.candles[this.candles.length - 1];
    return {
      atr: this.atr,
      swings: {
        internal: this.internalSwings,
        major: this.majorSwings,
      },
      structure: {
        labels: this.structure.labels,
        trend: this.structure.trend,
      },
      structureBreaks: {
        internal: this.internalBreaks.breaks,
        major: this.majorBreaks.breaks,
      },
      sweeps: {
        internal: this.internalBreaks.sweeps,
        major: this.majorBreaks.sweeps,
      },
      srZones: this.srZones,
      fvgs: this.fvgs,
      ifvgs: this.ifvgs,
      orderBlocks: {
        internal: this.internalObs,
        major: this.majorObs,
      },
      breakers: {
        internal: this.internalBreakers,
        major: this.majorBreakers,
      },
      liquidity: this.liquidity,
      premiumDiscount: this.premiumDiscount,
      sessions: this.sessions,
      displacements: this.displacements,
      inducements: this.inducements,
      tradeSetups: this.tradeSetups,
      orderFlow: this.orderFlow,
      volumeProfile: this.volumeProfile,
      estimatedLiquidations: this.estimatedLiquidations,
      trendlines: this.trendlines,
      lastClosedTime: lastCandle ? lastCandle.time : null,
    };
  }
}

function numberArraysEqual(
  left: readonly number[],
  right: readonly number[]
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function setupFamiliesEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  const left = a && a.length > 0 ? a : ["poi_rejection"];
  const right = b && b.length > 0 ? b : ["poi_rejection"];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function configsEqual(a: EngineConfig, b: EngineConfig): boolean {
  return (
    a.internalSwingN === b.internalSwingN &&
    a.majorSwingN === b.majorSwingN &&
    a.srLookbackCandles === b.srLookbackCandles &&
    a.srAtrTolerance === b.srAtrTolerance &&
    a.srMaxZones === b.srMaxZones &&
    a.fvgMinAtrMultiple === b.fvgMinAtrMultiple &&
    a.fvgMaxAgeCandles === b.fvgMaxAgeCandles &&
    a.obUseWick === b.obUseWick &&
    a.obRequireFvg === b.obRequireFvg &&
    a.obInvalidateMode === b.obInvalidateMode &&
    a.liquidityScope === b.liquidityScope &&
    a.liquidityAtrTolerance === b.liquidityAtrTolerance &&
    a.displacementOnlyWithFvg === b.displacementOnlyWithFvg &&
    a.setupStrictMode === b.setupStrictMode &&
    a.setupExitMode === b.setupExitMode &&
    a.triggerLookbackBars === b.triggerLookbackBars &&
    a.setupHtfMode === b.setupHtfMode &&
    a.setupEntryMode === b.setupEntryMode &&
    a.setupMinRr === b.setupMinRr &&
    a.setupSlAtrBuffer === b.setupSlAtrBuffer &&
    a.setupMaxRiskAtr === b.setupMaxRiskAtr &&
    a.setupMinRiskPct === b.setupMinRiskPct &&
    a.setupMinScore === b.setupMinScore &&
    a.setupRequireRejectionBody === b.setupRequireRejectionBody &&
    a.setupRequireKillZone === b.setupRequireKillZone &&
    a.setupDcaEnabled === b.setupDcaEnabled &&
    a.setupMaxConcurrentTrades === b.setupMaxConcurrentTrades &&
    a.setupShockGuard === b.setupShockGuard &&
    a.setupUseHybridConfluence === b.setupUseHybridConfluence &&
    a.setupTwoZoneSplit === b.setupTwoZoneSplit &&
    a.setupFvgMaxMitigationPct === b.setupFvgMaxMitigationPct &&
    a.setupTpTradeThroughAtr === b.setupTpTradeThroughAtr &&
    a.setupTpTradeThroughTick === b.setupTpTradeThroughTick &&
    a.setupConfirmEntryMode === b.setupConfirmEntryMode &&
    a.setupMinNetRr === b.setupMinNetRr &&
    a.setupTriggerScope === b.setupTriggerScope &&
    a.setupMinAtrPct === b.setupMinAtrPct &&
    a.setupMaxAtrPct === b.setupMaxAtrPct &&
    a.setupMaxBarRangeAtr === b.setupMaxBarRangeAtr &&
    a.setupTrailRunnerOnSwing === b.setupTrailRunnerOnSwing &&
    a.setupExcludeInternalSwingTargets === b.setupExcludeInternalSwingTargets &&
    a.setupHtfEmaPeriod === b.setupHtfEmaPeriod &&
    a.setupPoiMaxAgeBars === b.setupPoiMaxAgeBars &&
    a.setupFvgPoiMinAtr === b.setupFvgPoiMinAtr &&
    a.setupMaxConsecutiveLosses === b.setupMaxConsecutiveLosses &&
    a.setupLossCooldownBars === b.setupLossCooldownBars &&
    a.setupDailyLossLimitR === b.setupDailyLossLimitR &&
    a.setupRegimeFilter === b.setupRegimeFilter &&
    a.setupRegimeAdxPeriod === b.setupRegimeAdxPeriod &&
    a.setupRegimeAdxMin === b.setupRegimeAdxMin &&
    a.setupRegimeAtrWindow === b.setupRegimeAtrWindow &&
    a.setupRegimeAtrMinPct === b.setupRegimeAtrMinPct &&
    setupFamiliesEqual(a.setupFamilies, b.setupFamilies) &&
    a.setupUseIfvgPoi === b.setupUseIfvgPoi &&
    a.setupIfvgConfluenceScore === b.setupIfvgConfluenceScore &&
    a.setupMinRelVolume === b.setupMinRelVolume &&
    a.setupVpConfluence === b.setupVpConfluence &&
    a.setupVpConfluenceScore === b.setupVpConfluenceScore &&
    a.setupAvoidLowVolumeNodeTp === b.setupAvoidLowVolumeNodeTp &&
    a.setupPartial1rBe === b.setupPartial1rBe &&
    a.setupTrailStructureAfterTp1 === b.setupTrailStructureAfterTp1 &&
    a.setupTimeStopBars === b.setupTimeStopBars &&
    a.setupShockBlackoutAtrMult === b.setupShockBlackoutAtrMult &&
    a.setupShockBlackoutBars === b.setupShockBlackoutBars &&
    numberArraysEqual(a.newsBlackoutWindowsUtc, b.newsBlackoutWindowsUtc) &&
    a.newsBlackoutMinutes === b.newsBlackoutMinutes &&
    a.setupCrowdingFilter === b.setupCrowdingFilter &&
    a.setupCrowdingFundingWindowDays === b.setupCrowdingFundingWindowDays &&
    a.setupCrowdingFundingHighPct === b.setupCrowdingFundingHighPct &&
    a.setupCrowdingFundingLowPct === b.setupCrowdingFundingLowPct &&
    a.setupCrowdingOiMode === b.setupCrowdingOiMode &&
    a.setupCrowdingOiLookbackBars === b.setupCrowdingOiLookbackBars &&
    a.vpLookbackCandles === b.vpLookbackCandles &&
    a.vpBins === b.vpBins &&
    a.shockAtrMultiple === b.shockAtrMultiple &&
    a.shockVolMultiple === b.shockVolMultiple &&
    a.shockCooldownBars === b.shockCooldownBars &&
    a.trendlineMaxLines === b.trendlineMaxLines
  );
}

function htfContextsEqual(
  a: TradeSetupHtfContext | undefined,
  b: TradeSetupHtfContext | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.enabled !== b.enabled || a.mode !== b.mode) return false;
  if (a.overlays.length !== b.overlays.length) return false;
  for (let i = 0; i < a.overlays.length; i++) {
    const oa = a.overlays[i];
    const ob = b.overlays[i];
    if (!oa || !ob) return false;
    if (
      oa.htf !== ob.htf ||
      oa.rawAnalysis !== ob.rawAnalysis ||
      oa.candles !== ob.candles
    ) {
      return false;
    }
  }
  return true;
}

function derivativesContextsEqual(
  a: TradeSetupDerivativesContext | undefined,
  b: TradeSetupDerivativesContext | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.fundingRates === b.fundingRates &&
    a.openInterestHist === b.openInterestHist
  );
}
