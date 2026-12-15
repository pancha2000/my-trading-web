import type { TrackedTrade, TrackedTradeAlert } from "./tradeMonitor.js";
import type { TradeDirection, TradeRiskTier } from "./types.js";

export interface SignalFormatOptions {
  readonly maxLeverage?: number;
  readonly marginMode?: "Cross" | "Isolated";
  readonly baseWalletPct?: number;
}

export interface FormatTradeSignalInput {
  readonly symbol: string;
  readonly direction: TradeDirection;
  readonly entry1: number;
  readonly entryMode: "market" | "limit";
  readonly zone2Entry: number | null;
  readonly stopLoss: number;
  readonly tp1: number;
  readonly tp2: number | null;
  readonly riskMultiplier: 1 | 0.5;
  readonly riskTier?: TradeRiskTier;
  readonly tradeId?: string;
  readonly timeframe?: string;
  readonly score?: number;
  readonly warnings?: readonly string[];
  readonly options?: SignalFormatOptions;
}

export interface SignalRoiTarget {
  readonly roiPct: number;
  readonly price: number;
}

export interface FormattedSignalCard {
  readonly symbol: string;
  readonly direction: TradeDirection;
  readonly leverage: number;
  readonly marginMode: "Cross" | "Isolated";
  readonly walletPct: number;
  readonly targets: readonly SignalRoiTarget[];
  readonly text: string;
}

function fmtPrice(value: number): string {
  if (!Number.isFinite(value)) return "N/A";
  if (Math.abs(value) >= 1000) return String(Number(value.toFixed(2)));
  if (Math.abs(value) >= 10) return String(Number(value.toFixed(3)));
  return String(Number(value.toFixed(4)));
}

/**
 * Computes conservative max-capped leverage from Stop Loss distance percentage.
 */
export function computeSafeLeverage(
  entry: number,
  stopLoss: number,
  maxLeverage = 30
): number {
  if (!Number.isFinite(entry) || !Number.isFinite(stopLoss) || entry <= 0) {
    return 2;
  }
  const slPct = (Math.abs(entry - stopLoss) / entry) * 100;
  const lev = Math.floor(65 / Math.max(slPct, 0.25));
  return Math.max(2, Math.min(maxLeverage, lev));
}

const ROI_MILESTONES = [50, 100, 150, 200] as const;
const NUM_EMOJIS = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"] as const;

/**
 * Formats a clean WhatsApp-ready trade signal card with safe leverage and ROI targets.
 */
export function formatTradeSignalMessage(
  input: FormatTradeSignalInput
): FormattedSignalCard {
  const {
    symbol,
    direction,
    entry1,
    entryMode,
    zone2Entry,
    stopLoss,
    tp1,
    tp2,
    riskMultiplier,
    riskTier,
    tradeId,
    timeframe,
    score,
    warnings,
    options,
  } = input;

  const isHalfRisk = riskTier === "half" || riskMultiplier < 1;
  const effectiveMultiplier = isHalfRisk ? 0.5 : riskMultiplier;
  const maxLeverage = options?.maxLeverage ?? 30;
  const marginMode = options?.marginMode ?? "Cross";
  const baseWalletPct = options?.baseWalletPct ?? 3;
  const leverage = computeSafeLeverage(entry1, stopLoss, maxLeverage);
  const walletPct = Number((baseWalletPct * effectiveMultiplier).toFixed(2));

  const targets: SignalRoiTarget[] = ROI_MILESTONES.map((roiPct) => {
    const moveFrac = roiPct / 100 / leverage;
    const price =
      direction === "long"
        ? entry1 * (1 + moveFrac)
        : entry1 * (1 - moveFrac);
    return { roiPct, price };
  });

  const dirHeader = direction === "long" ? "LONG 📈" : "SHORT 📉";
  const tfTag = timeframe ? ` [${timeframe}]` : "";
  const scoreTag = score !== undefined ? ` · Score ${String(score)}/100` : "";

  const lines: string[] = [
    `*${symbol} ${dirHeader}*${tfTag}${scoreTag}`,
    `Leverage ${String(leverage)}x (${marginMode})`,
    "",
    `Entry (${entryMode.toUpperCase()}): ${fmtPrice(entry1)}`,
  ];

  if (zone2Entry !== null) {
    lines.push(`2nd Entry (DCA 0.5R): ${fmtPrice(zone2Entry)}`);
  }

  lines.push("");
  targets.forEach((t, idx) => {
    const icon = NUM_EMOJIS[idx] ?? `${String(idx + 1)}.`;
    lines.push(`Take Profit ${icon}: ${fmtPrice(t.price)} (+${String(t.roiPct)}% ROI)`);
  });

  lines.push(
    `Structural TP1: ${fmtPrice(tp1)}${tp2 !== null ? ` | TP2: ${fmtPrice(tp2)}` : ""}`
  );
  lines.push(`Stop Loss: ${fmtPrice(stopLoss)}`);
  lines.push("");
  if (isHalfRisk) {
    lines.push(
      `⚠️ HALF RISK · Use Half Wallet Size (${String(walletPct)}% vs ${String(baseWalletPct)}% normal)`
    );
  }
  lines.push(`Use ${String(walletPct)}% Wallet Size`);
  if (warnings && warnings.length > 0) {
    lines.push(`⚠️ ${warnings.join(" | ")}`);
  }
  if (tradeId) {
    lines.push(`ID: ${tradeId}`);
  }
  lines.push("Manage Your Risk ⚠️");

  return {
    symbol,
    direction,
    leverage,
    marginMode,
    walletPct,
    targets,
    text: lines.join("\n"),
  };
}

/**
 * Formats an actionable live position lifecycle notification for WhatsApp / webhook push.
 */
export function formatTradeUpdateMessage(
  trade: TrackedTrade,
  alert: TrackedTradeAlert,
  currentPrice?: number
): string {
  const tradeId = trade.id;
  const dirLabel = trade.direction.toUpperCase();
  const pxText =
    currentPrice !== undefined && Number.isFinite(currentPrice)
      ? ` @ ${fmtPrice(currentPrice)}`
      : "";

  switch (alert.code) {
    case "TP1_HIT":
      return `✅ *${trade.symbol} ${dirLabel} TP1 HIT*${pxText}\nBooked 50% at ${fmtPrice(trade.tp1)} (Realized: +${trade.realizedR.toFixed(2)}R). Watching for close beyond TP1 to move SL to BE.\nID: ${tradeId}`;
    case "MOVE_SL_BE":
      return `🛡️ *${trade.symbol} ${dirLabel} MOVE SL TO BE*\nMove Stop Loss to Breakeven (${fmtPrice(trade.currentStopLoss)}).\nID: ${tradeId}`;
    case "TP2_HIT":
      return `🎯 *${trade.symbol} ${dirLabel} TP2 HIT*${pxText}\nBooked 30% at ${fmtPrice(trade.tp2 ?? trade.tp1)} (Realized: +${trade.realizedR.toFixed(2)}R). SL locked at ${fmtPrice(trade.currentStopLoss)} on final 20% runner.\nID: ${tradeId}`;
    case "TRAIL_SL":
      return `📈 *${trade.symbol} ${dirLabel} TRAIL SL*\nMove Stop Loss to ${fmtPrice(trade.currentStopLoss)} (20% runner).\nID: ${tradeId}`;
    case "SKIP_ZONE_2":
      return `⚠️ *${trade.symbol} ${dirLabel}: Cancel 2nd Entry (DCA)*\n${alert.message}\nKeep Stop Loss at ${fmtPrice(trade.currentStopLoss)} (max 0.5R).\nID: ${tradeId}`;
    case "WEAKENING":
      return `⚠️ *${trade.symbol} ${dirLabel} MOMENTUM WEAKENING*${pxText}\n${alert.message}\nConsider closing early or tightening Stop Loss (Current SL: ${fmtPrice(trade.currentStopLoss)}).\nID: ${tradeId}`;
    case "CANCEL_FRONT_RUN":
    case "CANCEL_SHOCK":
    case "CANCEL_HTF_BREAK":
    case "CANCEL_STALE":
      return `🚫 *${trade.symbol} ${dirLabel} CANCEL UNFILLED LIMIT*\nReason: ${trade.closeReason ?? alert.message}\nID: ${tradeId}`;
    case "SL_HIT":
      return `${trade.realizedR >= 0 ? "🟡" : "🛑"} *${trade.symbol} ${dirLabel} CLOSED*${pxText}\n${trade.closeReason ?? "SL Hit"} | Final Realized: ${trade.realizedR >= 0 ? "+" : ""}${trade.realizedR.toFixed(2)}R\nID: ${tradeId}`;
  }
}
