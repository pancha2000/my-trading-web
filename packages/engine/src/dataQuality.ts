import type { Candle } from "./types.js";

export interface CandleQualityOptions {
  readonly expectedStepSec?: number;
  readonly minCandles?: number;
  readonly maxConsecutiveHaltedBars?: number;
  readonly maxGapMultiple?: number;
}

export interface CandleQualityReport {
  readonly valid: boolean;
  readonly candleCount: number;
  readonly inferredStepSec: number;
  readonly insufficientHistory: boolean;
  readonly gapCount: number;
  readonly maxGapBars: number;
  readonly duplicateCount: number;
  readonly nonMonotonicCount: number;
  readonly zeroVolumeCount: number;
  readonly maxConsecutiveZeroVolumeBars: number;
  readonly flatHaltedRunCount: number;
  readonly maxConsecutiveFlatBars: number;
  readonly haltedOrFlat: boolean;
  readonly issues: readonly string[];
}

function inferStepSeconds(candles: readonly Candle[]): number {
  if (candles.length < 2) return 900;
  const deltas: number[] = [];
  const limit = Math.min(candles.length, 60);
  for (let i = 1; i < limit; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (prev && curr && curr.time > prev.time) {
      deltas.push(curr.time - prev.time);
    }
  }
  if (deltas.length === 0) return 900;
  deltas.sort((a, b) => a - b);
  return deltas[Math.floor(deltas.length / 2)] ?? 900;
}

/**
 * Validates closed-candle series integrity: insufficient history (`< minCandles`),
 * duplicate timestamps, non-monotonic ordering, timestamp gaps, and zero-volume / flat halted runs.
 */
export function validateCandleSeriesQuality(
  candles: readonly Candle[],
  options: CandleQualityOptions = {}
): CandleQualityReport {
  const minCandles = Math.max(0, Math.floor(options.minCandles ?? 500));
  const maxConsecutiveHaltedBars = Math.max(
    1,
    Math.floor(options.maxConsecutiveHaltedBars ?? 5)
  );
  const maxGapMultiple = Math.max(1.01, options.maxGapMultiple ?? 1.5);
  const inferredStepSec = Math.max(
    1,
    Math.floor(options.expectedStepSec ?? inferStepSeconds(candles))
  );

  const candleCount = candles.length;
  const insufficientHistory = candleCount < minCandles;

  let gapCount = 0;
  let maxGapBars = 0;
  let duplicateCount = 0;
  let nonMonotonicCount = 0;
  let zeroVolumeCount = 0;
  let curZeroRun = 0;
  let maxConsecutiveZeroVolumeBars = 0;
  let curFlatRun = 0;
  let maxConsecutiveFlatBars = 0;
  let flatHaltedRunCount = 0;

  for (let i = 0; i < candleCount; i++) {
    const c = candles[i];
    if (!c) continue;
    const prev = i > 0 ? candles[i - 1] : undefined;

    if (prev) {
      const dt = c.time - prev.time;
      if (dt === 0) {
        duplicateCount += 1;
      } else if (dt < 0) {
        nonMonotonicCount += 1;
      } else if (dt > inferredStepSec * maxGapMultiple) {
        gapCount += 1;
        const missed = Math.max(1, Math.round(dt / inferredStepSec) - 1);
        if (missed > maxGapBars) maxGapBars = missed;
      }
    }

    const isZeroVol = !Number.isFinite(c.volume) || c.volume <= 0;
    if (isZeroVol) {
      zeroVolumeCount += 1;
      curZeroRun += 1;
      if (curZeroRun > maxConsecutiveZeroVolumeBars) {
        maxConsecutiveZeroVolumeBars = curZeroRun;
      }
    } else {
      curZeroRun = 0;
    }

    const isFlatHalted =
      c.high <= c.low && (!Number.isFinite(c.volume) || c.volume <= 0 || c.open === c.close);
    if (isFlatHalted) {
      curFlatRun += 1;
      if (curFlatRun === maxConsecutiveHaltedBars) {
        flatHaltedRunCount += 1;
      }
      if (curFlatRun > maxConsecutiveFlatBars) {
        maxConsecutiveFlatBars = curFlatRun;
      }
    } else {
      curFlatRun = 0;
    }
  }

  const haltedOrFlat =
    maxConsecutiveZeroVolumeBars >= maxConsecutiveHaltedBars ||
    maxConsecutiveFlatBars >= maxConsecutiveHaltedBars;

  const issues: string[] = [];
  if (insufficientHistory) {
    issues.push(
      `insufficient_history(${String(candleCount)}<${String(minCandles)})`
    );
  }
  if (nonMonotonicCount > 0) {
    issues.push(`non_monotonic(${String(nonMonotonicCount)})`);
  }
  if (duplicateCount > 0) {
    issues.push(`duplicate_timestamps(${String(duplicateCount)})`);
  }
  if (gapCount > 0) {
    issues.push(
      `timestamp_gaps(${String(gapCount)},max=${String(maxGapBars)}bars)`
    );
  }
  if (haltedOrFlat) {
    issues.push(
      `halted_flat_run(zeroRun=${String(maxConsecutiveZeroVolumeBars)},flatRun=${String(maxConsecutiveFlatBars)})`
    );
  }

  const valid =
    !insufficientHistory && nonMonotonicCount === 0 && !haltedOrFlat;

  return {
    valid,
    candleCount,
    inferredStepSec,
    insufficientHistory,
    gapCount,
    maxGapBars,
    duplicateCount,
    nonMonotonicCount,
    zeroVolumeCount,
    maxConsecutiveZeroVolumeBars,
    flatHaltedRunCount,
    maxConsecutiveFlatBars,
    haltedOrFlat,
    issues,
  };
}
