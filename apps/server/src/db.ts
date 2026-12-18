import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

const require = createRequire(import.meta.url);
// Built-in node:sqlite is still experimental in Node 22 (requires >=22.13, emits a startup warning).
const { DatabaseSync } = require("node:sqlite") as {
  readonly DatabaseSync: typeof DatabaseSyncType;
};

export function resolveDbPath(explicitPath?: string): string {
  if (explicitPath && explicitPath.trim().length > 0) {
    return explicitPath.trim();
  }
  const envPath = process.env["DB_PATH"];
  if (envPath && envPath.trim().length > 0) {
    return envPath.trim();
  }
  if (process.env["VITEST"] || process.env["NODE_ENV"] === "test") {
    return ":memory:";
  }
  return path.resolve(process.cwd(), "data/trading-app.sqlite");
}

export function createAppDatabase(explicitPath?: string): DatabaseSyncType {
  const dbPath = resolveDbPath(explicitPath);
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS pinned_items (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      source_tf TEXT NOT NULL,
      kind TEXT NOT NULL,
      label TEXT NOT NULL,
      direction TEXT,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pinned_symbol
      ON pinned_items (symbol, source_tf);

    CREATE TABLE IF NOT EXISTS daily_btc_bias (
      day_key TEXT PRIMARY KEY,
      bias TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS paper_trades (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      timeframe TEXT NOT NULL,
      source TEXT NOT NULL,
      direction TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS manual_drawings (
      id TEXT PRIMARY KEY,
      symbol TEXT NOT NULL,
      source_tf TEXT NOT NULL,
      kind TEXT NOT NULL,
      color TEXT NOT NULL,
      label TEXT NOT NULL,
      locked INTEGER NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'all',
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_drawings_symbol
      ON manual_drawings (symbol);

    CREATE TABLE IF NOT EXISTS bot_api_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS bot_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupe_key TEXT UNIQUE NOT NULL,
      event_type TEXT NOT NULL,
      symbol TEXT NOT NULL,
      severity TEXT NOT NULL,
      text_message TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bot_events_created
      ON bot_events (created_at DESC);

    CREATE TABLE IF NOT EXISTS app_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    INSERT OR IGNORE INTO app_meta (key, value)
      VALUES ('owner_token_version', '1');

    CREATE TABLE IF NOT EXISTS derivatives_series (
      symbol TEXT NOT NULL,
      metric TEXT NOT NULL,
      period TEXT NOT NULL,
      ts_sec INTEGER NOT NULL,
      v1 REAL NOT NULL,
      v2 REAL,
      v3 REAL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (symbol, metric, period, ts_sec)
    );

    CREATE INDEX IF NOT EXISTS idx_derivatives_series_lookup
      ON derivatives_series (symbol, metric, period, ts_sec);
  `);

  return db;
}
