# Chart Navigation Manual Test Checklist

Use this checklist to verify TradingView-style horizontal, vertical, zoom, and reset behavior on the live chart (`/`):

1. **Free Left / Right Dragging & Wide Right Margin**
   - [ ] Drag the chart horizontally to the right (moving the latest candle leftward toward the center or up to ~80% blank space on the right). Verify the chart moves freely without snapping or clamping at a short fixed offset.
   - [ ] Verify the **Go to latest »** button appears when scrolled past history or far right into blank space.
   - [ ] Click **Go to latest »** and verify the latest candle smoothly returns near the right edge with a normal margin (`rightOffset = 8`).

2. **Left History Paging & Earliest Boundary**
   - [ ] Drag/scroll continuously left past earlier bars. Verify `"Loading history…"` appears and older candles prepend cleanly without jumping the viewport.
   - [ ] Keep scrolling left until the earliest available candle (or 10,000-candle cap) is reached; verify scrolling stops cleanly at the first loaded candle.

3. **Time Zoom (Mouse Wheel & Time Axis Drag)**
   - [ ] Scroll mouse wheel up/down over the chart canvas. Verify candles zoom in/out around the cursor without zooming the browser page.
   - [ ] Drag the bottom time axis left/right to scale bar spacing. Double-click the bottom time axis to reset horizontal bar spacing and right margin.

4. **Vertical Price Scale & Price Pan**
   - [ ] Drag the right price axis up/down. Verify the vertical price range stretches/compresses and the top-bar **Auto** button automatically turns off.
   - [ ] Hold `Ctrl + Wheel` or `Shift + Wheel` over the chart. Verify the vertical price scale adjusts smoothly (and browser zoom does not trigger on `Ctrl + Wheel`), and **Auto** turns off.
   - [ ] With **Auto** off, drag the chart vertically up/down. Verify the price range pans vertically freely alongside horizontal panning.
   - [ ] Double-click the right price axis. Verify autoscale resets to fit visible candles and the **Auto** button turns back on.
   - [ ] Drag price axis or toggle **Auto** off manually, then click **Auto** in the top bar. Verify clicking **Auto** on resets the vertical scale cleanly to autoscale.
