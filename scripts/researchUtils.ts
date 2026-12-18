import fs from "node:fs";
import path from "node:path";
import type {
  Candle,
  HistoricalFundingRate,
  Timeframe,
  TradeSetup,
} from "../packages/engine/src/index.js";

export const CORE_UNIVERSE_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
] as const;

export const EXTRA_UNIVERSE_SYMBOLS = [
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "DOTUSDT",
  "LTCUSDT",
  "ATOMUSDT",
  "NEARUSDT",
  "APTUSDT",
  "ARBUSDT",
  "OPUSDT",
  "SUIUSDT",
  "FILUSDT",
  "INJUSDT",
  "ETCUSDT",
] as const;

export const DEFAULT_20_UNIVERSE_SYMBOLS = [
  ...CORE_UNIVERSE_SYMBOLS,
  ...EXTRA_UNIVERSE_SYMBOLS,
] as const;

export const PRIMARY_UNIVERSE_TFS: readonly Timeframe[] = ["15m", "1h", "4h"];
export const HTF_UNIVERSE_TFS: readonly Timeframe[] = ["4h", "1d"];

const SYMBOL_RE = /^[A-Z0-9]{4,20}$/;

const nyHourWeekdayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hour: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

export interface FetchCliOptions {
  readonly symbols: readonly string[];
  readonly maxNew: number | null;
  readonly candles: number;
  readonly force: boolean;
  readonly cacheDir: string | null;
}

export interface ShowdownCliOptions {
  readonly symbols: readonly string[] | null;
  readonly minSymbols: number;
  readonly targetCandles: number;
  readonly cacheDir: string | null;
}

export interface DiscoveredCachedSymbol {
  readonly symbol: string;
  readonly primaryCandleCount: number;
  readonly files: {
    readonly tf15m: string;
    readonly tf1h: string;
    readonly tf4h: string;
    readonly htf4h: string;
    readonly htf1d: string;
    readonly funding: string;
  };
}

export interface Rule5Evaluation {
  readonly beatsOosExpectancy: boolean;
  readonly positiveOosExpectancy: boolean;
  readonly positiveStress15xExpectancy: boolean;
  readonly meetsMinTrades: boolean;
  readonly improvesMajoritySymbols: boolean;
  readonly majorityThreshold: number;
  readonly passed: boolean;
  readonly verdict: "ADOPT" | "REJECT";
}

function readFlagValue(
  argv: readonly string[],
  idx: number,
  flagName: string
): { readonly matched: boolean; readonly value: string | null; readonly skipNext: boolean } {
  const arg = argv[idx];
  if (!arg) return { matched: false, value: null, skipNext: false };
  const eqPrefix = `${flagName}=`;
  if (arg.startsWith(eqPrefix)) {
    return {
      matched: true,
      value: arg.slice(eqPrefix.length),
      skipNext: false,
    };
  }
  if (arg === flagName) {
    const next = argv[idx + 1];
    if (next !== undefined && !next.startsWith("--")) {
      return { matched: true, value: next, skipNext: true };
    }
    return { matched: true, value: "", skipNext: false };
  }
  return { matched: false, value: null, skipNext: false };
}

export function parseSymbolList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const clean = part.trim().toUpperCase();
    if (!clean) continue;
    if (!SYMBOL_RE.test(clean)) {
      throw new Error(`Invalid symbol "${clean}"`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function parseFetchCliArgs(argv: readonly string[]): FetchCliOptions {
  let symbols: string[] = [...DEFAULT_20_UNIVERSE_SYMBOLS];
  let maxNew: number | null = null;
  let candles = 20_000;
  let force = false;
  let cacheDir: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === "--force") {
      force = true;
      continue;
    }

    const symFlag = readFlagValue(argv, i, "--symbols");
    if (symFlag.matched) {
      if (!symFlag.value) {
        throw new Error("--symbols requires a non-empty comma-separated list");
      }
      symbols = parseSymbolList(symFlag.value);
      if (symbols.length === 0) {
        throw new Error("--symbols produced no valid symbols");
      }
      if (symFlag.skipNext) i += 1;
      continue;
    }

    const maxNewFlag = readFlagValue(argv, i, "--max-new");
    if (maxNewFlag.matched) {
      const parsed = Number(maxNewFlag.value);
      if (!Number.isFinite(parsed) || parsed < 1) {
        throw new Error(
          `Invalid --max-new value: "${String(maxNewFlag.value)}" (expected >= 1)`
        );
      }
      maxNew = Math.floor(parsed);
      if (maxNewFlag.skipNext) i += 1;
      continue;
    }

    const candlesFlag = readFlagValue(argv, i, "--candles");
    if (candlesFlag.matched) {
      const parsed = Number(candlesFlag.value);
      if (!Number.isFinite(parsed) || parsed < 200) {
        throw new Error(
          `Invalid --candles value: "${String(candlesFlag.value)}" (expected >= 200)`
        );
      }
      candles = Math.floor(parsed);
      if (candlesFlag.skipNext) i += 1;
      continue;
    }

    const cacheFlag = readFlagValue(argv, i, "--cache-dir");
    if (cacheFlag.matched) {
      if (!cacheFlag.value) {
        throw new Error("--cache-dir requires a path");
      }
      cacheDir = cacheFlag.value;
      if (cacheFlag.skipNext) i += 1;
    }
  }

  return { symbols, maxNew, candles, force, cacheDir };
}

export function parseShowdownCliArgs(
  argv: readonly string[]
): ShowdownCliOptions {
  let symbols: string[] | null = null;
  let minSymbols = 4;
  let targetCandles = 20_000;
  let cacheDir: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const symFlag = readFlagValue(argv, i, "--symbols");
    if (symFlag.matched) {
      if (!symFlag.value) {
        throw new Error("--symbols requires a non-empty comma-separated list");
      }
      symbols = parseSymbolList(symFlag.value);
      if (symbols.length === 0) {
        throw new Error("--symbols produced no valid symbols");
      }
      if (symFlag.skipNext) i += 1;
      continue;
    }

    const minFlag = readFlagValue(argv, i, "--min-symbols");
    if (minFlag.matched) {
      const parsed = Number(minFlag.value);
      if (!Number.isFinite(parsed) || parsed < 1) {
        throw new Error(
          `Invalid --min-symbols value: "${String(minFlag.value)}"`
        );
      }
      minSymbols = Math.floor(parsed);
      if (minFlag.skipNext) i += 1;
      continue;
    }

    const candlesFlag = readFlagValue(argv, i, "--candles");
    if (candlesFlag.matched) {
      const parsed = Number(candlesFlag.value);
      if (!Number.isFinite(parsed) || parsed < 200) {
        throw new Error(
          `Invalid --candles value: "${String(candlesFlag.value)}"`
        );
      }
      targetCandles = Math.floor(parsed);
      if (candlesFlag.skipNext) i += 1;
      continue;
    }

    const cacheFlag = readFlagValue(argv, i, "--cache-dir");
    if (cacheFlag.matched) {
      if (!cacheFlag.value) {
        throw new Error("--cache-dir requires a path");
      }
      cacheDir = cacheFlag.value;
      if (cacheFlag.skipNext) i += 1;
    }
  }

  return { symbols, minSymbols, targetCandles, cacheDir };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

export function isCachedCandleRecord(v: unknown): v is Candle {
  return (
    isRecord(v) &&
    typeof v["time"] === "number" &&
    Number.isFinite(v["time"]) &&
    typeof v["open"] === "number" &&
    Number.isFinite(v["open"]) &&
    typeof v["high"] === "number" &&
    Number.isFinite(v["high"]) &&
    typeof v["low"] === "number" &&
    Number.isFinite(v["low"]) &&
    typeof v["close"] === "number" &&
    Number.isFinite(v["close"]) &&
    typeof v["volume"] === "number" &&
    Number.isFinite(v["volume"])
  );
}

export function isCachedFundingRecord(v: unknown): v is HistoricalFundingRate {
  return (
    isRecord(v) &&
    typeof v["fundingTime"] === "number" &&
    Number.isFinite(v["fundingTime"]) &&
    typeof v["fundingRate"] === "number" &&
    Number.isFinite(v["fundingRate"])
  );
}

export function readValidatedCacheArray<T>(
  filePath: string,
  guard: (v: unknown) => v is T,
  minItems = 1
): T[] | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length < minItems) return null;
    return parsed.every(guard) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseBinanceKlinesPayload(
  raw: unknown,
  nowMs = Date.now()
): Candle[] {
  if (!Array.isArray(raw)) {
    throw new Error("Unexpected Binance klines payload (expected array)");
  }
  const out: Candle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const openTimeMs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    const closeTimeMs = Number(row[6]);
    const takerBuyRaw = row.length >= 10 ? Number(row[9]) : Number.NaN;

    if (
      !Number.isFinite(openTimeMs) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume) ||
      !Number.isFinite(closeTimeMs)
    ) {
      continue;
    }

    // Strict causal gate: exclude still-forming candle.
    if (closeTimeMs > nowMs) continue;

    out.push({
      time: Math.floor(openTimeMs / 1000),
      open,
      high,
      low,
      close,
      volume,
      ...(Number.isFinite(takerBuyRaw) && takerBuyRaw >= 0
        ? { takerBuyVolume: takerBuyRaw }
        : {}),
    });
  }
  return out;
}

export function parseBinanceFundingPayload(
  raw: unknown
): HistoricalFundingRate[] {
  if (!Array.isArray(raw)) {
    throw new Error("Unexpected Binance funding payload (expected array)");
  }
  const out: HistoricalFundingRate[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const fundingTimeMs = Number(item["fundingTime"]);
    const fundingRate = Number(item["fundingRate"]);
    if (!Number.isFinite(fundingTimeMs) || !Number.isFinite(fundingRate)) {
      continue;
    }
    out.push({
      fundingTime: Math.floor(fundingTimeMs / 1000),
      fundingRate,
    });
  }
  out.sort((a, b) => a.fundingTime - b.fundingTime);
  return out;
}

export function hasCompleteCachedSymbol(
  cacheDir: string,
  symbol: string,
  candles: number
): boolean {
  const requiredFiles = [
    path.join(cacheDir, `${symbol}_15m_${String(candles)}.json`),
    path.join(cacheDir, `${symbol}_1h_${String(candles)}.json`),
    path.join(cacheDir, `${symbol}_4h_${String(candles)}.json`),
    path.join(cacheDir, `${symbol}_4h_htf.json`),
    path.join(cacheDir, `${symbol}_1d_htf.json`),
    path.join(cacheDir, `${symbol}_funding.json`),
  ];
  return requiredFiles.every((fp) => {
    try {
      return fs.existsSync(fp) && fs.statSync(fp).size > 2;
    } catch {
      return false;
    }
  });
}

export function discoverCachedUniverseSymbols(
  cacheDir: string,
  preferredCandles = 20_000,
  filterSymbols?: readonly string[] | null
): DiscoveredCachedSymbol[] {
  if (!fs.existsSync(cacheDir)) return [];

  const fileNames = fs.readdirSync(cacheDir);
  const candidateCountsBySym = new Map<string, Set<number>>();
  const primaryRe = /^([A-Z0-9]+)_15m_(\d+)\.json$/;

  for (const name of fileNames) {
    const m = primaryRe.exec(name);
    if (!m) continue;
    const sym = m[1];
    const count = Number(m[2]);
    if (!sym || !Number.isFinite(count) || count < 200) continue;
    const set = candidateCountsBySym.get(sym) ?? new Set<number>();
    set.add(count);
    candidateCountsBySym.set(sym, set);
  }

  const orderedUniverse = [
    ...DEFAULT_20_UNIVERSE_SYMBOLS,
    ...[...candidateCountsBySym.keys()]
      .filter(
        (s) => !(DEFAULT_20_UNIVERSE_SYMBOLS as readonly string[]).includes(s)
      )
      .sort(),
  ];

  const allowSet =
    filterSymbols && filterSymbols.length > 0
      ? new Set(filterSymbols.map((s) => s.trim().toUpperCase()))
      : null;

  const out: DiscoveredCachedSymbol[] = [];
  for (const sym of orderedUniverse) {
    if (allowSet && !allowSet.has(sym)) continue;
    const counts = candidateCountsBySym.get(sym);
    if (!counts || counts.size === 0) continue;

    const chosenCount = counts.has(preferredCandles)
      ? preferredCandles
      : Math.max(...counts);

    if (!hasCompleteCachedSymbol(cacheDir, sym, chosenCount)) {
      continue;
    }

    // Validate minimum readability on all 6 files so partial/corrupt files are skipped
    const tf15mPath = path.join(cacheDir, `${sym}_15m_${String(chosenCount)}.json`);
    const tf1hPath = path.join(cacheDir, `${sym}_1h_${String(chosenCount)}.json`);
    const tf4hPath = path.join(cacheDir, `${sym}_4h_${String(chosenCount)}.json`);
    const htf4hPath = path.join(cacheDir, `${sym}_4h_htf.json`);
    const htf1dPath = path.join(cacheDir, `${sym}_1d_htf.json`);
    const fundingPath = path.join(cacheDir, `${sym}_funding.json`);

    out.push({
      symbol: sym,
      primaryCandleCount: chosenCount,
      files: {
        tf15m: tf15mPath,
        tf1h: tf1hPath,
        tf4h: tf4hPath,
        htf4h: htf4hPath,
        htf1d: htf1dPath,
        funding: fundingPath,
      },
    });
  }

  return out;
}

export function getNyWeekdayShort(utcSeconds: number): string {
  const parts = nyHourWeekdayFmt.formatToParts(new Date(utcSeconds * 1000));
  for (const p of parts) {
    if (p.type === "weekday") return p.value;
  }
  return "Mon";
}

export function filterWeekdayNySetups(
  setups: readonly TradeSetup[]
): TradeSetup[] {
  return setups.filter((s) => {
    const wd = getNyWeekdayShort(s.formedAt);
    return wd !== "Sat" && wd !== "Sun";
  });
}

export function evaluateRule5Verdict(input: {
  readonly baseOosExpectancy: number;
  readonly candidateOosExpectancy: number;
  readonly candidateStress15xExpectancy: number;
  readonly candidateOosTrades: number;
  readonly symbolsImproved: number;
  readonly totalSymbols: number;
  readonly minPooledTrades?: number;
}): Rule5Evaluation {
  const minTrades = input.minPooledTrades ?? 100;
  const majorityThreshold = Math.floor(input.totalSymbols / 2) + 1;
  const beatsOosExpectancy =
    input.candidateOosExpectancy > input.baseOosExpectancy;
  const positiveOosExpectancy = input.candidateOosExpectancy > 0;
  const positiveStress15xExpectancy = input.candidateStress15xExpectancy > 0;
  const meetsMinTrades = input.candidateOosTrades >= minTrades;
  const improvesMajoritySymbols = input.symbolsImproved >= majorityThreshold;
  const passed =
    beatsOosExpectancy &&
    positiveOosExpectancy &&
    positiveStress15xExpectancy &&
    meetsMinTrades &&
    improvesMajoritySymbols;
  return {
    beatsOosExpectancy,
    positiveOosExpectancy,
    positiveStress15xExpectancy,
    meetsMinTrades,
    improvesMajoritySymbols,
    majorityThreshold,
    passed,
    verdict: passed ? "ADOPT" : "REJECT",
  };
}
