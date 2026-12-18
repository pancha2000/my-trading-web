import type { DatabaseSync } from "node:sqlite";
import {
  PHASE93B_QUALITY_CONFIG,
  analyze,
  computeTradeRealizedR,
  evaluateTrackedTradeLifecycle,
  isLiveSetupStale,
  isSetupInvalidatedOrCompleted,
  isTimeframe,
  type SetupGrade,
  type TrackedTrade,
  type TrackedTradeMode,
  type TrackedTradeSource,
  type TrackedTradeStatus,
} from "@trading-app/engine";
import { filterClosedCandles } from "./closedCandles.js";
import type { FetchSeriesFn } from "./dailyBias.js";

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const MAX_TRACKED_TRADES = 200;

const VALID_SOURCES = new Set<TrackedTradeSource>([
  "scanner_live",
  "scanner_watch",
  "manual_position",
]);
const VALID_MODES = new Set<TrackedTradeMode>(["paper", "live"]);

export class TradeValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function isFinitePos(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

interface RawTradeRow {
  id: string;
  symbol: string;
  timeframe: string;
  source: string;
  direction: string;
  status: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
}

export function createTradesStore(db: DatabaseSync) {
  const listAllStmt = db.prepare(`
    SELECT id, symbol, timeframe, source, direction, status, payload_json, created_at, updated_at
    FROM paper_trades
    ORDER BY created_at DESC, id ASC
  `);

  const listOpenStmt = db.prepare(`
    SELECT id, symbol, timeframe, source, direction, status, payload_json, created_at, updated_at
    FROM paper_trades
    WHERE status IN ('pending', 'active')
    ORDER BY created_at ASC
  `);

  const findByIdStmt = db.prepare(`
    SELECT id, symbol, timeframe, source, direction, status, payload_json, created_at, updated_at
    FROM paper_trades
    WHERE id = ?
  `);

  const countStmt = db.prepare(`SELECT COUNT(*) AS cnt FROM paper_trades`);

  const upsertStmt = db.prepare(`
    INSERT INTO paper_trades (
      id, symbol, timeframe, source, direction, status, payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      symbol = excluded.symbol,
      timeframe = excluded.timeframe,
      source = excluded.source,
      direction = excluded.direction,
      status = excluded.status,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);

  const deleteByIdStmt = db.prepare(`DELETE FROM paper_trades WHERE id = ?`);

  const rowToTrade = (row: RawTradeRow): TrackedTrade | null => {
    try {
      const parsed = JSON.parse(row.payload_json) as TrackedTrade;
      if (!parsed.id || !parsed.symbol) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const saveTrade = (trade: TrackedTrade): TrackedTrade => {
    upsertStmt.run(
      trade.id,
      trade.symbol,
      trade.timeframe,
      trade.source,
      trade.direction,
      trade.status,
      JSON.stringify(trade),
      trade.createdAt,
      trade.updatedAt
    );
    return trade;
  };

  return {
    listTrades(): TrackedTrade[] {
      const rows = listAllStmt.all() as unknown as RawTradeRow[];
      const out: TrackedTrade[] = [];
      for (const r of rows) {
        const mapped = rowToTrade(r);
        if (mapped) out.push(mapped);
      }
      return out;
    },

    listOpenTrades(): TrackedTrade[] {
      const rows = listOpenStmt.all() as unknown as RawTradeRow[];
      const out: TrackedTrade[] = [];
      for (const r of rows) {
        const mapped = rowToTrade(r);
        if (mapped) out.push(mapped);
      }
      return out;
    },

    countOpenPaperTrades(): number {
      return this.listOpenTrades().filter((t) => t.mode === "paper").length;
    },

    getDailyClosedPaperRealizedR(dayKey: string): number {
      let sum = 0;
      for (const t of this.listTrades()) {
        if (t.mode !== "paper" || t.status !== "closed") continue;
        if (!Number.isFinite(t.realizedR)) continue;
        const tsMs = t.closedAt ?? t.updatedAt;
        if (!Number.isFinite(tsMs) || tsMs <= 0) continue;
        const closedDayKey = new Date(tsMs).toISOString().slice(0, 10);
        if (closedDayKey === dayKey) {
          sum += t.realizedR;
        }
      }
      return Number(sum.toFixed(4));
    },

    trackAutoSignalIfAbsent(
      rawInput: Record<string, unknown> & { readonly id: string },
      nowMs: number
    ): { readonly created: boolean; readonly trade: TrackedTrade } {
      const existing = this.getTrade(rawInput.id);
      if (existing) {
        return { created: false, trade: existing };
      }
      const created = this.createTrade(rawInput, nowMs);
      return { created: true, trade: created };
    },

    getTrade(id: string): TrackedTrade | null {
      const row = findByIdStmt.get(id) as RawTradeRow | undefined;
      return row ? rowToTrade(row) : null;
    },

    saveTrade,

    createTrade(rawInput: unknown, nowMs: number): TrackedTrade {
      if (typeof rawInput !== "object" || rawInput === null) {
        throw new TradeValidationError("Invalid request body");
      }
      const b = rawInput as Record<string, unknown>;
      const symbol =
        typeof b["symbol"] === "string" ? b["symbol"].trim().toUpperCase() : "";
      const timeframe = typeof b["timeframe"] === "string" ? b["timeframe"] : "";
      const source = typeof b["source"] === "string" ? b["source"] : "scanner_live";
      const mode = typeof b["mode"] === "string" ? b["mode"] : "paper";
      const direction =
        b["direction"] === "long" || b["direction"] === "short"
          ? b["direction"]
          : null;
      const status: TrackedTradeStatus =
        b["status"] === "active" ? "active" : "pending";

      const entry1 = b["entry1"];
      const zone2Raw = b["zone2Entry"];
      const zone2Entry =
        zone2Raw === null || zone2Raw === undefined ? null : zone2Raw;
      const initialStopLoss = b["initialStopLoss"];
      const tp1 = b["tp1"];
      const tp2Raw = b["tp2"];
      const tp2 = tp2Raw === null || tp2Raw === undefined ? null : tp2Raw;
      const riskMultiplier: 1 | 0.5 =
        b["riskMultiplier"] === 0.5 ? 0.5 : 1;
      const rawGrade = b["grade"];
      const grade: SetupGrade | undefined =
        rawGrade === "A+" || rawGrade === "A" || rawGrade === "B"
          ? rawGrade
          : undefined;
      const notes =
        typeof b["notes"] === "string" ? b["notes"].trim().slice(0, 500) : "";
      const currentPriceRaw = b["currentPrice"];
      const filledAtRaw = b["filledAt"];

      if (!SYMBOL_RE.test(symbol)) {
        throw new TradeValidationError("Invalid symbol");
      }
      if (!isTimeframe(timeframe)) {
        throw new TradeValidationError("Invalid timeframe");
      }
      if (!VALID_SOURCES.has(source as TrackedTradeSource)) {
        throw new TradeValidationError("Invalid trade source");
      }
      if (!VALID_MODES.has(mode as TrackedTradeMode)) {
        throw new TradeValidationError("Invalid trade mode");
      }
      if (!direction) {
        throw new TradeValidationError("Invalid direction");
      }
      if (
        !isFinitePos(entry1) ||
        !isFinitePos(initialStopLoss) ||
        !isFinitePos(tp1)
      ) {
        throw new TradeValidationError("entry1, initialStopLoss, and tp1 must be positive finite numbers");
      }
      if (zone2Entry !== null && !isFinitePos(zone2Entry)) {
        throw new TradeValidationError("Invalid zone2Entry");
      }
      if (tp2 !== null && !isFinitePos(tp2)) {
        throw new TradeValidationError("Invalid tp2");
      }

      const validBounds =
        direction === "long"
          ? initialStopLoss < entry1 && tp1 > entry1
          : initialStopLoss > entry1 && tp1 < entry1;
      if (!validBounds) {
        throw new TradeValidationError(
          `Invalid ${direction} SL/TP bounds relative to entry1`
        );
      }
      if (zone2Entry !== null) {
        const z2Valid =
          direction === "long"
            ? zone2Entry > initialStopLoss && zone2Entry < entry1
            : zone2Entry < initialStopLoss && zone2Entry > entry1;
        if (!z2Valid) {
          throw new TradeValidationError(
            "zone2Entry must sit strictly between entry1 and initialStopLoss"
          );
        }
      }

      if (currentPriceRaw !== undefined && currentPriceRaw !== null) {
        if (!isFinitePos(currentPriceRaw)) {
          throw new TradeValidationError("Invalid currentPrice");
        }
        if (
          isSetupInvalidatedOrCompleted(
            {
              direction,
              status,
              stopLoss: initialStopLoss,
              tp1,
              formedAt: 0,
            },
            { currentPrice: currentPriceRaw }
          )
        ) {
          throw new TradeValidationError(
            "Setup already breached SL or TP1 at current price"
          );
        }
        if (status === "active" && source === "scanner_live") {
          const totalDist = direction === "long" ? tp1 - entry1 : entry1 - tp1;
          const traveled =
            direction === "long"
              ? currentPriceRaw - entry1
              : entry1 - currentPriceRaw;
          if (totalDist > 0 && traveled / totalDist >= 0.35) {
            throw new TradeValidationError(
              "Cannot retroactively track late active setup at historical entry"
            );
          }
        }
      }

      let resolvedFilledAt: number | null = status === "active" ? nowMs : null;
      if (status === "active" && filledAtRaw !== undefined && filledAtRaw !== null) {
        if (typeof filledAtRaw !== "number" || !Number.isFinite(filledAtRaw) || filledAtRaw <= 0) {
          throw new TradeValidationError("Invalid filledAt timestamp");
        }
        resolvedFilledAt = Math.min(nowMs, Math.floor(filledAtRaw));
        if (
          source === "scanner_live" &&
          isLiveSetupStale(
            { formedAt: Math.floor(resolvedFilledAt / 1000) },
            timeframe,
            Math.floor(nowMs / 1000)
          )
        ) {
          throw new TradeValidationError(
            "Cannot retroactively track stale active setup"
          );
        }
      }

      const rawId =
        typeof b["id"] === "string" && b["id"].trim().length > 0
          ? b["id"].trim().slice(0, 128)
          : `trade:${symbol}:${String(nowMs)}:${Math.random().toString(36).slice(2, 7)}`;

      const existing = findByIdStmt.get(rawId) as RawTradeRow | undefined;
      if (!existing) {
        const cntRow = countStmt.get() as { cnt: number } | undefined;
        if ((cntRow?.cnt ?? 0) >= MAX_TRACKED_TRADES) {
          throw new TradeValidationError(
            `Maximum ${String(MAX_TRACKED_TRADES)} tracked trades reached`
          );
        }
      }

      const filledRiskUnits: 0 | 0.5 | 1 =
        status === "active" ? (zone2Entry !== null ? 0.5 : 1) : 0;

      const trade: TrackedTrade = {
        id: rawId,
        symbol,
        timeframe,
        source: source as TrackedTradeSource,
        mode: mode as TrackedTradeMode,
        direction,
        status,
        entry1,
        zone2Entry,
        zone2Filled: false,
        zone2Skipped: false,
        filledRiskUnits,
        effectiveEntry: entry1,
        initialStopLoss,
        currentStopLoss: initialStopLoss,
        tp1,
        tp2,
        tp1Hit: false,
        tp2Hit: false,
        remainingPct: 100,
        realizedR: 0,
        unrealizedR: 0,
        riskMultiplier,
        ...(grade ? { grade } : {}),
        alerts: [],
        notes,
        createdAt: nowMs,
        updatedAt: nowMs,
        filledAt: resolvedFilledAt,
        closedAt: null,
        closeReason: null,
        lastEvaluatedBarTime: null,
      };

      return saveTrade(trade);
    },

    applyManualAction(
      id: string,
      action: unknown,
      closePrice: unknown,
      nowMs: number
    ): TrackedTrade {
      const existing = this.getTrade(id);
      if (!existing) {
        throw new TradeValidationError("Tracked trade not found", 404);
      }
      if (
        action !== "cancel" &&
        action !== "move_be" &&
        action !== "skip_zone2" &&
        action !== "close_now"
      ) {
        throw new TradeValidationError("Unsupported manual trade action");
      }

      if (action === "cancel") {
        if (existing.status !== "pending" && existing.status !== "active") {
          throw new TradeValidationError("Trade is already finalized");
        }
        return saveTrade({
          ...existing,
          status: "cancelled",
          closedAt: nowMs,
          updatedAt: nowMs,
          closeReason: "Cancelled manually",
          unrealizedR: 0,
        });
      }

      if (action === "move_be") {
        if (existing.status !== "active") {
          throw new TradeValidationError("Can only move SL to BE on active trades");
        }
        return saveTrade({
          ...existing,
          currentStopLoss: existing.effectiveEntry,
          updatedAt: nowMs,
          alerts: [
            ...existing.alerts,
            {
              code: "MOVE_SL_BE",
              severity: "info",
              message: `Moved SL manually to Breakeven (${String(existing.effectiveEntry)})`,
              at: nowMs,
            },
          ],
        });
      }

      if (action === "skip_zone2") {
        if (existing.zone2Entry === null || existing.zone2Filled) {
          throw new TradeValidationError("No unfilled Zone 2 remaining");
        }
        return saveTrade({
          ...existing,
          zone2Skipped: true,
          updatedAt: nowMs,
          alerts: [
            ...existing.alerts,
            {
              code: "SKIP_ZONE_2",
              severity: "warn",
              message: "Zone 2 DCA skipped manually — risk capped at 0.5R.",
              at: nowMs,
            },
          ],
        });
      }

      // action === "close_now"
      if (existing.status === "pending") {
        return saveTrade({
          ...existing,
          status: "cancelled",
          closedAt: nowMs,
          updatedAt: nowMs,
          closeReason: "Closed manually before fill",
          unrealizedR: 0,
        });
      }
      if (existing.status !== "active") {
        throw new TradeValidationError("Trade is already finalized");
      }

      const exitPrice = isFinitePos(closePrice)
        ? closePrice
        : existing.effectiveEntry;
      const addedR = computeTradeRealizedR({
        symbol: existing.symbol,
        direction: existing.direction,
        entry1: existing.entry1,
        effectiveEntry: existing.effectiveEntry,
        initialStopLoss: existing.initialStopLoss,
        exitPrice,
        portionFraction: existing.remainingPct / 100,
        filledRiskUnits: existing.filledRiskUnits,
        riskMultiplier: existing.riskMultiplier,
        isStopExit: true,
      });

      return saveTrade({
        ...existing,
        status: "closed",
        remainingPct: 0,
        realizedR: Number((existing.realizedR + addedR).toFixed(4)),
        unrealizedR: 0,
        closedAt: nowMs,
        updatedAt: nowMs,
        closeReason: `Closed manually @ ${String(exitPrice)}`,
      });
    },

    deleteTrade(id: string): boolean {
      const info = deleteByIdStmt.run(id);
      return Number(info.changes) > 0;
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Evaluates all pending/active trades sequentially (1 symbol at a time for 1GB-RAM VPS safety).
 */
export function createTradeMonitorService(
  store: ReturnType<typeof createTradesStore>,
  deps: {
    readonly fetchSeries: FetchSeriesFn;
    readonly now: () => number;
    readonly onTradeUpdated?: (
      prev: TrackedTrade,
      next: TrackedTrade,
      currentPrice: number
    ) => void;
  }
) {
  let running = false;

  async function evaluateOpenTrades(nowMs = deps.now()): Promise<TrackedTrade[]> {
    if (running) return store.listTrades();
    const openTrades = store.listOpenTrades();
    if (openTrades.length === 0) {
      return store.listTrades();
    }

    running = true;
    try {
      const bySymbol = new Map<string, TrackedTrade[]>();
      for (const t of openTrades) {
        const list = bySymbol.get(t.symbol);
        if (list) list.push(t);
        else bySymbol.set(t.symbol, [t]);
      }

      const symbols = [...bySymbol.keys()];
      for (let i = 0; i < symbols.length; i++) {
        if (i > 0) await sleep(150);
        const symbol = symbols[i];
        if (!symbol) continue;
        const symbolTrades = bySymbol.get(symbol) ?? [];
        try {
          const [m15Raw, h4Raw, d1Raw] = await Promise.all([
            deps.fetchSeries(symbol, "15m", 200),
            deps.fetchSeries(symbol, "4h", 250),
            deps.fetchSeries(symbol, "1d", 200),
          ]);
          const candles15m = filterClosedCandles(m15Raw, "15m", nowMs);
          const h4Closed = filterClosedCandles(h4Raw, "4h", nowMs);
          const d1Closed = filterClosedCandles(d1Raw, "1d", nowMs);

          const h4Analysis = analyze(h4Closed, PHASE93B_QUALITY_CONFIG);
          const d1Analysis = analyze(d1Closed, PHASE93B_QUALITY_CONFIG);

          const latestBar = m15Raw[m15Raw.length - 1] ?? candles15m[candles15m.length - 1];
          const currentPrice = latestBar?.close ?? 0;

          for (const trade of symbolTrades) {
            const updated = evaluateTrackedTradeLifecycle(trade, {
              candles15m,
              h4Analysis,
              d1Analysis,
              currentPrice,
              nowMs,
            });
            const saved = store.saveTrade(updated);
            if (
              saved.status !== trade.status ||
              saved.zone2Filled !== trade.zone2Filled ||
              saved.alerts.length > trade.alerts.length
            ) {
              deps.onTradeUpdated?.(trade, saved, currentPrice);
            }
          }
        } catch {
          // Leave trades intact if transient exchange error occurs
        }
      }

      return store.listTrades();
    } finally {
      running = false;
    }
  }

  return { evaluateOpenTrades };
}

/**
 * Starts a non-blocking 15m closed-candle boundary monitor (+10s UTC) for open tracked trades.
 */
export function startTradeMonitorScheduler(
  monitor: ReturnType<typeof createTradeMonitorService>,
  now: () => number = () => Date.now()
): () => void {
  const STEP_15M_MS = 15 * 60_000;
  let lastBucket = -1;

  const tick = () => {
    const nowMs = now();
    const bucket = Math.floor(nowMs / STEP_15M_MS);
    const msIntoBucket = nowMs % STEP_15M_MS;
    if (msIntoBucket < 10_000 || bucket === lastBucket) return;

    lastBucket = bucket;
    void monitor.evaluateOpenTrades(nowMs).catch(() => {
      // Non-fatal
    });
  };

  const handle = setInterval(tick, 60_000);
  handle.unref();

  return () => {
    clearInterval(handle);
  };
}
