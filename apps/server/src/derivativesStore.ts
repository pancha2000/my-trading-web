import type { DatabaseSync } from "node:sqlite";
import type {
  HistoricalFundingRate,
  HistoricalOpenInterestPoint,
} from "@trading-app/engine";
import type { LongShortRatioPoint } from "./binance.js";

export type DerivativesMetricKey =
  | "funding"
  | "open_interest"
  | "global_ls_ratio"
  | "top_ls_ratio";

export interface DerivativesQueryRange {
  readonly startSec?: number;
  readonly endSec?: number;
  readonly limit?: number;
}

export interface DerivativesSeriesCoverage {
  readonly count: number;
  readonly minTsSec: number | null;
  readonly maxTsSec: number | null;
  readonly lastUpdatedAtMs: number | null;
}

interface RawSeriesRow {
  readonly ts_sec: number;
  readonly v1: number;
  readonly v2: number | null;
  readonly v3: number | null;
}

interface CoverageRow {
  readonly cnt: number;
  readonly min_ts: number | null;
  readonly max_ts: number | null;
  readonly max_updated: number | null;
}

export function createDerivativesStore(db: DatabaseSync) {
  const upsertStmt = db.prepare(`
    INSERT INTO derivatives_series (symbol, metric, period, ts_sec, v1, v2, v3, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, metric, period, ts_sec) DO UPDATE SET
      v1 = excluded.v1,
      v2 = excluded.v2,
      v3 = excluded.v3,
      updated_at = excluded.updated_at
  `);

  const coverageStmt = db.prepare(`
    SELECT
      COUNT(*) AS cnt,
      MIN(ts_sec) AS min_ts,
      MAX(ts_sec) AS max_ts,
      MAX(updated_at) AS max_updated
    FROM derivatives_series
    WHERE symbol = ? AND metric = ? AND period = ?
  `);

  const upsertRows = (
    symbol: string,
    metric: DerivativesMetricKey,
    period: string,
    rows: readonly { tsSec: number; v1: number; v2: number | null; v3: number | null }[],
    nowMs = Date.now()
  ): number => {
    if (rows.length === 0) return 0;
    const upper = symbol.trim().toUpperCase();
    db.exec("BEGIN");
    try {
      for (const r of rows) {
        if (!Number.isFinite(r.tsSec) || !Number.isFinite(r.v1)) continue;
        upsertStmt.run(
          upper,
          metric,
          period,
          Math.floor(r.tsSec),
          r.v1,
          r.v2,
          r.v3,
          nowMs
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    return rows.length;
  };

  const queryRaw = (
    symbol: string,
    metric: DerivativesMetricKey,
    period: string,
    range: DerivativesQueryRange = {}
  ): RawSeriesRow[] => {
    const upper = symbol.trim().toUpperCase();
    const clauses = ["symbol = ?", "metric = ?", "period = ?"];
    const params: (string | number)[] = [upper, metric, period];
    if (range.startSec !== undefined && Number.isFinite(range.startSec)) {
      clauses.push("ts_sec >= ?");
      params.push(Math.floor(range.startSec));
    }
    if (range.endSec !== undefined && Number.isFinite(range.endSec)) {
      clauses.push("ts_sec <= ?");
      params.push(Math.floor(range.endSec));
    }
    const whereSql = clauses.join(" AND ");
    const limitVal =
      range.limit !== undefined && Number.isFinite(range.limit) && range.limit > 0
        ? Math.min(20_000, Math.floor(range.limit))
        : 0;
    if (limitVal > 0) {
      // Take latest N points up to endSec, then return chronological ascending
      const stmt = db.prepare(`
        SELECT ts_sec, v1, v2, v3
        FROM (
          SELECT ts_sec, v1, v2, v3
          FROM derivatives_series
          WHERE ${whereSql}
          ORDER BY ts_sec DESC
          LIMIT ?
        )
        ORDER BY ts_sec ASC
      `);
      return stmt.all(...params, limitVal) as unknown as RawSeriesRow[];
    }
    const stmt = db.prepare(`
      SELECT ts_sec, v1, v2, v3
      FROM derivatives_series
      WHERE ${whereSql}
      ORDER BY ts_sec ASC
    `);
    return stmt.all(...params) as unknown as RawSeriesRow[];
  };

  return {
    getCoverage(
      symbol: string,
      metric: DerivativesMetricKey,
      period: string
    ): DerivativesSeriesCoverage {
      const row = coverageStmt.get(
        symbol.trim().toUpperCase(),
        metric,
        period
      ) as unknown as CoverageRow | undefined;
      return {
        count: row?.cnt ?? 0,
        minTsSec: row?.min_ts ?? null,
        maxTsSec: row?.max_ts ?? null,
        lastUpdatedAtMs: row?.max_updated ?? null,
      };
    },

    upsertFundingRates(
      symbol: string,
      rates: readonly HistoricalFundingRate[],
      nowMs = Date.now()
    ): number {
      return upsertRows(
        symbol,
        "funding",
        "8h",
        rates.map((r) => ({
          tsSec: r.fundingTime,
          v1: r.fundingRate,
          v2: null,
          v3: null,
        })),
        nowMs
      );
    },

    queryFundingRates(
      symbol: string,
      range: DerivativesQueryRange = {}
    ): HistoricalFundingRate[] {
      return queryRaw(symbol, "funding", "8h", range).map((r) => ({
        fundingTime: r.ts_sec,
        fundingRate: r.v1,
      }));
    },

    upsertOpenInterest(
      symbol: string,
      period: string,
      points: readonly HistoricalOpenInterestPoint[],
      nowMs = Date.now()
    ): number {
      return upsertRows(
        symbol,
        "open_interest",
        period,
        points.map((p) => ({
          tsSec: p.time,
          v1: p.sumOpenInterest,
          v2: p.sumOpenInterestValue ?? null,
          v3: null,
        })),
        nowMs
      );
    },

    queryOpenInterest(
      symbol: string,
      period: string,
      range: DerivativesQueryRange = {}
    ): HistoricalOpenInterestPoint[] {
      return queryRaw(symbol, "open_interest", period, range).map((r) => ({
        time: r.ts_sec,
        sumOpenInterest: r.v1,
        ...(r.v2 !== null ? { sumOpenInterestValue: r.v2 } : {}),
      }));
    },

    upsertLongShortRatio(
      symbol: string,
      metric: "global_ls_ratio" | "top_ls_ratio",
      period: string,
      points: readonly LongShortRatioPoint[],
      nowMs = Date.now()
    ): number {
      return upsertRows(
        symbol,
        metric,
        period,
        points.map((p) => ({
          tsSec: p.time,
          v1: p.longShortRatio,
          v2: p.longAccount,
          v3: p.shortAccount,
        })),
        nowMs
      );
    },

    queryLongShortRatio(
      symbol: string,
      metric: "global_ls_ratio" | "top_ls_ratio",
      period: string,
      range: DerivativesQueryRange = {}
    ): LongShortRatioPoint[] {
      return queryRaw(symbol, metric, period, range).map((r) => ({
        time: r.ts_sec,
        longShortRatio: r.v1,
        longAccount: r.v2 ?? 0,
        shortAccount: r.v3 ?? 0,
      }));
    },
  };
}
