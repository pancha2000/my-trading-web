import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyze,
  DEFAULT_ENGINE_CONFIG,
  IncrementalEngineSession,
  type Candle,
  type EngineConfig,
} from "../src/index.js";

function loadFixture(): Candle[] {
  const path = resolve(__dirname, "fixtures/btcusdt-15m-1000.json");
  return JSON.parse(readFileSync(path, "utf-8")) as Candle[];
}

describe("IncrementalEngineSession", () => {
  it("matches full analyze() bit-for-bit across reset, append, and reconfig on 1,000 real BTCUSDT candles", () => {
    const candles = loadFixture();
    const initial = candles.slice(0, 900);
    const tail = candles.slice(900);

    const session = new IncrementalEngineSession();
    const first = session.reset(initial, DEFAULT_ENGINE_CONFIG);
    expect(first).toEqual(analyze(initial, DEFAULT_ENGINE_CONFIG));

    // Append 100 closed candles one by one
    let latest = first;
    for (const c of tail) {
      latest = session.append(c);
    }
    expect(latest).toEqual(analyze(candles, DEFAULT_ENGINE_CONFIG));

    // Reconfig partial subsets of settings and verify exact equivalence
    const configs: EngineConfig[] = [
      { ...DEFAULT_ENGINE_CONFIG, fvgMinAtrMultiple: 0.5, fvgMaxAgeCandles: 200 },
      { ...DEFAULT_ENGINE_CONFIG, fvgMinAtrMultiple: 0.5, obUseWick: true, obRequireFvg: false },
      { ...DEFAULT_ENGINE_CONFIG, liquidityScope: "internal", liquidityAtrTolerance: 0.25 },
      { ...DEFAULT_ENGINE_CONFIG, srAtrTolerance: 0.8, srMaxZones: 4 },
      { ...DEFAULT_ENGINE_CONFIG, internalSwingN: 4, majorSwingN: 8 },
    ];

    for (const cfg of configs) {
      const incremental = session.reconfig(cfg);
      const full = analyze(candles, cfg);
      expect(incremental).toEqual(full);
    }
  });
});
