import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";
import { analyze } from "./analyze.js";
import { selectBreakers } from "./breaker.js";
import { selectFvgs } from "./fvg.js";
import { selectIfvgs } from "./ifvg.js";
import { selectLiquidityLevels } from "./liquidity.js";
import { selectOrderBlocks } from "./ob.js";
import type {
  AnalysisResult,
  BreakerBlock,
  Candle,
  EngineConfig,
  FvgZone,
  IfvgZone,
  LiquidityLevel,
  OrderBlock,
} from "./types.js";

export type HtfMode = "auto" | "manual";

export interface HtfSelection {
  readonly enabled: boolean;
  readonly mode: HtfMode;
  readonly htf1: Timeframe | null;
  readonly htf2: Timeframe | null;
}

export const DEFAULT_HTF_MAPPING: Readonly<
  Record<Timeframe, readonly Timeframe[]>
> = {
  "1m": ["15m"],
  "3m": ["1h"],
  "5m": ["1h"],
  "15m": ["4h"],
  "30m": ["4h"],
  "1h": ["4h", "1d"],
  "2h": ["1d"],
  "4h": ["1d"],
  "6h": [],
  "8h": [],
  "12h": [],
  "1d": [],
};

export interface HtfFvgItem extends FvgZone {
  readonly htf: Timeframe;
  readonly htfCloseTime: number;
  readonly visibleFromTime: number;
}

export interface HtfOrderBlockItem extends OrderBlock {
  readonly htf: Timeframe;
  readonly htfCloseTime: number;
  readonly visibleFromTime: number;
}

export interface HtfLiquidityItem extends LiquidityLevel {
  readonly htf: Timeframe;
  readonly htfCloseTime: number;
  readonly visibleFromTime: number;
}

export interface HtfIfvgItem extends IfvgZone {
  readonly htf: Timeframe;
  readonly htfCloseTime: number;
  readonly visibleFromTime: number;
}

export interface HtfBreakerItem extends BreakerBlock {
  readonly htf: Timeframe;
  readonly htfCloseTime: number;
  readonly visibleFromTime: number;
}

export interface HtfOverlayResult {
  readonly htf: Timeframe;
  readonly asOfLtfTime: number | null;
  readonly closedHtfCount: number;
  readonly rawAnalysis: AnalysisResult | null;
  readonly orderBlocks: readonly HtfOrderBlockItem[];
  readonly fvgs: readonly HtfFvgItem[];
  readonly liquidityLevels: readonly HtfLiquidityItem[];
  readonly ifvgs: readonly HtfIfvgItem[];
  readonly breakers: readonly HtfBreakerItem[];
}

export interface HtfOverlayOptions {
  readonly hideFilledFvgs?: boolean;
  readonly hideWeakObs?: boolean;
  readonly showPdhPdl?: boolean;
  readonly hideInvalidatedIfvgs?: boolean;
  readonly hideWeakBreakers?: boolean;
  readonly hideInvalidatedBreakers?: boolean;
  readonly maxPerLayer?: number;
}

/**
 * Resolves up to two active higher timeframes strictly above `baseTimeframe`.
 */
export function resolveHtfTimeframes(
  baseTimeframe: Timeframe,
  selection: HtfSelection
): Timeframe[] {
  if (!selection.enabled) return [];

  const baseSec = TIMEFRAME_SECONDS[baseTimeframe];
  if (selection.mode === "auto") {
    return [...DEFAULT_HTF_MAPPING[baseTimeframe]];
  }

  const out: Timeframe[] = [];
  for (const candidate of [selection.htf1, selection.htf2]) {
    if (!candidate) continue;
    if (TIMEFRAME_SECONDS[candidate] <= baseSec) continue;
    if (!out.includes(candidate)) {
      out.push(candidate);
    }
    if (out.length >= 2) break;
  }
  return out;
}

/**
 * Computes UTC close timestamp (in seconds) of an HTF candle given its UTC open time.
 */
export function getHtfCloseTime(openTimeSec: number, htf: Timeframe): number {
  return openTimeSec + TIMEFRAME_SECONDS[htf];
}

/**
 * Filters `htfCandles` to strictly closed HTF candles as of lower-timeframe candle time `asOfLtfTimeSec`.
 * An HTF candle with open time `t` closes at `t + duration(htf)` and is excluded while still forming.
 */
export function filterClosedHtfCandles(
  htfCandles: readonly Candle[],
  htf: Timeframe,
  asOfLtfTimeSec: number
): Candle[] {
  const duration = TIMEFRAME_SECONDS[htf];
  const closed: Candle[] = [];
  for (const c of htfCandles) {
    if (c.time + duration <= asOfLtfTimeSec) {
      closed.push(c);
    }
  }
  return closed;
}

/**
 * Binary-searches ascending `ltfCandles` for the first candle whose `time >= targetTimeSec`.
 * Returns `null` if `ltfCandles` is empty or `targetTimeSec` is past the last loaded LTF candle.
 */
export function findFirstLtfCandleAtOrAfter(
  ltfCandles: readonly Candle[],
  targetTimeSec: number
): number | null {
  const len = ltfCandles.length;
  if (len === 0) return null;
  const last = ltfCandles[len - 1];
  if (!last || targetTimeSec > last.time) return null;

  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const c = ltfCandles[mid];
    if (c && c.time < targetTimeSec) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return ltfCandles[lo]?.time ?? null;
}

/**
 * Projects an existing HTF `AnalysisResult` onto `ltfCandles` without re-running `analyze()`.
 * Enforces no-look-ahead alignment (`visibleFromTime >= formedAt + duration(htf)`) and caps
 * each layer to `maxPerLayer` (default 5) nearest to current price.
 */
export function projectHtfAnalysis(
  htf: Timeframe,
  rawAnalysis: AnalysisResult,
  closedHtfCount: number,
  ltfCandles: readonly Candle[],
  options: HtfOverlayOptions = {}
): HtfOverlayResult {
  const lastLtf = ltfCandles[ltfCandles.length - 1];
  if (!lastLtf) {
    return {
      htf,
      asOfLtfTime: null,
      closedHtfCount,
      rawAnalysis: null,
      orderBlocks: [],
      fvgs: [],
      liquidityLevels: [],
      ifvgs: [],
      breakers: [],
    };
  }

  const maxPerLayer = Math.max(1, options.maxPerLayer ?? 5);
  const hideFilledFvgs = options.hideFilledFvgs ?? true;
  const hideWeakObs = options.hideWeakObs ?? false;
  const showPdhPdl = options.showPdhPdl ?? true;
  const hideInvalidatedIfvgs = options.hideInvalidatedIfvgs ?? true;
  const hideWeakBreakers = options.hideWeakBreakers ?? false;
  const hideInvalidatedBreakers = options.hideInvalidatedBreakers ?? true;
  const currentPrice = lastLtf.close;
  const htfDuration = TIMEFRAME_SECONDS[htf];

  const selectedObs = selectOrderBlocks(
    [...rawAnalysis.orderBlocks.internal, ...rawAnalysis.orderBlocks.major],
    currentPrice,
    hideWeakObs,
    maxPerLayer
  );
  const orderBlocks: HtfOrderBlockItem[] = [];
  for (const ob of selectedObs) {
    const htfCloseTime = ob.formedAt + htfDuration;
    const visibleFromTime = findFirstLtfCandleAtOrAfter(
      ltfCandles,
      htfCloseTime
    );
    if (visibleFromTime === null) continue;
    orderBlocks.push({
      ...ob,
      startTime: visibleFromTime,
      htf,
      htfCloseTime,
      visibleFromTime,
    });
  }

  const selectedFvgs = selectFvgs(
    rawAnalysis.fvgs,
    currentPrice,
    hideFilledFvgs,
    maxPerLayer
  );
  const fvgs: HtfFvgItem[] = [];
  for (const f of selectedFvgs) {
    const htfCloseTime = f.formedAt + htfDuration;
    const visibleFromTime = findFirstLtfCandleAtOrAfter(
      ltfCandles,
      htfCloseTime
    );
    if (visibleFromTime === null) continue;
    const mappedFilledAt =
      f.filledAt !== undefined
        ? (findFirstLtfCandleAtOrAfter(ltfCandles, f.filledAt + htfDuration) ??
          f.filledAt + htfDuration)
        : undefined;
    fvgs.push({
      ...f,
      startTime: visibleFromTime,
      ...(mappedFilledAt !== undefined ? { filledAt: mappedFilledAt } : {}),
      htf,
      htfCloseTime,
      visibleFromTime,
    });
  }

  const selectedLiq = selectLiquidityLevels(
    rawAnalysis.liquidity.levels,
    currentPrice,
    showPdhPdl,
    maxPerLayer
  );
  const liquidityLevels: HtfLiquidityItem[] = [];
  for (const lvl of selectedLiq) {
    const htfCloseTime = lvl.formedAt + htfDuration;
    const visibleFromTime = findFirstLtfCandleAtOrAfter(
      ltfCandles,
      htfCloseTime
    );
    if (visibleFromTime === null) continue;
    liquidityLevels.push({
      ...lvl,
      startTime: visibleFromTime,
      htf,
      htfCloseTime,
      visibleFromTime,
    });
  }

  const selectedIfvgs = selectIfvgs(
    rawAnalysis.ifvgs,
    currentPrice,
    hideInvalidatedIfvgs,
    maxPerLayer
  );
  const ifvgs: HtfIfvgItem[] = [];
  for (const z of selectedIfvgs) {
    const htfCloseTime = z.formedAt + htfDuration;
    const visibleFromTime = findFirstLtfCandleAtOrAfter(
      ltfCandles,
      htfCloseTime
    );
    if (visibleFromTime === null) continue;
    const mappedInv =
      z.invalidatedAt !== undefined
        ? (findFirstLtfCandleAtOrAfter(
            ltfCandles,
            z.invalidatedAt + htfDuration
          ) ?? z.invalidatedAt + htfDuration)
        : undefined;
    ifvgs.push({
      ...z,
      startTime: visibleFromTime,
      ...(mappedInv !== undefined ? { invalidatedAt: mappedInv } : {}),
      htf,
      htfCloseTime,
      visibleFromTime,
    });
  }

  const selectedBreakers = selectBreakers(
    [...rawAnalysis.breakers.internal, ...rawAnalysis.breakers.major],
    currentPrice,
    hideWeakBreakers,
    hideInvalidatedBreakers,
    maxPerLayer
  );
  const breakers: HtfBreakerItem[] = [];
  for (const brk of selectedBreakers) {
    const htfCloseTime = brk.formedAt + htfDuration;
    const visibleFromTime = findFirstLtfCandleAtOrAfter(
      ltfCandles,
      htfCloseTime
    );
    if (visibleFromTime === null) continue;
    const mappedInv =
      brk.invalidatedAt !== undefined
        ? (findFirstLtfCandleAtOrAfter(
            ltfCandles,
            brk.invalidatedAt + htfDuration
          ) ?? brk.invalidatedAt + htfDuration)
        : undefined;
    breakers.push({
      ...brk,
      startTime: visibleFromTime,
      ...(mappedInv !== undefined ? { invalidatedAt: mappedInv } : {}),
      htf,
      htfCloseTime,
      visibleFromTime,
    });
  }

  return {
    htf,
    asOfLtfTime: lastLtf.time,
    closedHtfCount,
    rawAnalysis,
    orderBlocks,
    fvgs,
    liquidityLevels,
    ifvgs,
    breakers,
  };
}

/**
 * Runs the same deterministic SMC engine on closed HTF candles as of the latest
 * lower-timeframe candle and projects active items causally onto the LTF timeline.
 */
export function analyzeHtfOverlay(
  htf: Timeframe,
  htfCandles: readonly Candle[],
  ltfCandles: readonly Candle[],
  config: EngineConfig,
  options: HtfOverlayOptions = {}
): HtfOverlayResult {
  const lastLtf = ltfCandles[ltfCandles.length - 1];
  if (!lastLtf || htfCandles.length === 0) {
    return {
      htf,
      asOfLtfTime: lastLtf ? lastLtf.time : null,
      closedHtfCount: 0,
      rawAnalysis: null,
      orderBlocks: [],
      fvgs: [],
      liquidityLevels: [],
      ifvgs: [],
      breakers: [],
    };
  }

  const closedHtf = filterClosedHtfCandles(htfCandles, htf, lastLtf.time);
  if (closedHtf.length === 0) {
    return {
      htf,
      asOfLtfTime: lastLtf.time,
      closedHtfCount: 0,
      rawAnalysis: null,
      orderBlocks: [],
      fvgs: [],
      liquidityLevels: [],
      ifvgs: [],
      breakers: [],
    };
  }

  const rawAnalysis = analyze(closedHtf, config);
  return projectHtfAnalysis(
    htf,
    rawAnalysis,
    closedHtf.length,
    ltfCandles,
    options
  );
}
