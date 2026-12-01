export interface PriceRange {
  readonly from: number;
  readonly to: number;
}

export const DEFAULT_RIGHT_OFFSET_BARS = 8;
export const AWAY_FROM_LATEST_LEFT_BARS = -8;
export const AWAY_FROM_LATEST_RIGHT_BARS = 35;

/**
 * Returns true when the viewport is scrolled significantly left into history
 * or pushed far right into empty future whitespace beyond normal right margin.
 */
export function isAwayFromLatestPosition(
  scrollPosition: number,
  visibleSpan?: number
): boolean {
  if (!Number.isFinite(scrollPosition)) return false;
  const rightThreshold =
    visibleSpan !== undefined && Number.isFinite(visibleSpan) && visibleSpan > 0
      ? Math.max(AWAY_FROM_LATEST_RIGHT_BARS, visibleSpan * 0.25)
      : AWAY_FROM_LATEST_RIGHT_BARS;
  return (
    scrollPosition < AWAY_FROM_LATEST_LEFT_BARS ||
    scrollPosition > rightThreshold
  );
}

/**
 * Scales a visible price range around its center for Ctrl/Shift+Wheel zoom.
 * Negative deltaY zooms in (tightens span); positive deltaY zooms out (widens span).
 */
export function computeScaledPriceRange(
  range: PriceRange,
  wheelDelta: number,
  logScale: boolean
): PriceRange | null {
  if (
    !Number.isFinite(range.from) ||
    !Number.isFinite(range.to) ||
    range.to <= range.from ||
    !Number.isFinite(wheelDelta) ||
    wheelDelta === 0
  ) {
    return null;
  }

  const normalized = Math.max(-1, Math.min(1, wheelDelta / 100));
  const factor = Math.pow(1.12, normalized);

  if (logScale && range.from > 0 && range.to > 0) {
    const logFrom = Math.log(range.from);
    const logTo = Math.log(range.to);
    const mid = (logFrom + logTo) * 0.5;
    const half = (logTo - logFrom) * 0.5 * factor;
    return {
      from: Math.exp(mid - half),
      to: Math.exp(mid + half),
    };
  }

  const mid = (range.from + range.to) * 0.5;
  const half = (range.to - range.from) * 0.5 * factor;
  return {
    from: mid - half,
    to: mid + half,
  };
}
