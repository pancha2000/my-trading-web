import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TradeSetup } from "../src/index.js";
import {
  DEFAULT_20_UNIVERSE_SYMBOLS,
  discoverCachedUniverseSymbols,
  evaluateRule5Verdict,
  filterWeekdayNySetups,
  getNyWeekdayShort,
  parseBinanceFundingPayload,
  parseBinanceKlinesPayload,
  parseFetchCliArgs,
  parseShowdownCliArgs,
} from "../../../scripts/researchUtils.js";

function makeStubSetup(formedAtSec: number, id = "s1"): TradeSetup {
  return {
    id,
    direction: "long",
    poiKind: "ob",
    poiId: "ob:1",
    poiLow: 100,
    poiHigh: 102,
    entry: 101,
    effectiveEntry: 101,
    stopLoss: 98,
    tp1: 107,
    tp2: null,
    risk: 3,
    tp1Rr: 2,
    tp2Rr: null,
    rewardRisk: 2,
    score: 80,
    reasons: [],
    reasonsLine: "",
    strictMode: true,
    htfAligned: true,
    hasSweep: true,
    hasValidPoiBonus: true,
    inPdZone: true,
    inOteZone: false,
    inKillZone: true,
    hasDisplacement: true,
    dcaEnabled: false,
    dcaAdds: [],
    riskTier: "full",
    riskMultiplier: 1,
    hasVpConfluence: false,
    hasSrConfluence: false,
    hasAbsorption: false,
    formedAt: formedAtSec,
    formIndex: 10,
    status: "tp1",
    realizedR: 2,
  };
}

describe("Phase 2 Research Script Pure Helpers", () => {
  it("parses fetch and showdown CLI flags consistently (= and space separated)", () => {
    const defFetch = parseFetchCliArgs([]);
    expect(defFetch.symbols).toEqual(DEFAULT_20_UNIVERSE_SYMBOLS);
    expect(defFetch.candles).toBe(20_000);
    expect(defFetch.maxNew).toBeNull();
    expect(defFetch.force).toBe(false);

    const customFetch = parseFetchCliArgs([
      "--symbols=xrpusdt, adausdt,XRPUSDT",
      "--max-new",
      "4",
      "--candles=12000",
      "--force",
    ]);
    expect(customFetch.symbols).toEqual(["XRPUSDT", "ADAUSDT"]);
    expect(customFetch.maxNew).toBe(4);
    expect(customFetch.candles).toBe(12_000);
    expect(customFetch.force).toBe(true);

    const customShowdown = parseShowdownCliArgs([
      "--symbols",
      "BTCUSDT,ETHUSDT",
      "--min-symbols=2",
      "--candles=15000",
    ]);
    expect(customShowdown.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(customShowdown.minSymbols).toBe(2);
    expect(customShowdown.targetCandles).toBe(15_000);

    expect(() => parseFetchCliArgs(["--candles=50"])).toThrow();
    expect(() => parseFetchCliArgs(["--symbols=BAD!"])).toThrow();
  });

  it("parses Binance klines/funding cleanly and excludes still-forming candles", () => {
    const nowMs = 1_700_003_600_000;
    const rawKlines = [
      [
        1_700_000_000_000,
        "100.0",
        "105.0",
        "99.0",
        "104.0",
        "500.5",
        1_700_003_599_999,
        "0",
        0,
        "280.25",
      ],
      [
        1_700_003_600_000,
        "104.0",
        "106.0",
        "103.0",
        "105.0",
        "120.0",
        1_700_007_199_999, // still forming > nowMs
        "0",
        0,
        "60.0",
      ],
    ];
    const parsedCandles = parseBinanceKlinesPayload(rawKlines, nowMs);
    expect(parsedCandles).toEqual([
      {
        time: 1_700_000_000,
        open: 100,
        high: 105,
        low: 99,
        close: 104,
        volume: 500.5,
        takerBuyVolume: 280.25,
      },
    ]);

    const parsedFunding = parseBinanceFundingPayload([
      { fundingTime: 1_700_028_800_000, fundingRate: "0.0002" },
      { fundingTime: 1_700_000_000_000, fundingRate: "-0.0001" },
    ]);
    expect(parsedFunding).toEqual([
      { fundingTime: 1_700_000_000, fundingRate: -0.0001 },
      { fundingTime: 1_700_028_800, fundingRate: 0.0002 },
    ]);
  });

  it("discovers only complete cached universe symbols and respects filter list", () => {
    const dir = mkdtempSync(join(tmpdir(), "uni-discover-"));
    try {
      mkdirSync(dir, { recursive: true });
      const writeComplete = (sym: string, count: number) => {
        for (const tf of ["15m", "1h", "4h"]) {
          writeFileSync(join(dir, `${sym}_${tf}_${String(count)}.json`), "[{}]");
        }
        writeFileSync(join(dir, `${sym}_4h_htf.json`), "[{}]");
        writeFileSync(join(dir, `${sym}_1d_htf.json`), "[{}]");
        writeFileSync(join(dir, `${sym}_funding.json`), "[{}]");
      };

      writeComplete("BTCUSDT", 20_000);
      writeComplete("XRPUSDT", 20_000);
      // Incomplete symbol missing funding file
      writeFileSync(join(dir, "ADAUSDT_15m_20000.json"), "[{}]");
      writeFileSync(join(dir, "ADAUSDT_1h_20000.json"), "[{}]");
      writeFileSync(join(dir, "ADAUSDT_4h_20000.json"), "[{}]");

      const foundAll = discoverCachedUniverseSymbols(dir, 20_000);
      expect(foundAll.map((d) => d.symbol)).toEqual(["BTCUSDT", "XRPUSDT"]);

      const filtered = discoverCachedUniverseSymbols(dir, 20_000, ["XRPUSDT"]);
      expect(filtered.map((d) => d.symbol)).toEqual(["XRPUSDT"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("filters out NY weekend setups and evaluates Rule 5 majority thresholds accurately", () => {
    // 2026-12-12T15:00:00Z = Saturday 10:00 EST; 2026-12-14T15:00:00Z = Monday 10:00 EST
    const satUtc = Math.floor(Date.parse("2026-12-12T15:00:00Z") / 1000);
    const monUtc = Math.floor(Date.parse("2026-12-14T15:00:00Z") / 1000);
    expect(getNyWeekdayShort(satUtc)).toBe("Sat");
    expect(getNyWeekdayShort(monUtc)).toBe("Mon");

    const filtered = filterWeekdayNySetups([
      makeStubSetup(satUtc, "sat"),
      makeStubSetup(monUtc, "mon"),
    ]);
    expect(filtered.map((s) => s.id)).toEqual(["mon"]);

    // N=4 requires >= 3/4 symbols, oosExp > 0, and stress15xExp > 0
    expect(
      evaluateRule5Verdict({
        baseOosExpectancy: 0.1,
        candidateOosExpectancy: 0.15,
        candidateStress15xExpectancy: 0.09,
        candidateOosTrades: 120,
        symbolsImproved: 3,
        totalSymbols: 4,
      }).verdict
    ).toBe("ADOPT");
    expect(
      evaluateRule5Verdict({
        baseOosExpectancy: 0.1,
        candidateOosExpectancy: 0.15,
        candidateStress15xExpectancy: 0.09,
        candidateOosTrades: 120,
        symbolsImproved: 2,
        totalSymbols: 4,
      }).verdict
    ).toBe("REJECT");

    // Rejects negative "loses less than baseline" candidates
    const losingLess = evaluateRule5Verdict({
      baseOosExpectancy: -0.2,
      candidateOosExpectancy: -0.05,
      candidateStress15xExpectancy: -0.09,
      candidateOosTrades: 400,
      symbolsImproved: 18,
      totalSymbols: 20,
    });
    expect(losingLess.positiveOosExpectancy).toBe(false);
    expect(losingLess.verdict).toBe("REJECT");

    // Rejects positive 1.0x candidates that turn <= 0 under 1.5x cost stress
    const failsStress = evaluateRule5Verdict({
      baseOosExpectancy: -0.02,
      candidateOosExpectancy: 0.02,
      candidateStress15xExpectancy: -0.01,
      candidateOosTrades: 400,
      symbolsImproved: 15,
      totalSymbols: 20,
    });
    expect(failsStress.positiveOosExpectancy).toBe(true);
    expect(failsStress.positiveStress15xExpectancy).toBe(false);
    expect(failsStress.verdict).toBe("REJECT");

    // N=20 requires >= 11/20 symbols
    const v20Pass = evaluateRule5Verdict({
      baseOosExpectancy: 0.08,
      candidateOosExpectancy: 0.11,
      candidateStress15xExpectancy: 0.06,
      candidateOosTrades: 500,
      symbolsImproved: 11,
      totalSymbols: 20,
    });
    expect(v20Pass.majorityThreshold).toBe(11);
    expect(v20Pass.verdict).toBe("ADOPT");

    const v20TieReject = evaluateRule5Verdict({
      baseOosExpectancy: 0.08,
      candidateOosExpectancy: 0.11,
      candidateStress15xExpectancy: 0.06,
      candidateOosTrades: 500,
      symbolsImproved: 10,
      totalSymbols: 20,
    });
    expect(v20TieReject.verdict).toBe("REJECT");
  });
});
