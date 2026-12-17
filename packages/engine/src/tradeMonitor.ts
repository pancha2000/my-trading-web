import {
  DEFAULT_FEE_RATE_PER_SIDE,
  DEFAULT_STOP_SLIPPAGE_MULTIPLIER,
  getDefaultSlippageForSymbol,
  type GradeMetrics,
} from "./backtest.js";
import { isInShockCooldown } from "./orderFlow.js";
import { getCurrentMarketTrend } from "./structure.js";
import type { Timeframe } from "./index.js";
import type {
  AnalysisResult,
  Candle,
  SetupGrade,
  TradeDirection,
} from "./types.js";

export type TrackedTradeStatus =
  | "pending"
  | "active"
  | "closed"
  | "cancelled"
  | "expired";

export type TrackedTradeSource =
  | "scanner_live"
  | "scanner_watch"
  | "manual_position";

export type TrackedTradeMode = "paper" | "live";

export type TrackedTradeAlertCode =
  | "CANCEL_FRONT_RUN"
  | "CANCEL_SHOCK"
  | "CANCEL_HTF_BREAK"
  | "CANCEL_STALE"
  | "SKIP_ZONE_2"
  | "WEAKENING"
  | "TP1_HIT"
  | "MOVE_SL_BE"
  | "TP2_HIT"
  | "TRAIL_SL"
  | "SL_HIT";

export interface TrackedTradeAlert {
  readonly code: TrackedTradeAlertCode;
  readonly severity: "info" | "warn" | "danger";
  readonly message: string;
  readonly at: number;
}

export interface TrackedTrade {
  readonly id: string;
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly source: TrackedTradeSource;
  readonly mode: TrackedTradeMode;
  readonly direction: TradeDirection;
  readonly status: TrackedTradeStatus;
  readonly entry1: number;
  readonly zone2Entry: number | null;
  readonly zone2Filled: boolean;
  readonly zone2Skipped: boolean;
  readonly filledRiskUnits: 0 | 0.5 | 1;
  readonly effectiveEntry: number;
  readonly initialStopLoss: number;
  readonly currentStopLoss: number;
  readonly tp1: number;
  readonly tp2: number | null;
  readonly tp1Hit: boolean;
  readonly tp2Hit: boolean;
  readonly remainingPct: number;
  readonly realizedR: number;
  readonly unrealizedR: number;
  readonly riskMultiplier: 1 | 0.5;
  readonly grade?: SetupGrade;
  readonly alerts: readonly TrackedTradeAlert[];
  readonly notes: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly filledAt: number | null;
  readonly closedAt: number | null;
  readonly closeReason: string | null;
  readonly lastEvaluatedBarTime: number | null;
}

export interface EvaluateTrackedTradeContext {
  readonly candles15m: readonly Candle[];
  readonly h4Analysis: AnalysisResult;
  readonly d1Analysis: AnalysisResult;
  readonly currentPrice: number;
  readonly nowMs: number;
}

export interface JournalStats {
  readonly total: number;
  readonly pending: number;
  readonly active: number;
  readonly closed: number;
  readonly cancelledOrExpired: number;
  readonly winRate: number;
  readonly avgR: number;
  readonly profitFactor: number;
  readonly totalR: number;
  readonly maxDrawdown: number;
  readonly byGrade: Readonly<Record<SetupGrade, GradeMetrics>>;
}

const STALE_48H_SEC = 48 * 3600;

/**
 * Computes realized R using constant initial risk (`|entry1 - initialStopLoss|`)
 * and backtest-aligned fee/slippage (major vs alt + 2x stop-exit slippage).
 */
export function computeTradeRealizedR(params: {
  readonly symbol: string;
  readonly direction: TradeDirection;
  readonly entry1: number;
  readonly effectiveEntry: number;
  readonly initialStopLoss: number;
  readonly exitPrice: number;
  readonly portionFraction: number;
  readonly filledRiskUnits: 0 | 0.5 | 1;
  readonly riskMultiplier: 1 | 0.5;
  readonly isStopExit: boolean;
}): number {
  const initialRisk = Math.abs(params.entry1 - params.initialStopLoss);
  if (
    initialRisk <= 0 ||
    params.filledRiskUnits === 0 ||
    params.portionFraction <= 0
  ) {
    return 0;
  }
  const grossR =
    params.direction === "long"
      ? (params.exitPrice - params.effectiveEntry) / initialRisk
      : (params.effectiveEntry - params.exitPrice) / initialRisk;
  const baseSlippage = getDefaultSlippageForSymbol(params.symbol);
  const entryCostRate = DEFAULT_FEE_RATE_PER_SIDE + baseSlippage;
  const exitSlippageRate = params.isStopExit
    ? baseSlippage * DEFAULT_STOP_SLIPPAGE_MULTIPLIER
    : baseSlippage;
  const exitCostRate = DEFAULT_FEE_RATE_PER_SIDE + exitSlippageRate;
  const roundTripCostR =
    ((entryCostRate + exitCostRate) * params.effectiveEntry) / initialRisk;
  const netR =
    (grossR - roundTripCostR) *
    params.portionFraction *
    params.filledRiskUnits *
    params.riskMultiplier;
  return Number(netR.toFixed(4));
}

function computeUnrealizedR(
  trade: Pick<
    TrackedTrade,
    | "status"
    | "direction"
    | "entry1"
    | "effectiveEntry"
    | "initialStopLoss"
    | "remainingPct"
    | "filledRiskUnits"
    | "riskMultiplier"
  >,
  currentPrice: number
): number {
  if (trade.status !== "active" || trade.remainingPct <= 0 || currentPrice <= 0) {
    return 0;
  }
  const initialRisk = Math.abs(trade.entry1 - trade.initialStopLoss);
  if (initialRisk <= 0) return 0;
  const grossR =
    trade.direction === "long"
      ? (currentPrice - trade.effectiveEntry) / initialRisk
      : (trade.effectiveEntry - currentPrice) / initialRisk;
  const scaled =
    grossR *
    (trade.remainingPct / 100) *
    trade.filledRiskUnits *
    trade.riskMultiplier;
  return Number(scaled.toFixed(3));
}

function isHtfFlippedOpposite(
  direction: TradeDirection,
  d1Analysis: AnalysisResult,
  h4Analysis: AnalysisResult
): boolean {
  const d1Trend = getCurrentMarketTrend(d1Analysis);
  const h4Trend = getCurrentMarketTrend(h4Analysis);
  if (direction === "long") {
    return d1Trend === "bearish" && h4Trend === "bearish";
  }
  return d1Trend === "bullish" && h4Trend === "bullish";
}

function isAnyShockActive(h4Analysis: AnalysisResult): boolean {
  const lastH4Idx = h4Analysis.orderFlow.deltas.length - 1;
  if (lastH4Idx < 0) return false;
  return isInShockCooldown(h4Analysis.orderFlow.shocks, lastH4Idx);
}

function hasRecent15mShock(
  candles15m: readonly Candle[],
  idx: number
): boolean {
  const bar = candles15m[idx];
  if (!bar || idx < 15) return false;
  const range = bar.high - bar.low;
  if (range <= 0) return false;
  let sumRange = 0;
  let sumVol = 0;
  const start = idx - 14;
  for (let k = start; k < idx; k++) {
    const prev = candles15m[k];
    if (!prev) continue;
    sumRange += prev.high - prev.low;
    sumVol += prev.volume;
  }
  const avgRange = sumRange / 14;
  const avgVol = sumVol / 14;
  return (
    avgRange > 0 &&
    avgVol > 0 &&
    range >= 3.5 * avgRange &&
    bar.volume >= 3.0 * avgVol
  );
}

function hasAlignedH4BosAfter(
  h4Analysis: AnalysisResult,
  direction: TradeDirection,
  afterTimeSec: number
): boolean {
  const desired = direction === "long" ? "bullish" : "bearish";
  return h4Analysis.structureBreaks.internal.some(
    (b) => b.direction === desired && b.formedAt >= afterTimeSec
  );
}

function findTrailingSwingLevel(
  h4Analysis: AnalysisResult,
  direction: TradeDirection,
  currentStopLoss: number,
  referencePrice: number,
  barTime: number
): number | null {
  const neededType = direction === "long" ? "low" : "high";
  const allSwings = [
    ...h4Analysis.swings.major,
    ...h4Analysis.swings.internal,
  ].filter((s) => s.type === neededType && s.formedAt <= barTime);

  let best: number | null = null;
  for (const sw of allSwings) {
    if (direction === "long") {
      if (sw.price > currentStopLoss && sw.price < referencePrice) {
        if (best === null || sw.price > best) best = sw.price;
      }
    } else {
      if (sw.price < currentStopLoss && sw.price > referencePrice) {
        if (best === null || sw.price < best) best = sw.price;
      }
    }
  }
  return best;
}

/**
 * Evaluates a tracked trade's causal lifecycle across newly closed 15m bars.
 */
export function evaluateTrackedTradeLifecycle(
  trade: TrackedTrade,
  ctx: EvaluateTrackedTradeContext
): TrackedTrade {
  if (
    trade.status === "closed" ||
    trade.status === "cancelled" ||
    trade.status === "expired"
  ) {
    return trade;
  }

  const cutoffTime =
    trade.lastEvaluatedBarTime ??
    Math.floor((trade.filledAt ?? trade.createdAt) / 1000);
  const newBars = [...ctx.candles15m]
    .filter((b) => b.time > cutoffTime)
    .sort((a, b) => a.time - b.time);

  const isLong = trade.direction === "long";
  const htfOpposite = isHtfFlippedOpposite(
    trade.direction,
    ctx.d1Analysis,
    ctx.h4Analysis
  );
  const h4ShockActive = isAnyShockActive(ctx.h4Analysis);

  let status: TrackedTradeStatus = trade.status;
  let zone2Filled = trade.zone2Filled;
  let zone2Skipped = trade.zone2Skipped;
  let filledRiskUnits: 0 | 0.5 | 1 = trade.filledRiskUnits;
  let effectiveEntry = trade.effectiveEntry;
  let currentStopLoss = trade.currentStopLoss;
  let tp1Hit = trade.tp1Hit;
  let tp2Hit = trade.tp2Hit;
  let remainingPct = trade.remainingPct;
  let realizedR = trade.realizedR;
  let filledAt = trade.filledAt;
  let closedAt = trade.closedAt;
  let closeReason = trade.closeReason;
  let lastEvaluatedBarTime = trade.lastEvaluatedBarTime;
  const alerts: TrackedTradeAlert[] = [...trade.alerts];

  const pushAlert = (
    code: TrackedTradeAlertCode,
    severity: "info" | "warn" | "danger",
    message: string,
    at: number,
    dedupe = true
  ) => {
    if (dedupe && alerts.some((a) => a.code === code)) return;
    alerts.push({ code, severity, message, at });
  };

  for (let i = 0; i < newBars.length; i++) {
    const bar = newBars[i];
    if (!bar) continue;
    const barMs = bar.time * 1000;
    lastEvaluatedBarTime = bar.time;

    const barShock = h4ShockActive || hasRecent15mShock(newBars, i);

    if (status === "pending") {
      const touchedEntry1 = bar.low <= trade.entry1 && bar.high >= trade.entry1;
      const frontRanTp1 = isLong ? bar.high >= trade.tp1 : bar.low <= trade.tp1;

      if (frontRanTp1 && !touchedEntry1) {
        status = "expired";
        closedAt = barMs;
        closeReason = "Front-run TP1 before fill";
        pushAlert(
          "CANCEL_FRONT_RUN",
          "warn",
          "Expired: price reached TP1 before Entry 1 filled.",
          barMs
        );
        break;
      }

      if (barShock) {
        status = "cancelled";
        closedAt = barMs;
        closeReason = "Volatility shock into entry zone";
        pushAlert(
          "CANCEL_SHOCK",
          "danger",
          "Cancelled: Volatility Shock detected before entry fill.",
          barMs
        );
        break;
      }

      if (htfOpposite) {
        status = "cancelled";
        closedAt = barMs;
        closeReason = "HTF structure flipped opposite";
        pushAlert(
          "CANCEL_HTF_BREAK",
          "danger",
          "Cancelled: 1D & 4h structure flipped against setup direction.",
          barMs
        );
        break;
      }

      if (bar.time - Math.floor(trade.createdAt / 1000) > STALE_48H_SEC) {
        status = "expired";
        closedAt = barMs;
        closeReason = "Unfilled > 48h";
        pushAlert(
          "CANCEL_STALE",
          "warn",
          "Expired: Entry 1 remained unfilled for > 48 hours.",
          barMs
        );
        break;
      }

      if (touchedEntry1) {
        status = "active";
        filledAt = barMs;
        effectiveEntry = trade.entry1;
        filledRiskUnits = trade.zone2Entry !== null ? 0.5 : 1;
        remainingPct = 100;

        const hitSlOnFill = isLong
          ? bar.low <= currentStopLoss
          : bar.high >= currentStopLoss;
        if (hitSlOnFill) {
          const stopExitPrice = isLong
            ? Math.min(currentStopLoss, bar.open)
            : Math.max(currentStopLoss, bar.open);
          const lossR = computeTradeRealizedR({
            symbol: trade.symbol,
            direction: trade.direction,
            entry1: trade.entry1,
            effectiveEntry,
            initialStopLoss: trade.initialStopLoss,
            exitPrice: stopExitPrice,
            portionFraction: 1,
            filledRiskUnits,
            riskMultiplier: trade.riskMultiplier,
            isStopExit: true,
          });
          realizedR = Number((realizedR + lossR).toFixed(4));
          remainingPct = 0;
          status = "closed";
          closedAt = barMs;
          closeReason = "SL Hit";
          pushAlert(
            "SL_HIT",
            "danger",
            `SL Hit @ ${String(stopExitPrice)}`,
            barMs
          );
          break;
        }
      }
      continue;
    }

    // status === "active"
    // 1. Pre-check Zone 2 Skip Guard (does not increase risk)
    if (
      trade.zone2Entry !== null &&
      !zone2Filled &&
      !zone2Skipped &&
      (barShock || htfOpposite)
    ) {
      zone2Skipped = true;
      pushAlert(
        "SKIP_ZONE_2",
        "warn",
        "Skipped Zone 2 DCA due to HTF flip or volatility shock — max risk capped at 0.5R.",
        barMs
      );
    }

    // 2. Conservative Stop Loss check (BEFORE Zone 2 fill & BEFORE TP checks on same bar)
    const hitSl = isLong
      ? bar.low <= currentStopLoss
      : bar.high >= currentStopLoss;
    if (hitSl) {
      const stopExitPrice = isLong
        ? Math.min(currentStopLoss, bar.open)
        : Math.max(currentStopLoss, bar.open);
      const remFrac = remainingPct / 100;
      const lossR = computeTradeRealizedR({
        symbol: trade.symbol,
        direction: trade.direction,
        entry1: trade.entry1,
        effectiveEntry,
        initialStopLoss: trade.initialStopLoss,
        exitPrice: stopExitPrice,
        portionFraction: remFrac,
        filledRiskUnits,
        riskMultiplier: trade.riskMultiplier,
        isStopExit: true,
      });
      realizedR = Number((realizedR + lossR).toFixed(4));
      remainingPct = 0;
      status = "closed";
      closedAt = barMs;
      closeReason = tp1Hit ? "BE / Trailing SL Hit" : "SL Hit";
      pushAlert(
        "SL_HIT",
        tp1Hit ? "info" : "danger",
        `${closeReason} @ ${String(stopExitPrice)}`,
        barMs
      );
      break;
    }

    // 3. Zone 2 Split fill (only if SL did not hit on this bar)
    if (trade.zone2Entry !== null && !zone2Filled && !zone2Skipped) {
      const touchedZone2 = isLong
        ? bar.low <= trade.zone2Entry
        : bar.high >= trade.zone2Entry;
      if (touchedZone2) {
        zone2Filled = true;
        filledRiskUnits = 1;
        effectiveEntry = (trade.entry1 + trade.zone2Entry) / 2;
      }
    }

    // 4. TP1 (100% exit for singleTp tp2 === null; 50% partial otherwise)
    const hitTp1 = !tp1Hit && (isLong ? bar.high >= trade.tp1 : bar.low <= trade.tp1);
    if (hitTp1) {
      tp1Hit = true;
      if (trade.tp2 === null) {
        const fullWinR = computeTradeRealizedR({
          symbol: trade.symbol,
          direction: trade.direction,
          entry1: trade.entry1,
          effectiveEntry,
          initialStopLoss: trade.initialStopLoss,
          exitPrice: trade.tp1,
          portionFraction: remainingPct / 100,
          filledRiskUnits,
          riskMultiplier: trade.riskMultiplier,
          isStopExit: false,
        });
        realizedR = Number((realizedR + fullWinR).toFixed(4));
        remainingPct = 0;
        status = "closed";
        closedAt = barMs;
        closeReason = "TP1 Hit (Single TP)";
        pushAlert(
          "TP1_HIT",
          "info",
          `TP1 hit (${String(trade.tp1)}): closed 100% (+${fullWinR.toFixed(2)}R).`,
          barMs
        );
        break;
      }

      const win1R = computeTradeRealizedR({
        symbol: trade.symbol,
        direction: trade.direction,
        entry1: trade.entry1,
        effectiveEntry,
        initialStopLoss: trade.initialStopLoss,
        exitPrice: trade.tp1,
        portionFraction: 0.5,
        filledRiskUnits,
        riskMultiplier: trade.riskMultiplier,
        isStopExit: false,
      });
      realizedR = Number((realizedR + win1R).toFixed(4));
      remainingPct = 50;
      pushAlert(
        "TP1_HIT",
        "info",
        `TP1 hit (${String(trade.tp1)}): booked 50% (+${win1R.toFixed(2)}R).`,
        barMs
      );
    }

    // Smart Structure BE after TP1
    if (tp1Hit) {
      const beIsBetter = isLong
        ? effectiveEntry > currentStopLoss
        : effectiveEntry < currentStopLoss;
      const closedBeyondTp1 = isLong
        ? bar.close > trade.tp1
        : bar.close < trade.tp1;
      const bosConfirmed =
        filledAt !== null &&
        hasAlignedH4BosAfter(
          ctx.h4Analysis,
          trade.direction,
          Math.floor(filledAt / 1000)
        );
      if (beIsBetter && (closedBeyondTp1 || bosConfirmed)) {
        currentStopLoss = effectiveEntry;
        pushAlert(
          "MOVE_SL_BE",
          "info",
          `Moved SL to Breakeven (${String(effectiveEntry)}) after TP1 confirmation.`,
          barMs
        );
      }
    }

    // 5. TP2 (30% partial -> lock SL at TP1, leave 20% runner)
    if (
      trade.tp2 !== null &&
      !tp2Hit &&
      (isLong ? bar.high >= trade.tp2 : bar.low <= trade.tp2)
    ) {
      tp2Hit = true;
      const win2R = computeTradeRealizedR({
        symbol: trade.symbol,
        direction: trade.direction,
        entry1: trade.entry1,
        effectiveEntry,
        initialStopLoss: trade.initialStopLoss,
        exitPrice: trade.tp2,
        portionFraction: 0.3,
        filledRiskUnits,
        riskMultiplier: trade.riskMultiplier,
        isStopExit: false,
      });
      realizedR = Number((realizedR + win2R).toFixed(4));
      remainingPct = 20;
      if (isLong ? trade.tp1 > currentStopLoss : trade.tp1 < currentStopLoss) {
        currentStopLoss = trade.tp1;
      }
      pushAlert(
        "TP2_HIT",
        "info",
        `TP2 hit (${String(trade.tp2)}): booked 30% (+${win2R.toFixed(2)}R), locked runner SL at TP1.`,
        barMs
      );
    }

    // 5. Trailing runner (when tp2Hit OR tp1Hit when tp2 === null)
    if (tp2Hit || (tp1Hit && trade.tp2 === null)) {
      const trailed = findTrailingSwingLevel(
        ctx.h4Analysis,
        trade.direction,
        currentStopLoss,
        bar.close,
        bar.time
      );
      if (trailed !== null) {
        currentStopLoss = trailed;
        pushAlert(
          "TRAIL_SL",
          "info",
          `Trailed runner SL to confirmed H4 swing (${String(trailed)}).`,
          barMs,
          false
        );
      }
    }
  }

  const unrealizedR = computeUnrealizedR(
    {
      status,
      direction: trade.direction,
      entry1: trade.entry1,
      effectiveEntry,
      initialStopLoss: trade.initialStopLoss,
      remainingPct,
      filledRiskUnits,
      riskMultiplier: trade.riskMultiplier,
    },
    ctx.currentPrice
  );

  // Weakening warning check (deduplicated)
  if (status === "active") {
    const oppDir = isLong ? "bearish" : "bullish";
    const lastDelta =
      ctx.h4Analysis.orderFlow.deltas[ctx.h4Analysis.orderFlow.deltas.length - 1];
    const hasOppAbsorption =
      unrealizedR >= 0.8 &&
      ctx.h4Analysis.orderFlow.absorptions.some(
        (a) =>
          a.direction === oppDir &&
          (!lastDelta || a.time >= lastDelta.time - 14400)
      );
    const activeTooLong =
      !tp1Hit &&
      filledAt !== null &&
      ctx.nowMs - filledAt > STALE_48H_SEC * 1000;

    if (hasOppAbsorption || activeTooLong) {
      pushAlert(
        "WEAKENING",
        "warn",
        hasOppAbsorption
          ? "Momentum weakening: opposite H4 absorption detected near highs/lows."
          : "Trade active > 48h without hitting TP1 — consider tightening SL.",
        ctx.nowMs
      );
    }
  }

  const updatedAt =
    newBars.length > 0 ? ctx.nowMs : trade.updatedAt;

  return {
    ...trade,
    status,
    zone2Filled,
    zone2Skipped,
    filledRiskUnits,
    effectiveEntry,
    currentStopLoss,
    tp1Hit,
    tp2Hit,
    remainingPct,
    realizedR,
    unrealizedR,
    alerts,
    updatedAt,
    filledAt,
    closedAt,
    closeReason,
    lastEvaluatedBarTime,
  };
}

/**
 * Aggregates win rate, expectancy, profit factor, total R, and max drawdown across tracked trades.
 */
export function computeJournalStats(
  trades: readonly TrackedTrade[]
): JournalStats {
  let pending = 0;
  let active = 0;
  let closed = 0;
  let cancelledOrExpired = 0;
  let wins = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let totalR = 0;
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;

  const sortedClosed: TrackedTrade[] = [];
  for (const t of trades) {
    if (t.status === "pending") pending += 1;
    else if (t.status === "active") active += 1;
    else if (t.status === "closed") {
      closed += 1;
      sortedClosed.push(t);
    } else {
      cancelledOrExpired += 1;
    }
  }

  sortedClosed.sort(
    (a, b) => (a.closedAt ?? a.updatedAt) - (b.closedAt ?? b.updatedAt)
  );

  const gradeItems: Record<SetupGrade, TrackedTrade[]> = {
    "A+": [],
    A: [],
    B: [],
  };

  for (const t of sortedClosed) {
    const r = t.realizedR;
    totalR += r;
    if (r > 0) {
      wins += 1;
      grossProfit += r;
    } else if (r < 0) {
      grossLoss += Math.abs(r);
    }
    equity += r;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdown) maxDrawdown = dd;
    const g: SetupGrade = t.grade ?? "B";
    gradeItems[g].push(t);
  }

  const summarizeJournalGrade = (items: readonly TrackedTrade[]): GradeMetrics => {
    let gWins = 0;
    let gLosses = 0;
    let gProfit = 0;
    let gLoss = 0;
    let gTotal = 0;
    for (const item of items) {
      gTotal += item.realizedR;
      if (item.realizedR > 0) {
        gWins += 1;
        gProfit += item.realizedR;
      } else {
        gLosses += 1;
        gLoss += Math.abs(item.realizedR);
      }
    }
    const count = items.length;
    const avg = count > 0 ? gTotal / count : 0;
    return {
      count,
      trades: count,
      wins: gWins,
      losses: gLosses,
      winRate: count > 0 ? gWins / count : 0,
      totalR: Number(gTotal.toFixed(4)),
      avgR: Number(avg.toFixed(4)),
      netExpectancy: Number(avg.toFixed(4)),
      profitFactor:
        gLoss > 0 ? gProfit / gLoss : gProfit > 0 ? null : 0,
    };
  };

  return {
    total: trades.length,
    pending,
    active,
    closed,
    cancelledOrExpired,
    winRate: closed > 0 ? wins / closed : 0,
    avgR: closed > 0 ? totalR / closed : 0,
    profitFactor:
      grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    totalR: Number(totalR.toFixed(4)),
    maxDrawdown: Number(maxDrawdown.toFixed(4)),
    byGrade: {
      "A+": summarizeJournalGrade(gradeItems["A+"]),
      A: summarizeJournalGrade(gradeItems.A),
      B: summarizeJournalGrade(gradeItems.B),
    },
  };
}
