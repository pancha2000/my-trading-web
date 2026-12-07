import type {
  Candle,
  InducementPoint,
  StructureBreak,
  StructureBreakType,
  SwingPoint,
} from "./types.js";

interface MutableInducement {
  readonly id: string;
  readonly direction: "bullish" | "bearish";
  readonly side: "high" | "low";
  readonly breakId: string;
  readonly breakType: StructureBreakType;
  readonly breakTime: number;
  readonly swingId: string;
  readonly price: number;
  readonly pivotTime: number;
  readonly pivotIndex: number;
  readonly formedAt: number;
  status: "active" | "taken";
  takenAt?: number;
}

function toImmutable(item: MutableInducement): InducementPoint {
  return {
    id: item.id,
    direction: item.direction,
    side: item.side,
    breakId: item.breakId,
    breakType: item.breakType,
    breakTime: item.breakTime,
    swingId: item.swingId,
    price: item.price,
    pivotTime: item.pivotTime,
    pivotIndex: item.pivotIndex,
    formedAt: item.formedAt,
    status: item.status,
    ...(item.takenAt !== undefined ? { takenAt: item.takenAt } : {}),
  };
}

/**
 * Detects causal Inducement (IDM) pivots per spec section 6d:
 * - Triggered after a confirmed MAJOR BOS or CHoCH break.
 * - Captures the nearest INTERNAL swing low (for a bullish break) or internal
 *   swing high (for a bearish break) formed strictly after the break (`pivotTime > breakTime`).
 * - `formedAt` = when that internal pivot is confirmed (`swing.formedAt`).
 * - Marked `"taken"` when any subsequent candle's wick trades strictly beyond it
 *   (`low < price` for low IDM, `high > price` for high IDM).
 */
export function detectInducements(
  candles: readonly Candle[],
  majorBreaks: readonly StructureBreak[],
  internalSwings: readonly SwingPoint[]
): InducementPoint[] {
  if (candles.length === 0 || majorBreaks.length === 0) {
    return [];
  }

  const majorBreaksByTime = new Map<number, StructureBreak>();
  for (const brk of majorBreaks) {
    majorBreaksByTime.set(brk.formedAt, brk);
  }

  const swingsByConfirmIdx = new Map<number, SwingPoint[]>();
  for (const sw of internalSwings) {
    const list = swingsByConfirmIdx.get(sw.confirmIndex);
    if (list) {
      list.push(sw);
    } else {
      swingsByConfirmIdx.set(sw.confirmIndex, [sw]);
    }
  }

  const all: MutableInducement[] = [];
  const active: MutableInducement[] = [];
  let pendingBreak: StructureBreak | null = null;

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i];
    if (!candle) continue;

    // 1. Check whether any confirmed active IDM is taken by this candle's wick
    for (let idx = active.length - 1; idx >= 0; idx--) {
      const idm = active[idx];
      if (!idm) continue;
      const isTaken =
        idm.side === "low" ? candle.low < idm.price : candle.high > idm.price;
      if (isTaken) {
        idm.status = "taken";
        idm.takenAt = candle.time;
        active.splice(idx, 1);
      }
    }

    // 2. Check if a major BOS/CHoCH confirms on this candle
    const confirmedBreak = majorBreaksByTime.get(candle.time);
    if (confirmedBreak) {
      pendingBreak = confirmedBreak;
    }

    // 3. Check if an internal swing confirming at `i` satisfies the pending pullback IDM
    const confirmingSwings = swingsByConfirmIdx.get(i);
    if (pendingBreak && confirmingSwings) {
      const wantedSide = pendingBreak.direction === "bullish" ? "low" : "high";
      for (const sw of confirmingSwings) {
        if (sw.type === wantedSide && sw.pivotTime > pendingBreak.breakTime) {
          const created: MutableInducement = {
            id: `idm:${pendingBreak.id}:${sw.id}`,
            direction: pendingBreak.direction,
            side: wantedSide,
            breakId: pendingBreak.id,
            breakType: pendingBreak.type,
            breakTime: pendingBreak.breakTime,
            swingId: sw.id,
            price: sw.price,
            pivotTime: sw.pivotTime,
            pivotIndex: sw.pivotIndex,
            formedAt: sw.formedAt,
            status: "active",
          };
          all.push(created);
          active.push(created);
          pendingBreak = null;
          break;
        }
      }
    }
  }

  return all.map(toImmutable);
}

/**
 * Selects up to `maxItems` inducement points for display, prioritizing active
 * (untaken) IDMs followed by most recently taken IDMs, sorted chronologically.
 */
export function selectInducements(
  inducements: readonly InducementPoint[],
  maxItems: number = 10
): InducementPoint[] {
  if (maxItems <= 0 || inducements.length <= maxItems) {
    return [...inducements];
  }

  const active = inducements.filter((item) => item.status === "active");
  const taken = inducements.filter((item) => item.status === "taken");

  const picked: InducementPoint[] = [];
  for (let i = active.length - 1; i >= 0 && picked.length < maxItems; i--) {
    const item = active[i];
    if (item) picked.push(item);
  }
  for (let i = taken.length - 1; i >= 0 && picked.length < maxItems; i--) {
    const item = taken[i];
    if (item) picked.push(item);
  }

  picked.sort((a, b) => a.formedAt - b.formedAt);
  return picked;
}
