import { describe, expect, it } from "vitest";
import {
  computeVolumeProfileWindow,
  detectVolumeProfile,
} from "../src/volumeProfile.js";
import type { Candle } from "../src/types.js";

function vpBar(
  idx: number,
  low: number,
  high: number,
  close: number,
  volume: number,
  takerBuyVolume?: number
): Candle {
  return {
    time: 1_700_000_000 + idx * 900,
    open: (low + high) / 2,
    high,
    low,
    close,
    volume,
    ...(takerBuyVolume !== undefined ? { takerBuyVolume } : {}),
  };
}

describe("detectVolumeProfile", () => {
  it("computes POC, Value Area (VAH/VAL >= 70% volume), and LVNs deterministically", () => {
    // Cluster heavy volume around 110, moderate around 130, and leave a trough near 120 (LVN)
    const candles: Candle[] = [
      vpBar(0, 100, 140, 120, 40, 20), // establishes overall [100, 140] span
      vpBar(1, 108, 112, 111, 500, 350),
      vpBar(2, 109, 111, 110, 600, 400),
      vpBar(3, 128, 134, 132, 300, 120),
    ];

    const vp = computeVolumeProfileWindow(candles, 3, 200, 20);
    expect(vp).not.toBeNull();
    if (!vp) throw new Error("expected volume profile");

    expect(vp.bins).toHaveLength(20);
    expect(vp.totalVolume).toBeCloseTo(1440, 6);
    expect(vp.val).toBeLessThanOrEqual(vp.poc);
    expect(vp.poc).toBeLessThanOrEqual(vp.vah);
    expect(vp.poc).toBeGreaterThanOrEqual(108);
    expect(vp.poc).toBeLessThanOrEqual(112);

    // Bins inside [val, vah] contain at least ~70% of total volume
    const vaVol = vp.bins
      .filter((b) => b.low >= vp.val - 1e-6 && b.high <= vp.vah + 1e-6)
      .reduce((acc, b) => acc + b.volume, 0);
    expect(vaVol).toBeGreaterThanOrEqual(0.7 * vp.totalVolume - 1e-6);

    // Middle trough (~120) produces at least one LVN strictly below 0.4 * avgBinVolume
    expect(vp.lvns.length).toBeGreaterThan(0);
    expect(vp.lvns.length).toBeLessThanOrEqual(4);
  });

  it("matches causal prefix execution exactly: computeVolumeProfileWindow(full, k) === detectVolumeProfile(full.slice(0, k + 1))", () => {
    const candles: Candle[] = Array.from({ length: 40 }, (_, i) => {
      const mid = 100 + Math.sin(i / 4) * 15;
      return vpBar(i, mid - 3, mid + 3, mid + 1, 100 + i * 5, 60 + i * 2);
    });

    for (const k of [10, 22, 35]) {
      const win = computeVolumeProfileWindow(candles, k, 15, 24);
      const pref = detectVolumeProfile(candles.slice(0, k + 1), {
        vpLookbackCandles: 15,
        vpBins: 24,
      });
      expect(pref).toEqual(win);
    }
  });
});
