import type {
  Candle,
  KillZoneKind,
  SessionKind,
  SessionLevel,
  SessionsResult,
  SessionSweep,
} from "./types.js";

export interface NyLocalTime {
  /** YYYYMMDD in America/New_York */
  readonly dayKey: number;
  /** Minutes elapsed since 00:00 in America/New_York [0, 1439] */
  readonly minuteOfDay: number;
}

/**
 * Pure time-zone projection function injected from Intl / Web Worker so the
 * core engine stays deterministic and environment-agnostic.
 */
export type NyTimeResolver = (utcSeconds: number) => NyLocalTime;

interface SessionDef {
  readonly kind: SessionKind;
  readonly label: string;
  readonly startMinUtc: number;
  readonly endMinUtc: number;
}

interface KillZoneDef {
  readonly kind: KillZoneKind;
  readonly label: string;
  readonly startMinNy: number;
  readonly endMinNy: number;
}

export const SESSION_DEFS: readonly SessionDef[] = [
  { kind: "asia", label: "Asia", startMinUtc: 0, endMinUtc: 8 * 60 },
  { kind: "london", label: "London", startMinUtc: 7 * 60, endMinUtc: 16 * 60 },
  {
    kind: "newYork",
    label: "New York",
    startMinUtc: 12 * 60,
    endMinUtc: 21 * 60,
  },
];

export const KILL_ZONE_DEFS: readonly KillZoneDef[] = [
  { kind: "londonKz", label: "London KZ", startMinNy: 2 * 60, endMinNy: 5 * 60 },
  { kind: "nyAmKz", label: "NY AM KZ", startMinNy: 7 * 60, endMinNy: 10 * 60 },
  {
    kind: "londonCloseKz",
    label: "London Close KZ",
    startMinNy: 10 * 60,
    endMinNy: 12 * 60,
  },
];

export const SESSION_LABELS: Readonly<Record<SessionKind, string>> = {
  asia: "Asia",
  london: "London",
  newYork: "New York",
};

export const KILL_ZONE_LABELS: Readonly<Record<KillZoneKind, string>> = {
  londonKz: "London KZ",
  nyAmKz: "NY AM KZ",
  londonCloseKz: "London Close KZ",
};

const SECONDS_PER_DAY = 86_400;

/**
 * Creates a DST-aware America/New_York time resolver backed by Intl.DateTimeFormat.
 * Uses `hourCycle: "h23"` so midnight formats as `00` (never `24`), and caches
 * results by floored minute so 10k-candle runs make minimal Intl calls.
 */
export function createIntlNyTimeResolver(): NyTimeResolver {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const cache = new Map<number, NyLocalTime>();

  return (utcSeconds: number): NyLocalTime => {
    const minuteBucket = Math.floor(utcSeconds / 60);
    const cached = cache.get(minuteBucket);
    if (cached !== undefined) return cached;

    const parts = formatter.formatToParts(new Date(utcSeconds * 1000));
    let year = 1970;
    let month = 1;
    let day = 1;
    let hour = 0;
    let minute = 0;
    for (const part of parts) {
      if (part.type === "year") year = Number(part.value);
      else if (part.type === "month") month = Number(part.value);
      else if (part.type === "day") day = Number(part.value);
      else if (part.type === "hour") hour = Number(part.value) % 24;
      else if (part.type === "minute") minute = Number(part.value);
    }

    const result: NyLocalTime = {
      dayKey: year * 10000 + month * 100 + day,
      minuteOfDay: hour * 60 + minute,
    };
    cache.set(minuteBucket, result);
    return result;
  };
}

let sharedNyResolver: NyTimeResolver | null = null;

/**
 * Checks causally whether a closed candle timestamp falls inside one of the
 * DST-aware New York kill zones (London 02-05 ET, NY AM 07-10 ET, London Close 10-12 ET).
 */
export function isTimestampInKillZone(
  utcSeconds: number,
  nyTimeResolver?: NyTimeResolver
): {
  readonly inKillZone: boolean;
  readonly kind: KillZoneKind | null;
  readonly label: string | null;
} {
  if (!Number.isFinite(utcSeconds) || utcSeconds <= 0) {
    return { inKillZone: false, kind: null, label: null };
  }
  const resolver =
    nyTimeResolver ?? (sharedNyResolver ??= createIntlNyTimeResolver());
  const ny = resolver(utcSeconds);
  for (const def of KILL_ZONE_DEFS) {
    if (ny.minuteOfDay >= def.startMinNy && ny.minuteOfDay < def.endMinNy) {
      return { inKillZone: true, kind: def.kind, label: def.label };
    }
  }
  return { inKillZone: false, kind: null, label: null };
}

function getUtcDayKey(utcDayStartSec: number): number {
  const d = new Date(utcDayStartSec * 1000);
  return (
    d.getUTCFullYear() * 10000 +
    (d.getUTCMonth() + 1) * 100 +
    d.getUTCDate()
  );
}

interface MutableSessionBand {
  readonly id: string;
  readonly kind: SessionKind;
  readonly dayKey: number;
  readonly startTime: number;
  endTime: number;
  readonly windowStartUtc: number;
  readonly windowEndUtc: number;
  high: number;
  low: number;
  readonly formedAt: number;
  closed: boolean;
  closedAt?: number;
}

interface MutableKillZoneBand {
  readonly id: string;
  readonly kind: KillZoneKind;
  readonly dayKey: number;
  readonly startTime: number;
  endTime: number;
  readonly formedAt: number;
  closed: boolean;
  closedAt?: number;
}

interface MutableSessionLevel {
  readonly id: string;
  readonly sessionKind: SessionKind;
  readonly dayKey: number;
  readonly side: "high" | "low";
  readonly price: number;
  readonly startTime: number;
  readonly formedAt: number;
  status: "active" | "swept" | "consumed";
  sweptAt?: number;
  consumedAt?: number;
}

/**
 * Detects UTC trading sessions (Asia, London, New York), DST-aware New York
 * kill zones, causal session high/low levels, and liquidity sweeps/consumptions.
 */
export function detectSessions(
  candles: readonly Candle[],
  nyTimeResolver: NyTimeResolver = createIntlNyTimeResolver()
): SessionsResult {
  if (candles.length === 0) {
    return { bands: [], killZones: [], levels: [], sweeps: [] };
  }

  const allBands: MutableSessionBand[] = [];
  const openBands: MutableSessionBand[] = [];
  const allKillZones: MutableKillZoneBand[] = [];
  const openKillZones: MutableKillZoneBand[] = [];
  const allLevels: MutableSessionLevel[] = [];
  const activeLevels: MutableSessionLevel[] = [];
  const sweeps: SessionSweep[] = [];

  for (const candle of candles) {
    // 1. Freeze any open UTC session whose window ended at or before this candle open.
    for (let i = openBands.length - 1; i >= 0; i--) {
      const band = openBands[i];
      if (!band) continue;
      if (candle.time >= band.windowEndUtc) {
        band.closed = true;
        band.closedAt = candle.time;

        const highLevel: MutableSessionLevel = {
          id: `sess-lvl:${band.kind}:${String(band.dayKey)}:high`,
          sessionKind: band.kind,
          dayKey: band.dayKey,
          side: "high",
          price: band.high,
          startTime: band.startTime,
          formedAt: candle.time,
          status: "active",
        };
        const lowLevel: MutableSessionLevel = {
          id: `sess-lvl:${band.kind}:${String(band.dayKey)}:low`,
          sessionKind: band.kind,
          dayKey: band.dayKey,
          side: "low",
          price: band.low,
          startTime: band.startTime,
          formedAt: candle.time,
          status: "active",
        };
        allLevels.push(highLevel, lowLevel);
        activeLevels.push(highLevel, lowLevel);
        openBands.splice(i, 1);
      }
    }

    // 2. Check sweeps and body-close consumption against frozen session levels
    //    using the exact same rules as Liquidity (wick beyond + close inside =
    //    swept and stays active; body close beyond = consumed).
    for (let i = activeLevels.length - 1; i >= 0; i--) {
      const lvl = activeLevels[i];
      if (!lvl) continue;

      if (lvl.side === "high") {
        if (candle.close > lvl.price) {
          lvl.status = "consumed";
          lvl.consumedAt = candle.time;
          activeLevels.splice(i, 1);
        } else if (candle.high > lvl.price) {
          lvl.status = "swept";
          lvl.sweptAt ??= candle.time;
          sweeps.push({
            id: `sess-sweep:${lvl.id}:${String(candle.time)}`,
            levelId: lvl.id,
            sessionKind: lvl.sessionKind,
            side: "high",
            price: lvl.price,
            levelStartTime: lvl.startTime,
            levelFormedAt: lvl.formedAt,
            time: candle.time,
            formedAt: candle.time,
          });
        }
      } else {
        if (candle.close < lvl.price) {
          lvl.status = "consumed";
          lvl.consumedAt = candle.time;
          activeLevels.splice(i, 1);
        } else if (candle.low < lvl.price) {
          lvl.status = "swept";
          lvl.sweptAt ??= candle.time;
          sweeps.push({
            id: `sess-sweep:${lvl.id}:${String(candle.time)}`,
            levelId: lvl.id,
            sessionKind: lvl.sessionKind,
            side: "low",
            price: lvl.price,
            levelStartTime: lvl.startTime,
            levelFormedAt: lvl.formedAt,
            time: candle.time,
            formedAt: candle.time,
          });
        }
      }
    }

    // 3. Open or update active UTC session bands for this candle.
    const utcDayStart =
      Math.floor(candle.time / SECONDS_PER_DAY) * SECONDS_PER_DAY;
    const utcMin = Math.floor((candle.time - utcDayStart) / 60);
    const utcDayKey = getUtcDayKey(utcDayStart);

    for (const def of SESSION_DEFS) {
      if (utcMin >= def.startMinUtc && utcMin < def.endMinUtc) {
        let existing: MutableSessionBand | undefined;
        for (const band of openBands) {
          if (band.kind === def.kind && band.dayKey === utcDayKey) {
            existing = band;
            break;
          }
        }
        if (existing) {
          existing.endTime = candle.time;
          if (candle.high > existing.high) existing.high = candle.high;
          if (candle.low < existing.low) existing.low = candle.low;
        } else {
          const created: MutableSessionBand = {
            id: `sess:${def.kind}:${String(utcDayKey)}`,
            kind: def.kind,
            dayKey: utcDayKey,
            startTime: candle.time,
            endTime: candle.time,
            windowStartUtc: utcDayStart + def.startMinUtc * 60,
            windowEndUtc: utcDayStart + def.endMinUtc * 60,
            high: candle.high,
            low: candle.low,
            formedAt: candle.time,
            closed: false,
          };
          allBands.push(created);
          openBands.push(created);
        }
      }
    }

    // 4. Close out-of-window NY kill zones and open/update matching NY kill zones.
    const ny = nyTimeResolver(candle.time);
    for (let i = openKillZones.length - 1; i >= 0; i--) {
      const kz = openKillZones[i];
      if (!kz) continue;
      const def = KILL_ZONE_DEFS.find((d) => d.kind === kz.kind);
      const stillInWindow =
        def !== undefined &&
        kz.dayKey === ny.dayKey &&
        ny.minuteOfDay >= def.startMinNy &&
        ny.minuteOfDay < def.endMinNy;
      if (!stillInWindow) {
        kz.closed = true;
        kz.closedAt = candle.time;
        openKillZones.splice(i, 1);
      }
    }

    for (const def of KILL_ZONE_DEFS) {
      if (ny.minuteOfDay >= def.startMinNy && ny.minuteOfDay < def.endMinNy) {
        let existing: MutableKillZoneBand | undefined;
        for (const kz of openKillZones) {
          if (kz.kind === def.kind && kz.dayKey === ny.dayKey) {
            existing = kz;
            break;
          }
        }
        if (existing) {
          existing.endTime = candle.time;
        } else {
          const created: MutableKillZoneBand = {
            id: `kz:${def.kind}:${String(ny.dayKey)}`,
            kind: def.kind,
            dayKey: ny.dayKey,
            startTime: candle.time,
            endTime: candle.time,
            formedAt: candle.time,
            closed: false,
          };
          allKillZones.push(created);
          openKillZones.push(created);
        }
      }
    }
  }

  return {
    bands: allBands,
    killZones: allKillZones,
    levels: allLevels,
    sweeps,
  };
}

/**
 * Selects visible session high/low levels, prioritizing active/swept levels
 * nearest to price and limiting clutter on dense intraday charts.
 */
export function selectSessionLevels(
  levels: readonly SessionLevel[],
  currentPrice: number | null,
  enabledKinds: ReadonlySet<SessionKind>,
  showSwept: boolean = true,
  maxItems: number = 12
): SessionLevel[] {
  const candidates = levels.filter((lvl) => {
    if (!enabledKinds.has(lvl.sessionKind)) return false;
    if (lvl.status === "consumed") return false;
    if (!showSwept && lvl.status === "swept") return false;
    return true;
  });

  if (currentPrice === null || !Number.isFinite(currentPrice)) {
    return candidates.slice(-maxItems);
  }

  return [...candidates]
    .sort((a, b) => {
      if (a.status !== b.status) {
        return a.status === "active" ? -1 : 1;
      }
      return (
        Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice)
      );
    })
    .slice(0, maxItems);
}

/**
 * Selects recent session liquidity sweep markers for enabled session kinds.
 */
export function selectSessionSweeps(
  sweeps: readonly SessionSweep[],
  enabledKinds: ReadonlySet<SessionKind>,
  maxSweeps: number = 20
): SessionSweep[] {
  return sweeps
    .filter((s) => enabledKinds.has(s.sessionKind))
    .slice(-maxSweeps);
}
