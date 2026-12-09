import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import {
  TIMEFRAME_SECONDS,
  computeDailyBtcBias,
  type Candle,
  type DailyBtcBiasResult,
  type Timeframe,
} from "@trading-app/engine";

export type ExtendedTimeframe = Timeframe | "1w" | "1M";

export type FetchSeriesFn = (
  symbol: string,
  interval: ExtendedTimeframe,
  limit: number,
  forceRefresh?: boolean
) => Promise<Candle[]>;

export interface DailyBtcBiasResponse {
  readonly today: DailyBtcBiasResult;
  readonly history: readonly DailyBtcBiasResult[];
}

const STEP_SECONDS: Record<ExtendedTimeframe, number> = {
  ...TIMEFRAME_SECONDS,
  "1w": 604_800,
  "1M": 2_592_000,
};

function filterClosedBars(
  candles: readonly Candle[],
  interval: ExtendedTimeframe,
  nowMs: number
): Candle[] {
  if (candles.length <= 1) return [...candles];
  const nowSec = Math.floor(nowMs / 1000);
  const step = STEP_SECONDS[interval];
  const last = candles[candles.length - 1];
  if (last && last.time + step > nowSec) {
    return candles.slice(0, candles.length - 1);
  }
  return [...candles];
}

function getUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function listRecentHistory(
  db: DatabaseSyncType,
  limit = 7
): DailyBtcBiasResult[] {
  const rows = db
    .prepare(
      `SELECT summary_json FROM daily_btc_bias ORDER BY day_key DESC LIMIT ?`
    )
    .all(limit) as { summary_json: string }[];

  const out: DailyBtcBiasResult[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.summary_json) as DailyBtcBiasResult);
    } catch {
      // Ignore malformed legacy rows
    }
  }
  return out;
}

/**
 * Retrieves today's UTC Daily BTC Bias from SQLite or computes and persists it cleanly.
 */
export async function getOrComputeDailyBtcBias(
  db: DatabaseSyncType,
  fetchSeries: FetchSeriesFn,
  options: { readonly forceRefresh?: boolean; readonly nowMs?: number } = {}
): Promise<DailyBtcBiasResponse> {
  const nowMs = options.nowMs ?? Date.now();
  const dayKey = getUtcDayKey(nowMs);

  if (!options.forceRefresh) {
    const existing = db
      .prepare(`SELECT summary_json FROM daily_btc_bias WHERE day_key = ?`)
      .get(dayKey) as { summary_json: string } | undefined;
    if (existing) {
      try {
        const parsed = JSON.parse(existing.summary_json) as DailyBtcBiasResult;
        return {
          today: parsed,
          history: listRecentHistory(db, 7),
        };
      } catch {
        // Recompute on corrupt JSON
      }
    }
  }

  const force = Boolean(options.forceRefresh);
  const [d1Raw, h4Raw, w1Raw, m1Raw] = await Promise.all([
    fetchSeries("BTCUSDT", "1d", 250, force),
    fetchSeries("BTCUSDT", "4h", 250, force),
    fetchSeries("BTCUSDT", "1w", 60, force).catch(() => []),
    fetchSeries("BTCUSDT", "1M", 24, force).catch(() => []),
  ]);

  const d1Candles = filterClosedBars(d1Raw, "1d", nowMs);
  const h4Candles = filterClosedBars(h4Raw, "4h", nowMs);
  const w1Candles = filterClosedBars(w1Raw, "1w", nowMs);
  const m1Candles = filterClosedBars(m1Raw, "1M", nowMs);

  const today = computeDailyBtcBias({
    d1Candles,
    h4Candles,
    w1Candles,
    m1Candles,
    nowMs,
  });

  db.prepare(
    `
    INSERT INTO daily_btc_bias (day_key, bias, summary_json, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(day_key) DO UPDATE SET
      bias = excluded.bias,
      summary_json = excluded.summary_json,
      created_at = excluded.created_at
    `
  ).run(today.dayKey, today.bias, JSON.stringify(today), nowMs);

  return {
    today,
    history: listRecentHistory(db, 7),
  };
}

/**
 * Starts a lightweight 5-minute interval that computes the new day's BTC bias after 00:05 UTC.
 */
export function startDailyBtcBiasScheduler(
  db: DatabaseSyncType,
  fetchSeries: FetchSeriesFn,
  now: () => number = () => Date.now()
): () => void {
  const check = async () => {
    const nowMs = now();
    const utcDate = new Date(nowMs);
    const minutesIntoUtcDay = utcDate.getUTCHours() * 60 + utcDate.getUTCMinutes();
    if (minutesIntoUtcDay < 5) return;

    const dayKey = getUtcDayKey(nowMs);
    const existing = db
      .prepare(`SELECT 1 FROM daily_btc_bias WHERE day_key = ?`)
      .get(dayKey);
    if (existing) return;

    try {
      await getOrComputeDailyBtcBias(db, fetchSeries, { nowMs });
    } catch {
      // Non-fatal: retries on next interval or on user request
    }
  };

  void check();
  const handle = setInterval(() => {
    void check();
  }, 5 * 60_000);
  handle.unref();

  return () => {
    clearInterval(handle);
  };
}
