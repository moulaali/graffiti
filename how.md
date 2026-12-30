# How Graffiti Works: Architecture & Technical Overview

Graffiti is a zero-dependency Chrome Extension (Manifest V3) that turns any web page into an interactive drawing canvas. This ~2-page guide explains how the extension is structured and the computer science concepts—browser sandboxing, Shadow DOM isolation, retained-mode 2D graphics, computational geometry, and command-pattern state management—that power it.

---

## 1. High-Level Architecture (Manifest V3)

Chrome extensions are split into isolated execution environments for security and performance. Graffiti uses three core files:

```
┌──────────────────────┐    chrome.scripting.executeScript    ┌────────────────────────────────────────┐
│   background.js      │ ───────────────────────────────────► │              content.js                │
│ (Service Worker)     │   Injected on icon click / shortcut  │ (Runs inside the active web page tab)  │
└──────────────────────┘                                      └───────────────────┬────────────────────┘
           ▲                                                                      │
           │ Reads permissions & shortcuts                                        ▼
┌──────────┴───────────┐                                      ┌────────────────────────────────────────┐
│    manifest.json     │                                      │   #graffiti-overlay-host (Shadow DOM)  │
│  (activeTab, MV3)    │                                      │   ├── <canvas> (Full-viewport 2D)      │
└──────────────────────┘                                      │   └── <div>    (Floating Toolbar)      │
                                                              └────────────────────────────────────────┘
```

### On-Demand Injection (`manifest.json` + `background.js`)
Many extensions request the `<all_urls>` permission and inject scripts into every page you visit, slowing down browsing and raising privacy concerns. Instead, Graffiti uses the **`activeTab`** and **`scripting`** permissions:
1. **`background.js`** registers an event listener on `chrome.action.onClicked` (which also fires when the user presses `Alt+Shift+G`).
2. Nothing exists in the page until you invoke the extension. When clicked, `background.js` calls `chrome.scripting.executeScript` to inject `content.js` into the active tab.
3. **Idempotent Toggling**: What happens when you click the icon a second time? `background.js` injects `content.js` again. To avoid creating duplicate canvases, `content.js` sets a guard flag (`window.__graffitiLoaded = true`) and exposes `window.__graffitiToggle()`. On the first injection, it builds the UI; on subsequent injections, it simply calls `__graffitiToggle()` and exits immediately.

---

## 2. DOM Isolation: Surviving Hostile Web Pages

Injecting UI into arbitrary websites is tricky because every website has its own CSS rules (e.g., `button { all: unset !important; }`) and Content Security Policies (CSP) that may block `<style>` tags. Graffiti solves this using two techniques:

1. **Shadow DOM Encapsulation**: `content.js` creates a fixed container (`#graffiti-overlay-host`) with the maximum possible 32-bit signed integer z-index (`2147483647`) so it floats above everything on the page. It attaches a **Shadow Root** (`host.attachShadow({ mode: "open" })`). The Shadow DOM creates a boundary: the web page's CSS selectors cannot leak in and break the toolbar buttons.
2. **CSP-Proof Inline Styling**: Some strict websites block injected `<style>` sheets via CSP. Graffiti applies all CSS directly onto DOM elements' `.style` objects via a tiny `css(el, styles)` helper, bypassing stylesheet restrictions completely.

---

## 3. Graphics Engine: Retained-Mode Canvas & HiDPI Scaling

HTML5 `<canvas>` is an **immediate-mode** API: once you draw a line, the browser forgets it was a "line" and only remembers the resulting pixels. However, Graffiti needs features like **Move (`H`)**, **Undo/Redo**, and **Shape Labels**.

To support this, Graffiti builds a **Retained-Mode Engine** on top of `<canvas>`:

### Scene Graph (`state.strokes`)
Every drawing action is stored as a JavaScript object in `state.strokes`:
- **Freehand (`pen`, `eraser`)**: `{ tool, color, size, points: [{x, y}, ...] }`
- **Shapes (`line`, `arrow`, `rect`, `redact`, `ellipse`)**: `{ tool, color, size, start: {x, y}, end: {x, y}, text? }`
- **Text (`text`)**: `{ tool: "text", color, fontSize, text, start: {x, y}, w, h }`

While dragging the mouse, the in-progress shape lives in `state.currentStroke`. On `pointerup`, it is committed to `state.strokes`.

### Render Loop & Frame Coalescing
Whenever the mouse moves, redrawing immediately inside the event handler can waste CPU if mouse events fire faster than the monitor's refresh rate (e.g., 250Hz gaming mice vs. 60Hz/120Hz displays).
- `requestRepaint()` sets a boolean lock (`state.repaintPending = true`) and schedules `repaint()` via `requestAnimationFrame`.
- On each frame, `repaint()` clears the entire canvas (`ctx.clearRect`) and replays every stroke in `state.strokes`, followed by `state.currentStroke` (for live preview while dragging).

### HiDPI (Retina) Coordinate Scaling
On a Retina display (`window.devicePixelRatio = 2`), a `1000×800` CSS-pixel window actually has `2000×1600` physical pixels. If you don't account for this, drawings look blurry.
In `resizeCanvas()`, Graffiti multiplies `canvas.width` and `canvas.height` by `devicePixelRatio`, then applies an affine transformation matrix (`ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`). This lets all mouse handling and geometry math work in standard CSS pixels while rendering at crisp native resolution.

### Smooth Freehand Curves & Compositing
- **Quadratic Bézier Smoothing**: Raw mouse coordinates produce jagged polylines. In `strokePath()`, instead of connecting points with straight lines (`lineTo`), Graffiti computes the **midpoint** between consecutive samples and uses the raw points as control points for `ctx.quadraticCurveTo(...)`. This turns sharp corners into smooth, continuous curves.
- **Eraser vs. Redact Compositing**:
  - The **Eraser** uses `ctx.globalCompositeOperation = "destination-out"`, which subtracts alpha from existing canvas pixels without affecting the underlying web page.
  - The **Redact** tool uses `ctx.globalCompositeOperation = "source-over"` with `ctx.fill()` to paint 100% opaque pixels over the page. When a screenshot is taken, the OS display compositor flattens the canvas over the page, permanently replacing the underlying text pixels in the image.

---

## 4. Computational Geometry & Hit Testing

When you select the **Move (`H`)** tool or double-click a shape to add a label, Graffiti must figure out which stroke is under your cursor `(x, y)`. It iterates backward through `state.strokes` (top-to-bottom z-order) and runs geometric hit tests (`hitStroke`):

- **Point-to-Line-Segment Distance (`distToSegment`)**: Used for lines, arrows, rectangle edges, and pen segments. Given a cursor point $P$ and segment $AB$, it projects $\vec{AP}$ onto $\vec{AB}$ using the dot product:
  $$t = \text{clamp}\left(\frac{(P - A) \cdot (B - A)}{\|B - A\|^2},\, 0,\, 1\right)$$
  The closest point on the segment is $C = A + t(B - A)$, and the hit test checks if $\|P - C\| \le \text{tolerance}$.
- **Arrowheads (`drawArrowHead`)**: Uses `Math.atan2(dy, dx)` to find the direction angle $\theta$ of the line, then steps backward along $\theta \pm \frac{\pi}{7}$ to draw the two angled barbs.
- **Ellipses**: Normalizes the cursor point into the ellipse's local coordinate space:
  $$\left(\frac{x - c_x}{r_x}\right)^2 + \left(\frac{y - c_y}{r_y}\right)^2 \le 1$$
  If the sum is $\le 1$, the click is inside the ellipse.

---

## 5. Event Handling & Undo/Redo State Machine

### Pointer Capture & Passthrough
- **Pointer Capture**: When a drag begins (`pointerdown`), the canvas calls `canvas.setPointerCapture(e.pointerId)`. This guarantees that even if the user drags the cursor outside the browser window, `pointermove` and `pointerup` events still route to the canvas so strokes never get stuck.
- **Interact Mode (`I`)**: Switching to Interact mode sets `canvas.style.pointerEvents = "none"`. The drawings remain visible on screen, but mouse clicks pass straight through the transparent canvas to links and buttons on the web page below.
- **Wheel Passthrough**: Because the canvas covers the viewport, it intercepts trackpad/mouse-wheel events. A `wheel` listener forwards `e.deltaX` and `e.deltaY` to `window.scrollBy(...)` so the page scrolls naturally while drawing mode is active.

### Command Pattern Undo/Redo (`undoStack` & `redoStack`)
Rather than saving full canvas snapshots (which would consume megabytes of RAM per stroke), Graffiti uses the **Command Pattern**. Every reversible action pushes a lightweight operation descriptor onto `state.undoStack`:
- `{ type: "add", stroke }`: Undoing removes `stroke` from `state.strokes`; redoing pushes it back.
- `{ type: "move", stroke, dx, dy }`: Undoing translates the stroke by `(-dx, -dy)`; redoing translates it by `(+dx, +dy)`.

### Procedural Icon Generation (`scripts/generate_icons.py`)
Even the extension icons (`icon16.png`–`icon128.png`) are built from first principles: a dependency-free Python script uses signed distance fields (SDFs) for anti-aliased geometry and writes raw binary PNG chunks (`IHDR`, `zlib`-compressed `IDAT`, and `IEND` with CRC32 checksums) using only Python's standard library.
