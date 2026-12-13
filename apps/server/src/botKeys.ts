import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const MAX_ACTIVE_KEYS = 20;

export interface BotApiKeyMetadata {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly createdAt: number;
  readonly lastUsedAt: number | null;
  readonly revokedAt: number | null;
}

export class BotKeyValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex");
}

interface RawKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

export function createBotKeysStore(db: DatabaseSync) {
  const listStmt = db.prepare(`
    SELECT id, name, key_prefix, created_at, last_used_at, revoked_at
    FROM bot_api_keys
    ORDER BY created_at DESC, id ASC
  `);

  const activeCountStmt = db.prepare(`
    SELECT COUNT(*) AS cnt FROM bot_api_keys WHERE revoked_at IS NULL
  `);

  const insertStmt = db.prepare(`
    INSERT INTO bot_api_keys (
      id, name, key_prefix, key_hash, created_at, last_used_at, revoked_at
    ) VALUES (?, ?, ?, ?, ?, NULL, NULL)
  `);

  const revokeStmt = db.prepare(`
    UPDATE bot_api_keys
    SET revoked_at = ?
    WHERE id = ? AND revoked_at IS NULL
  `);

  const findByHashStmt = db.prepare(`
    SELECT id, revoked_at
    FROM bot_api_keys
    WHERE key_hash = ?
  `);

  const touchUsedStmt = db.prepare(`
    UPDATE bot_api_keys SET last_used_at = ? WHERE id = ?
  `);

  return {
    listKeys(): BotApiKeyMetadata[] {
      const rows = listStmt.all() as unknown as RawKeyRow[];
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        keyPrefix: r.key_prefix,
        createdAt: r.created_at,
        lastUsedAt: r.last_used_at,
        revokedAt: r.revoked_at,
      }));
    },

    hasActiveKeys(): boolean {
      const row = activeCountStmt.get() as { cnt: number } | undefined;
      return (row?.cnt ?? 0) > 0;
    },

    createKey(
      rawName: unknown,
      nowMs: number
    ): { readonly key: BotApiKeyMetadata; readonly plainKey: string } {
      const name =
        typeof rawName === "string" && rawName.trim().length > 0
          ? rawName.trim().slice(0, 64)
          : "";
      if (!name) {
        throw new BotKeyValidationError("Missing API key name");
      }

      const cntRow = activeCountStmt.get() as { cnt: number } | undefined;
      if ((cntRow?.cnt ?? 0) >= MAX_ACTIVE_KEYS) {
        throw new BotKeyValidationError(
          `Maximum ${String(MAX_ACTIVE_KEYS)} active bot API keys allowed`
        );
      }

      const plainKey = `trb_${crypto.randomBytes(24).toString("hex")}`;
      const keyHash = sha256Hex(plainKey);
      const keyPrefix = `${plainKey.slice(0, 10)}…`;
      const id = `key:${String(nowMs)}:${crypto.randomBytes(4).toString("hex")}`;

      insertStmt.run(id, name, keyPrefix, keyHash, nowMs);

      return {
        key: {
          id,
          name,
          keyPrefix,
          createdAt: nowMs,
          lastUsedAt: null,
          revokedAt: null,
        },
        plainKey,
      };
    },

    revokeKey(id: string, nowMs: number): boolean {
      const info = revokeStmt.run(nowMs, id);
      return Number(info.changes) > 0;
    },

    verifyPlainKey(candidate: string, nowMs: number): boolean {
      if (!candidate || !candidate.startsWith("trb_")) return false;
      const hash = sha256Hex(candidate);
      const row = findByHashStmt.get(hash) as
        | { id: string; revoked_at: number | null }
        | undefined;
      if (!row || row.revoked_at !== null) return false;
      touchUsedStmt.run(nowMs, row.id);
      return true;
    },
  };
}
