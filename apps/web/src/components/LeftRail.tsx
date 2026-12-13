import type { ManualDrawingKind } from "@trading-app/engine";
import { useChartStore } from "../store/useChartStore.js";

interface ToolDef {
  readonly id: "pointer" | ManualDrawingKind;
  readonly glyph: string;
  readonly label: string;
  readonly title: string;
}

const TOOLS: readonly ToolDef[] = [
  { id: "pointer", glyph: "↖", label: "Pointer", title: "Pointer / Select & Edit (Esc)" },
  { id: "hline", glyph: "―", label: "H-Line", title: "Horizontal Line (1 click)" },
  { id: "trendline", glyph: "╱", label: "Trendline", title: "Trendline (2 clicks)" },
  { id: "box", glyph: "▭", label: "Box", title: "Zone Box (2 clicks)" },
  {
    id: "long_position",
    glyph: "▲",
    label: "Long Pos",
    title: "Long Position R:R Tool (1 click)",
  },
  {
    id: "short_position",
    glyph: "▼",
    label: "Short Pos",
    title: "Short Position R:R Tool (1 click)",
  },
];

export function LeftRail() {
  const activeTool = useChartStore((s) => s.activeTool);
  const setActiveTool = useChartStore((s) => s.setActiveTool);
  const manualDrawings = useChartStore((s) => s.manualDrawings);
  const clearSymbolDrawings = useChartStore((s) => s.clearSymbolDrawings);
  const symbol = useChartStore((s) => s.symbol);

  return (
    <aside className="tv-leftrail" aria-label="Drawing tools">
      {TOOLS.map((tool) => {
        const isActive = activeTool === tool.id;
        return (
          <button
            key={tool.id}
            type="button"
            aria-label={tool.label}
            aria-pressed={isActive}
            title={tool.title}
            onClick={() => {
              setActiveTool(tool.id);
            }}
            style={{
              width: "34px",
              height: "32px",
              borderRadius: "4px",
              border: `1px solid ${isActive ? "#2962ff" : "transparent"}`,
              background: isActive ? "rgba(41, 98, 255, 0.22)" : "transparent",
              color:
                tool.id === "long_position"
                  ? "#26a69a"
                  : tool.id === "short_position"
                    ? "#ef5350"
                    : isActive
                      ? "#ffffff"
                      : "#9598a1",
              fontSize: "14px",
              fontWeight: 700,
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {tool.glyph}
          </button>
        );
      })}

      <div
        style={{
          width: "24px",
          height: "1px",
          background: "#2a2e39",
          margin: "2px 0",
        }}
      />

      <button
        type="button"
        aria-label="Clear Drawings"
        title={`Clear all manual drawings on ${symbol}`}
        disabled={manualDrawings.length === 0}
        onClick={() => {
          if (manualDrawings.length === 0) return;
          if (
            window.confirm(
              `Clear all ${String(manualDrawings.length)} manual drawings for ${symbol}?`
            )
          ) {
            void clearSymbolDrawings(symbol);
          }
        }}
        style={{
          width: "34px",
          height: "32px",
          borderRadius: "4px",
          border: "1px solid transparent",
          background: "transparent",
          color: manualDrawings.length > 0 ? "#ef5350" : "#4b5563",
          fontSize: "13px",
          cursor: manualDrawings.length > 0 ? "pointer" : "not-allowed",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        🗑
      </button>
    </aside>
  );
}
