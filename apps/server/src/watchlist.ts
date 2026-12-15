import type { DatabaseSync } from "node:sqlite";

const META_KEY = "scanner_watchlist";
const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const MAX_WATCHLIST_SYMBOLS = 25;

export function normalizeWatchlistSymbol(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toUpperCase();
  if (!clean) return null;
  const normalized =
    clean.endsWith("USDT") || clean.endsWith("BUSD") || clean.includes("_")
      ? clean
      : `${clean}USDT`;
  if (!normalized.endsWith("USDT") || !SYMBOL_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export function parseWatchlistSymbols(
  input: string | readonly unknown[] | undefined | null
): string[] {
  const rawItems: unknown[] =
    typeof input === "string"
      ? input.split(/[\s,;]+/)
      : Array.isArray(input)
        ? input
        : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawItems) {
    const sym = normalizeWatchlistSymbol(item);
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    out.push(sym);
    if (out.length >= MAX_WATCHLIST_SYMBOLS) break;
  }
  return out;
}

export function createWatchlistStore(
  db: DatabaseSync,
  envWatchlist: string | undefined = process.env["SCANNER_WATCHLIST"]
) {
  const selectStmt = db.prepare(`SELECT value FROM app_meta WHERE key = ?`);
  const upsertStmt = db.prepare(`
    INSERT INTO app_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  function getSymbols(): string[] {
    const row = selectStmt.get(META_KEY) as { value: string } | undefined;
    if (!row) {
      return parseWatchlistSymbols(envWatchlist);
    }
    try {
      const parsed = JSON.parse(row.value) as unknown;
      return Array.isArray(parsed) ? parseWatchlistSymbols(parsed) : [];
    } catch {
      return [];
    }
  }

  function setSymbols(input: string | readonly unknown[]): string[] {
    const normalized = parseWatchlistSymbols(input);
    upsertStmt.run(META_KEY, JSON.stringify(normalized));
    return normalized;
  }

  function addSymbol(rawSymbol: unknown): {
    readonly symbols: string[];
    readonly added: string | null;
  } {
    const sym = normalizeWatchlistSymbol(rawSymbol);
    const current = getSymbols();
    if (!sym) {
      return { symbols: current, added: null };
    }
    if (current.includes(sym)) {
      return { symbols: current, added: sym };
    }
    const next = setSymbols([...current, sym]);
    return { symbols: next, added: sym };
  }

  function removeSymbol(rawSymbol: unknown): {
    readonly symbols: string[];
    readonly removed: string | null;
  } {
    const sym = normalizeWatchlistSymbol(rawSymbol);
    const current = getSymbols();
    if (!sym || !current.includes(sym)) {
      return { symbols: current, removed: null };
    }
    const next = setSymbols(current.filter((s) => s !== sym));
    return { symbols: next, removed: sym };
  }

  return {
    getSymbols,
    setSymbols,
    addSymbol,
    removeSymbol,
  };
}
