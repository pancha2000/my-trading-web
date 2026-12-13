import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import realCandles from "./fixtures/btcusdt-15m-1000.json" with { type: "json" };
import {
  analyze,
  DEFAULT_ENGINE_CONFIG,
  type Candle,
} from "../src/index.js";
import {
  compareReferenceWindow,
  formatReferenceMismatchesMarkdown,
  normalizeTimestampSeconds,
  parseReferenceCandlesFile,
  parseReferenceLabelsFile,
  type WindowComparisonResult,
} from "./helpers/referenceCompare.js";

const FIXTURES_DIR = path.resolve(import.meta.dirname, "fixtures");
const REPORT_PATH = path.resolve(
  import.meta.dirname,
  "../../../docs/reports/reference-mismatches.md"
);

interface DiscoveredReferenceFixture {
  readonly baseName: string;
  readonly candlesPath: string;
  readonly labelsPath: string;
}

function discoverReferenceFixtures(dir: string): DiscoveredReferenceFixture[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir);
  const candleFiles = entries
    .filter(
      (f) =>
        f.startsWith("ref-") &&
        f.endsWith(".json") &&
        !f.endsWith(".labels.json") &&
        !f.includes("template")
    )
    .sort();

  const pairs: DiscoveredReferenceFixture[] = [];
  for (const candleFile of candleFiles) {
    const baseName = candleFile.slice(0, -".json".length);
    const labelsFile = `${baseName}.labels.json`;
    const labelsPath = path.join(dir, labelsFile);
    if (!fs.existsSync(labelsPath)) {
      throw new Error(
        `Found reference candles "${candleFile}" without matching labels file "${labelsFile}"`
      );
    }
    pairs.push({
      baseName,
      candlesPath: path.join(dir, candleFile),
      labelsPath,
    });
  }

  for (const entry of entries) {
    if (
      entry.startsWith("ref-") &&
      entry.endsWith(".labels.json") &&
      !entry.includes("template")
    ) {
      const baseName = entry.slice(0, -".labels.json".length);
      const candlesPath = path.join(dir, `${baseName}.json`);
      if (!fs.existsSync(candlesPath)) {
        throw new Error(
          `Found reference labels "${entry}" without matching candles file "${baseName}.json"`
        );
      }
    }
  }

  return pairs;
}

describe("TradingView reference-labels verification harness (Checklist §1)", () => {
  it("normalizes UTC timestamps and parses the template schema cleanly", () => {
    expect(normalizeTimestampSeconds(1780281900)).toBe(1780281900);
    expect(normalizeTimestampSeconds(1780281900000)).toBe(1780281900);
    expect(normalizeTimestampSeconds("2026-06-01T02:45:00Z")).toBe(1780281900);

    const templatePath = path.join(FIXTURES_DIR, "ref-template.labels.json");
    const rawTemplate: unknown = JSON.parse(fs.readFileSync(templatePath, "utf8"));
    const parsed = parseReferenceLabelsFile(rawTemplate, "template");
    expect(parsed.labels.length).toBeGreaterThanOrEqual(8);
    expect(parsed.labels.map((l) => l.layer)).toEqual([
      "swings",
      "swings",
      "BOS",
      "CHoCH",
      "FVG",
      "OB",
      "EQH/EQL",
      "sweeps",
    ]);
  });

  it("reports matches, misses, extras, and proposed explanations across all 7 layers", () => {
    const sampleWindow = (realCandles as readonly Candle[]).slice(0, 350);
    const analysis = analyze(sampleWindow, DEFAULT_ENGINE_CONFIG);

    const majSwing = analysis.swings.major[0];
    const bosBreak = analysis.structureBreaks.major.find((b) => b.type === "BOS");
    const chochBreak = analysis.structureBreaks.major.find(
      (b) => b.type === "CHoCH"
    );
    const fvg = analysis.fvgs[0];
    const ob = analysis.orderBlocks.major[0];
    const eqLvl = analysis.liquidity.levels.find(
      (l) => l.kind === "EQH" || l.kind === "EQL"
    );
    const sweep = analysis.sweeps.major[0] ?? analysis.liquidity.sweeps[0];

    expect(majSwing).toBeDefined();
    expect(bosBreak).toBeDefined();
    expect(fvg).toBeDefined();
    expect(ob).toBeDefined();

    const syntheticLabels = parseReferenceLabelsFile(
      {
        window: "synthetic-smoke",
        symbol: "BTCUSDT",
        timeframe: "15m",
        labels: [
          ...(majSwing
            ? [
                {
                  time: majSwing.pivotTime,
                  type: "swing",
                  scope: "major",
                  price: majSwing.price,
                  direction: majSwing.type,
                },
              ]
            : []),
          ...(bosBreak
            ? [
                {
                  time: bosBreak.breakTime,
                  type: "bos",
                  scope: "major",
                  price: bosBreak.level,
                  direction: bosBreak.direction,
                },
              ]
            : []),
          ...(chochBreak
            ? [
                {
                  time: chochBreak.breakTime,
                  type: "choch",
                  scope: "major",
                  price: chochBreak.level,
                  direction: chochBreak.direction,
                },
              ]
            : []),
          ...(fvg
            ? [
                {
                  time: fvg.formedAt,
                  type: "fvg",
                  price: (fvg.initialLow + fvg.initialHigh) / 2,
                  priceLow: fvg.initialLow,
                  priceHigh: fvg.initialHigh,
                  direction: fvg.direction,
                },
              ]
            : []),
          ...(ob
            ? [
                {
                  time: ob.obTime,
                  type: "ob",
                  scope: "major",
                  price: (ob.low + ob.high) / 2,
                  priceLow: ob.low,
                  priceHigh: ob.high,
                  direction: ob.direction,
                },
              ]
            : []),
          ...(eqLvl
            ? [
                {
                  time: eqLvl.formedAt,
                  type: eqLvl.kind.toLowerCase(),
                  price: eqLvl.price,
                  direction: eqLvl.side,
                },
              ]
            : []),
          ...(sweep
            ? [
                {
                  time: "sweepTime" in sweep ? sweep.sweepTime : sweep.time,
                  type: "sweep",
                  price: sweep.level,
                  direction: sweep.side,
                },
              ]
            : []),
          // Deliberate miss (non-existent BOS on bar 20) to ensure mismatch table + explanation work
          {
            time: sampleWindow[20]?.time ?? 0,
            type: "bos",
            scope: "major",
            price: (sampleWindow[20]?.high ?? 1000) + 50,
            direction: "bullish",
            note: "deliberate synthetic miss",
          },
        ],
      },
      "synthetic-smoke"
    );

    const res = compareReferenceWindow(sampleWindow, syntheticLabels);
    const swingsSummary = res.layerSummaries.find((s) => s.layer === "swings");
    const bosSummary = res.layerSummaries.find((s) => s.layer === "BOS");
    const fvgSummary = res.layerSummaries.find((s) => s.layer === "FVG");
    const obSummary = res.layerSummaries.find((s) => s.layer === "OB");

    expect(swingsSummary?.matches).toBe(1);
    expect(bosSummary?.matches).toBe(1);
    expect(bosSummary?.misses).toBe(1);
    expect(fvgSummary?.matches).toBe(1);
    expect(obSummary?.matches).toBe(1);
    expect(res.mismatches.some((m) => m.kind === "miss" && m.layer === "BOS")).toBe(
      true
    );
    expect(res.mismatches.some((m) => m.kind === "extra")).toBe(true);

    const md = formatReferenceMismatchesMarkdown([res]);
    expect(md).toContain("| Window | Time (UTC) | Layer | Kind |");
    expect(md).toContain("deliberate synthetic miss");
  });

  it("loads all ref-*.json + ref-*.labels.json fixtures and writes docs/reports/reference-mismatches.md", () => {
    const pairs = discoverReferenceFixtures(FIXTURES_DIR);
    const results: WindowComparisonResult[] = [];

    for (const pair of pairs) {
      const rawCandles: unknown = JSON.parse(
        fs.readFileSync(pair.candlesPath, "utf8")
      );
      const rawLabels: unknown = JSON.parse(
        fs.readFileSync(pair.labelsPath, "utf8")
      );
      const parsedCandles = parseReferenceCandlesFile(rawCandles);
      const parsedLabels = parseReferenceLabelsFile(rawLabels, pair.baseName);
      const result = compareReferenceWindow(parsedCandles.candles, parsedLabels);
      results.push(result);
    }

    const reportMd = formatReferenceMismatchesMarkdown(results);
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, reportMd, "utf8");
    expect(fs.existsSync(REPORT_PATH)).toBe(true);

    if (results.length === 0) {
      // No hand-labelled TradingView ref-* windows provided yet; waiting for owner fixtures.
      expect(reportMd).toContain("Awaiting Hand-Labelled Reference Windows");
      return;
    }

    // Check Section 1.5 proposal thresholds across each loaded window
    for (const w of results) {
      for (const s of w.layerSummaries) {
        if (s.layer === "swings" && s.expectedCount > 0) {
          expect(
            s.matchRatePct,
            `${w.window} ${s.layer}: ${String(s.matches)}/${String(s.expectedCount)} matches, ${String(s.extras)} extras (see docs/reports/reference-mismatches.md)`
          ).toBe(100);
        }
        if (s.layer === "FVG" && s.expectedCount > 0) {
          expect(
            s.matchRatePct,
            `${w.window} ${s.layer}: ${String(s.matches)}/${String(s.expectedCount)} matches (see docs/reports/reference-mismatches.md)`
          ).toBe(100);
        }
        if (s.layer === "EQH/EQL" && s.expectedCount > 0) {
          expect(
            s.matchRatePct,
            `${w.window} ${s.layer}: ${String(s.matches)}/${String(s.expectedCount)} matches (see docs/reports/reference-mismatches.md)`
          ).toBe(100);
        }
        if (s.layer === "BOS" || s.layer === "CHoCH") {
          if (s.expectedCount > 0) {
            expect(
              s.matchRatePct,
              `${w.window} ${s.layer}: ${String(s.matches)}/${String(s.expectedCount)} matches (see docs/reports/reference-mismatches.md)`
            ).toBeGreaterThanOrEqual(90);
          }
          expect(
            s.extras,
            `${w.window} ${s.layer} had ${String(s.extras)} extras (see docs/reports/reference-mismatches.md)`
          ).toBe(0);
        }
        if (s.layer === "OB" && s.expectedCount > 0) {
          expect(
            s.matchRatePct,
            `${w.window} ${s.layer}: ${String(s.matches)}/${String(s.expectedCount)} matches (see docs/reports/reference-mismatches.md)`
          ).toBeGreaterThanOrEqual(85);
        }
      }
    }
  });
});
