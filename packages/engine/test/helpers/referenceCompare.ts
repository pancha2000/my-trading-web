import {
  analyze,
  detectOrderBlocks,
  getStrategyProfile,
  TIMEFRAME_SECONDS,
  type AnalysisResult,
  type Candle,
  type EngineConfig,
  type FvgZone,
  type LiquidityLevel,
  type LiquiditySweepRecord,
  type OrderBlock,
  type StrategyProfileName,
  type StructureBreak,
  type SwingPoint,
  type SwingScope,
  type Timeframe,
} from "../../src/index.js";

export type ReferenceLayer =
  | "swings"
  | "BOS"
  | "CHoCH"
  | "FVG"
  | "OB"
  | "EQH/EQL"
  | "sweeps";

export const REFERENCE_LAYERS: readonly ReferenceLayer[] = [
  "swings",
  "BOS",
  "CHoCH",
  "FVG",
  "OB",
  "EQH/EQL",
  "sweeps",
];

export interface ReferenceLabelInput {
  readonly time: number | string;
  readonly type: string;
  readonly price: number;
  readonly direction: string;
  readonly scope?: SwingScope;
  readonly priceLow?: number;
  readonly priceHigh?: number;
  readonly protectedPrice?: number;
  readonly note?: string;
}

export interface NormalizedReferenceLabel {
  readonly index: number;
  readonly time: number;
  readonly layer: ReferenceLayer;
  readonly rawType: string;
  readonly price: number;
  readonly direction: "bullish" | "bearish" | "high" | "low";
  readonly scope: SwingScope;
  readonly scopeExplicit: boolean;
  readonly priceLow?: number;
  readonly priceHigh?: number;
  readonly protectedPrice?: number;
  readonly note?: string;
}

export interface ReferenceLabelsFile {
  readonly window: string;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly profile: StrategyProfileName;
  readonly notes?: string;
  readonly priceTolerancePct: number;
  readonly timeToleranceBars: number;
  readonly labels: readonly NormalizedReferenceLabel[];
}

export interface ReferenceMismatch {
  readonly window: string;
  readonly time: number;
  readonly timeIso: string;
  readonly layer: ReferenceLayer;
  readonly kind: "miss" | "extra";
  readonly expected: string;
  readonly engine: string;
  readonly category: "Definition Choice" | "Possible Code Bug";
  readonly explanation: string;
}

export interface LayerComparisonSummary {
  readonly layer: ReferenceLayer;
  readonly expectedCount: number;
  readonly engineCount: number;
  readonly matches: number;
  readonly misses: number;
  readonly extras: number;
  readonly matchRatePct: number;
}

export interface WindowComparisonResult {
  readonly window: string;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly profile: StrategyProfileName;
  readonly candleCount: number;
  readonly startIso: string;
  readonly endIso: string;
  readonly layerSummaries: readonly LayerComparisonSummary[];
  readonly mismatches: readonly ReferenceMismatch[];
}

interface InternalEngineItem {
  readonly id: string;
  readonly layer: ReferenceLayer;
  readonly time: number;
  readonly altTimes: readonly number[];
  readonly direction: "bullish" | "bearish" | "high" | "low";
  readonly scope: SwingScope;
  readonly price: number;
  readonly altPrices: readonly number[];
  readonly bandLow?: number;
  readonly bandHigh?: number;
  readonly summary: string;
}

const VALID_TIMEFRAMES = new Set<string>(Object.keys(TIMEFRAME_SECONDS));

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function formatUtcIso(timeSec: number): string {
  return new Date(timeSec * 1000).toISOString().replace(".000Z", "Z");
}

export function normalizeTimestampSeconds(input: number | string): number {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input <= 0) {
      throw new Error(`Invalid numeric timestamp: ${String(input)}`);
    }
    return input >= 1e12 ? Math.floor(input / 1000) : Math.floor(input);
  }
  const trimmed = input.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return normalizeTimestampSeconds(Number(trimmed));
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid timestamp string: "${input}"`);
  }
  return Math.floor(ms / 1000);
}

function normalizeLayerAndScope(
  rawType: string,
  explicitScope?: unknown
): { layer: ReferenceLayer; scope: SwingScope; scopeExplicit: boolean } {
  const clean = rawType.trim().toLowerCase().replace(/[\s-]+/g, "_");
  let scope: SwingScope = "major";
  let scopeExplicit = false;

  if (explicitScope === "internal" || explicitScope === "major") {
    scope = explicitScope;
    scopeExplicit = true;
  } else if (explicitScope !== undefined) {
    throw new Error(
      `Invalid label scope ${JSON.stringify(explicitScope)}; expected "internal" or "major"`
    );
  }

  if (
    clean === "swing" ||
    clean === "swing_high" ||
    clean === "swing_low" ||
    clean === "swing_major" ||
    clean === "swing_internal"
  ) {
    if (clean === "swing_internal" && !scopeExplicit) {
      scope = "internal";
      scopeExplicit = true;
    } else if (clean === "swing_major" && !scopeExplicit) {
      scope = "major";
      scopeExplicit = true;
    }
    return { layer: "swings", scope, scopeExplicit };
  }
  if (clean === "bos" || clean === "bos_internal" || clean === "bos_major") {
    if (clean === "bos_internal" && !scopeExplicit) {
      scope = "internal";
      scopeExplicit = true;
    }
    return { layer: "BOS", scope, scopeExplicit };
  }
  if (clean === "choch" || clean === "choch_internal" || clean === "choch_major") {
    if (clean === "choch_internal" && !scopeExplicit) {
      scope = "internal";
      scopeExplicit = true;
    }
    return { layer: "CHoCH", scope, scopeExplicit };
  }
  if (clean === "fvg") {
    return { layer: "FVG", scope: "major", scopeExplicit };
  }
  if (clean === "ob" || clean === "order_block" || clean === "ob_internal" || clean === "ob_major") {
    if (clean === "ob_internal" && !scopeExplicit) {
      scope = "internal";
      scopeExplicit = true;
    }
    return { layer: "OB", scope, scopeExplicit };
  }
  if (clean === "eqh" || clean === "eql" || clean === "eqh/eql" || clean === "eqh_eql") {
    return { layer: "EQH/EQL", scope: "major", scopeExplicit };
  }
  if (clean === "sweep" || clean === "sweeps" || clean === "liquidity_sweep") {
    return { layer: "sweeps", scope, scopeExplicit };
  }

  throw new Error(`Unsupported label type "${rawType}"`);
}

function normalizeDirection(
  layer: ReferenceLayer,
  rawType: string,
  rawDir: string
): "bullish" | "bearish" | "high" | "low" {
  const cleanDir = rawDir.trim().toLowerCase();
  const cleanType = rawType.trim().toLowerCase();

  if (layer === "swings") {
    if (cleanDir === "high" || cleanDir === "resistance" || cleanType === "swing_high") {
      return "high";
    }
    if (cleanDir === "low" || cleanDir === "support" || cleanType === "swing_low") {
      return "low";
    }
    throw new Error(
      `Invalid swing direction "${rawDir}"; use "high" or "low"`
    );
  }

  if (layer === "EQH/EQL") {
    if (cleanDir === "high" || cleanDir === "bearish" || cleanType === "eqh") {
      return "high";
    }
    if (cleanDir === "low" || cleanDir === "bullish" || cleanType === "eql") {
      return "low";
    }
    throw new Error(
      `Invalid EQH/EQL direction "${rawDir}"; use "high" (EQH) or "low" (EQL)`
    );
  }

  if (layer === "sweeps") {
    if (cleanDir === "high" || cleanDir === "bsl" || cleanDir === "buy_side") {
      return "high";
    }
    if (cleanDir === "low" || cleanDir === "ssl" || cleanDir === "sell_side") {
      return "low";
    }
    throw new Error(
      `Invalid sweep direction "${rawDir}"; use "high" (BSL swept) or "low" (SSL swept)`
    );
  }

  if (cleanDir === "bullish" || cleanDir === "long" || cleanDir === "buy") {
    return "bullish";
  }
  if (cleanDir === "bearish" || cleanDir === "short" || cleanDir === "sell") {
    return "bearish";
  }
  throw new Error(
    `Invalid ${layer} direction "${rawDir}"; use "bullish" or "bearish"`
  );
}

export function parseReferenceCandlesFile(raw: unknown): {
  readonly symbol?: string;
  readonly timeframe?: Timeframe;
  readonly candles: readonly Candle[];
} {
  let rows: unknown[];
  let symbol: string | undefined;
  let timeframe: Timeframe | undefined;

  if (Array.isArray(raw)) {
    rows = raw;
  } else if (isRecord(raw) && Array.isArray(raw["candles"])) {
    rows = raw["candles"];
    if (typeof raw["symbol"] === "string") symbol = raw["symbol"];
    if (typeof raw["timeframe"] === "string" && VALID_TIMEFRAMES.has(raw["timeframe"])) {
      timeframe = raw["timeframe"] as Timeframe;
    }
  } else {
    throw new Error("Reference candles JSON must be an array or { candles: [...] }");
  }

  const candles: Candle[] = rows.map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`Candle at index ${String(idx)} is not an object`);
    }
    const rawTime = item["time"];
    if (typeof rawTime !== "number" && typeof rawTime !== "string") {
      throw new Error(`Candle[${String(idx)}] missing valid time`);
    }
    const open = Number(item["open"]);
    const high = Number(item["high"]);
    const low = Number(item["low"]);
    const close = Number(item["close"]);
    const volume = Number(item["volume"] ?? 0);
    const tbvRaw = item["takerBuyVolume"];
    if (
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume)
    ) {
      throw new Error(`Candle[${String(idx)}] contains non-finite OHLCV values`);
    }
    return {
      time: normalizeTimestampSeconds(rawTime),
      open,
      high,
      low,
      close,
      volume,
      ...(typeof tbvRaw === "number" && Number.isFinite(tbvRaw)
        ? { takerBuyVolume: tbvRaw }
        : {}),
    };
  });

  return { symbol, timeframe, candles };
}

export function parseReferenceLabelsFile(
  raw: unknown,
  fallbackWindow: string
): ReferenceLabelsFile {
  if (!isRecord(raw) || !Array.isArray(raw["labels"])) {
    throw new Error(`Labels file "${fallbackWindow}" must be an object with a "labels" array`);
  }

  const windowName =
    typeof raw["window"] === "string" && raw["window"].trim().length > 0
      ? raw["window"].trim()
      : fallbackWindow;
  const symbol =
    typeof raw["symbol"] === "string" && raw["symbol"].trim().length > 0
      ? raw["symbol"].trim().toUpperCase()
      : "BTCUSDT";
  const rawTf = typeof raw["timeframe"] === "string" ? raw["timeframe"].trim() : "15m";
  if (!VALID_TIMEFRAMES.has(rawTf)) {
    throw new Error(`Invalid timeframe "${rawTf}" in labels file "${windowName}"`);
  }
  const timeframe = rawTf as Timeframe;
  const rawProfile = typeof raw["profile"] === "string" ? raw["profile"].trim() : "default";
  const profile: StrategyProfileName =
    rawProfile === "quality93b" ? "quality93b" : "default";

  const priceTolerancePct =
    typeof raw["priceTolerancePct"] === "number" &&
    Number.isFinite(raw["priceTolerancePct"]) &&
    raw["priceTolerancePct"] >= 0
      ? raw["priceTolerancePct"]
      : 0.0015;
  const timeToleranceBars =
    typeof raw["timeToleranceBars"] === "number" &&
    Number.isFinite(raw["timeToleranceBars"]) &&
    raw["timeToleranceBars"] >= 0
      ? Math.floor(raw["timeToleranceBars"])
      : 0;

  const labels: NormalizedReferenceLabel[] = raw["labels"].map((item, idx) => {
    if (!isRecord(item)) {
      throw new Error(`Label[${String(idx)}] in "${windowName}" must be an object`);
    }
    const rawTime = item["time"];
    if (typeof rawTime !== "number" && typeof rawTime !== "string") {
      throw new Error(`Label[${String(idx)}] missing "time"`);
    }
    const rawType = item["type"];
    if (typeof rawType !== "string" || rawType.trim().length === 0) {
      throw new Error(`Label[${String(idx)}] missing "type"`);
    }
    const price = Number(item["price"]);
    if (!Number.isFinite(price)) {
      throw new Error(`Label[${String(idx)}] missing numeric "price"`);
    }
    const rawDirection = item["direction"];
    if (typeof rawDirection !== "string" || rawDirection.trim().length === 0) {
      throw new Error(`Label[${String(idx)}] missing "direction"`);
    }

    const { layer, scope, scopeExplicit } = normalizeLayerAndScope(
      rawType,
      item["scope"]
    );
    const direction = normalizeDirection(layer, rawType, rawDirection);

    const priceLow =
      typeof item["priceLow"] === "number" && Number.isFinite(item["priceLow"])
        ? item["priceLow"]
        : undefined;
    const priceHigh =
      typeof item["priceHigh"] === "number" && Number.isFinite(item["priceHigh"])
        ? item["priceHigh"]
        : undefined;
    const protectedPrice =
      typeof item["protectedPrice"] === "number" &&
      Number.isFinite(item["protectedPrice"])
        ? item["protectedPrice"]
        : undefined;
    const note = typeof item["note"] === "string" ? item["note"].trim() : undefined;

    return {
      index: idx,
      time: normalizeTimestampSeconds(rawTime),
      layer,
      rawType: rawType.trim(),
      price,
      direction,
      scope,
      scopeExplicit,
      ...(priceLow !== undefined ? { priceLow } : {}),
      ...(priceHigh !== undefined ? { priceHigh } : {}),
      ...(protectedPrice !== undefined ? { protectedPrice } : {}),
      ...(note ? { note } : {}),
    };
  });

  return {
    window: windowName,
    symbol,
    timeframe,
    profile,
    ...(typeof raw["notes"] === "string" ? { notes: raw["notes"] } : {}),
    priceTolerancePct,
    timeToleranceBars,
    labels,
  };
}

function extractEqPivotTimes(lvl: LiquidityLevel): number[] {
  const parts = lvl.id.split(":");
  const out = [lvl.startTime, lvl.formedAt];
  if (parts.length >= 4) {
    const p1 = Number(parts[2]);
    const p2 = Number(parts[3]);
    if (Number.isFinite(p1)) out.push(p1);
    if (Number.isFinite(p2)) out.push(p2);
  }
  return [...new Set(out)];
}

function buildEngineItemsForLayer(
  layer: ReferenceLayer,
  candles: readonly Candle[],
  analysis: AnalysisResult,
  timeIndexMap: ReadonlyMap<number, number>
): InternalEngineItem[] {
  switch (layer) {
    case "swings": {
      const mapSwing = (s: SwingPoint): InternalEngineItem => ({
        id: s.id,
        layer: "swings",
        time: s.pivotTime,
        altTimes: [s.pivotTime, s.formedAt],
        direction: s.type,
        scope: s.scope,
        price: s.price,
        altPrices: [s.price],
        summary: `${s.scope} swing ${s.type} @ ${String(s.price)}`,
      });
      return [
        ...analysis.swings.internal.map(mapSwing),
        ...analysis.swings.major.map(mapSwing),
      ];
    }

    case "BOS":
    case "CHoCH": {
      const wantType = layer;
      const mapBreak = (b: StructureBreak): InternalEngineItem => {
        const idx = timeIndexMap.get(b.breakTime);
        const breakCandle = idx !== undefined ? candles[idx] : undefined;
        return {
          id: b.id,
          layer,
          time: b.breakTime,
          altTimes: [b.breakTime],
          direction: b.direction,
          scope: b.scope,
          price: b.level,
          altPrices: [b.level, ...(breakCandle ? [breakCandle.close] : [])],
          summary: `${b.scope} ${b.direction} ${b.type} (level ${String(b.level)})`,
        };
      };
      return [
        ...analysis.structureBreaks.internal
          .filter((b) => b.type === wantType)
          .map(mapBreak),
        ...analysis.structureBreaks.major
          .filter((b) => b.type === wantType)
          .map(mapBreak),
      ];
    }

    case "FVG": {
      return analysis.fvgs.map((f: FvgZone): InternalEngineItem => {
        const mid = (f.initialLow + f.initialHigh) / 2;
        return {
          id: f.id,
          layer: "FVG",
          time: f.formedAt,
          altTimes: [f.formedAt],
          direction: f.direction,
          scope: "major",
          price: mid,
          altPrices: [f.initialLow, f.initialHigh, mid],
          bandLow: f.initialLow,
          bandHigh: f.initialHigh,
          summary: `${f.direction} FVG [${String(f.initialLow)}, ${String(f.initialHigh)}]`,
        };
      });
    }

    case "OB": {
      const mapOb = (ob: OrderBlock): InternalEngineItem => {
        const mid = (ob.low + ob.high) / 2;
        return {
          id: ob.id,
          layer: "OB",
          time: ob.obTime,
          altTimes: [ob.obTime, ob.formedAt],
          direction: ob.direction,
          scope: ob.scope,
          price: mid,
          altPrices: [ob.low, ob.high, ob.bodyLow, ob.bodyHigh, ob.wickLow, ob.wickHigh, mid],
          bandLow: ob.wickLow,
          bandHigh: ob.wickHigh,
          summary: `${ob.scope} ${ob.quality} ${ob.direction} OB [${String(ob.low)}, ${String(ob.high)}]`,
        };
      };
      return [
        ...analysis.orderBlocks.internal.map(mapOb),
        ...analysis.orderBlocks.major.map(mapOb),
      ];
    }

    case "EQH/EQL": {
      return analysis.liquidity.levels
        .filter((l) => l.kind === "EQH" || l.kind === "EQL")
        .map((l): InternalEngineItem => ({
          id: l.id,
          layer: "EQH/EQL",
          time: extractEqPivotTimes(l)[2] ?? l.formedAt,
          altTimes: extractEqPivotTimes(l),
          direction: l.side,
          scope: "major",
          price: l.price,
          altPrices: [l.price],
          summary: `${l.kind} (${String(l.pivotCount)} pivots) @ ${String(l.price)}`,
        }));
    }

    case "sweeps": {
      const seen = new Set<string>();
      const out: InternalEngineItem[] = [];
      const pushMajorSweep = (s: LiquiditySweepRecord): void => {
        const key = `${s.scope}:${s.side}:${String(s.sweepTime)}:${String(s.level)}`;
        if (seen.has(key)) return;
        seen.add(key);
        const idx = timeIndexMap.get(s.sweepTime);
        const bar = idx !== undefined ? candles[idx] : undefined;
        out.push({
          id: s.id,
          layer: "sweeps",
          time: s.sweepTime,
          altTimes: [s.sweepTime],
          direction: s.side,
          scope: s.scope,
          price: s.level,
          altPrices: [s.level, ...(bar ? [s.side === "high" ? bar.high : bar.low] : [])],
          summary: `${s.scope} sweep ${s.side} @ ${String(s.level)}`,
        });
      };
      for (const s of analysis.sweeps.major) {
        pushMajorSweep(s);
      }
      for (const ls of analysis.liquidity.sweeps) {
        const key = `liq:${ls.kind}:${ls.side}:${String(ls.time)}:${String(ls.level)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          id: ls.id,
          layer: "sweeps",
          time: ls.time,
          altTimes: [ls.time],
          direction: ls.side,
          scope: "major",
          price: ls.level,
          altPrices: [ls.level, ls.sweepPrice],
          summary: `${ls.kind} sweep ${ls.side} @ ${String(ls.level)}`,
        });
      }
      return out;
    }
  }
}

function priceMatches(
  label: NormalizedReferenceLabel,
  item: InternalEngineItem,
  priceTolerancePct: number
): { matched: boolean; diffPct: number } {
  const tolAbs = Math.max(Math.abs(label.price) * priceTolerancePct, 1e-8);
  if (
    item.bandLow !== undefined &&
    item.bandHigh !== undefined
  ) {
    if (label.priceLow !== undefined && label.priceHigh !== undefined) {
      const overlaps =
        label.priceLow <= item.bandHigh + tolAbs &&
        label.priceHigh >= item.bandLow - tolAbs;
      const midLabel = (label.priceLow + label.priceHigh) / 2;
      const midItem = (item.bandLow + item.bandHigh) / 2;
      return {
        matched: overlaps,
        diffPct: Math.abs(midItem - midLabel) / Math.max(Math.abs(midLabel), 1e-9),
      };
    }
    const insideBand =
      label.price >= item.bandLow - tolAbs && label.price <= item.bandHigh + tolAbs;
    if (insideBand) {
      return {
        matched: true,
        diffPct: Math.abs(item.price - label.price) / Math.max(Math.abs(label.price), 1e-9),
      };
    }
  }

  let bestDiffPct = Number.POSITIVE_INFINITY;
  for (const candidatePrice of item.altPrices) {
    const pct = Math.abs(candidatePrice - label.price) / Math.max(Math.abs(label.price), 1e-9);
    if (pct < bestDiffPct) bestDiffPct = pct;
  }
  return {
    matched: bestDiffPct <= priceTolerancePct,
    diffPct: bestDiffPct,
  };
}

function timeMatches(
  label: NormalizedReferenceLabel,
  item: InternalEngineItem,
  barSec: number,
  timeToleranceBars: number
): { matched: boolean; diffBars: number } {
  const maxSec = timeToleranceBars * barSec;
  let bestSec = Number.POSITIVE_INFINITY;
  for (const t of item.altTimes) {
    const d = Math.abs(t - label.time);
    if (d < bestSec) bestSec = d;
  }
  return {
    matched: bestSec <= maxSec,
    diffBars: barSec > 0 ? bestSec / barSec : 0,
  };
}

function diagnoseMiss(
  label: NormalizedReferenceLabel,
  candles: readonly Candle[],
  analysis: AnalysisResult,
  config: EngineConfig,
  allEngineItemsForLayer: readonly InternalEngineItem[],
  timeIndexMap: ReadonlyMap<number, number>
): { category: "Definition Choice" | "Possible Code Bug"; explanation: string } {
  const idx = timeIndexMap.get(label.time);
  const candle = idx !== undefined ? candles[idx] : undefined;

  if (idx === undefined || !candle) {
    return {
      category: "Definition Choice",
      explanation: `Label timestamp ${formatUtcIso(label.time)} does not match any closed candle in the loaded window.`,
    };
  }

  if (label.layer === "swings") {
    const n = label.scope === "internal" ? config.internalSwingN : config.majorSwingN;
    if (idx < n || idx >= candles.length - n) {
      return {
        category: "Definition Choice",
        explanation: `Candle is within edge margin (${String(n)} bars) of window start/end, so symmetric N=${String(n)} pivot cannot confirm inside this window.`,
      };
    }
    const oppositeScopeMatch = allEngineItemsForLayer.find(
      (it) =>
        it.scope !== label.scope &&
        it.direction === label.direction &&
        it.time === label.time
    );
    if (oppositeScopeMatch) {
      return {
        category: "Definition Choice",
        explanation: `Matched in "${oppositeScopeMatch.scope}" scope rather than "${label.scope}" (N=${String(n)}).`,
      };
    }
    return {
      category: "Definition Choice",
      explanation: `Strict symmetric fractal pivot rule (N=${String(n)}, '>' left and '>=' right plateau tie-break) was violated by a neighbor within +/-${String(n)} bars.`,
    };
  }

  if (label.layer === "BOS" || label.layer === "CHoCH") {
    const oppositeScope = allEngineItemsForLayer.find(
      (it) =>
        it.scope !== label.scope &&
        it.direction === label.direction &&
        it.time === label.time
    );
    if (oppositeScope) {
      return {
        category: "Definition Choice",
        explanation: `Break detected on "${oppositeScope.scope}" scope instead of "${label.scope}" (${oppositeScope.summary}).`,
      };
    }
    const otherTypeAtTime = (
      label.scope === "internal"
        ? analysis.structureBreaks.internal
        : analysis.structureBreaks.major
    ).find((b) => b.breakTime === label.time && b.direction === label.direction);
    if (otherTypeAtTime) {
      return {
        category: "Definition Choice",
        explanation: `Engine classified this break as ${otherTypeAtTime.type} (level ${String(otherTypeAtTime.level)}) using strict protected-level tracking.`,
      };
    }
    const wickOnly =
      label.direction === "bullish"
        ? candle.high > label.price && candle.close <= label.price
        : candle.low < label.price && candle.close >= label.price;
    if (wickOnly) {
      return {
        category: "Definition Choice",
        explanation: `Body-close break rule: candle wicked beyond ${String(label.price)} but closed inside (${String(candle.close)}).`,
      };
    }
    if (label.layer === "CHoCH") {
      return {
        category: "Definition Choice",
        explanation: `Engine requires breaking the strict leg protectedHigh/protectedLow (not a minor internal pullback pivot) after an established BOS.`,
      };
    }
    return {
      category: "Possible Code Bug",
      explanation: `Candle closed at ${String(candle.close)} beyond ${String(label.price)} without emitting expected ${label.scope} ${label.direction} BOS; verify tracked active swing at bar ${String(idx)}.`,
    };
  }

  if (label.layer === "FVG") {
    const nextIdx = idx + 1;
    const prevIdx = idx - 1;
    const matchesAdjacentBar = allEngineItemsForLayer.find(
      (it) =>
        it.direction === label.direction &&
        (Math.abs(it.time - (candles[nextIdx]?.time ?? -1)) === 0 ||
          Math.abs(it.time - (candles[prevIdx]?.time ?? -1)) === 0)
    );
    if (matchesAdjacentBar) {
      return {
        category: "Definition Choice",
        explanation: `Timestamp convention: engine stamps formedAt at the 3rd FVG candle (${formatUtcIso(matchesAdjacentBar.time)}), whereas label points to an earlier candle of the 3-bar pattern.`,
      };
    }
    const prev2 = idx >= 2 ? candles[idx - 2] : undefined;
    const atrVal = analysis.atr[idx] ?? 0;
    if (prev2) {
      const gap =
        label.direction === "bullish"
          ? candle.low - prev2.high
          : prev2.low - candle.high;
      if (gap > 0 && gap < config.fvgMinAtrMultiple * atrVal) {
        return {
          category: "Definition Choice",
          explanation: `Gap size (${gap.toFixed(4)}) is below fvgMinAtrMultiple * ATR (${(config.fvgMinAtrMultiple * atrVal).toFixed(4)}).`,
        };
      }
      if (gap > 0 && gap >= config.fvgMinAtrMultiple * atrVal) {
        return {
          category: "Possible Code Bug",
          explanation: `3-candle ${label.direction} gap (${gap.toFixed(4)}) passed ATR filter but was not emitted by detectFvgs.`,
        };
      }
    }
    return {
      category: "Definition Choice",
      explanation: `No 3-candle ${label.direction} wick gap found ending at this bar (check middle vs 3rd candle timestamp).`,
    };
  }

  if (label.layer === "OB") {
    const oppositeScope = allEngineItemsForLayer.find(
      (it) => it.scope !== label.scope && it.direction === label.direction && it.time === label.time
    );
    if (oppositeScope) {
      return {
        category: "Definition Choice",
        explanation: `OB detected in "${oppositeScope.scope}" scope rather than "${label.scope}" (${oppositeScope.summary}).`,
      };
    }
    const breaks =
      label.scope === "internal"
        ? analysis.structureBreaks.internal
        : analysis.structureBreaks.major;
    const obsNoFvgFilter = detectOrderBlocks(
      candles,
      breaks,
      analysis.fvgs,
      {
        obUseWick: config.obUseWick,
        obRequireFvg: false,
        obInvalidateMode: config.obInvalidateMode,
      }
    );
    const weakCandidate = obsNoFvgFilter.find(
      (o) => o.obTime === label.time && o.direction === label.direction
    );
    if (weakCandidate) {
      return {
        category: "Definition Choice",
        explanation: `Filtered by obRequireFvg=true: candidate exists (${weakCandidate.quality}) without a same-leg FVG.`,
      };
    }
    return {
      category: "Definition Choice",
      explanation: `Engine anchors OBs only to BOS/CHoCH legs using findImpulseExpansionIndex (close beyond prior bar high/low) + opposing candle.`,
    };
  }

  if (label.layer === "EQH/EQL") {
    return {
      category: "Definition Choice",
      explanation: `Pivots exceeded liquidityAtrTolerance (${String(config.liquidityAtrTolerance)} * ATR), were pruned by a prior body close, or belong to internal N=3 swings while liquidityScope="${config.liquidityScope}".`,
    };
  }

  // Sweeps
  const internalSweep = analysis.sweeps.internal.find(
    (s) => s.sweepTime === label.time && s.side === label.direction
  );
  if (internalSweep) {
    return {
      category: "Definition Choice",
      explanation: `Sweep occurred on an internal (N=3) swing @ ${String(internalSweep.level)}; excluded from major/liquidity sweep layer.`,
    };
  }
  const closedBeyond =
    label.direction === "high"
      ? candle.close > label.price
      : candle.close < label.price;
  if (closedBeyond) {
    return {
      category: "Definition Choice",
      explanation: `Candle closed beyond ${String(label.price)} (${String(candle.close)}), classified as BOS/consumption rather than a wick-only sweep.`,
    };
  }
  return {
    category: "Definition Choice",
    explanation: `Either level was not an active major swing/EQH/EQL/PDH/PWH or was already swept earlier (F19 single-sweep rule).`,
  };
}

function diagnoseExtra(
  item: InternalEngineItem,
  candles: readonly Candle[],
  config: EngineConfig
): { category: "Definition Choice" | "Possible Code Bug"; explanation: string } {
  switch (item.layer) {
    case "swings":
      return {
        category: "Definition Choice",
        explanation: `Mechanical N=${String(item.scope === "internal" ? config.internalSwingN : config.majorSwingN)} fractal swing emitted cleanly; unlabelled in TradingView reference.`,
      };
    case "BOS":
      return {
        category: "Definition Choice",
        explanation: `Engine breaks the latest active confirmed swing (${item.scope}) in trend direction (docs/definitions.md #3), which can fire on minor swings before macro extreme breaks.`,
      };
    case "CHoCH":
      return {
        category: "Definition Choice",
        explanation: `Engine emitted ${item.summary} when candle closed beyond tracked protected level; check if protected level differed from discretionary CHoCH.`,
      };
    case "FVG":
      return {
        category: "Definition Choice",
        explanation: `Mechanical 3-bar gap >= ${String(config.fvgMinAtrMultiple)} * ATR; often omitted visually when tiny or quickly filled.`,
      };
    case "OB":
      return {
        category: "Definition Choice",
        explanation: `Mechanical OB anchored to BOS/CHoCH leg (${item.summary}) at bar ${formatUtcIso(item.time)} (count=${String(candles.length > 0 ? candles.length : 0)}).`,
      };
    case "EQH/EQL":
      return {
        category: "Definition Choice",
        explanation: `Two confirmed swings landed within ${String(config.liquidityAtrTolerance)} * ATR at formation.`,
      };
    case "sweeps":
      return {
        category: "Definition Choice",
        explanation: `Mechanical wick-through on active major swing / EQH / EQL / PDH / PWH level.`,
      };
  }
}

export function compareReferenceWindow(
  candles: readonly Candle[],
  labelsFile: ReferenceLabelsFile,
  configOverride?: EngineConfig
): WindowComparisonResult {
  const baseProfile = getStrategyProfile(labelsFile.profile).config;
  const config = configOverride ?? baseProfile;
  const analysis = analyze(candles, config);
  const barSec = TIMEFRAME_SECONDS[labelsFile.timeframe];

  const timeIndexMap = new Map<number, number>();
  candles.forEach((c, idx) => {
    timeIndexMap.set(c.time, idx);
  });

  const layerSummaries: LayerComparisonSummary[] = [];
  const mismatches: ReferenceMismatch[] = [];

  for (const layer of REFERENCE_LAYERS) {
    const expectedLabels = labelsFile.labels.filter((l) => l.layer === layer);
    const hasInternalExpected = expectedLabels.some(
      (l) => l.scopeExplicit && l.scope === "internal"
    );
    const hasMajorExpected =
      expectedLabels.some((l) => !l.scopeExplicit || l.scope === "major");

    const allEngineItems = buildEngineItemsForLayer(
      layer,
      candles,
      analysis,
      timeIndexMap
    );

    // Filter engine items to the scopes actually evaluated for this layer so
    // unlabelled internal swings/breaks do not flood extras unless requested.
    const scopedEngineItems = allEngineItems.filter((it) => {
      if (layer === "FVG" || layer === "EQH/EQL" || layer === "sweeps") {
        return true;
      }
      if (it.scope === "internal") return hasInternalExpected;
      return hasMajorExpected || expectedLabels.length === 0;
    });

    interface CandidatePair {
      readonly labelIdx: number;
      readonly engineIdx: number;
      readonly diffBars: number;
      readonly diffPct: number;
    }

    const candidates: CandidatePair[] = [];
    for (let li = 0; li < expectedLabels.length; li++) {
      const label = expectedLabels[li];
      if (!label) continue;
      for (let ei = 0; ei < scopedEngineItems.length; ei++) {
        const eng = scopedEngineItems[ei];
        if (!eng) continue;
        if (eng.direction !== label.direction) continue;
        if (
          (layer === "swings" || layer === "BOS" || layer === "CHoCH" || layer === "OB") &&
          eng.scope !== label.scope
        ) {
          continue;
        }
        const tRes = timeMatches(
          label,
          eng,
          barSec,
          labelsFile.timeToleranceBars
        );
        if (!tRes.matched) continue;
        const pRes = priceMatches(label, eng, labelsFile.priceTolerancePct);
        if (!pRes.matched) continue;
        candidates.push({
          labelIdx: li,
          engineIdx: ei,
          diffBars: tRes.diffBars,
          diffPct: pRes.diffPct,
        });
      }
    }

    candidates.sort((a, b) => a.diffBars - b.diffBars || a.diffPct - b.diffPct);
    const matchedLabels = new Set<number>();
    const matchedEngine = new Set<number>();

    for (const pair of candidates) {
      if (matchedLabels.has(pair.labelIdx) || matchedEngine.has(pair.engineIdx)) {
        continue;
      }
      matchedLabels.add(pair.labelIdx);
      matchedEngine.add(pair.engineIdx);
    }

    for (let li = 0; li < expectedLabels.length; li++) {
      if (matchedLabels.has(li)) continue;
      const label = expectedLabels[li];
      if (!label) continue;
      const diag = diagnoseMiss(
        label,
        candles,
        analysis,
        config,
        allEngineItems,
        timeIndexMap
      );
      mismatches.push({
        window: labelsFile.window,
        time: label.time,
        timeIso: formatUtcIso(label.time),
        layer,
        kind: "miss",
        expected: `${label.scope} ${label.direction} ${label.rawType} @ ${String(label.price)}${label.note ? ` (${label.note})` : ""}`,
        engine: "— (not emitted)",
        category: diag.category,
        explanation: diag.explanation,
      });
    }

    for (let ei = 0; ei < scopedEngineItems.length; ei++) {
      if (matchedEngine.has(ei)) continue;
      const eng = scopedEngineItems[ei];
      if (!eng) continue;
      const diag = diagnoseExtra(eng, candles, config);
      mismatches.push({
        window: labelsFile.window,
        time: eng.time,
        timeIso: formatUtcIso(eng.time),
        layer,
        kind: "extra",
        expected: "— (not labelled)",
        engine: eng.summary,
        category: diag.category,
        explanation: diag.explanation,
      });
    }

    const matches = matchedLabels.size;
    const misses = expectedLabels.length - matches;
    const extras = scopedEngineItems.length - matchedEngine.size;
    const matchRatePct =
      expectedLabels.length === 0
        ? extras === 0
          ? 100
          : 0
        : (matches / expectedLabels.length) * 100;

    layerSummaries.push({
      layer,
      expectedCount: expectedLabels.length,
      engineCount: scopedEngineItems.length,
      matches,
      misses,
      extras,
      matchRatePct,
    });
  }

  mismatches.sort((a, b) => a.time - b.time || a.layer.localeCompare(b.layer));

  return {
    window: labelsFile.window,
    symbol: labelsFile.symbol,
    timeframe: labelsFile.timeframe,
    profile: labelsFile.profile,
    candleCount: candles.length,
    startIso: candles[0] ? formatUtcIso(candles[0].time) : "n/a",
    endIso: candles[candles.length - 1]
      ? formatUtcIso(candles[candles.length - 1]?.time ?? 0)
      : "n/a",
    layerSummaries,
    mismatches,
  };
}

export function formatReferenceMismatchesMarkdown(
  results: readonly WindowComparisonResult[],
  generatedAtIso: string = new Date().toISOString()
): string {
  const lines: string[] = [
    "# Reference Labels vs Engine Verification Report",
    "",
    `- **Generated:** ${generatedAtIso}`,
    `- **Reference Windows Loaded:** ${String(results.length)}`,
    "- **Policy:** Do NOT auto-fix the engine to match labels. Review every mismatch below as either a **Code Bug** or a **Definition Choice** (recorded in `docs/definitions.md`).",
    "",
  ];

  if (results.length === 0) {
    lines.push(
      "## Status: Awaiting Hand-Labelled Reference Windows",
      "",
      "No `packages/engine/test/fixtures/ref-*.json` + `ref-*.labels.json` pairs were found yet.",
      "Follow `packages/engine/test/fixtures/README.md` and `packages/engine/test/fixtures/ref-template.labels.json` to add the 6 reference windows from TradingView, then re-run `pnpm test` (or `pnpm --filter @trading-app/engine exec vitest run test/reference-labels.test.ts`).",
      ""
    );
    return lines.join("\n");
  }

  lines.push(
    "## Summary by Layer (Pooled Across All Windows)",
    "",
    "| Layer | Expected | Engine | Matches | Misses | Extras | Match Rate | Proposal Target |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  );

  for (const layer of REFERENCE_LAYERS) {
    let expected = 0;
    let engine = 0;
    let matches = 0;
    let misses = 0;
    let extras = 0;
    for (const w of results) {
      const s = w.layerSummaries.find((x) => x.layer === layer);
      if (!s) continue;
      expected += s.expectedCount;
      engine += s.engineCount;
      matches += s.matches;
      misses += s.misses;
      extras += s.extras;
    }
    const rate = expected > 0 ? `${((matches / expected) * 100).toFixed(1)}%` : "n/a";
    const target =
      layer === "swings" || layer === "FVG" || layer === "EQH/EQL"
        ? "100% match"
        : layer === "BOS" || layer === "CHoCH"
          ? ">= 90% match, 0 extras"
          : layer === "OB"
            ? ">= 85% match"
            : "Diagnostic review";
    lines.push(
      `| ${layer} | ${String(expected)} | ${String(engine)} | ${String(matches)} | ${String(misses)} | ${String(extras)} | ${rate} | ${target} |`
    );
  }

  lines.push("", "## Per-Window Breakdown", "");

  for (const w of results) {
    lines.push(
      `### ${w.window} (${w.symbol} ${w.timeframe}, ${String(w.candleCount)} candles: ${w.startIso} -> ${w.endIso})`,
      "",
      "| Layer | Expected | Engine | Matches | Misses | Extras | Match Rate |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: |"
    );
    for (const s of w.layerSummaries) {
      const rate =
        s.expectedCount > 0 ? `${s.matchRatePct.toFixed(1)}%` : "n/a";
      lines.push(
        `| ${s.layer} | ${String(s.expectedCount)} | ${String(s.engineCount)} | ${String(s.matches)} | ${String(s.misses)} | ${String(s.extras)} | ${rate} |`
      );
    }
    lines.push("");
  }

  const allMismatches = results.flatMap((w) => w.mismatches);
  lines.push(
    `## Mismatches (${String(allMismatches.length)})`,
    ""
  );

  if (allMismatches.length === 0) {
    lines.push("Zero mismatches across all loaded reference windows.", "");
  } else {
    lines.push(
      "| Window | Time (UTC) | Layer | Kind | Expected | Engine | Category | Proposed Explanation |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |"
    );
    for (const m of allMismatches) {
      const esc = (s: string): string => s.replace(/\|/g, "\\|");
      lines.push(
        `| ${esc(m.window)} | ${m.timeIso} (\`${String(m.time)}\`) | ${m.layer} | ${m.kind.toUpperCase()} | ${esc(m.expected)} | ${esc(m.engine)} | ${m.category} | ${esc(m.explanation)} |`
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}
