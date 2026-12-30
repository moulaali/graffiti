// Graffiti — Page Marker: content script.
// Injected on demand by background.js when the user clicks the extension
// icon or presses the keyboard shortcut. First injection builds the overlay,
// subsequent injections toggle it.

(function () {
  "use strict";

  if (window.__graffitiLoaded) {
    if (typeof window.__graffitiToggle === "function") {
      window.__graffitiToggle();
    }
    return;
  }
  window.__graffitiLoaded = true;

  // ----------------------------------------------------------------------------
  // State
  // ----------------------------------------------------------------------------

  var COLORS = ["#f43f5e", "#eab308", "#3b82f6"];

  var state = {
    active: false,        // overlay visible / drawing mode on
    tool: "pen",          // pen | line | arrow | rect | redact | ellipse | eraser | move | interact
    color: COLORS[0],
    size: 4,
    strokes: [],          // committed strokes
    undoStack: [],        // {type:'add',stroke} | {type:'move',stroke,dx,dy}
    redoStack: [],
    drawing: false,       // pointer down, drawing a stroke
    currentStroke: null,
    moving: false,        // pointer down, dragging an existing stroke
    movingStroke: null,
    moveStart: null,
    moveTotal: { x: 0, y: 0 },
    repaintPending: false,
  };

  // ----------------------------------------------------------------------------
  // DOM: host + shadow root (all styling via element.style to survive page CSP)
  // ----------------------------------------------------------------------------

  var host = document.createElement("div");
  host.id = "graffiti-overlay-host";
  host.style.position = "fixed";
  host.style.inset = "0";
  host.style.width = "0";
  host.style.height = "0";
  host.style.zIndex = "2147483647";
  host.style.display = "none";
  (document.documentElement || document.body).appendChild(host);

  var shadow = host.attachShadow({ mode: "open" });

  function css(el, styles) {
    for (var key in styles) {
      if (Object.prototype.hasOwnProperty.call(styles, key)) {
        el.style[key] = styles[key];
      }
    }
    return el;
  }

  // ----------------------------------------------------------------------------
  // Canvas
  // ----------------------------------------------------------------------------

  var canvas = document.createElement("canvas");
  css(canvas, {
    position: "fixed",
    inset: "0",
    width: "100vw",
    height: "100vh",
    zIndex: "2147483646",
    cursor: "crosshair",
    touchAction: "none",
  });
  shadow.appendChild(canvas);
  var ctx = canvas.getContext("2d");

  function resizeCanvas() {
    var dpr = window.devicePixelRatio || 1;
    var w = window.innerWidth;
    var h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    requestRepaint();
  }

  // ----------------------------------------------------------------------------
  // Rendering
  // ----------------------------------------------------------------------------

  function strokePath(c, points) {
    if (points.length === 1) {
      c.beginPath();
      c.arc(points[0].x, points[0].y, 0.1, 0, Math.PI * 2);
      c.fill();
      return;
    }
    c.beginPath();
    c.moveTo(points[0].x, points[0].y);
    if (points.length === 2) {
      c.lineTo(points[1].x, points[1].y);
    } else {
      // smooth freehand: quadratic curves through midpoints
      for (var i = 1; i < points.length - 1; i++) {
        var midX = (points[i].x + points[i + 1].x) / 2;
        var midY = (points[i].y + points[i + 1].y) / 2;
        c.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
      }
      c.lineTo(points[points.length - 1].x, points[points.length - 1].y);
    }
    c.stroke();
  }

  function drawArrowHead(c, from, to, size) {
    var angle = Math.atan2(to.y - from.y, to.x - from.x);
    var headLen = Math.max(10, size * 3.2);
    var spread = Math.PI / 7;
    c.beginPath();
    c.moveTo(to.x, to.y);
    c.lineTo(
      to.x - headLen * Math.cos(angle - spread),
      to.y - headLen * Math.sin(angle - spread)
    );
    c.moveTo(to.x, to.y);
    c.lineTo(
      to.x - headLen * Math.cos(angle + spread),
      to.y - headLen * Math.sin(angle + spread)
    );
    c.stroke();
  }

  function renderStroke(c, stroke) {
    c.save();
    if (stroke.tool === "eraser") {
      c.globalCompositeOperation = "destination-out";
      c.strokeStyle = "rgba(0,0,0,1)";
      c.fillStyle = "rgba(0,0,0,1)";
    } else {
      c.globalCompositeOperation = "source-over";
      c.strokeStyle = stroke.color;
      c.fillStyle = stroke.color;
    }
    c.lineWidth = stroke.size;
    c.lineCap = "round";
    c.lineJoin = "round";

    switch (stroke.tool) {
      case "pen":
      case "eraser":
        strokePath(c, stroke.points);
        break;
      case "line":
        c.beginPath();
        c.moveTo(stroke.start.x, stroke.start.y);
        c.lineTo(stroke.end.x, stroke.end.y);
        c.stroke();
        break;
      case "arrow":
        c.beginPath();
        c.moveTo(stroke.start.x, stroke.start.y);
        c.lineTo(stroke.end.x, stroke.end.y);
        c.stroke();
        drawArrowHead(c, stroke.start, stroke.end, stroke.size);
        break;
      case "rect":
      case "redact": {
        var rx = Math.min(stroke.start.x, stroke.end.x);
        var ry = Math.min(stroke.start.y, stroke.end.y);
        var rw = Math.abs(stroke.end.x - stroke.start.x);
        var rh = Math.abs(stroke.end.y - stroke.start.y);
        var radius = Math.min(rw / 2, rh / 2, Math.max(5, stroke.size * 2));
        c.beginPath();
        if (typeof c.roundRect === "function") {
          c.roundRect(rx, ry, rw, rh, radius);
        } else {
          c.rect(rx, ry, rw, rh);
        }
        if (stroke.tool === "redact") {
          c.fill();
        } else {
          c.stroke();
        }
        break;
      }
      case "ellipse": {
        var cx = (stroke.start.x + stroke.end.x) / 2;
        var cy = (stroke.start.y + stroke.end.y) / 2;
        var ex = Math.abs(stroke.end.x - stroke.start.x) / 2;
        var ey = Math.abs(stroke.end.y - stroke.start.y) / 2;
        c.beginPath();
        c.ellipse(cx, cy, ex, ey, 0, 0, Math.PI * 2);
        c.stroke();
        break;
      }
      case "text":
        c.font = textFontString(stroke.fontSize || 20);
        c.textBaseline = "top";
        c.fillText(stroke.text, stroke.start.x, stroke.start.y);
        break;
    }
    // labels attached to shapes render centered inside them
    if (stroke.text && (stroke.tool === "rect" || stroke.tool === "redact" || stroke.tool === "ellipse")) {
      var lb = strokeBounds(stroke);
      c.font = textFontString(stroke.fontSize || 20);
      c.textAlign = "center";
      c.textBaseline = "middle";
      if (stroke.tool === "redact") {
        c.fillStyle = "#ffffff";
      }
      c.fillText(stroke.text, (lb.minX + lb.maxX) / 2, (lb.minY + lb.maxY) / 2);
    }
    c.restore();
  }

  function repaint() {
    state.repaintPending = false;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (var i = 0; i < state.strokes.length; i++) {
      renderStroke(ctx, state.strokes[i]);
    }
    if (state.currentStroke) {
      renderStroke(ctx, state.currentStroke);
    }
    if (state.movingStroke) {
      // selection highlight while dragging
      var b = strokeBounds(state.movingStroke);
      ctx.save();
      ctx.strokeStyle = "#6366f1";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(b.minX - 6, b.minY - 6, (b.maxX - b.minX) + 12, (b.maxY - b.minY) + 12);
      ctx.restore();
    }
  }

  // ----------------------------------------------------------------------------
  // Hit testing / stroke mutation (move tool)
  // ----------------------------------------------------------------------------

  function distToSegment(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1;
    var dy = y2 - y1;
    var lenSq = dx * dx + dy * dy;
    var t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    var cx = x1 + t * dx;
    var cy = y1 + t * dy;
    return Math.hypot(px - cx, py - cy);
  }

  function hitStroke(stroke, x, y) {
    var tol = Math.max(8, stroke.size / 2 + 4);
    switch (stroke.tool) {
      case "pen":
      case "eraser":
        for (var i = 0; i < stroke.points.length - 1; i++) {
          var a = stroke.points[i];
          var b = stroke.points[i + 1];
          if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= tol) return true;
        }
        if (stroke.points.length === 1) {
          return Math.hypot(x - stroke.points[0].x, y - stroke.points[0].y) <= tol;
        }
        return false;
      case "line":
      case "arrow":
        return distToSegment(x, y, stroke.start.x, stroke.start.y, stroke.end.x, stroke.end.y) <= tol;
      case "rect":
      case "redact": {
        var rx = Math.min(stroke.start.x, stroke.end.x);
        var ry = Math.min(stroke.start.y, stroke.end.y);
        var rw = Math.abs(stroke.end.x - stroke.start.x);
        var rh = Math.abs(stroke.end.y - stroke.start.y);
        // interior counts as a hit, plus outline proximity
        if (x >= rx - tol && x <= rx + rw + tol && y >= ry - tol && y <= ry + rh + tol) {
          var inside = x >= rx && x <= rx + rw && y >= ry && y <= ry + rh;
          if (inside) return true;
          return (
            distToSegment(x, y, rx, ry, rx + rw, ry) <= tol ||
            distToSegment(x, y, rx + rw, ry, rx + rw, ry + rh) <= tol ||
            distToSegment(x, y, rx + rw, ry + rh, rx, ry + rh) <= tol ||
            distToSegment(x, y, rx, ry + rh, rx, ry) <= tol
          );
        }
        return false;
      }
      case "ellipse": {
        var cx = (stroke.start.x + stroke.end.x) / 2;
        var cy = (stroke.start.y + stroke.end.y) / 2;
        var ex = Math.abs(stroke.end.x - stroke.start.x) / 2;
        var ey = Math.abs(stroke.end.y - stroke.start.y) / 2;
        if (ex < 1 || ey < 1) return false;
        // interior hit
        var nx = (x - cx) / ex;
        var ny = (y - cy) / ey;
        if (nx * nx + ny * ny <= 1) return true;
        // outline hit: sample the outline
        for (var k = 0; k < 64; k++) {
          var ang = (k / 64) * Math.PI * 2;
          if (Math.hypot(x - (cx + ex * Math.cos(ang)), y - (cy + ey * Math.sin(ang))) <= tol) {
            return true;
          }
        }
        return false;
      }
      case "text": {
        var tw = stroke.w || 0;
        var th = stroke.h || 0;
        return (
          x >= stroke.start.x - tol && x <= stroke.start.x + tw + tol &&
          y >= stroke.start.y - tol && y <= stroke.start.y + th + tol
        );
      }
    }
    return false;
  }

  // topmost (most recently drawn) stroke under a point, or null
  function pickStroke(x, y) {
    for (var i = state.strokes.length - 1; i >= 0; i--) {
      if (hitStroke(state.strokes[i], x, y)) return state.strokes[i];
    }
    return null;
  }

  function translateStroke(stroke, dx, dy) {
    if (stroke.points) {
      for (var i = 0; i < stroke.points.length; i++) {
        stroke.points[i].x += dx;
        stroke.points[i].y += dy;
      }
    }
    if (stroke.start) {
      stroke.start.x += dx;
      stroke.start.y += dy;
    }
    if (stroke.end) {
      stroke.end.x += dx;
      stroke.end.y += dy;
    }
  }

  function strokeBounds(stroke) {
    var minX = Infinity;
    var minY = Infinity;
    var maxX = -Infinity;
    var maxY = -Infinity;
    function extend(px, py) {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    if (stroke.points) {
      for (var i = 0; i < stroke.points.length; i++) extend(stroke.points[i].x, stroke.points[i].y);
    }
    if (stroke.start) extend(stroke.start.x, stroke.start.y);
    if (stroke.tool === "text" && stroke.start) {
      extend(stroke.start.x + (stroke.w || 0), stroke.start.y + (stroke.h || 0));
    }
    if (stroke.end) extend(stroke.end.x, stroke.end.y);
    var pad = stroke.size / 2;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }

  function requestRepaint() {
    if (!state.repaintPending) {
      state.repaintPending = true;
      requestAnimationFrame(repaint);
    }
  }

  // ----------------------------------------------------------------------------
  // Toolbar icons (inline SVG, 20x20 viewBox, stroke-based)
  // ----------------------------------------------------------------------------

  function svgIcon(inner, viewBox) {
    return (
      '<svg width="16" height="16" viewBox="' + (viewBox || "0 0 20 20") + '" fill="none" ' +
      'stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" ' +
      'xmlns="http://www.w3.org/2000/svg">' + inner + "</svg>"
    );
  }

  var ICONS = {
    pen: svgIcon('<path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z"/><path d="M12 5l3 3"/>'),
    line: svgIcon('<line x1="4" y1="16" x2="16" y2="4"/>'),
    arrow: svgIcon('<line x1="4" y1="16" x2="15" y2="5"/><polyline points="9 4.5 15.2 4.6 15.3 10.8"/>'),
    rect: svgIcon('<rect x="3.5" y="5" width="13" height="10" rx="1"/>'),
    redact: svgIcon('<rect x="3" y="4.5" width="14" height="11" rx="2.5" fill="currentColor" stroke="none"/>'),
    ellipse: svgIcon('<ellipse cx="10" cy="10" rx="6.5" ry="4.5"/>'),
    eraser: svgIcon('<path d="M7.5 16.5h9"/><path d="M5 13.5l6.5-8a1.6 1.6 0 0 1 2.3 0l2.7 3.2a1.6 1.6 0 0 1 0 2.2L11 16.5H8l-3-3z"/>'),
    move: svgIcon('<path d="M18 11V6.5a1.5 1.5 0 0 0-3 0V11"/><path d="M15 10.5V5a1.5 1.5 0 0 0-3 0v5.5"/><path d="M12 10.7V6.5a1.5 1.5 0 0 0-3 0V13"/><path d="M18 8.5a1.5 1.5 0 0 1 3 0V15a6.5 6.5 0 0 1-6.5 6.5h-2.6c-2.3 0-3.4-.8-4.6-2.1l-3.6-4.1a1.6 1.6 0 0 1 2.3-2.2L9 15.5"/>', "0 0 24 24"),
    interact: svgIcon('<path d="M5.5 3.5l4.8 12.5 2-4.8 4.7-2z"/>'),
    undo: svgIcon('<path d="M7 5L3.5 8.5 7 12"/><path d="M3.8 8.5H11a4.7 4.7 0 0 1 0 9.4H9"/>'),
    redo: svgIcon('<path d="M13 5l3.5 3.5L13 12"/><path d="M16.2 8.5H9a4.7 4.7 0 0 0 0 9.4h2"/>'),
    text: svgIcon('<path d="M4.5 5.5V4h11v1.5"/><path d="M10 4v12"/><path d="M7.5 16h5"/>'),
    trash: svgIcon('<path d="M4 6h12"/><path d="M8.5 6V4.4a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1V6"/><path d="M6 6l.7 9.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8L14 6"/>'),
    close: svgIcon('<line x1="5" y1="5" x2="15" y2="15"/><line x1="15" y1="5" x2="5" y2="15"/>'),
  };

  // ----------------------------------------------------------------------------
  // Toolbar
  // ----------------------------------------------------------------------------

  var toolbar = document.createElement("div");
  css(toolbar, {
    position: "fixed",
    top: "12px",
    right: "12px",
    zIndex: "2147483647",
    display: "flex",
    alignItems: "center",
    gap: "2px",
    padding: "4px 6px",
    borderRadius: "12px",
    background: "rgba(24, 24, 27, 0.92)",
    boxShadow: "0 8px 30px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.08) inset",
    backdropFilter: "blur(10px)",
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    color: "#e4e4e7",
    userSelect: "none",
    whiteSpace: "nowrap",
  });
  shadow.appendChild(toolbar);

  var TOOL_TITLES = {
    pen: "Pen (P)",
    line: "Line (L)",
    arrow: "Arrow (A)",
    rect: "Rectangle (R)",
    redact: "Redact — filled rounded rectangle (X)",
    ellipse: "Ellipse (O)",
    eraser: "Eraser (E)",
    move: "Move shapes (H)",
    interact: "Interact with page — pause drawing (I)",
    text: "Text (T) — click anywhere and type",
  };

  var toolButtons = {};

  function makeButton(opts) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.title = opts.title || "";
    btn.innerHTML = opts.icon;
    css(btn, {
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      width: "28px",
      height: "28px",
      padding: "0",
      border: "none",
      borderRadius: "9px",
      background: "transparent",
      color: "#d4d4d8",
      cursor: "pointer",
      flexShrink: "0",
    });
    btn.addEventListener("mouseenter", function () {
      if (!btn.dataset.selected) btn.style.background = "rgba(255,255,255,0.10)";
    });
    btn.addEventListener("mouseleave", function () {
      if (!btn.dataset.selected) btn.style.background = "transparent";
    });
    if (opts.onClick) btn.addEventListener("click", opts.onClick);
    return btn;
  }

  function setButtonSelected(btn, selected) {
    if (selected) {
      btn.dataset.selected = "1";
      btn.style.background = "#4f46e5";
      btn.style.color = "#ffffff";
    } else {
      delete btn.dataset.selected;
      btn.style.background = "transparent";
      btn.style.color = "#d4d4d8";
    }
  }

  function makeDivider() {
    var div = document.createElement("div");
    css(div, {
      width: "1px",
      height: "22px",
      background: "rgba(255,255,255,0.14)",
      margin: "0 4px",
      flexShrink: "0",
    });
    return div;
  }

  // --- tool buttons ---
  // Compact set; line/ellipse remain available via keyboard shortcuts.
  var TOOLS = ["pen", "arrow", "rect", "redact", "text", "eraser", "move", "interact"];
  TOOLS.forEach(function (tool) {
    var btn = makeButton({
      icon: ICONS[tool],
      title: TOOL_TITLES[tool],
      onClick: function () { setTool(tool); },
    });
    toolButtons[tool] = btn;
    toolbar.appendChild(btn);
  });

  toolbar.appendChild(makeDivider());

  // --- color swatches ---
  var swatchEls = [];
  COLORS.forEach(function (color) {
    var sw = document.createElement("button");
    sw.type = "button";
    sw.title = color;
    css(sw, {
      width: "16px",
      height: "16px",
      borderRadius: "50%",
      border: "2px solid rgba(255,255,255,0.25)",
      background: color,
      cursor: "pointer",
      padding: "0",
      flexShrink: "0",
      boxSizing: "border-box",
    });
    sw.addEventListener("click", function () { setColor(color); });
    swatchEls.push({ el: sw, color: color });
    toolbar.appendChild(sw);
  });

  toolbar.appendChild(makeDivider());

  // --- action buttons ---
  var undoBtn = makeButton({ icon: ICONS.undo, title: "Undo (Ctrl/Cmd+Z)", onClick: undo });
  var clearBtn = makeButton({ icon: ICONS.trash, title: "Clear all drawings", onClick: clearAll });
  var closeBtn = makeButton({ icon: ICONS.close, title: "Exit drawing mode", onClick: deactivate });
  toolbar.appendChild(undoBtn);
  toolbar.appendChild(clearBtn);
  toolbar.appendChild(closeBtn);

  // ----------------------------------------------------------------------------
  // Tool / color / state mutations
  // ----------------------------------------------------------------------------

  function setTool(tool) {
    state.tool = tool;
    for (var key in toolButtons) {
      if (Object.prototype.hasOwnProperty.call(toolButtons, key)) {
        setButtonSelected(toolButtons[key], key === tool);
      }
    }
    if (tool === "interact") {
      // let clicks pass through to the page
      canvas.style.pointerEvents = "none";
      canvas.style.cursor = "default";
    } else {
      canvas.style.pointerEvents = "auto";
      canvas.style.cursor = tool === "eraser" ? "cell" : tool === "move" ? "grab" : "crosshair";
    }
  }

  function setColor(color) {
    state.color = color;
    swatchEls.forEach(function (entry) {
      var selected = entry.color.toLowerCase() === color.toLowerCase();
      entry.el.style.border = selected
        ? "2px solid #ffffff"
        : "2px solid rgba(255,255,255,0.25)";
      entry.el.style.transform = selected ? "scale(1.2)" : "scale(1)";
    });
  }

  function pushStroke(stroke) {
    stroke.createdAt = Date.now();
    state.strokes.push(stroke);
    state.undoStack.push({ type: "add", stroke: stroke });
    state.redoStack.length = 0;
    requestRepaint();
  }

  function removeStroke(stroke) {
    var idx = state.strokes.indexOf(stroke);
    if (idx !== -1) state.strokes.splice(idx, 1);
  }

  function undo() {
    var op = state.undoStack.pop();
    if (!op) return;
    if (op.type === "add") {
      removeStroke(op.stroke);
    } else if (op.type === "move") {
      translateStroke(op.stroke, -op.dx, -op.dy);
    }
    state.redoStack.push(op);
    requestRepaint();
  }

  function redo() {
    var op = state.redoStack.pop();
    if (!op) return;
    if (op.type === "add") {
      state.strokes.push(op.stroke);
    } else if (op.type === "move") {
      translateStroke(op.stroke, op.dx, op.dy);
    }
    state.undoStack.push(op);
    requestRepaint();
  }

  function clearAll() {
    if (state.strokes.length === 0) return;
    // clearing is intentionally not undoable
    state.strokes.length = 0;
    state.undoStack.length = 0;
    state.redoStack.length = 0;
    requestRepaint();
  }

  // ----------------------------------------------------------------------------
  // Text tool: floating input overlay
  // ----------------------------------------------------------------------------

  var textInput = null;
  var textTarget = null; // {kind:"free",x,y} | {kind:"shape",shape}

  function textFontString(fontSize) {
    return fontSize + 'px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  }

  function commitText() {
    if (!textInput) return;
    var input = textInput;
    var target = textTarget;
    textInput = null;
    textTarget = null;
    var value = input.value;
    var fontSize = parseInt(input.dataset.fontSize, 10) || 20;
    input.remove();

    if (target && target.kind === "shape") {
      // the label lives on the shape itself, so it moves with it; empty clears it
      target.shape.text = value.trim();
      target.shape.fontSize = fontSize;
      requestRepaint();
      return;
    }

    if (!target || !value || !value.trim()) return;
    ctx.font = textFontString(fontSize);
    pushStroke({
      tool: "text",
      color: input.dataset.color,
      size: state.size,
      fontSize: fontSize,
      text: value,
      w: ctx.measureText(value).width,
      h: Math.round(fontSize * 1.25),
      start: { x: target.x, y: target.y },
    });
  }

  function cancelText() {
    if (!textInput) return;
    textInput.remove();
    textInput = null;
    textTarget = null;
  }

  function makeTextInput(x, y, fontSize, color, centered) {
    var input = document.createElement("input");
    input.type = "text";
    input.spellcheck = false;
    input.dataset.fontSize = String(fontSize);
    input.dataset.color = color;
    css(input, {
      position: "fixed",
      left: x + "px",
      top: y + "px",
      zIndex: "2147483647",
      background: "transparent",
      border: "none",
      outline: "none",
      padding: "0",
      margin: "0",
      width: "24px",
      color: color,
      caretColor: color,
      fontSize: fontSize + "px",
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      lineHeight: "1.25",
      transform: centered ? "translate(-50%, -50%)" : "none",
      textAlign: centered ? "center" : "left",
    });
    function autosize() {
      ctx.font = textFontString(fontSize);
      input.style.width = Math.max(24, Math.ceil(ctx.measureText(input.value || "").width) + 10) + "px";
    }
    input.addEventListener("input", autosize);
    input.addEventListener("keydown", function (ev) {
      // keep all keystrokes away from the drawing shortcut handler
      ev.stopPropagation();
      if (ev.key === "Enter") {
        commitText();
        ev.preventDefault();
      } else if (ev.key === "Escape") {
        cancelText();
        ev.preventDefault();
      }
    });
    input.addEventListener("blur", function () { commitText(); });
    return { input: input, autosize: autosize };
  }

  function openTextEditor(x, y) {
    commitText(); // finalize any edit already in progress
    var fontSize = Math.max(16, state.size * 5);
    textTarget = { kind: "free", x: x, y: y };
    var made = makeTextInput(x, y, fontSize, state.color, false);
    textInput = made.input;
    shadow.appendChild(textInput);
    made.autosize();
    textInput.focus();
  }

  function openShapeTextEditor(shape) {
    commitText(); // finalize any edit already in progress
    var b = strokeBounds(shape);
    var cx = (b.minX + b.maxX) / 2;
    var cy = (b.minY + b.maxY) / 2;
    var fontSize = shape.fontSize || Math.max(16, state.size * 5);
    var labelColor = shape.tool === "redact" ? "#ffffff" : shape.color;
    textTarget = { kind: "shape", shape: shape };
    var made = makeTextInput(cx, cy, fontSize, labelColor, true);
    textInput = made.input;
    textInput.value = shape.text || "";
    shadow.appendChild(textInput);
    made.autosize();
    textInput.focus();
    textInput.setSelectionRange(textInput.value.length, textInput.value.length);
  }

  // ----------------------------------------------------------------------------
  // Drawing input handling
  // ----------------------------------------------------------------------------

  function eventPoint(e) {
    return { x: e.clientX, y: e.clientY };
  }

  var FREEHAND = { pen: true, eraser: true };
  var SHAPES = { line: true, arrow: true, rect: true, redact: true, ellipse: true };

  canvas.addEventListener("pointerdown", function (e) {
    if (!state.active || e.button !== 0) return;
    var tool = state.tool;

    if (tool === "move") {
      var hit = pickStroke(e.clientX, e.clientY);
      if (hit) {
        state.moving = true;
        state.movingStroke = hit;
        state.moveStart = { x: e.clientX, y: e.clientY };
        canvas.setPointerCapture(e.pointerId);
        canvas.style.cursor = "grabbing";
        requestRepaint();
      }
      e.preventDefault();
      return;
    }

    if (tool === "text") {
      openTextEditor(e.clientX, e.clientY);
      e.preventDefault();
      return;
    }

    if (!FREEHAND[tool] && !SHAPES[tool]) return;

    state.drawing = true;
    canvas.setPointerCapture(e.pointerId);

    if (FREEHAND[tool]) {
      state.currentStroke = {
        tool: tool,
        color: state.color,
        size: state.size,
        points: [eventPoint(e)],
      };
    } else {
      state.currentStroke = {
        tool: tool,
        color: state.color,
        size: state.size,
        start: eventPoint(e),
        end: eventPoint(e),
      };
    }
    requestRepaint();
    e.preventDefault();
  });

  canvas.addEventListener("pointermove", function (e) {
    if (state.moving && state.movingStroke) {
      var mdx = e.clientX - state.moveStart.x;
      var mdy = e.clientY - state.moveStart.y;
      if (mdx !== 0 || mdy !== 0) {
        translateStroke(state.movingStroke, mdx, mdy);
        state.moveTotal.x += mdx;
        state.moveTotal.y += mdy;
        state.moveStart = { x: e.clientX, y: e.clientY };
        requestRepaint();
      }
      return;
    }
    if (!state.drawing && state.tool === "move") {
      canvas.style.cursor = pickStroke(e.clientX, e.clientY) ? "grab" : "default";
      return;
    }
    if (!state.drawing || !state.currentStroke) return;
    var stroke = state.currentStroke;
    if (FREEHAND[stroke.tool]) {
      var last = stroke.points[stroke.points.length - 1];
      var pt = eventPoint(e);
      // skip micro-movements to keep point counts low
      var dx = pt.x - last.x;
      var dy = pt.y - last.y;
      if (dx * dx + dy * dy >= 1) {
        stroke.points.push(pt);
      }
    } else {
      stroke.end = eventPoint(e);
    }
    requestRepaint();
  });

  function finishStroke(e) {
    if (!state.drawing || !state.currentStroke) return;
    var stroke = state.currentStroke;
    state.drawing = false;
    state.currentStroke = null;
    if (e && e.pointerId !== undefined) {
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    }

    if (!FREEHAND[stroke.tool]) {
      // discard degenerate shapes (accidental clicks)
      var dx = stroke.end.x - stroke.start.x;
      var dy = stroke.end.y - stroke.start.y;
      if (dx * dx + dy * dy < 4) {
        requestRepaint();
        return;
      }
    }
    pushStroke(stroke);
  }

  function finishMove(e) {
    if (!state.moving || !state.movingStroke) return;
    state.moving = false;
    if (e && e.pointerId !== undefined) {
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    }
    canvas.style.cursor = "grab";
    if (state.moveTotal.x !== 0 || state.moveTotal.y !== 0) {
      state.undoStack.push({
        type: "move",
        stroke: state.movingStroke,
        dx: state.moveTotal.x,
        dy: state.moveTotal.y,
      });
      state.redoStack.length = 0;
    }
    state.movingStroke = null;
    state.moveStart = null;
    state.moveTotal = { x: 0, y: 0 };
    requestRepaint();
  }

  function finishPointer(e) {
    finishStroke(e);
    finishMove(e);
  }
  canvas.addEventListener("pointerup", finishPointer);
  canvas.addEventListener("pointercancel", finishPointer);

  // ----------------------------------------------------------------------------
  // Double-click a shape to add / edit text inside it
  // ----------------------------------------------------------------------------

  function pickShape(x, y) {
    for (var i = state.strokes.length - 1; i >= 0; i--) {
      var s = state.strokes[i];
      if ((s.tool === "rect" || s.tool === "ellipse") && hitStroke(s, x, y)) return s;
    }
    return null;
  }

  // the two clicks of a double-click leave tiny pen/eraser dot strokes behind;
  // drop the recent ones near the click point so they don't dirty the drawing
  function isClickDot(s, x, y) {
    if ((s.tool !== "pen" && s.tool !== "eraser") || !s.points) return false;
    if (!s.createdAt || Date.now() - s.createdAt > 1000) return false;
    for (var i = 0; i < s.points.length; i++) {
      if (Math.hypot(s.points[i].x - x, s.points[i].y - y) > 8) return false;
    }
    return true;
  }

  function pruneClickDots(x, y) {
    var removed = 0;
    while (removed < 2 && state.strokes.length > 0) {
      var s = state.strokes[state.strokes.length - 1];
      if (!isClickDot(s, x, y)) break;
      state.strokes.pop();
      for (var j = state.undoStack.length - 1; j >= 0; j--) {
        if (state.undoStack[j].type === "add" && state.undoStack[j].stroke === s) {
          state.undoStack.splice(j, 1);
          break;
        }
      }
      removed++;
    }
    if (removed) requestRepaint();
  }

  canvas.addEventListener("dblclick", function (e) {
    if (!state.active) return;
    var shape = pickShape(e.clientX, e.clientY);
    if (!shape) return;
    if (textInput) {
      // the first click may have opened a free-text editor (text tool active)
      if (textInput.value.trim()) return;
      cancelText();
    }
    pruneClickDots(e.clientX, e.clientY);
    openShapeTextEditor(shape);
    e.preventDefault();
  });

  // Let the mouse wheel scroll the page even though the canvas covers it.
  canvas.addEventListener(
    "wheel",
    function (e) {
      e.preventDefault();
      window.scrollBy({ top: e.deltaY, left: e.deltaX, behavior: "auto" });
    },
    { passive: false }
  );

  // ----------------------------------------------------------------------------
  // Keyboard shortcuts
  // ----------------------------------------------------------------------------

  var TOOL_KEYS = {
    p: "pen",
    l: "line",
    a: "arrow",
    r: "rect",
    x: "redact",
    o: "ellipse",
    e: "eraser",
    h: "move",
    i: "interact",
    t: "text",
  };

  document.addEventListener("keydown", function (e) {
    if (!state.active) return;
    if (textInput) return; // typing in the text editor — it handles its own keys

    if (e.key === "Escape") {
      // bail out of the current tool back to pointer mode, keep drawing mode on
      setTool("interact");
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "z" || e.key === "Z")) {
      if (e.shiftKey) redo(); else undo();
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (mod || e.altKey) return;
    var tool = TOOL_KEYS[e.key.toLowerCase()];
    if (tool) {
      setTool(tool);
      e.preventDefault();
    }
  });

  // ----------------------------------------------------------------------------
  // Activation / deactivation
  // ----------------------------------------------------------------------------

  function activate() {
    state.active = true;
    host.style.display = "block";
    resizeCanvas();
    requestRepaint();
  }

  function deactivate() {
    commitText();
    state.active = false;
    host.style.display = "none";
    if (state.drawing) finishStroke(null);
  }

  window.__graffitiToggle = function () {
    if (state.active) {
      deactivate();
    } else {
      activate();
    }
  };

  // read-only introspection for devtools / automated tests
  window.__graffitiDebug = {
    get strokeCount() { return state.strokes.length; },
    get strokeTools() { return state.strokes.map(function (s) { return s.tool; }).join(","); },
    get redoCount() { return state.redoStack.length; },
    get activeTool() { return state.tool; },
    get drawing() { return state.drawing; },
    get livePreview() { return !!state.currentStroke; },
    get strokesDetail() {
      return state.strokes.map(function (s) {
        return {
          tool: s.tool,
          size: s.size,
          color: s.color,
          points: s.points ? s.points.length : null,
          start: s.start || null,
          end: s.end || null,
        };
      });
    },
  };

  window.addEventListener("resize", function () {
    if (state.active) resizeCanvas();
  });

  // ----------------------------------------------------------------------------
  // Init: the very first injection activates the overlay immediately
  // ----------------------------------------------------------------------------

  setTool("pen");
  setColor(state.color);
  activate();
})();
