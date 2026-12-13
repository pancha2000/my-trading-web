import type { DatabaseSync } from "node:sqlite";
import {
  computePositionMetrics,
  isTimeframe,
  type DrawingPoint,
  type ManualDrawing,
  type ManualDrawingKind,
  type ManualDrawingPayload,
  type ManualDrawingVisibility,
} from "@trading-app/engine";

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_DRAWINGS_PER_SYMBOL = 150;
const VALID_KINDS = new Set<ManualDrawingKind>([
  "hline",
  "hray",
  "trendline",
  "box",
  "fib",
  "long_position",
  "short_position",
]);

export class DrawingValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parsePoint(raw: unknown, label: string): DrawingPoint {
  if (typeof raw !== "object" || raw === null) {
    throw new DrawingValidationError(`Invalid drawing point: ${label}`);
  }
  const r = raw as Record<string, unknown>;
  const time = r["time"];
  const price = r["price"];
  if (!isFiniteNum(time) || !isFiniteNum(price) || price <= 0) {
    throw new DrawingValidationError(`Invalid coordinates in ${label}`);
  }
  return { time, price };
}

function validatePayload(
  expectedKind: ManualDrawingKind,
  raw: unknown
): ManualDrawingPayload {
  if (typeof raw !== "object" || raw === null) {
    throw new DrawingValidationError("Invalid drawing payload");
  }
  const p = raw as Record<string, unknown>;
  if (p["kind"] !== expectedKind) {
    throw new DrawingValidationError("Drawing payload kind mismatch");
  }

  if (expectedKind === "hline") {
    const price = p["price"];
    if (!isFiniteNum(price) || price <= 0) {
      throw new DrawingValidationError("Invalid hline price");
    }
    return { kind: "hline", price };
  }

  if (expectedKind === "hray") {
    const p1 = parsePoint(p["p1"], "p1");
    return { kind: "hray", p1 };
  }

  if (expectedKind === "fib") {
    const p1 = parsePoint(p["p1"], "p1");
    const p2 = parsePoint(p["p2"], "p2");
    return { kind: "fib", p1, p2 };
  }

  if (expectedKind === "trendline") {
    const p1 = parsePoint(p["p1"], "p1");
    const p2 = parsePoint(p["p2"], "p2");
    const extendRight =
      typeof p["extendRight"] === "boolean" ? p["extendRight"] : undefined;
    return {
      kind: "trendline",
      p1,
      p2,
      ...(extendRight !== undefined ? { extendRight } : {}),
    };
  }

  if (expectedKind === "box") {
    const p1 = parsePoint(p["p1"], "p1");
    const p2 = parsePoint(p["p2"], "p2");
    return { kind: "box", p1, p2 };
  }

  const startTime = p["startTime"];
  const endTime = p["endTime"];
  const entry = p["entry"];
  const stopLoss = p["stopLoss"];
  const takeProfit = p["takeProfit"];
  if (
    !isFiniteNum(startTime) ||
    !isFiniteNum(endTime) ||
    !isFiniteNum(entry) ||
    !isFiniteNum(stopLoss) ||
    !isFiniteNum(takeProfit)
  ) {
    throw new DrawingValidationError("Invalid position tool coordinates");
  }
  const metrics = computePositionMetrics(
    expectedKind,
    entry,
    stopLoss,
    takeProfit
  );
  if (!metrics.valid) {
    throw new DrawingValidationError(
      `Invalid ${expectedKind} SL/TP bounds relative to entry`
    );
  }
  return {
    kind: expectedKind,
    startTime,
    endTime,
    entry,
    stopLoss,
    takeProfit,
  };
}

interface RawDrawingRow {
  id: string;
  symbol: string;
  source_tf: string;
  kind: string;
  color: string;
  label: string;
  locked: number;
  visibility: string;
  payload_json: string;
  created_at: number;
  updated_at: number;
}

export function createDrawingsStore(db: DatabaseSync) {
  const listStmt = db.prepare(`
    SELECT id, symbol, source_tf, kind, color, label, locked, visibility, payload_json, created_at, updated_at
    FROM manual_drawings
    WHERE symbol = ?
    ORDER BY created_at ASC, id ASC
  `);

  const findByIdStmt = db.prepare(`
    SELECT id, symbol, source_tf, kind, color, label, locked, visibility, payload_json, created_at, updated_at
    FROM manual_drawings
    WHERE id = ?
  `);

  const countSymbolStmt = db.prepare(`
    SELECT COUNT(*) AS cnt FROM manual_drawings WHERE symbol = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO manual_drawings (
      id, symbol, source_tf, kind, color, label, locked, visibility, payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      symbol = excluded.symbol,
      source_tf = excluded.source_tf,
      kind = excluded.kind,
      color = excluded.color,
      label = excluded.label,
      locked = excluded.locked,
      visibility = excluded.visibility,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);

  const deleteByIdStmt = db.prepare(`DELETE FROM manual_drawings WHERE id = ?`);
  const deleteBySymbolStmt = db.prepare(
    `DELETE FROM manual_drawings WHERE symbol = ?`
  );

  const rowToDrawing = (row: RawDrawingRow): ManualDrawing | null => {
    if (!isTimeframe(row.source_tf)) return null;
    if (!VALID_KINDS.has(row.kind as ManualDrawingKind)) return null;
    const kind = row.kind as ManualDrawingKind;
    const visibility: ManualDrawingVisibility =
      row.visibility === "downward" ? "downward" : "all";
    try {
      const payload = validatePayload(kind, JSON.parse(row.payload_json));
      return {
        id: row.id,
        symbol: row.symbol,
        sourceTf: row.source_tf,
        kind,
        color: HEX_COLOR_RE.test(row.color) ? row.color : "#2962ff",
        label: row.label,
        locked: Boolean(row.locked),
        visibility,
        payload,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    } catch {
      return null;
    }
  };

  const parseDrawingBody = (
    rawInput: unknown,
    forcedId?: string
  ): Omit<ManualDrawing, "createdAt" | "updatedAt"> => {
    if (typeof rawInput !== "object" || rawInput === null) {
      throw new DrawingValidationError("Invalid request body");
    }
    const b = rawInput as Record<string, unknown>;
    const rawId = forcedId ?? b["id"];
    const id =
      typeof rawId === "string" && rawId.trim().length > 0
        ? rawId.trim().slice(0, 128)
        : "";
    const symbol =
      typeof b["symbol"] === "string" ? b["symbol"].trim().toUpperCase() : "";
    const sourceTf = typeof b["sourceTf"] === "string" ? b["sourceTf"] : "";
    const kind = typeof b["kind"] === "string" ? b["kind"] : "";
    const color =
      typeof b["color"] === "string" ? b["color"].trim() : "#2962ff";
    const label =
      typeof b["label"] === "string" ? b["label"].trim().slice(0, 120) : "";
    const locked = typeof b["locked"] === "boolean" ? b["locked"] : false;
    const visibility: ManualDrawingVisibility =
      b["visibility"] === "downward"
        ? "downward"
        : b["visibility"] === "all" || b["visibility"] === undefined
          ? "all"
          : (() => {
              throw new DrawingValidationError("Invalid visibility");
            })();

    if (!id) throw new DrawingValidationError("Missing drawing id");
    if (!SYMBOL_RE.test(symbol)) {
      throw new DrawingValidationError("Invalid symbol");
    }
    if (!isTimeframe(sourceTf)) {
      throw new DrawingValidationError("Invalid sourceTf");
    }
    if (!VALID_KINDS.has(kind as ManualDrawingKind)) {
      throw new DrawingValidationError("Invalid drawing kind");
    }
    if (!HEX_COLOR_RE.test(color)) {
      throw new DrawingValidationError("Invalid hex color");
    }

    const validKind = kind as ManualDrawingKind;
    const payload = validatePayload(validKind, b["payload"]);

    return {
      id,
      symbol,
      sourceTf,
      kind: validKind,
      color,
      label,
      locked,
      visibility,
      payload,
    };
  };

  return {
    listDrawings(symbol: string): ManualDrawing[] {
      const rows = listStmt.all(symbol) as unknown as RawDrawingRow[];
      const out: ManualDrawing[] = [];
      for (const r of rows) {
        const mapped = rowToDrawing(r);
        if (mapped) out.push(mapped);
      }
      return out;
    },

    upsertDrawing(rawInput: unknown, nowMs: number): ManualDrawing {
      const parsed = parseDrawingBody(rawInput);
      const existing = findByIdStmt.get(parsed.id) as
        | RawDrawingRow
        | undefined;
      if (!existing) {
        const countRow = countSymbolStmt.get(parsed.symbol) as
          | { cnt: number }
          | undefined;
        if ((countRow?.cnt ?? 0) >= MAX_DRAWINGS_PER_SYMBOL) {
          throw new DrawingValidationError(
            `Maximum ${String(MAX_DRAWINGS_PER_SYMBOL)} drawings allowed per symbol`
          );
        }
      }

      const createdAt = existing ? existing.created_at : nowMs;
      const updatedAt = nowMs;
      upsertStmt.run(
        parsed.id,
        parsed.symbol,
        parsed.sourceTf,
        parsed.kind,
        parsed.color,
        parsed.label,
        parsed.locked ? 1 : 0,
        parsed.visibility,
        JSON.stringify(parsed.payload),
        createdAt,
        updatedAt
      );

      return {
        ...parsed,
        createdAt,
        updatedAt,
      };
    },

    updateDrawing(id: string, rawInput: unknown, nowMs: number): ManualDrawing {
      const existing = findByIdStmt.get(id) as RawDrawingRow | undefined;
      if (!existing) {
        throw new DrawingValidationError("Drawing not found", 404);
      }
      const parsed = parseDrawingBody(rawInput, id);
      const createdAt = existing.created_at;
      const updatedAt = nowMs;

      upsertStmt.run(
        parsed.id,
        parsed.symbol,
        parsed.sourceTf,
        parsed.kind,
        parsed.color,
        parsed.label,
        parsed.locked ? 1 : 0,
        parsed.visibility,
        JSON.stringify(parsed.payload),
        createdAt,
        updatedAt
      );

      return {
        ...parsed,
        createdAt,
        updatedAt,
      };
    },

    deleteDrawing(id: string): boolean {
      const info = deleteByIdStmt.run(id);
      return Number(info.changes) > 0;
    },

    deleteDrawingsBySymbol(symbol: string): number {
      const info = deleteBySymbolStmt.run(symbol);
      return Number(info.changes);
    },
  };
}
