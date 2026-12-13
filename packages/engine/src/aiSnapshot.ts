import { selectTopSrZones } from "./sr.js";
import { projectTrendlinePriceAtTime, selectTopTrendlines } from "./trendlines.js";
import type { Timeframe } from "./index.js";
import type {
  AnalysisResult,
  DailyBtcBiasResult,
  DerivativesContextSummary,
  MtfLiveEntry,
  PreEntryWatchPlan,
  ScenarioMapResult,
  TrendDirection,
} from "./types.js";

export interface FormatAiSnapshotInput {
  readonly symbol: string;
  readonly timeframe: Timeframe;
  readonly currentPrice: number;
  readonly dailyBtcBias: DailyBtcBiasResult | null;
  readonly mtfTrends: {
    readonly d1: TrendDirection;
    readonly h4: TrendDirection;
    readonly h1: TrendDirection;
    readonly m15: TrendDirection;
  };
  readonly analysis: AnalysisResult;
  readonly derivatives?: DerivativesContextSummary | null;
  readonly liveEntries: readonly MtfLiveEntry[];
  readonly watchPlans?: readonly PreEntryWatchPlan[];
  readonly scenarioMap: ScenarioMapResult;
}

function fmtPrice(value: number): string {
  if (!Number.isFinite(value)) return "N/A";
  if (Math.abs(value) >= 1000) return value.toFixed(2);
  if (Math.abs(value) >= 10) return value.toFixed(3);
  return value.toFixed(4);
}

/**
 * Formats full market structure, BTC bias, derivatives, live setups, and If-Then scenarios into Markdown.
 */
export function formatAiSnapshot(input: FormatAiSnapshotInput): string {
  const {
    symbol,
    timeframe,
    currentPrice,
    dailyBtcBias,
    mtfTrends,
    analysis,
    derivatives,
    liveEntries,
    watchPlans,
    scenarioMap,
  } = input;

  const lines: string[] = [];
  lines.push(`## AI Market Snapshot: ${symbol} (${timeframe}) @ ${fmtPrice(currentPrice)}`);
  lines.push("");

  lines.push("### 1. Daily BTC Macro Bias");
  if (dailyBtcBias) {
    lines.push(
      `- **Bias**: ${dailyBtcBias.bias} (Day: ${dailyBtcBias.dayKey} UTC, 1D: ${dailyBtcBias.d1Trend}, 4h: ${dailyBtcBias.h4Trend}, BTC: ${fmtPrice(dailyBtcBias.btcPrice)})`
    );
    if (dailyBtcBias.prevWeekHigh !== null && dailyBtcBias.prevWeekLow !== null) {
      lines.push(
        `- **Weekly Range**: PWH ${fmtPrice(dailyBtcBias.prevWeekHigh)} / PWL ${fmtPrice(dailyBtcBias.prevWeekLow)}`
      );
    }
    if (dailyBtcBias.prevMonthHigh !== null && dailyBtcBias.prevMonthLow !== null) {
      lines.push(
        `- **Monthly Range**: PMH ${fmtPrice(dailyBtcBias.prevMonthHigh)} / PML ${fmtPrice(dailyBtcBias.prevMonthLow)}`
      );
    }
  } else {
    lines.push("- Unavailable");
  }
  lines.push("");

  lines.push("### 2. MTF Structure Trends");
  lines.push(
    `- **1D**: ${mtfTrends.d1} | **4h**: ${mtfTrends.h4} | **1h**: ${mtfTrends.h1} | **15m**: ${mtfTrends.m15}`
  );
  lines.push("");

  lines.push(`### 3. Active Levels & Order Flow (${timeframe})`);
  const srZones = selectTopSrZones(analysis.srZones, currentPrice, 4);
  if (srZones.length > 0) {
    lines.push(
      `- **S/R Zones**: ${srZones
        .map(
          (z) =>
            `${z.role === "support" ? "BUY" : "SELL"} ${fmtPrice(z.low)}-${fmtPrice(z.high)} (str ${String(z.strength)}${z.flipCount > 0 ? ", flip" : ""})`
        )
        .join(" | ")}`
    );
  }
  const refTime =
    analysis.orderFlow.deltas[analysis.orderFlow.deltas.length - 1]?.time ??
    Math.floor(Date.now() / 1000);
  const trendlines = selectTopTrendlines(
    analysis.trendlines,
    refTime,
    currentPrice,
    3,
    false
  );
  if (trendlines.length > 0) {
    lines.push(
      `- **Trendlines**: ${trendlines
        .map(
          (tl) =>
            `${tl.side} @ ${fmtPrice(projectTrendlinePriceAtTime(tl, refTime))} (${String(tl.touchCount)}t)`
        )
        .join(" | ")}`
    );
  }
  if (analysis.volumeProfile) {
    lines.push(
      `- **Volume Profile**: POC ${fmtPrice(analysis.volumeProfile.poc)} | VAH ${fmtPrice(analysis.volumeProfile.vah)} | VAL ${fmtPrice(analysis.volumeProfile.val)}`
    );
  }
  lines.push("");

  lines.push("### 4. Derivatives Context");
  if (derivatives) {
    const fundingPct = (derivatives.fundingRate * 100).toFixed(4);
    const oiChg =
      derivatives.oiChange24hPct !== undefined && derivatives.oiChange24hPct !== null
        ? `${derivatives.oiChange24hPct.toFixed(2)}%`
        : "N/A";
    lines.push(
      `- **Funding Rate**: ${fundingPct}% (${derivatives.fundingExtreme ? "EXTREME" : "Normal"}) | **24h OI Change**: ${oiChg}`
    );
  } else {
    lines.push("- Spot/Perp derivatives context unavailable");
  }
  lines.push("");

  lines.push("### 5. Live Setups (Active / Pending Only)");
  if (liveEntries.length === 0) {
    lines.push("- No active/pending setups qualifying right now.");
  } else {
    for (const entry of liveEntries) {
      const s = entry.setup;
      const tierLabel =
        entry.riskTier === "full" ? "Full (1x)" : "Half (0.5x)";
      const chaseTag =
        entry.chaseStatus === "fresh"
          ? "FRESH PENDING"
          : entry.chaseStatus === "running_late"
            ? `LATE TO CHASE (+${String(Math.round(entry.progressToTp1Pct))}% to TP1)`
            : `ACTIVE · NEAR ENTRY (+${String(Math.round(entry.progressToTp1Pct))}% to TP1)`;
      lines.push(
        `- **${entry.category} [${entry.sourceTf}] ${s.direction.toUpperCase()} (${chaseTag})** | Score ${String(s.score)}/100 | Risk Tier: ${tierLabel}`
      );
      lines.push(
        `  Entry: ${fmtPrice(s.effectiveEntry)} | SL: ${fmtPrice(s.stopLoss)} | TP1: ${fmtPrice(s.tp1)} (${s.rewardRisk.toFixed(2)}R) | Reasons: ${s.reasonsLine}`
      );
      if (entry.warnings.length > 0) {
        lines.push(`  Warnings: ${entry.warnings.join("; ")}`);
      }
    }
  }
  lines.push("");

  if (watchPlans && watchPlans.length > 0) {
    lines.push("### 5b. Pre-Entry Watch Plans (Upcoming Limits)");
    for (const wp of watchPlans) {
      const tierLabel = wp.riskTier === "full" ? "Full (1x)" : "Half (0.5x)";
      lines.push(
        `- **${wp.status.toUpperCase()} (${wp.distancePct.toFixed(2)}% away) | ${wp.direction.toUpperCase()} [${wp.sourceTf}] ${wp.zoneLabel}** | Score ${String(wp.score)}/100 | Risk Tier: ${tierLabel}`
      );
      lines.push(
        `  Entry 1 (0.5R): ${fmtPrice(wp.entry1)} | Zone 2 (0.5R): ${fmtPrice(wp.zone2Entry)} | Hard SL: ${fmtPrice(wp.stopLoss)} | TP1: ${fmtPrice(wp.tp1)} (${wp.rewardRisk.toFixed(2)}R)`
      );
      if (wp.warnings.length > 0) {
        lines.push(`  Warnings: ${wp.warnings.join("; ")}`);
      }
      lines.push(`  Cancel Rules: ${wp.cancelRules.join("; ")}`);
    }
    lines.push("");
  }

  lines.push("### 6. If-Then Scenario Map & Magnets");
  if (scenarioMap.upsideMagnets.length > 0) {
    lines.push(
      `- **Upside Magnets**: ${scenarioMap.upsideMagnets
        .map((m) => `${m.label} @ ${fmtPrice(m.price)} (+${m.distancePct.toFixed(2)}%)`)
        .join(", ")}`
    );
  }
  if (scenarioMap.downsideMagnets.length > 0) {
    lines.push(
      `- **Downside Magnets**: ${scenarioMap.downsideMagnets
        .map((m) => `${m.label} @ ${fmtPrice(m.price)} (${m.distancePct.toFixed(2)}%)`)
        .join(", ")}`
    );
  }
  for (const summaryLine of scenarioMap.summaryLines) {
    lines.push(`- ${summaryLine}`);
  }
  lines.push("");
  lines.push("> *Analysis only, not financial advice.*");

  return lines.join("\n");
}
