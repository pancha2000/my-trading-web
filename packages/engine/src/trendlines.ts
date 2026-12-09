import type {
  Candle,
  SwingPoint,
  Trendline,
  TrendlineSide,
} from "./types.js";

const MIN_PIVOT_SPAN = 10;
const MAX_PIVOT_SPAN = 600;
const MIN_TOUCH_SPACING_BARS = 5;
const BODY_CUT_ATR_TOL = 0.15;
const TOUCH_ATR_TOL = 0.35;
const BREAKOUT_ATR_DIST = 0.35;

interface MutableTrendline {
  readonly id: string;
  readonly side: TrendlineSide;
  readonly startTime: number;
  readonly startPrice: number;
  readonly startIndex: number;
  readonly anchorTime: number;
  readonly anchorPrice: number;
  readonly anchorIndex: number;
  readonly slopePerSec: number;
  readonly slopePerBar: number;
  touchCount: number;
  readonly touchTimes: number[];
  lastTouchIndex: number;
  readonly formedAt: number;
  readonly formIndex: number;
  status: "active" | "broken";
  brokenAt?: number;
  brokenIndex?: number;
  brokenPrice?: number;
  retestedAt?: number;
}

function toImmutableTrendline(t: MutableTrendline): Trendline {
  return {
    id: t.id,
    side: t.side,
    startTime: t.startTime,
    startPrice: t.startPrice,
    startIndex: t.startIndex,
    anchorTime: t.anchorTime,
    anchorPrice: t.anchorPrice,
    anchorIndex: t.anchorIndex,
    slopePerSec: t.slopePerSec,
    slopePerBar: t.slopePerBar,
    touchCount: t.touchCount,
    touchTimes: [...t.touchTimes],
    formedAt: t.formedAt,
    formIndex: t.formIndex,
    status: t.status,
    ...(t.brokenAt !== undefined ? { brokenAt: t.brokenAt } : {}),
    ...(t.brokenIndex !== undefined ? { brokenIndex: t.brokenIndex } : {}),
    ...(t.brokenPrice !== undefined ? { brokenPrice: t.brokenPrice } : {}),
    ...(t.retestedAt !== undefined ? { retestedAt: t.retestedAt } : {}),
  };
}

/**
 * Projects a trendline's price cleanly at an arbitrary UTC timestamp.
 */
export function projectTrendlinePriceAtTime(
  line: Pick<Trendline, "startTime" | "startPrice" | "slopePerSec">,
  timeSec: number
): number {
  return line.startPrice + line.slopePerSec * (timeSec - line.startTime);
}

/**
 * Causally detects ascending support and descending resistance trendlines from
 * confirmed `majorSwings` using strict no-body-cut validation across closed bars.
 */
export function detectTrendlines(
  candles: readonly Candle[],
  majorSwings: readonly SwingPoint[],
  atr: readonly number[]
): Trendline[] {
  if (candles.length === 0 || majorSwings.length < 2) return [];

  const swingsByConfirm = new Map<number, SwingPoint[]>();
  for (const sw of majorSwings) {
    const list = swingsByConfirm.get(sw.confirmIndex);
    if (list) list.push(sw);
    else swingsByConfirm.set(sw.confirmIndex, [sw]);
  }

  const confirmedLows: SwingPoint[] = [];
  const confirmedHighs: SwingPoint[] = [];
  const lines: MutableTrendline[] = [];

  for (let cIdx = 0; cIdx < candles.length; cIdx++) {
    const candle = candles[cIdx];
    if (!candle) continue;
    const curAtr = atr[cIdx] ?? 0;

    // 1. Update lifecycle of lines formed strictly BEFORE bar cIdx
    for (const line of lines) {
      const linePrice =
        line.startPrice + line.slopePerBar * (cIdx - line.startIndex);
      if (line.status === "active") {
        const isBroken =
          line.side === "support"
            ? candle.close < linePrice - BREAKOUT_ATR_DIST * curAtr
            : candle.close > linePrice + BREAKOUT_ATR_DIST * curAtr;
        if (isBroken) {
          line.status = "broken";
          line.brokenAt = candle.time;
          line.brokenIndex = cIdx;
          line.brokenPrice = linePrice;
          continue;
        }

        if (cIdx - line.lastTouchIndex >= MIN_TOUCH_SPACING_BARS) {
          const testedWithoutBodyCut =
            line.side === "support"
              ? candle.low <= linePrice + TOUCH_ATR_TOL * curAtr &&
                Math.min(candle.open, candle.close) >=
                  linePrice - BODY_CUT_ATR_TOL * curAtr
              : candle.high >= linePrice - TOUCH_ATR_TOL * curAtr &&
                Math.max(candle.open, candle.close) <=
                  linePrice + BODY_CUT_ATR_TOL * curAtr;
          if (testedWithoutBodyCut) {
            line.touchCount += 1;
            line.touchTimes.push(candle.time);
            line.lastTouchIndex = cIdx;
          }
        }
      } else if (
        line.retestedAt === undefined &&
        line.brokenIndex !== undefined &&
        cIdx > line.brokenIndex
      ) {
        const retested =
          candle.low <= linePrice + TOUCH_ATR_TOL * curAtr &&
          candle.high >= linePrice - TOUCH_ATR_TOL * curAtr;
        if (retested) {
          line.retestedAt = candle.time;
        }
      }
    }

    // 2. Evaluate new trendlines anchored at any major swing B confirmed on bar cIdx
    const confirmedHere = swingsByConfirm.get(cIdx);
    if (!confirmedHere) continue;

    for (const b of confirmedHere) {
      const pool = b.type === "low" ? confirmedLows : confirmedHighs;
      const side: TrendlineSide = b.type === "low" ? "support" : "resistance";
      let bestForB: { line: MutableTrendline; span: number } | null = null;

      for (const a of pool) {
        const spanBars = b.pivotIndex - a.pivotIndex;
        if (spanBars < MIN_PIVOT_SPAN || spanBars > MAX_PIVOT_SPAN) continue;

        const directionOk =
          side === "support" ? b.price > a.price : b.price < a.price;
        if (!directionOk) continue;

        const slopePerBar = (b.price - a.price) / spanBars;
        const dtSec = b.pivotTime - a.pivotTime;
        const slopePerSec = dtSec > 0 ? (b.price - a.price) / dtSec : 0;

        // Validate every closed bar from A.pivotIndex + 1 through cIdx (no body cuts!)
        let valid = true;
        const touchTimes: number[] = [a.pivotTime];
        let lastTouchIdx = a.pivotIndex;

        for (let k = a.pivotIndex + 1; k <= cIdx; k++) {
          const bar = candles[k];
          if (!bar) {
            valid = false;
            break;
          }
          const barAtr = atr[k] ?? 0;
          const linePrice = a.price + slopePerBar * (k - a.pivotIndex);

          const bodyCut =
            side === "support"
              ? Math.min(bar.open, bar.close) <
                linePrice - BODY_CUT_ATR_TOL * barAtr
              : Math.max(bar.open, bar.close) >
                linePrice + BODY_CUT_ATR_TOL * barAtr;
          if (bodyCut) {
            valid = false;
            break;
          }

          if (k === b.pivotIndex) {
            touchTimes.push(b.pivotTime);
            lastTouchIdx = b.pivotIndex;
          } else if (
            k < b.pivotIndex &&
            k - lastTouchIdx >= MIN_TOUCH_SPACING_BARS &&
            b.pivotIndex - k >= MIN_TOUCH_SPACING_BARS
          ) {
            const touched =
              side === "support"
                ? bar.low <= linePrice + TOUCH_ATR_TOL * barAtr
                : bar.high >= linePrice - TOUCH_ATR_TOL * barAtr;
            if (touched) {
              touchTimes.push(bar.time);
              lastTouchIdx = k;
            }
          }
        }

        if (!valid || touchTimes.length < 2) continue;

        const candidate: MutableTrendline = {
          id: `tl:${side}:${String(a.pivotTime)}:${String(b.pivotTime)}`,
          side,
          startTime: a.pivotTime,
          startPrice: a.price,
          startIndex: a.pivotIndex,
          anchorTime: b.pivotTime,
          anchorPrice: b.price,
          anchorIndex: b.pivotIndex,
          slopePerSec,
          slopePerBar,
          touchCount: touchTimes.length,
          touchTimes,
          lastTouchIndex: lastTouchIdx,
          formedAt: candle.time,
          formIndex: cIdx,
          status: "active",
        };

        if (
          !bestForB ||
          candidate.touchCount > bestForB.line.touchCount ||
          (candidate.touchCount === bestForB.line.touchCount &&
            spanBars > bestForB.span)
        ) {
          bestForB = { line: candidate, span: spanBars };
        }
      }

      if (bestForB) {
        lines.push(bestForB.line);
      }
      pool.push(b);
    }
  }

  return lines.map(toImmutableTrendline);
}

/**
 * Selects up to `maxLines` non-redundant trendlines prioritized by active state,
 * touch count, and proximity to `currentPrice`.
 */
export function selectTopTrendlines(
  lines: readonly Trendline[],
  currentTime: number,
  currentPrice: number,
  maxLines: number = 3,
  includeBroken: boolean = false
): Trendline[] {
  if (maxLines <= 0 || lines.length === 0) return [];
  const candidates = lines.filter(
    (l) => includeBroken || l.status === "active"
  );
  if (candidates.length === 0) return [];

  const sorted = [...candidates].sort((a, b) => {
    const activeA = a.status === "active" ? 1 : 0;
    const activeB = b.status === "active" ? 1 : 0;
    if (activeB !== activeA) return activeB - activeA;
    if (b.touchCount !== a.touchCount) return b.touchCount - a.touchCount;
    const distA = Math.abs(
      projectTrendlinePriceAtTime(a, currentTime) - currentPrice
    );
    const distB = Math.abs(
      projectTrendlinePriceAtTime(b, currentTime) - currentPrice
    );
    return distA - distB;
  });

  const picked: Trendline[] = [];
  const priceBase = Math.max(Math.abs(currentPrice), 1e-9);

  for (const cand of sorted) {
    const candProj = projectTrendlinePriceAtTime(cand, currentTime);
    const isRedundant = picked.some(
      (sel) =>
        sel.side === cand.side &&
        Math.abs(projectTrendlinePriceAtTime(sel, currentTime) - candProj) /
          priceBase <
          0.015
    );
    if (isRedundant) continue;
    picked.push(cand);
    if (picked.length >= maxLines) break;
  }

  return picked;
}
