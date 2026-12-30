# Graffiti — Page Marker

A Chrome extension (Manifest V3) for drawing on any web page — freehand pen, lines, arrows, rounded rectangles, ellipses, text annotations, and an eraser — similar to *Page Marker — Draw on Web*.

## Features

- **Freehand pen** with smooth, pressure-style curve rendering
- **Shapes**: line, arrow, rounded rectangle, ellipse (drag to size)
- **Text annotations**: click anywhere and type; `Enter` commits, `Esc` cancels
- **Shape labels**: double-click a rectangle or ellipse to type text inside it — the label stays centered and moves with the shape
- **Eraser** that removes ink stroke-by-stroke underneath it
- **3 colors** (red, yellow, blue)
- **Undo / redo** per stroke
- **Compact toolbar** pinned to the top-right corner
- **Interact mode** — pause drawing to click/scroll the underlying page, then resume
- **HiDPI-aware** canvas, mouse wheel scroll pass-through, keyboard shortcuts
- **Privacy-friendly**: uses only the `activeTab` permission — nothing runs until you click the toolbar icon; no data leaves your browser

## Install (unpacked)

1. Open `chrome://extensions` in Chrome
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select this folder (`graffiti`)

## Usage

| Action | How |
|---|---|
| Start / stop drawing | Click the extension icon, or press `Alt+Shift+G` |
| Pen / Arrow / Rect / Redact / Text / Eraser / Move / Interact | Toolbar buttons or keys `P` `A` `R` `X` `T` `E` `H` `I` |
| Line / Ellipse | Keyboard only: `L` `O` |
| Place text | Select Text (`T`), click on the page, type, `Enter` to commit |
| Text inside a shape | Double-click a rectangle/ellipse, type, `Enter` to commit (double-click again to edit; clear the text to remove the label) |
| Undo / Redo | `Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` |
| Back to pointer (interact) mode | `Esc` |
| Exit drawing mode | ✕ button, extension icon, or `Alt+Shift+G` |

Notes:

- Drawings are anchored to the viewport (they don't scroll with the page) and clear when the tab reloads — this is an annotation tool, not a persistence tool.
- Chrome does not allow extensions on `chrome://` pages, the Chrome Web Store, or the built-in PDF viewer. On `file://` URLs you must additionally enable **Allow access to file URLs** for the extension in `chrome://extensions`.

## Development

```
manifest.json          MV3 manifest (activeTab + scripting only)
background.js          service worker — injects content.js on icon click / shortcut
content.js             the whole overlay: shadow-DOM toolbar + canvas drawing engine
icons/                 generated toolbar icons
scripts/generate_icons.py   regenerates icons (pure stdlib): python3 scripts/generate_icons.py
```

Regenerate icons with `python3 scripts/generate_icons.py` after tweaking colors or shapes.
