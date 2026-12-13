# Engine Differences vs LuxAlgo "Smart Money Concepts"

This document lists the concrete, intentional differences between this application's deterministic SMC/ICT analysis engine (`@trading-app/engine`) and LuxAlgo's TradingView *Smart Money Concepts* indicator.

Every rule in this engine is **strictly causal (no look-ahead, no repainting on closed candles)** and operates exclusively on **closed** candles.

---

## 1. Swing Points (Swings)

- **Our Engine (`detectSwings`)**:
  - Uses explicit symmetric fractal confirmation windows: `internalSwingN` (default `3`) and `majorSwingN` (default `10`).
  - A pivot at candle `i` is **not emitted until candle `i + N` closes** (`formedAt = candles[i + N].time`). Strict inequality (`>`) on the left `N` bars and `>=` on the right `N` bars prevents duplicate plateaus from emitting repeated pivots.
- **LuxAlgo SMC**:
  - Uses asymmetrical/internal `length` (`5` vs `50` defaults) via `ta.pivothigh` / running leg breakout detection (`leg()` state machine) rather than exposing independent major/internal fractal confirmation timestamps, and commonly plots historical pivots on past bars immediately after detection without separating `pivotTime` from `formedAt`.

---

## 2. Market Structure (`HH`, `HL`, `LH`, `LL`)

- **Our Engine (`detectMarketStructure`)**:
  - Runs strictly on **confirmed major swings** (`majorSwingN`, default `10`).
  - Collapses consecutive same-direction pivots by keeping only a **more extreme** consecutive pivot (`high > prevHigh` or `low < prevLow`), marking replaced prior labels `status: "superseded"` with `supersededAt` instead of erasing history.
  - Derives chart trend (`bullish`, `bearish`, `ranging`) from the latest two active alternating labels (`HH`/`HL` -> `bullish`, `LH`/`LL` -> `bearish`, otherwise `ranging`).
- **LuxAlgo SMC**:
  - Assigns `HH/HL/LH/LL` strictly at swing-break confirmation inside its BOS/CHoCH leg state machine (`swing` trend) and overwrites/removes replaced historical swing states in Pine Script arrays rather than maintaining causal `formedAt` / `supersededAt` lifecycles.

---

## 3. BOS & CHoCH (`detectStructureBreaks`)

- **Our Engine**:
  - **Candle-body closes only**: A break requires `close > level` (bullish) or `close < level` (bearish). A wick-only move past a pivot does **not** trigger BOS or CHoCH (instead, a one-time wick-only sweep record is logged).
  - **Strict protected level for CHoCH**:
    - Once a trend is established by a BOS/CHoCH, `protectedLow` (in an uptrend) or `protectedHigh` (in a downtrend) is anchored strictly to the **structural extreme** between the prior protected anchor (or broken pivot) and the breaking candle.
    - No CHoCH can happen before an initial BOS/CHoCH establishes a trend (`trendBefore === "none"` -> first break is always `BOS`).
    - In a bearish trend, a bearish body close beyond a low is always `BOS`, never `CHoCH` — `CHoCH` strictly flips the trend of that scope (`bullish <-> bearish`).
  - **Independent trend state per scope**: `internal` (`internalSwingN = 3`) and `major` (`majorSwingN = 10`) maintain completely separate `trend`, `protectedLow`, `protectedHigh`, and broken-pivot tracking. A pivot can only be broken once (`brokenSwingIds`).
  - **Display (`selectStructureBreaks`)**: Time-based (draws all loaded events, configurable `maxEvents` default `50`), with solid lines for `major`, dashed lines and `[Int]` prefix for `internal`.
- **LuxAlgo SMC**:
  - Often allows **wick or close** crossover modes and can emit CHoCH against unconfirmed/rolling swing highs/lows without tracking strict trend-causing protected lows/highs per independent scope.
  - LuxAlgo plots a fixed internal/swing history lookback on Pine Script objects rather than separating `Internal` / `Major` / `Both` toggles with distinct solid/dashed styling and sweep separation.

---

## 4. Support & Resistance Zones (`detectSrZones`)

- **Our Engine**:
  - Clusters **confirmed major swings** within `srAtrTolerance * ATR(14)` (default `0.5 * ATR(14)`) over `srLookbackCandles` (default `500`), anchored to a frozen causal band (`low..high` around cluster median/bounds) once at least 2 pivots agree.
  - **Strict non-overlap rule**: Whenever a newly formed or updated band overlaps or touches an existing active zone, the zones merge cleanly (strength = sum of cluster strengths, bounds = union `[minLow, maxHigh]`, frozen at the later `formedAt`, prior zones marked `status: "merged"`).
  - Labels show role and strength (`R x<strength>` / `S x<strength>`), and `selectTopSrZones` picks up to `srMaxZones` (default `6`) active zones ranked by strength and proximity to current price.
- **LuxAlgo SMC**:
  - Does not include merged, causally frozen S/R swing-cluster zones alongside its SMC layers (separate indicators use pivot-count boxes that dynamically shift widths on new touches).

---

## 5. Fair Value Gaps (`detectFvgs`)

- **Our Engine**:
  - Classic 3-candle imbalance confirmed when candle `i` closes:
    - Bullish FVG: `candles[i].low > candles[i - 2].high` (gap `[candles[i - 2].high, candles[i].low]`).
    - Bearish FVG: `candles[i].high < candles[i - 2].low` (gap `[candles[i].high, candles[i - 2].low]`).
  - **ATR minimum filter**: Gaps narrower than `fvgMinAtrMultiple * ATR(14)` (default `0.1`) are ignored.
  - **Lifecycle**: `open` -> `partially_mitigated` (zone shrinks to the unfilled portion when price wicks into it) -> `filled` when a candle **closes beyond the far edge** (`close < initialLow` for bullish; `close > initialHigh` for bearish).
  - **No automatic expiry by default**: `fvgMaxAgeCandles` defaults to `0` (never expires), so unfilled macro gaps remain intact across thousands of bars; visibility is kept clean via `maxItems` (nearest to current price, default `10`) and `hideFilled` (default `true`).
- **LuxAlgo SMC**:
  - Filters FVGs with an optional auto-threshold based on cumulative mean bar range rather than a configurable `ATR(14)` multiple, extends bars forward with a fixed chart-bar limit/extension, and typically removes boxes on **any** touch past the far wick rather than strictly requiring a candle **close** beyond the far edge.

---

## 6. Order Blocks (`detectOrderBlocks`)

- **Our Engine**:
  - Triggered strictly on each confirmed `BOS` or `CHoCH` (for both `internal` and `major` scopes).
  - **Deterministic origin & displacement selection**:
    1. Finds leg origin `o`: candle with lowest `low` (bullish) or highest `high` (bearish) between the opposing pivot and the breaking candle.
    2. Finds impulse expansion candle `d` (`>= o`, distinct from `detectDisplacements`): first candle closing above `candles[d - 1].high` (bullish) or below `candles[d - 1].low` (bearish).
    3. Selects the **last opposing candle** in `[o, d - 1]`; if none exists, scans up to 3 candles before `o`; otherwise emits no OB for that break.
  - **Body vs full range**: Uses **candle body** by default (`obUseWick = false`), with a setting to switch to full high-low wick range.
  - **FVG Confluence validation**: Tags each OB as `valid` if the impulse leg `[o, breakIdx]` contains a same-direction FVG, else `weak` (`hideWeak` filter available; `obRequireFvg = true` default).
  - **Invalidation rule**: Marks OB `tested` with `testCount` when price enters the zone, and `invalidated` on a **candle body close beyond the far edge of the active zone** (`obInvalidateMode` defaults to matching `obUseWick` — `bodyLow`/`bodyHigh` in body mode, `wickLow`/`wickHigh` in wick mode, with an explicit override setting).
- **LuxAlgo SMC**:
  - Picks the highest/lowest candle across the swing interval or an ATR-filtered candle range directly before structure break without enforcing `[o, d - 1]` displacement + `<= 3` pre-origin fallback, does not tag OBs as `valid` vs `weak` based on impulse-leg FVG confluence, and invalidates on wick mitigation when configured to wick mode.

---

## 7. Liquidity Levels & Sweeps (`detectLiquidity`)

- **Our Engine**:
  - **EQH / EQL**: Clusters consecutive same-side swings (configurable `major` default or `internal`) whose prices differ by `<= liquidityAtrTolerance * ATR(14)` (default `0.1`), frozen causally at confirmation of the second swing (`formedAt`).
  - **PDH / PDL / PWH / PWL**: Computed from strict **UTC day and UTC Monday-00:00 week boundaries**, finalized at the first candle of the new UTC period.
  - **Sweep vs Consumption rule**:
    - A **wick beyond the level with a candle close back inside** records a single sweep (`EQH sweep`, `EQL sweep`, `PDH sweep`, `PDL sweep`, `PWH sweep`, `PWL sweep`) drawn from the level's start candle to the sweep candle (subsequent wick-only bars do not re-emit; adjacent sweep labels offset/collapse cleanly into `Sweep xN`), and **keeps the level marked `swept`** without re-arming until consumed.
    - A **candle body close beyond the level** marks the level `consumed` (removed from active levels) without recording a sweep.
- **LuxAlgo SMC**:
  - LuxAlgo's *Equal Highs/Lows* uses a fixed lookback bar length & `0.1 * ATR` threshold for `EQH`/`EQL` text labels only, and its `PDH/PDL/PWH/PWL` lines are display-only MTF lines without causal sweep-vs-consumption tracking or labeled sweep connectors.

---

## 8. Premium / Discount & OTE (`detectPremiumDiscount`)

- **Our Engine**:
  - Anchored strictly to the **latest confirmed major swing high and major swing low** (above equilibrium = `Premium`, midpoint = `EQ` at 50%, below = `Discount`).
  - Updates **only when a new major swing is confirmed** (no look-ahead or intra-bar repainting); previous ranges transition to `status: "superseded"` with `supersededAt`.
  - Includes an optional **OTE band** (`62%` to `79%` Fibonacci retracement of the active leg, off by default).
- **LuxAlgo SMC**:
  - Plots `Premium`, `Equilibrium`, and `Discount` as rolling boxes anchored to trailing highest/lowest bars of the current swing leg (which shift bar-by-bar before pivot confirmation) and does not expose the 62%–79% OTE retracement sub-band toggle.
