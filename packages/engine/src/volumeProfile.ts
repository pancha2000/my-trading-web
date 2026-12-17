import { splitCandleBuySellVolume } from "./orderFlow.js";
import type {
  Candle,
  VolumeProfileBin,
  VolumeProfileResult,
} from "./types.js";

export interface VolumeProfileConfig {
  readonly vpLookbackCandles?: number;
  readonly vpBins?: number;
}

export interface VolumeProfileHvnZone {
  readonly low: number;
  readonly high: number;
  readonly mid: number;
  readonly peakVolume: number;
  readonly totalVolume: number;
}

/**
 * Extracts contiguous High Volume Node (HVN) zones from a causal VolumeProfileResult
 * where each included bin meets `minVolMultiple * (totalVolume / bins.length)` (default `1.5x`).
 */
export function extractVolumeProfileHvnZones(
  vp: VolumeProfileResult | null | undefined,
  minVolMultiple = 1.5
): VolumeProfileHvnZone[] {
  if (!vp || vp.bins.length === 0 || vp.totalVolume <= 0) return [];
  const avgBinVol = vp.totalVolume / vp.bins.length;
  const threshold = minVolMultiple * avgBinVol;
  const zones: VolumeProfileHvnZone[] = [];
  let curLow = 0;
  let curHigh = 0;
  let curPeak = 0;
  let curVol = 0;
  let inRun = false;

  for (const bin of vp.bins) {
    if (bin.volume >= threshold) {
      if (!inRun) {
        inRun = true;
        curLow = bin.low;
        curHigh = bin.high;
        curPeak = bin.volume;
        curVol = bin.volume;
      } else {
        curHigh = bin.high;
        curPeak = Math.max(curPeak, bin.volume);
        curVol += bin.volume;
      }
    } else if (inRun) {
      zones.push({
        low: curLow,
        high: curHigh,
        mid: (curLow + curHigh) / 2,
        peakVolume: curPeak,
        totalVolume: curVol,
      });
      inRun = false;
    }
  }
  if (inRun) {
    zones.push({
      low: curLow,
      high: curHigh,
      mid: (curLow + curHigh) / 2,
      peakVolume: curPeak,
      totalVolume: curVol,
    });
  }
  return zones;
}

/**
 * Computes a causal Volume Profile strictly over `candles[max(0, endIndex - lookbackCandles + 1) .. endIndex]`.
 */
export function computeVolumeProfileWindow(
  candles: readonly Candle[],
  endIndex: number,
  lookbackCandles: number = 200,
  numBins: number = 48
): VolumeProfileResult | null {
  if (candles.length === 0 || endIndex < 0 || endIndex >= candles.length) {
    return null;
  }

  const safeLookback = Math.max(1, Math.floor(lookbackCandles));
  const safeBins = Math.max(4, Math.floor(numBins));
  const startIndex = Math.max(0, endIndex - safeLookback + 1);
  const windowLen = endIndex - startIndex + 1;

  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;
  for (let i = startIndex; i <= endIndex; i++) {
    const c = candles[i];
    if (!c) continue;
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;
  }

  if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh)) {
    return null;
  }

  if (maxHigh <= minLow) {
    const pad = Math.max(1e-6, Math.abs(minLow) * 0.001);
    minLow -= pad;
    maxHigh += pad;
  }

  const binSize = (maxHigh - minLow) / safeBins;
  const binVol = new Float64Array(safeBins);
  const binBuy = new Float64Array(safeBins);
  const binSell = new Float64Array(safeBins);

  let totalVolume = 0;

  for (let i = startIndex; i <= endIndex; i++) {
    const c = candles[i];
    if (!c) continue;
    const vol = Math.max(0, c.volume);
    if (vol <= 0) continue;

    const { buyVolume, sellVolume } = splitCandleBuySellVolume(c);
    totalVolume += vol;

    const cRange = c.high - c.low;
    if (cRange <= 0) {
      const idx = Math.max(
        0,
        Math.min(safeBins - 1, Math.floor((c.close - minLow) / binSize))
      );
      binVol[idx] = (binVol[idx] ?? 0) + vol;
      binBuy[idx] = (binBuy[idx] ?? 0) + buyVolume;
      binSell[idx] = (binSell[idx] ?? 0) + sellVolume;
      continue;
    }

    const bStart = Math.max(
      0,
      Math.min(safeBins - 1, Math.floor((c.low - minLow) / binSize))
    );
    const bEnd = Math.max(
      0,
      Math.min(safeBins - 1, Math.floor((c.high - minLow - 1e-12) / binSize))
    );

    let overlapSum = 0;
    for (let b = bStart; b <= bEnd; b++) {
      const bLo = minLow + b * binSize;
      const bHi = bLo + binSize;
      const ov = Math.max(0, Math.min(c.high, bHi) - Math.max(c.low, bLo));
      overlapSum += ov;
    }

    if (overlapSum <= 0) {
      const count = bEnd - bStart + 1;
      for (let b = bStart; b <= bEnd; b++) {
        binVol[b] = (binVol[b] ?? 0) + vol / count;
        binBuy[b] = (binBuy[b] ?? 0) + buyVolume / count;
        binSell[b] = (binSell[b] ?? 0) + sellVolume / count;
      }
      continue;
    }

    for (let b = bStart; b <= bEnd; b++) {
      const bLo = minLow + b * binSize;
      const bHi = bLo + binSize;
      const ov = Math.max(0, Math.min(c.high, bHi) - Math.max(c.low, bLo));
      const frac = ov / overlapSum;
      binVol[b] = (binVol[b] ?? 0) + vol * frac;
      binBuy[b] = (binBuy[b] ?? 0) + buyVolume * frac;
      binSell[b] = (binSell[b] ?? 0) + sellVolume * frac;
    }
  }

  const bins: VolumeProfileBin[] = [];
  let pocIdx = 0;
  let pocVol = -1;

  for (let b = 0; b < safeBins; b++) {
    const low = minLow + b * binSize;
    const high = b === safeBins - 1 ? maxHigh : low + binSize;
    const mid = (low + high) / 2;
    const volume = binVol[b] ?? 0;
    bins.push({
      low,
      high,
      mid,
      volume,
      buyVolume: binBuy[b] ?? 0,
      sellVolume: binSell[b] ?? 0,
    });
    if (volume > pocVol) {
      pocVol = volume;
      pocIdx = b;
    }
  }

  const pocBin = bins[pocIdx];
  const poc = pocBin ? pocBin.mid : (minLow + maxHigh) / 2;

  // Expand outwards from POC until covered volume >= 70% of totalVolume
  let left = pocIdx;
  let right = pocIdx;
  let coveredVol = pocBin ? pocBin.volume : 0;
  const targetVaVol = totalVolume * 0.7;

  while (
    coveredVol + 1e-9 < targetVaVol &&
    (left > 0 || right < bins.length - 1)
  ) {
    const leftVol = left > 0 ? (bins[left - 1]?.volume ?? -1) : -1;
    const rightVol = right < bins.length - 1 ? (bins[right + 1]?.volume ?? -1) : -1;
    if (rightVol >= leftVol) {
      right += 1;
      coveredVol += bins[right]?.volume ?? 0;
    } else {
      left -= 1;
      coveredVol += bins[left]?.volume ?? 0;
    }
  }

  const val = bins[left]?.low ?? minLow;
  const vah = bins[right]?.high ?? maxHigh;

  // Detect up to 4 Low Volume Nodes (point or flat-bottomed troughs < 0.4 * avgBinVol)
  const avgBinVol = totalVolume / safeBins;
  const lvnThreshold = 0.4 * avgBinVol;
  const lvnInside: VolumeProfileBin[] = [];
  const lvnOutside: VolumeProfileBin[] = [];

  let b = 1;
  while (b < bins.length - 1) {
    const curr = bins[b];
    if (!curr || curr.volume >= lvnThreshold) {
      b++;
      continue;
    }
    let runEnd = b;
    while (runEnd + 1 < bins.length - 1) {
      const nextSame = bins[runEnd + 1];
      if (!nextSame || Math.abs(nextSame.volume - curr.volume) > 1e-9) break;
      runEnd++;
    }
    const leftShoulder = bins[b - 1];
    const rightShoulder = bins[runEnd + 1];
    if (
      leftShoulder &&
      rightShoulder &&
      leftShoulder.volume > curr.volume + 1e-9 &&
      rightShoulder.volume > curr.volume + 1e-9
    ) {
      const midIdx = Math.floor((b + runEnd) / 2);
      const picked = bins[midIdx] ?? curr;
      if (picked.mid >= val && picked.mid <= vah) {
        lvnInside.push(picked);
      } else {
        lvnOutside.push(picked);
      }
    }
    b = runEnd + 1;
  }

  lvnInside.sort((a, b) => a.volume - b.volume);
  lvnOutside.sort((a, b) => a.volume - b.volume);
  const lvns = [...lvnInside, ...lvnOutside].slice(0, 4).map((b) => b.mid);

  const firstCandle = candles[startIndex];
  const lastCandle = candles[endIndex];
  const startTime = firstCandle ? firstCandle.time : 0;
  const endTime = lastCandle ? lastCandle.time : 0;

  return {
    startTime,
    endTime,
    formedAt: endTime,
    lookbackUsed: windowLen,
    totalVolume,
    poc,
    vah,
    val,
    lvns,
    bins,
  };
}

/**
 * Convenience wrapper computing the causal rolling Volume Profile as of the latest closed candle.
 */
export function detectVolumeProfile(
  candles: readonly Candle[],
  config: VolumeProfileConfig = {}
): VolumeProfileResult | null {
  if (candles.length === 0) return null;
  return computeVolumeProfileWindow(
    candles,
    candles.length - 1,
    config.vpLookbackCandles ?? 200,
    config.vpBins ?? 48
  );
}
