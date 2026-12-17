import { candleTrueRange } from "./atr.js";
import { TIMEFRAME_SECONDS, type Timeframe } from "./index.js";
import type {
  AnalysisResult,
  Candle,
  MarketRegimeState,
  StructureBreak,
  StructureLabel,
  TrendDirection,
} from "./types.js";

export interface MarketRegimeConfig {
  readonly adxPeriod?: number;
  readonly adxMin?: number;
  readonly atrWindow?: number;
  readonly atrMinPct?: number;
}

export interface MarketRegimeSnapshot {
  readonly state: MarketRegimeState;
  readonly adx: number;
  readonly atrPercentile: number;
  readonly htfTrending: boolean;
  readonly htfStructureTrend: TrendDirection;
}

export interface RegimeHtfOverlay {
  readonly htf: Timeframe;
  readonly rawAnalysis: AnalysisResult;
}

/**
 * Computes causal Wilder ADX series (default period 14).
 * At index i, adx[i] depends exclusively on candles[0..i].
 */
export function computeAdxSeries(
  candles: readonly Candle[],
  period = 14
): number[] {
  const n = candles.length;
  if (n === 0) return [];
  const p = Math.max(2, Math.floor(period));
  const out = new Array<number>(n).fill(0);

  let smTr = 0;
  let smPlusDm = 0;
  let smMinusDm = 0;
  let dxSum = 0;
  let dxCount = 0;
  let prevAdx = 0;

  for (let i = 1; i < n; i++) {
    const curr = candles[i];
    const prev = candles[i - 1];
    if (!curr || !prev) continue;

    const upMove = curr.high - prev.high;
    const downMove = prev.low - curr.low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    const tr = candleTrueRange(curr, prev);

    if (i <= p) {
      smTr += tr;
      smPlusDm += plusDm;
      smMinusDm += minusDm;
      if (i < p) continue;
    } else {
      smTr = smTr - smTr / p + tr;
      smPlusDm = smPlusDm - smPlusDm / p + plusDm;
      smMinusDm = smMinusDm - smMinusDm / p + minusDm;
    }

    const plusDi = smTr > 0 ? (100 * smPlusDm) / smTr : 0;
    const minusDi = smTr > 0 ? (100 * smMinusDm) / smTr : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0;

    if (dxCount < p) {
      dxSum += dx;
      dxCount += 1;
      if (dxCount === p) {
        prevAdx = dxSum / p;
        out[i] = prevAdx;
      }
    } else {
      prevAdx = (prevAdx * (p - 1) + dx) / p;
      out[i] = prevAdx;
    }
  }

  return out;
}

/**
 * Computes normalized ATR/close percentile rank in [0, 1] over the closed rolling window ending at `index`.
 */
export function computeAtrPercentileAt(
  candles: readonly Candle[],
  atr: readonly number[],
  index: number,
  atrWindow = 100
): number {
  if (index < 0 || index >= candles.length || index >= atr.length) return 0;
  const curr = candles[index];
  const currAtr = atr[index] ?? 0;
  if (!curr || curr.close <= 0 || currAtr <= 0 || !Number.isFinite(currAtr)) {
    return 0;
  }

  const safeWindow = Math.max(1, Math.floor(atrWindow));
  const start = Math.max(0, index - safeWindow + 1);
  const currNorm = currAtr / curr.close;

  let total = 0;
  let leCount = 0;
  for (let j = start; j <= index; j++) {
    const bar = candles[j];
    const barAtr = atr[j] ?? 0;
    if (!bar || bar.close <= 0 || barAtr <= 0 || !Number.isFinite(barAtr)) {
      continue;
    }
    total += 1;
    if (barAtr / bar.close <= currNorm + 1e-12) {
      leCount += 1;
    }
  }

  return total > 0 ? leCount / total : 0;
}

function pairTrendFromLabels(
  prev: StructureLabel,
  curr: StructureLabel
): TrendDirection {
  const pair = `${prev.label}:${curr.label}`;
  if (pair === "HH:HL" || pair === "HL:HH") return "bullish";
  if (pair === "LH:LL" || pair === "LL:LH") return "bearish";
  return "ranging";
}

function causalTrendForSeries(
  labels: readonly StructureLabel[],
  majorBreaks: readonly StructureBreak[],
  durationSec: number,
  asOfTime: number
): TrendDirection {
  const activeLabels: StructureLabel[] = [];
  for (const label of labels) {
    if (label.formedAt + durationSec > asOfTime) continue;
    if (
      label.supersededAt !== undefined &&
      label.supersededAt + durationSec <= asOfTime
    ) {
      continue;
    }
    activeLabels.push(label);
  }

  let latestBreak: StructureBreak | null = null;
  for (const brk of majorBreaks) {
    if (brk.formedAt + durationSec > asOfTime) break;
    latestBreak = brk;
  }

  if (activeLabels.length >= 2) {
    const prev = activeLabels[activeLabels.length - 2];
    const curr = activeLabels[activeLabels.length - 1];
    if (prev && curr) {
      const labelTrend = pairTrendFromLabels(prev, curr);
      if (
        latestBreak &&
        latestBreak.formedAt > curr.formedAt
      ) {
        return latestBreak.trendAfter;
      }
      return labelTrend;
    }
  }

  if (latestBreak) {
    return latestBreak.trendAfter;
  }
  return "ranging";
}

/**
 * Evaluates causal HTF structure state (trending vs ranging) as of `asOfTime`.
 * Uses active closed HTF overlays when present; falls back to causal LTF major structure otherwise.
 */
export function evaluateCausalHtfStructureState(
  asOfTime: number,
  activeHtfOverlays: readonly RegimeHtfOverlay[],
  ltfLabels: readonly StructureLabel[],
  ltfMajorBreaks: readonly StructureBreak[]
): { readonly htfTrending: boolean; readonly htfStructureTrend: TrendDirection } {
  if (activeHtfOverlays.length > 0) {
    let agreed: TrendDirection | null = null;
    for (const overlay of activeHtfOverlays) {
      const duration = TIMEFRAME_SECONDS[overlay.htf];
      const trend = causalTrendForSeries(
        overlay.rawAnalysis.structure.labels,
        overlay.rawAnalysis.structureBreaks.major,
        duration,
        asOfTime
      );
      if (trend === "ranging") {
        return { htfTrending: false, htfStructureTrend: "ranging" };
      }
      if (agreed === null) {
        agreed = trend;
      } else if (agreed !== trend) {
        return { htfTrending: false, htfStructureTrend: "ranging" };
      }
    }
    return agreed
      ? { htfTrending: true, htfStructureTrend: agreed }
      : { htfTrending: false, htfStructureTrend: "ranging" };
  }

  const ltfTrend = causalTrendForSeries(ltfLabels, ltfMajorBreaks, 0, asOfTime);
  return {
    htfTrending: ltfTrend === "bullish" || ltfTrend === "bearish",
    htfStructureTrend: ltfTrend,
  };
}

function normalizeAtrMinPct(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const frac = raw > 1 ? raw / 100 : raw;
  return Math.max(0, Math.min(1, frac));
}

/**
 * Classifies closed-candle market regime as of `index` (`candles[index].time`).
 * 100% causal: uses only `candles[0..index]`, `atr[0..index]`, `adxSeries[index]`, and closed HTF structure up to `formedAt`.
 */
export function classifyMarketRegimeAt(input: {
  readonly candles: readonly Candle[];
  readonly atr: readonly number[];
  readonly index: number;
  readonly adxSeries?: readonly number[];
  readonly activeHtfOverlays?: readonly RegimeHtfOverlay[];
  readonly ltfLabels: readonly StructureLabel[];
  readonly ltfMajorBreaks: readonly StructureBreak[];
  readonly config?: MarketRegimeConfig;
}): MarketRegimeSnapshot {
  const { candles, atr, index, ltfLabels, ltfMajorBreaks } = input;
  const candle = candles[index];
  if (!candle) {
    return {
      state: "ranging",
      adx: 0,
      atrPercentile: 0,
      htfTrending: false,
      htfStructureTrend: "ranging",
    };
  }

  const adxPeriod = Math.max(2, Math.floor(input.config?.adxPeriod ?? 14));
  const adxMin = Math.max(0, input.config?.adxMin ?? 20);
  const atrWindow = Math.max(1, Math.floor(input.config?.atrWindow ?? 100));
  const atrMinPct = normalizeAtrMinPct(input.config?.atrMinPct ?? 0);

  const adxSeries =
    input.adxSeries ?? computeAdxSeries(candles.slice(0, index + 1), adxPeriod);
  const adx = adxSeries[index] ?? 0;
  const atrPercentile = computeAtrPercentileAt(candles, atr, index, atrWindow);
  const structure = evaluateCausalHtfStructureState(
    candle.time,
    input.activeHtfOverlays ?? [],
    ltfLabels,
    ltfMajorBreaks
  );

  const isTrending =
    adx >= adxMin &&
    structure.htfTrending &&
    (atrMinPct <= 0 || atrPercentile >= atrMinPct);

  return {
    state: isTrending ? "trending" : "ranging",
    adx,
    atrPercentile,
    htfTrending: structure.htfTrending,
    htfStructureTrend: structure.htfStructureTrend,
  };
}
