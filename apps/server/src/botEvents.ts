import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface BotEventRecord {
  readonly id: number;
  readonly dedupeKey: string;
  readonly eventType: string;
  readonly symbol: string;
  readonly severity: "info" | "warn" | "danger";
  readonly textMessage: string;
  readonly payload: unknown;
  readonly createdAt: number;
}

export interface PublishBotEventInput {
  readonly dedupeKey: string;
  readonly eventType: "signal" | "trade_update" | "daily_bias" | "alert";
  readonly symbol: string;
  readonly severity: "info" | "warn" | "danger";
  readonly textMessage: string;
  readonly payload: unknown;
}

interface RawEventRow {
  id: number;
  dedupe_key: string;
  event_type: string;
  symbol: string;
  severity: string;
  text_message: string;
  payload_json: string;
  created_at: number;
}

export interface BotEventServiceDeps {
  readonly webhookUrl?: string;
  readonly webhookSecret?: string;
  readonly maxDailySignals?: number;
  readonly symbolDirectionCooldownHours?: number;
  readonly fetcher?: (
    url: string,
    init?: RequestInit
  ) => Promise<{ ok: boolean; status: number }>;
  readonly now?: () => number;
}

export function createBotEventService(
  db: DatabaseSync,
  deps: BotEventServiceDeps = {}
) {
  const now = deps.now ?? (() => Date.now());
  const webhookUrl = (
    deps.webhookUrl ??
    process.env["BOT_WEBHOOK_URL"] ??
    ""
  ).trim();
  const webhookSecret = (
    deps.webhookSecret ??
    process.env["BOT_WEBHOOK_SECRET"] ??
    ""
  ).trim();
  const envMax = Number(process.env["MAX_DAILY_SIGNALS"]);
  const maxDailySignals = Math.max(
    0,
    Math.min(
      20,
      Number.isFinite(deps.maxDailySignals)
        ? Math.floor(deps.maxDailySignals as number)
        : Number.isFinite(envMax)
          ? Math.floor(envMax)
          : 4
    )
  );
  const envCooldownHours = Number(
    process.env["ALERT_SYMBOL_DIRECTION_COOLDOWN_HOURS"]
  );
  const symbolDirectionCooldownHours = Math.max(
    0,
    Number.isFinite(deps.symbolDirectionCooldownHours)
      ? (deps.symbolDirectionCooldownHours as number)
      : Number.isFinite(envCooldownHours)
        ? envCooldownHours
        : 24
  );
  const symbolDirectionCooldownMs = symbolDirectionCooldownHours * 3600_000;

  const insertIgnoreStmt = db.prepare(`
    INSERT OR IGNORE INTO bot_events (
      dedupe_key, event_type, symbol, severity, text_message, payload_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const findByDedupeStmt = db.prepare(`
    SELECT id, dedupe_key, event_type, symbol, severity, text_message, payload_json, created_at
    FROM bot_events
    WHERE dedupe_key = ?
  `);

  const listAfterStmt = db.prepare(`
    SELECT id, dedupe_key, event_type, symbol, severity, text_message, payload_json, created_at
    FROM bot_events
    WHERE id > ?
    ORDER BY id ASC
    LIMIT ?
  `);

  const maxIdStmt = db.prepare(`SELECT COALESCE(MAX(id), 0) AS maxId FROM bot_events`);

  const countDailyStmt = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM bot_events
    WHERE event_type = 'signal' AND created_at >= ? AND created_at < ?
  `);

  const recentSymbolSignalsStmt = db.prepare(`
    SELECT dedupe_key, payload_json
    FROM bot_events
    WHERE event_type IN ('signal', 'trade_signal') AND symbol = ? AND created_at >= ?
    ORDER BY id DESC
  `);

  const pruneAgeStmt = db.prepare(`DELETE FROM bot_events WHERE created_at < ?`);
  const pruneExcessStmt = db.prepare(`
    DELETE FROM bot_events
    WHERE id NOT IN (SELECT id FROM bot_events ORDER BY id DESC LIMIT 500)
  `);

  const rowToEvent = (row: RawEventRow): BotEventRecord => {
    let payload: unknown = null;
    try {
      payload = JSON.parse(row.payload_json) as unknown;
    } catch {
      payload = null;
    }
    const severity: "info" | "warn" | "danger" =
      row.severity === "danger"
        ? "danger"
        : row.severity === "warn"
          ? "warn"
          : "info";
    return {
      id: row.id,
      dedupeKey: row.dedupe_key,
      eventType: row.event_type,
      symbol: row.symbol,
      severity,
      textMessage: row.text_message,
      payload,
      createdAt: row.created_at,
    };
  };

  const pushWebhook = (event: BotEventRecord): void => {
    if (!webhookUrl) return;
    const body = JSON.stringify({ event });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (webhookSecret) {
      headers["x-bot-signature"] = crypto
        .createHmac("sha256", webhookSecret)
        .update(body)
        .digest("hex");
    }

    const doFetch = deps.fetcher
      ? deps.fetcher
      : (u: string, init?: RequestInit) => fetch(u, init);

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, 5000);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }

    void doFetch(webhookUrl, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    })
      .catch(() => undefined)
      .finally(() => {
        clearTimeout(timer);
      });
  };

  return {
    maxDailySignals,
    symbolDirectionCooldownMs,

    hasEventByDedupeKey(dedupeKey: string): boolean {
      const row = findByDedupeStmt.get(dedupeKey) as RawEventRow | undefined;
      return Boolean(row);
    },

    hasRecentSymbolDirectionSignal(
      symbol: string,
      direction: "long" | "short",
      overrideCooldownMs?: number
    ): boolean {
      const windowMs = overrideCooldownMs ?? symbolDirectionCooldownMs;
      if (!Number.isFinite(windowMs) || windowMs <= 0) return false;
      const cleanSymbol = symbol.trim().toUpperCase();
      const cutoffMs = now() - windowMs;
      const rows = recentSymbolSignalsStmt.all(cleanSymbol, cutoffMs) as {
        dedupe_key: string;
        payload_json: string;
      }[];
      const prefix = `signal:${cleanSymbol}:${direction}:`;
      for (const row of rows) {
        if (row.dedupe_key.startsWith(prefix)) {
          return true;
        }
        try {
          const parsed = JSON.parse(row.payload_json) as {
            direction?: unknown;
            entry?: { setup?: { direction?: unknown } };
            formatted?: { direction?: unknown };
          } | null;
          const dir =
            parsed?.entry?.setup?.direction ??
            parsed?.formatted?.direction ??
            parsed?.direction;
          if (dir === direction) {
            return true;
          }
        } catch {
          // Ignore unparseable legacy payloads
        }
      }
      return false;
    },

    publishEvent(input: PublishBotEventInput): BotEventRecord | null {
      const ts = now();
      const info = insertIgnoreStmt.run(
        input.dedupeKey,
        input.eventType,
        input.symbol,
        input.severity,
        input.textMessage,
        JSON.stringify(input.payload ?? null),
        ts
      );
      if (Number(info.changes) === 0) {
        return null;
      }

      // Prune > 7 days & keep <= 500 rows cleanly
      pruneAgeStmt.run(ts - 7 * 24 * 3600_000);
      pruneExcessStmt.run();

      const row = findByDedupeStmt.get(input.dedupeKey) as RawEventRow | undefined;
      if (!row) return null;
      const event = rowToEvent(row);
      pushWebhook(event);
      return event;
    },

    countDailySignals(dayKey: string): number {
      const dayStart = Date.parse(`${dayKey}T00:00:00.000Z`);
      if (!Number.isFinite(dayStart)) return 0;
      const dayEnd = dayStart + 24 * 3600_000;
      const row = countDailyStmt.get(dayStart, dayEnd) as
        | { cnt: number }
        | undefined;
      return row?.cnt ?? 0;
    },

    listEvents(options: { readonly afterId?: number; readonly limit?: number } = {}): {
      readonly events: BotEventRecord[];
      readonly latestId: number;
    } {
      const afterId = Math.max(0, Math.floor(options.afterId ?? 0));
      const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 20)));
      const rows = listAfterStmt.all(afterId, limit) as unknown as RawEventRow[];
      const events = rows.map(rowToEvent);
      const maxRow = maxIdStmt.get() as { maxId: number } | undefined;
      const latestId =
        events.length > 0
          ? (events[events.length - 1]?.id ?? maxRow?.maxId ?? afterId)
          : (maxRow?.maxId ?? afterId);
      return { events, latestId };
    },
  };
}
