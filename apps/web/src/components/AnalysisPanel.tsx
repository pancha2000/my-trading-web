import { useState } from "react";
import { useChartStore } from "../store/useChartStore.js";

type LayerId = "swings" | "structure" | "sr";

const TREND_LABELS = {
  bullish: "Bullish",
  bearish: "Bearish",
  ranging: "Ranging",
} as const;

export function AnalysisPanel() {
  const layers = useChartStore((s) => s.layers);
  const updateLayers = useChartStore((s) => s.updateLayers);
  const analysisResult = useChartStore((s) => s.analysisResult);
  const [expanded, setExpanded] = useState<Record<LayerId, boolean>>({
    swings: false,
    structure: false,
    sr: false,
  });

  const toggleExpand = (id: LayerId) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const trend = analysisResult?.structure.trend ?? "ranging";
  const activeSrCount =
    analysisResult?.srZones.filter((z) => z.status === "active").length ?? 0;
  const internalCount = analysisResult?.swings.internal.length ?? 0;
  const majorCount = analysisResult?.swings.major.length ?? 0;

  return (
    <aside className="tv-analysis-panel" aria-label="Analysis">
      <div className="tv-panel-header">
        <span>Analysis</span>
        <span className={`tv-trend-badge is-${trend}`}>
          {TREND_LABELS[trend]}
        </span>
      </div>

      <div className="tv-panel-list">
        {/* Swings Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.swings.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    swings: { ...prev.swings, enabled: checked },
                  }));
                }}
              />
              <span>Swings</span>
            </label>
            <span className="tv-layer-count">
              {internalCount}/{majorCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Major swing color"
              value={layers.swings.majorColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  swings: { ...prev.swings, majorColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Swings settings"
              aria-expanded={expanded.swings}
              onClick={() => {
                toggleExpand("swings");
              }}
            >
              {expanded.swings ? "▴" : "▾"}
            </button>
          </div>

          {expanded.swings && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Internal N</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={layers.swings.internalN}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(20, Number(e.target.value) || 3)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      swings: { ...prev.swings, internalN: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Major N</span>
                <input
                  type="number"
                  min={2}
                  max={50}
                  value={layers.swings.majorN}
                  onChange={(e) => {
                    const val = Math.max(
                      2,
                      Math.min(50, Number(e.target.value) || 10)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      swings: { ...prev.swings, majorN: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Internal Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.swings.internalColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      swings: { ...prev.swings, internalColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Market Structure Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.structure.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    structure: { ...prev.structure, enabled: checked },
                  }));
                }}
              />
              <span>Market Structure</span>
            </label>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Bullish structure color"
              value={layers.structure.bullishColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  structure: { ...prev.structure, bullishColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="Structure settings"
              aria-expanded={expanded.structure}
              onClick={() => {
                toggleExpand("structure");
              }}
            >
              {expanded.structure ? "▴" : "▾"}
            </button>
          </div>

          {expanded.structure && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Bullish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.structure.bullishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      structure: { ...prev.structure, bullishColor: color },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Bearish Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.structure.bearishColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      structure: { ...prev.structure, bearishColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>

        {/* Support & Resistance Layer */}
        <div className="tv-layer-item">
          <div className="tv-layer-row">
            <label className="tv-layer-toggle">
              <input
                type="checkbox"
                checked={layers.sr.enabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateLayers((prev) => ({
                    ...prev,
                    sr: { ...prev.sr, enabled: checked },
                  }));
                }}
              />
              <span>S/R Zones</span>
            </label>
            <span className="tv-layer-count">
              {Math.min(activeSrCount, layers.sr.maxZones)}/{activeSrCount}
            </span>
            <input
              type="color"
              className="tv-color-swatch"
              aria-label="Support zone color"
              value={layers.sr.supportColor}
              onChange={(e) => {
                const color = e.target.value;
                updateLayers((prev) => ({
                  ...prev,
                  sr: { ...prev.sr, supportColor: color },
                }));
              }}
            />
            <button
              type="button"
              className="tv-expander-btn"
              aria-label="S/R settings"
              aria-expanded={expanded.sr}
              onClick={() => {
                toggleExpand("sr");
              }}
            >
              {expanded.sr ? "▴" : "▾"}
            </button>
          </div>

          {expanded.sr && (
            <div className="tv-layer-settings">
              <label className="tv-setting-field">
                <span>Lookback</span>
                <input
                  type="number"
                  min={50}
                  max={5000}
                  step={50}
                  value={layers.sr.lookbackCandles}
                  onChange={(e) => {
                    const val = Math.max(
                      50,
                      Math.min(5000, Number(e.target.value) || 500)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, lookbackCandles: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>ATR Tolerance</span>
                <input
                  type="number"
                  min={0.1}
                  max={3}
                  step={0.1}
                  value={layers.sr.atrTolerance}
                  onChange={(e) => {
                    const val = Math.max(
                      0.1,
                      Math.min(3, Number(e.target.value) || 0.5)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, atrTolerance: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Max Zones</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={layers.sr.maxZones}
                  onChange={(e) => {
                    const val = Math.max(
                      1,
                      Math.min(20, Number(e.target.value) || 6)
                    );
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, maxZones: val },
                    }));
                  }}
                />
              </label>
              <label className="tv-setting-field">
                <span>Resistance Color</span>
                <input
                  type="color"
                  className="tv-color-swatch"
                  value={layers.sr.resistanceColor}
                  onChange={(e) => {
                    const color = e.target.value;
                    updateLayers((prev) => ({
                      ...prev,
                      sr: { ...prev.sr, resistanceColor: color },
                    }));
                  }}
                />
              </label>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
