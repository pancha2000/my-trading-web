import type { DatabaseSync } from "node:sqlite";
import {
  isTimeframe,
  type PinnedDirection,
  type PinnedItem,
  type PinnedItemKind,
  type PinnedItemPayload,
} from "@trading-app/engine";

const SYMBOL_RE = /^[A-Z0-9_]{2,24}$/;
const MAX_PINS_PER_SYMBOL = 100;
const VALID_KINDS = new Set<PinnedItemKind>([
  "sr",
  "trendline",
  "ob",
  "fvg",
  "vp",
]);
const VALID_DIRS = new Set<PinnedDirection>(["bullish", "bearish", "neutral"]);

export class PinValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function validatePayload(raw: unknown): PinnedItemPayload {
  if (typeof raw !== "object" || raw === null) {
    throw new PinValidationError("Invalid pin payload");
  }
  const p = raw as Record<string, unknown>;
  if (p["shape"] === "band") {
    const low = p["low"];
    const high = p["high"];
    const mid = p["mid"];
    const startTime = p["startTime"];
    const formedAt = p["formedAt"];
    if (
      !isFiniteNum(low) ||
      !isFiniteNum(high) ||
      !isFiniteNum(mid) ||
      !isFiniteNum(startTime) ||
      !isFiniteNum(formedAt) ||
      low > high
    ) {
      throw new PinValidationError("Invalid band payload bounds");
    }
    return { shape: "band", low, high, mid, startTime, formedAt };
  }

  if (p["shape"] === "trendline") {
    const side = p["side"];
    const startTime = p["startTime"];
    const startPrice = p["startPrice"];
    const anchorTime = p["anchorTime"];
    const anchorPrice = p["anchorPrice"];
    const slopePerSec = p["slopePerSec"];
    const formedAt = p["formedAt"];
    if (
      (side !== "support" && side !== "resistance") ||
      !isFiniteNum(startTime) ||
      !isFiniteNum(startPrice) ||
      !isFiniteNum(anchorTime) ||
      !isFiniteNum(anchorPrice) ||
      !isFiniteNum(slopePerSec) ||
      !isFiniteNum(formedAt)
    ) {
      throw new PinValidationError("Invalid trendline payload fields");
    }
    return {
      shape: "trendline",
      side,
      startTime,
      startPrice,
      anchorTime,
      anchorPrice,
      slopePerSec,
      formedAt,
    };
  }

  if (p["shape"] === "line") {
    const price = p["price"];
    const startTime = p["startTime"];
    const formedAt = p["formedAt"];
    if (!isFiniteNum(price) || !isFiniteNum(startTime) || !isFiniteNum(formedAt)) {
      throw new PinValidationError("Invalid line payload fields");
    }
    return { shape: "line", price, startTime, formedAt };
  }

  throw new PinValidationError("Unsupported pin payload shape");
}

interface RawPinRow {
  id: string;
  symbol: string;
  source_tf: string;
  kind: string;
  label: string;
  direction: string | null;
  payload_json: string;
  created_at: number;
  updated_at: number;
}

export function createPinsStore(db: DatabaseSync) {
  const listStmt = db.prepare(`
    SELECT id, symbol, source_tf, kind, label, direction, payload_json, created_at, updated_at
    FROM pinned_items
    WHERE symbol = ?
    ORDER BY created_at DESC, id ASC
  `);

  const countSymbolStmt = db.prepare(`
    SELECT COUNT(*) AS cnt FROM pinned_items WHERE symbol = ?
  `);

  const findByIdStmt = db.prepare(`
    SELECT id, created_at FROM pinned_items WHERE id = ?
  `);

  const upsertStmt = db.prepare(`
    INSERT INTO pinned_items (
      id, symbol, source_tf, kind, label, direction, payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      symbol = excluded.symbol,
      source_tf = excluded.source_tf,
      kind = excluded.kind,
      label = excluded.label,
      direction = excluded.direction,
      payload_json = excluded.payload_json,
      updated_at = excluded.updated_at
  `);

  const deleteByIdStmt = db.prepare(`DELETE FROM pinned_items WHERE id = ?`);
  const deleteBySymbolStmt = db.prepare(
    `DELETE FROM pinned_items WHERE symbol = ?`
  );

  const rowToPin = (row: RawPinRow): PinnedItem | null => {
    if (!isTimeframe(row.source_tf)) return null;
    if (!VALID_KINDS.has(row.kind as PinnedItemKind)) return null;
    const dir: PinnedDirection = VALID_DIRS.has(row.direction as PinnedDirection)
      ? (row.direction as PinnedDirection)
      : "neutral";
    try {
      const payload = validatePayload(JSON.parse(row.payload_json));
      return {
        id: row.id,
        symbol: row.symbol,
        sourceTf: row.source_tf,
        kind: row.kind as PinnedItemKind,
        label: row.label,
        direction: dir,
        payload,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    } catch {
      return null;
    }
  };

  return {
    listPins(symbol: string): PinnedItem[] {
      const rows = listStmt.all(symbol) as unknown as RawPinRow[];
      const out: PinnedItem[] = [];
      for (const r of rows) {
        const mapped = rowToPin(r);
        if (mapped) out.push(mapped);
      }
      return out;
    },

    upsertPin(rawInput: unknown, nowMs: number): PinnedItem {
      if (typeof rawInput !== "object" || rawInput === null) {
        throw new PinValidationError("Invalid request body");
      }
      const b = rawInput as Record<string, unknown>;
      const id =
        typeof b["id"] === "string" && b["id"].trim().length > 0
          ? b["id"].trim().slice(0, 128)
          : "";
      const symbol =
        typeof b["symbol"] === "string" ? b["symbol"].trim().toUpperCase() : "";
      const sourceTf = typeof b["sourceTf"] === "string" ? b["sourceTf"] : "";
      const kind = typeof b["kind"] === "string" ? b["kind"] : "";
      const label =
        typeof b["label"] === "string" && b["label"].trim().length > 0
          ? b["label"].trim().slice(0, 120)
          : "";
      const direction: PinnedDirection =
        typeof b["direction"] === "string" &&
        VALID_DIRS.has(b["direction"] as PinnedDirection)
          ? (b["direction"] as PinnedDirection)
          : "neutral";

      if (!id) throw new PinValidationError("Missing pin id");
      if (!SYMBOL_RE.test(symbol)) {
        throw new PinValidationError("Invalid symbol");
      }
      if (!isTimeframe(sourceTf)) {
        throw new PinValidationError("Invalid sourceTf");
      }
      if (!VALID_KINDS.has(kind as PinnedItemKind)) {
        throw new PinValidationError("Invalid kind");
      }
      if (!label) throw new PinValidationError("Missing label");

      const payload = validatePayload(b["payload"]);
      const existing = findByIdStmt.get(id) as
        | { id: string; created_at: number }
        | undefined;
      if (!existing) {
        const countRow = countSymbolStmt.get(symbol) as
          | { cnt: number }
          | undefined;
        if ((countRow?.cnt ?? 0) >= MAX_PINS_PER_SYMBOL) {
          throw new PinValidationError(
            `Maximum ${String(MAX_PINS_PER_SYMBOL)} pinned items allowed per symbol`,
            400
          );
        }
      }

      const createdAt = existing ? existing.created_at : nowMs;
      const updatedAt = nowMs;
      upsertStmt.run(
        id,
        symbol,
        sourceTf,
        kind,
        label,
        direction,
        JSON.stringify(payload),
        createdAt,
        updatedAt
      );

      return {
        id,
        symbol,
        sourceTf,
        kind: kind as PinnedItemKind,
        label,
        direction,
        payload,
        createdAt,
        updatedAt,
      };
    },

    deletePin(id: string): boolean {
      const info = deleteByIdStmt.run(id);
      return Number(info.changes) > 0;
    },

    deletePins(symbol: string, ids?: readonly string[]): number {
      if (ids && ids.length > 0) {
        let deleted = 0;
        for (const id of ids) {
          const info = deleteByIdStmt.run(id);
          deleted += Number(info.changes);
        }
        return deleted;
      }
      const info = deleteBySymbolStmt.run(symbol);
      return Number(info.changes);
    },
  };
}
