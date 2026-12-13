import { useState } from "react";

interface GuideViewProps {
  readonly onBackToChart: () => void;
  readonly onOpenTrades?: () => void;
}

type GuideTab = "api" | "strategy" | "drawings";

function CopyCodeBlock({
  title,
  code,
}: {
  readonly title: string;
  readonly code: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      style={{
        background: "#131722",
        border: "1px solid #2a2e39",
        borderRadius: "6px",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "7px 12px",
          background: "#1a1e29",
          borderBottom: "1px solid #2a2e39",
        }}
      >
        <span style={{ fontSize: "12px", fontWeight: 600, color: "#d1d4dc" }}>
          {title}
        </span>
        <button
          type="button"
          onClick={() => {
            void handleCopy();
          }}
          style={{
            background: copied ? "rgba(38, 166, 154, 0.2)" : "#2a2e39",
            color: copied ? "#26a69a" : "#d1d4dc",
            border: `1px solid ${copied ? "#26a69a" : "#363a45"}`,
            borderRadius: "4px",
            padding: "3px 10px",
            fontSize: "11px",
            fontWeight: 600,
            cursor: "pointer",
          }}
        >
          {copied ? "Copied!" : "Copy"}
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: "12px",
          fontSize: "12px",
          lineHeight: 1.5,
          color: "#d1d4dc",
          overflowX: "auto",
          fontFamily:
            'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
        }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

function SectionCard({
  title,
  badge,
  children,
}: {
  readonly title: string;
  readonly badge?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section
      style={{
        background: "#1e222d",
        border: "1px solid #2a2e39",
        borderRadius: "6px",
        padding: "16px",
        display: "flex",
        flexDirection: "column",
        gap: "10px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <h2 style={{ margin: 0, fontSize: "15px", fontWeight: 700, color: "#ffffff" }}>
          {title}
        </h2>
        {badge && (
          <span
            style={{
              fontSize: "11px",
              fontWeight: 600,
              padding: "2px 7px",
              borderRadius: "4px",
              background: "rgba(41, 98, 255, 0.16)",
              color: "#70a2ff",
              border: "1px solid rgba(41, 98, 255, 0.4)",
            }}
          >
            {badge}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

export function GuideView({ onBackToChart, onOpenTrades }: GuideViewProps) {
  const [tab, setTab] = useState<GuideTab>("api");
  const baseUrl =
    typeof window !== "undefined"
      ? window.location.origin
      : "https://chart.example.com";

  const curlSnippet = `# 1. Poll latest signals, trade updates & daily BTC bias
curl -s -H "x-bot-key: trb_YOUR_KEY_HERE" \\
  "${baseUrl}/api/bot/events?afterId=0"

# 2. Query any coin's formatted SMC signal card
curl -s -H "x-bot-key: trb_YOUR_KEY_HERE" \\
  "${baseUrl}/api/bot/signal/btc"

# 3. Start tracking the top live/watch setup on ETH
curl -s -X POST -H "x-bot-key: trb_YOUR_KEY_HERE" \\
  -H "Content-Type: application/json" \\
  -d '{"symbol":"ETHUSDT"}' \\
  "${baseUrl}/api/bot/track"`;

  const pollingSnippet = `// Node 18+/22+ zero-dependency polling worker (runs every 30s)
const BASE_URL = "${baseUrl}";
const BOT_KEY = process.env.TRADING_BOT_KEY; // trb_...
let afterId = 0;

async function pollEvents() {
  const res = await fetch(\`\${BASE_URL}/api/bot/events?afterId=\${afterId}&limit=50\`, {
    headers: { "x-bot-key": BOT_KEY },
  });
  if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
  const { events, latestId } = await res.json();

  for (const ev of events) {
    // Send ev.textMessage to your WhatsApp/Telegram chat or channel
    await sendToChat(ev.textMessage);
  }
  afterId = latestId;
}

setInterval(() => {
  pollEvents().catch((err) => console.error("Poll error:", err.message));
}, 30_000);
pollEvents().catch(console.error);`;

  const commandSnippet = `// Example chat command router for WhatsApp (whatsapp-web.js / Baileys) or Telegram
async function handleBotCommand(text, reply) {
  const [cmd, arg] = text.trim().toLowerCase().split(/\\s+/);
  const headers = { "x-bot-key": process.env.TRADING_BOT_KEY };

  if (cmd === "!bias") {
    const r = await fetch("${baseUrl}/api/bot/bias", { headers });
    const data = await r.json();
    return reply(data.text);
  }

  if (cmd === "!scan") {
    const r = await fetch("${baseUrl}/api/bot/scan?limit=10", { headers });
    const data = await r.json();
    return reply(data.text);
  }

  if (cmd === "!signal" && arg) {
    const r = await fetch(\`${baseUrl}/api/bot/signal/\${encodeURIComponent(arg)}\`, { headers });
    const data = await r.json();
    return reply(data.text || data.error);
  }

  if (cmd === "!trades") {
    const r = await fetch("${baseUrl}/api/bot/trades", { headers });
    const data = await r.json();
    return reply(data.text);
  }
}`;

  const webhookSnippet = `// Optional server .env push configuration:
// BOT_WEBHOOK_URL=https://your-bot.example.com/webhook
// BOT_WEBHOOK_SECRET=your-hmac-secret

import crypto from "node:crypto";

export function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signatureHeader ?? ""), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`;

  const endpoints = [
    {
      method: "GET",
      path: "/api/bot/events?afterId=0&limit=50",
      desc: "Incremental cursor queue emitting A+ signal cards, live trade lifecycle alerts (TP1/SL/BE/trail), and daily BTC bias.",
    },
    {
      method: "GET",
      path: "/api/bot/bias",
      desc: "Returns today's deterministic Daily BTC Bias (BUY / SELL / RANGING), 1D/4h trend state, and formatted chat text.",
    },
    {
      method: "GET",
      path: "/api/bot/scan?limit=10",
      desc: "2-Stage crypto perpetual screener ranked by live setup quality, nearby watch plans, and relative strength.",
    },
    {
      method: "GET",
      path: "/api/bot/signal/:symbol",
      desc: "Evaluates symbol (accepts short names like btc or full BTCUSDT) and returns formatted signal card or scenario summary.",
    },
    {
      method: "GET",
      path: "/api/bot/trades",
      desc: "Lists tracked trades alongside journal statistics (winRate, totalR, active/pending count) and formatted summary text.",
    },
    {
      method: "POST",
      path: "/api/bot/track",
      desc: "Starts 24/7 monitoring for { symbol } (auto-selects top live/watch setup) or explicit entry/SL/TP prices.",
    },
    {
      method: "POST",
      path: "/api/bot/trades/:id/action",
      desc: "Runs cancel, move_be, skip_zone2, or close_now using either the full trade ID or a unique 6+ char prefix.",
    },
  ] as const;

  const drawingTools = [
    {
      tool: "Pointer",
      shortcut: "Esc",
      usage:
        "Default mode. Click any drawing to select it, drag circular handles to reshape, or drag anywhere inside an unlocked drawing body to move it.",
    },
    {
      tool: "H-Line",
      shortcut: "—",
      usage:
        "Single click places a full-width horizontal support/resistance price line with a right-axis price badge.",
    },
    {
      tool: "H-Ray",
      shortcut: "—",
      usage:
        "Single click anchors a horizontal level at a specific candle and extends right only from that point.",
    },
    {
      tool: "Trendline",
      shortcut: "—",
      usage:
        "Two clicks define p1 and p2. Use the floating toolbar to toggle Extend Right when projecting dynamic S/R channels.",
    },
    {
      tool: "Box",
      shortcut: "—",
      usage:
        "Two clicks mark diagonal corners of a shaded Order Block, supply/demand shelf, or consolidation range.",
    },
    {
      tool: "Fib / OTE",
      shortcut: "—",
      usage:
        "Two clicks anchor swing start and end, rendering levels 0, 0.5, 0.618, 0.705, 0.786, and 1 with shaded 0.618-0.786 OTE zone.",
    },
    {
      tool: "Long / Short Position",
      shortcut: "—",
      usage:
        "Single click places an editable entry, stop loss, and take profit box showing live Risk%, Reward%, R:R, plus 1-click Track Trade.",
    },
    {
      tool: "Measure Ruler",
      shortcut: "—",
      usage:
        "Two clicks inspect price move (%), bar count, and elapsed time on screen without saving a persistent drawing.",
    },
    {
      tool: "Wick Magnet",
      shortcut: "M",
      usage:
        "Snaps tool placements, handle drags, and measurements to the nearest candle OHLC/wick price.",
    },
  ] as const;

  return (
    <div
      style={{
        height: "100vh",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        background: "#131722",
        color: "#d1d4dc",
        fontFamily:
          'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      }}
    >
      <header
        style={{
          flexShrink: 0,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
          padding: "10px 16px",
          background: "#1e222d",
          borderBottom: "1px solid #2a2e39",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={onBackToChart}
            style={{
              background: "#2a2e39",
              color: "#ffffff",
              border: "1px solid #363a45",
              borderRadius: "4px",
              padding: "5px 10px",
              fontSize: "12px",
              cursor: "pointer",
            }}
          >
            ← Chart
          </button>
          <h1 style={{ margin: 0, fontSize: "16px", fontWeight: 700, color: "#ffffff" }}>
            Trading System &amp; Bot API Guide
          </h1>
          <span
            style={{
              fontSize: "11px",
              color: "#9598a1",
              border: "1px solid #363a45",
              borderRadius: "4px",
              padding: "2px 6px",
            }}
          >
            Documentation &amp; reference — analysis only, not financial advice.
          </span>
        </div>

        <nav
          aria-label="Guide Sections"
          style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}
        >
          {(
            [
              { id: "api", label: "Bot API & Connect" },
              { id: "strategy", label: "Indicators & Strategy" },
              { id: "drawings", label: "Drawing Tools & Shortcuts" },
            ] as const
          ).map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                }}
                style={{
                  background: active ? "#2962ff" : "#2a2e39",
                  color: active ? "#ffffff" : "#d1d4dc",
                  border: `1px solid ${active ? "#2962ff" : "#363a45"}`,
                  borderRadius: "4px",
                  padding: "5px 12px",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      <main
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "16px",
        }}
      >
        <div
          style={{
            maxWidth: "1060px",
            margin: "0 auto",
            display: "flex",
            flexDirection: "column",
            gap: "16px",
            paddingBottom: "24px",
          }}
        >
          {tab === "api" && (
            <>
              <SectionCard title="1. Quick Start & Authentication" badge={`Base URL: ${baseUrl}`}>
                <p style={{ margin: 0, fontSize: "13px", lineHeight: 1.55, color: "#d1d4dc" }}>
                  Connect external WhatsApp, Telegram, or custom automation bots without modifying server code.
                  Keys are generated inside the web UI, hashed with SHA-256 in SQLite, and scoped cleanly to the{" "}
                  <code>/api/bot/*</code> endpoints.
                </p>
                <ol
                  style={{
                    margin: "4px 0 0",
                    paddingLeft: "20px",
                    fontSize: "13px",
                    lineHeight: 1.65,
                    color: "#d1d4dc",
                  }}
                >
                  <li>
                    Sign in as <strong>Owner</strong> on the Chart top bar, then open{" "}
                    {onOpenTrades ? (
                      <button
                        type="button"
                        onClick={onOpenTrades}
                        style={{
                          background: "none",
                          border: "none",
                          padding: 0,
                          color: "#70a2ff",
                          textDecoration: "underline",
                          cursor: "pointer",
                          fontSize: "13px",
                          fontWeight: 600,
                        }}
                      >
                        /trades
                      </button>
                    ) : (
                      <code>/trades</code>
                    )}{" "}
                    → <strong>API Keys</strong>.
                  </li>
                  <li>
                    Enter a label (e.g. <em>WhatsApp VPS Bot</em>) and click <strong>Generate Key</strong>.
                    Copy the one-time <code>trb_...</code> token immediately.
                  </li>
                  <li>
                    Send the token in every request header via <code>x-bot-key: &lt;YOUR_KEY&gt;</code> or{" "}
                    <code>Authorization: Bearer &lt;YOUR_KEY&gt;</code>. Revoking a key immediately returns HTTP{" "}
                    <code>401</code>.
                  </li>
                </ol>
              </SectionCard>

              <SectionCard title="2. Bot Endpoint Reference">
                <div style={{ overflowX: "auto" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: "12px",
                    }}
                  >
                    <thead>
                      <tr style={{ borderBottom: "1px solid #2a2e39", color: "#9598a1", textAlign: "left" }}>
                        <th style={{ padding: "8px 10px" }}>Method</th>
                        <th style={{ padding: "8px 10px" }}>Endpoint</th>
                        <th style={{ padding: "8px 10px" }}>Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      {endpoints.map((ep) => (
                        <tr key={ep.path} style={{ borderBottom: "1px solid #2a2e39" }}>
                          <td style={{ padding: "8px 10px", fontWeight: 700, color: ep.method === "POST" ? "#f7a600" : "#26a69a" }}>
                            {ep.method}
                          </td>
                          <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                            <code style={{ color: "#ffffff" }}>{ep.path}</code>
                          </td>
                          <td style={{ padding: "8px 10px", color: "#d1d4dc", lineHeight: 1.45 }}>
                            {ep.desc}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionCard>

              <SectionCard title="3. Ready-to-Run Integration Snippets">
                <CopyCodeBlock title="cURL Quick Test" code={curlSnippet} />
                <CopyCodeBlock title="Minimal Node.js Polling Loop (30s cursor)" code={pollingSnippet} />
                <CopyCodeBlock title="Bot Command Handler (!bias / !scan / !signal / !trades)" code={commandSnippet} />
                <CopyCodeBlock title="Optional Webhook Push + HMAC Verification" code={webhookSnippet} />
              </SectionCard>
            </>
          )}

          {tab === "strategy" && (
            <>
              <SectionCard title="Daily BTC Bias & Intraday Caution" badge="00:05 UTC Daily">
                <ul style={{ margin: 0, paddingLeft: "20px", fontSize: "13px", lineHeight: 1.65 }}>
                  <li>
                    <strong style={{ color: "#26a69a" }}>BUY</strong>: Daily (<code>1D</code>) trend is bullish and{" "}
                    <code>4h</code> is not bearish. Favors long setups in discount zones.
                  </li>
                  <li>
                    <strong style={{ color: "#ef5350" }}>SELL</strong>: Daily (<code>1D</code>) trend is bearish and{" "}
                    <code>4h</code> is not bullish. Favors short setups in premium zones.
                  </li>
                  <li>
                    <strong style={{ color: "#f7a600" }}>RANGING</strong>: <code>1D</code> and <code>4h</code> conflict
                    or consolidate. Altcoin setups automatically downgrade to <code>0.5x</code> risk (<code>half</code>)
                    and automated A+ signals pause.
                  </li>
                  <li>
                    <strong>Intraday BTC Reversal Caution</strong>: Fires when live BTC moves <code>&gt;= 3.0%</code>{" "}
                    intraday or <code>&gt;= 4.0%</code> over 24h counter to the daily bias, protecting against fakeouts
                    until the next daily candle closes.
                  </li>
                </ul>
              </SectionCard>

              <SectionCard title="2-Stage Pro Market Screener (/scanner)" badge="1GB-RAM Sequential">
                <ul style={{ margin: 0, paddingLeft: "20px", fontSize: "13px", lineHeight: 1.65 }}>
                  <li>
                    <strong>Crypto-Only Filter</strong>: Scans native Binance USDT-M crypto perpetuals meeting minimum
                    24h volume (default <code>$50M</code>), excluding non-crypto equity, commodity, index, and FX contracts.
                  </li>
                  <li>
                    <strong>Relative Strength &amp; Derivatives</strong>: Scores coins on multi-timeframe alignment,
                    outperformance vs BTC, funding crowding warnings (<code>|rate| &gt;= 0.05%</code>), and distance to
                    active POIs.
                  </li>
                  <li>
                    <strong>Fresh vs Running Late Tagging</strong>: Unfilled limit setups stay tagged{" "}
                    <strong style={{ color: "#26a69a" }}>Fresh</strong>; active entries within <code>35%</code> of TP1
                    distance show <strong>Near Entry</strong>; entries already <code>&gt;= 35%</code> toward TP1 carry a{" "}
                    <strong style={{ color: "#f7a600" }}>Late to Chase</strong> warning.
                  </li>
                  <li>
                    <strong>Pre-Entry Watch Plans</strong>: Highlights up to 3 upcoming untouched <code>4h</code>/<code>1D</code>{" "}
                    OB, S/R, or FVG limit zones (<code>0.25%–12%</code> away) complete with Zone 1 + Zone 2 split prices,
                    Hard SL, cancel rules, and 1-click <strong>Inspect in Chart</strong>.
                  </li>
                </ul>
              </SectionCard>

              <SectionCard title="Causal SMC Overlays & Volatility Guard" badge="No Look-Ahead">
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                    gap: "10px",
                    fontSize: "12.5px",
                    lineHeight: 1.55,
                  }}
                >
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <strong style={{ color: "#ffffff" }}>BOS / CHoCH &amp; Structure</strong>
                    <p style={{ margin: "4px 0 0", color: "#9598a1" }}>
                      Body-close confirmed breaks on Major and Internal swing pivots. Trends update immediately on the
                      closing bar that breaks protected structure.
                    </p>
                  </div>
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <strong style={{ color: "#ffffff" }}>FVG / IFVG &amp; OB / Breakers</strong>
                    <p style={{ margin: "4px 0 0", color: "#9598a1" }}>
                      Unfilled gaps flip into Inverse FVGs (IFVG) once closed through; invalidated Order Blocks become
                      Breakers tagged <code>confirmed</code> if an opposite BOS/CHoCH formed before failure.
                    </p>
                  </div>
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <strong style={{ color: "#ffffff" }}>BUY / SELL Zones &amp; Liquidity</strong>
                    <p style={{ margin: "4px 0 0", color: "#9598a1" }}>
                      Causal S/R bands capped at <code>&lt;= 1.5x ATR</code> with S/R flip bonus and automatic chop
                      invalidation after <code>&gt; 3</code> flips, paired with EQH/EQL and PDH/PDL sweeps.
                    </p>
                  </div>
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <strong style={{ color: "#ffffff" }}>Volume Profile &amp; Order Flow Shocks</strong>
                    <p style={{ margin: "4px 0 0", color: "#9598a1" }}>
                      Rolling causal POC/VAH/VAL confluence plus taker delta, passive absorption, and{" "}
                      <code>&gt;= 3.5x ATR + 3.0x Vol</code> Volatility Shock cooldown blocking knife-catches.
                    </p>
                  </div>
                </div>
              </SectionCard>

              <SectionCard title="24/7 Trade Monitor & Strict A+ Signal Gate" badge="Max 4 Auto Signals / Day">
                <ul style={{ margin: 0, paddingLeft: "20px", fontSize: "13px", lineHeight: 1.65 }}>
                  <li>
                    <strong>Two-Zone Split (<code>0.5R + 0.5R</code>)</strong>: Allocates <code>0.5x</code> risk at Entry 1
                    and reserves <code>0.5x</code> for the deeper Zone 2 limit strictly inside the same Fixed Hard SL (no
                    martingale, no widening stop).
                  </li>
                  <li>
                    <strong>Pre-Fill &amp; Zone 2 Guards</strong>: Auto-cancels pending setups on TP1 front-run, volatility
                    shock into entry, opposite HTF flip, or 48h expiry. Emits <code>SKIP_ZONE_2</code> if a shock or HTF
                    flip occurs after Entry 1 fills.
                  </li>
                  <li>
                    <strong>50% / 30% / 20% Runner Lifecycle</strong>: Takes <code>50%</code> off at TP1 and emits{" "}
                    <code>MOVE_SL_BE</code>; takes <code>30%</code> at TP2 and moves SL to TP1; trails final{" "}
                    <code>20%</code> behind <code>4h</code> swing structure (<code>TRAIL_SL</code>) while checking{" "}
                    <code>WEAKENING</code> reversal warnings.
                  </li>
                  <li>
                    <strong>Strict A+ Auto-Signal Gate</strong>: Only promotes setups to automated bot alerts when BTC daily
                    bias is directional, intraday caution is off, daily quota (<code>MAX_DAILY_SIGNALS=4</code>) remains,{" "}
                    <code>riskTier === &quot;full&quot;</code>, <code>score &gt;= 75</code>, <code>R:R &gt;= 2.2</code>,
                    and entry is fresh/near-entry (or Watch Plan <code>&lt;= 1.0%</code>).
                  </li>
                </ul>
              </SectionCard>
            </>
          )}

          {tab === "drawings" && (
            <>
              <SectionCard title="Left-Rail Drawing & Measurement Tools" badge="SQLite Persistent">
                <div style={{ overflowX: "auto" }}>
                  <table
                    style={{
                      width: "100%",
                      borderCollapse: "collapse",
                      fontSize: "12px",
                    }}
                  >
                    <thead>
                      <tr style={{ borderBottom: "1px solid #2a2e39", color: "#9598a1", textAlign: "left" }}>
                        <th style={{ padding: "8px 10px" }}>Tool</th>
                        <th style={{ padding: "8px 10px" }}>Shortcut</th>
                        <th style={{ padding: "8px 10px" }}>How to Use</th>
                      </tr>
                    </thead>
                    <tbody>
                      {drawingTools.map((row) => (
                        <tr key={row.tool} style={{ borderBottom: "1px solid #2a2e39" }}>
                          <td style={{ padding: "8px 10px", fontWeight: 700, color: "#ffffff", whiteSpace: "nowrap" }}>
                            {row.tool}
                          </td>
                          <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                            <code style={{ color: "#70a2ff" }}>{row.shortcut}</code>
                          </td>
                          <td style={{ padding: "8px 10px", color: "#d1d4dc", lineHeight: 1.45 }}>
                            {row.usage}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionCard>

              <SectionCard title="Pin 📌, Whole-Body Drag, Lock & Cross-TF Visibility">
                <ul style={{ margin: 0, paddingLeft: "20px", fontSize: "13px", lineHeight: 1.65 }}>
                  <li>
                    <strong>Direct Click-on-Chart to Pin 📌</strong>: In Manual or Auto Inspect mode, click any engine
                    overlay (Order Block, FVG/IFVG, Breaker, BUY/SELL Zone, Auto Trendline, or Trade Setup) to inspect it
                    with the floating toolbar and <strong>Pin to Manual</strong> into SQLite.
                  </li>
                  <li>
                    <strong>Whole-Body Drag Move &amp; Handles</strong>: With <strong>Pointer</strong> active, drag circular
                    control points to adjust one vertex, or drag inside an unlocked drawing body to translate the entire
                    shape across bars and price while keeping exact box height and Position R:R.
                  </li>
                  <li>
                    <strong>Lock / Unlock &amp; Color / Label</strong>: Lock key levels from the floating toolbar so
                    accidental clicks cannot move or delete them.
                  </li>
                  <li>
                    <strong>Cross-Timeframe Visibility (<code>All TFs</code> vs <code>&lt;= Source TF</code>)</strong>:
                    Choose <code>&lt;= Source TF</code> to keep a <code>4h</code> or <code>1D</code> zone visible on{" "}
                    <code>1h</code> and <code>15m</code> without cluttering higher timeframes.
                  </li>
                </ul>
              </SectionCard>

              <SectionCard title="Keyboard Shortcuts Reference">
                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                    gap: "10px",
                    fontSize: "12.5px",
                  }}
                >
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <code style={{ color: "#70a2ff", fontWeight: 700 }}>M</code>
                    <div style={{ color: "#d1d4dc", marginTop: "4px" }}>Toggle Wick / OHLC Magnet on or off.</div>
                  </div>
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <code style={{ color: "#70a2ff", fontWeight: 700 }}>Esc</code>
                    <div style={{ color: "#d1d4dc", marginTop: "4px" }}>Cancel in-progress tool/measure and switch to Pointer.</div>
                  </div>
                  <div style={{ background: "#131722", padding: "10px 12px", borderRadius: "6px", border: "1px solid #2a2e39" }}>
                    <code style={{ color: "#70a2ff", fontWeight: 700 }}>Delete / Backspace</code>
                    <div style={{ color: "#d1d4dc", marginTop: "4px" }}>Delete currently selected unlocked manual drawing.</div>
                  </div>
                </div>
              </SectionCard>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
