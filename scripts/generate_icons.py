#!/usr/bin/env python3
"""Generates the extension icons (pure stdlib, no dependencies).

Draws a white marker pen on a rounded indigo/violet gradient tile with a
yellow "drawn" squiggle accent, and writes valid PNG files.
"""

import math
import os
import struct
import zlib

SIZES = (16, 32, 48, 128)
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")


def png_chunk(tag, data):
    chunk = tag + data
    return struct.pack(">I", len(data)) + chunk + struct.pack(">I", zlib.crc32(chunk) & 0xFFFFFFFF)


def write_png(path, width, height, pixels):
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw += pixels[y * stride:(y + 1) * stride]
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    data = (b"\x89PNG\r\n\x1a\n"
            + png_chunk(b"IHDR", ihdr)
            + png_chunk(b"IDAT", zlib.compress(bytes(raw), 9))
            + png_chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(data)


def lerp(a, b, t):
    return a + (b - a) * t


def lerp_rgb(c1, c2, t):
    return tuple(int(round(lerp(c1[i], c2[i], t))) for i in range(3))


def dist_to_segment(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    length_sq = dx * dx + dy * dy
    if length_sq == 0:
        return math.hypot(px - x1, py - y1), 0.0
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / length_sq))
    cx, cy = x1 + t * dx, y1 + t * dy
    return math.hypot(px - cx, py - cy), t


def rounded_rect_coverage(px, py, w, h, radius):
    """Approximate coverage of a rounded rect covering [0,w]x[0,h] via distance."""
    # distance outside the rounded rectangle (negative when inside)
    qx = abs(px - w / 2.0) - (w / 2.0 - radius)
    qy = abs(py - h / 2.0) - (h / 2.0 - radius)
    ax, ay = max(qx, 0.0), max(qy, 0.0)
    outside = math.hypot(ax, ay) + min(max(qx, qy), 0.0) - radius
    # anti-alias over ~1px
    return max(0.0, min(1.0, 0.5 - outside))


def point_in_triangle(px, py, ax, ay, bx, by, cx, cy):
    def sign(x1, y1, x2, y2, x3, y3):
        return (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3)
    d1 = sign(px, py, ax, ay, bx, by)
    d2 = sign(px, py, bx, by, cx, cy)
    d3 = sign(px, py, cx, cy, ax, ay)
    has_neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    has_pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (has_neg and has_pos)


def blend(dst, src_rgb, alpha):
    return tuple(int(round(dst[i] * (1 - alpha) + src_rgb[i] * alpha)) for i in range(3))


def render_icon(size):
    w = h = size
    px = bytearray(w * h * 4)

    top = (99, 102, 241)     # indigo-500
    bottom = (139, 92, 246)  # violet-500
    radius = size * 0.22

    # pen geometry (fractions of size), pointing bottom-left
    tip_x, tip_y = 0.300 * size, 0.720 * size
    end_x, end_y = 0.720 * size, 0.260 * size   # top-right end of pen body
    body_width = 0.150 * size
    body_start_t = 0.22  # body starts a bit after the tip (leaving room for the cone)

    for y in range(h):
        for x in range(w):
            # sample at pixel center
            fx, fy = x + 0.5, y + 0.5

            cov = rounded_rect_coverage(fx, fy, w, h, radius)
            if cov <= 0.0:
                continue  # transparent corner

            color = lerp_rgb(top, bottom, fy / max(1.0, h - 1.0))
            alpha = cov

            # --- yellow squiggle accent (drawn line) ---
            # a short two-segment stroke near the bottom
            d1, _ = dist_to_segment(fx, fy, 0.24 * size, 0.830 * size, 0.46 * size, 0.780 * size)
            d2, _ = dist_to_segment(fx, fy, 0.46 * size, 0.780 * size, 0.66 * size, 0.845 * size)
            sq = min(d1, d2)
            sq_w = 0.045 * size
            if sq < sq_w + 0.75:
                a = max(0.0, min(1.0, (sq_w + 0.75 - sq) / 1.5))
                color = blend(color, (250, 204, 21), a * 0.95)  # amber-400

            # --- pen body (white capsule segment) ---
            d, t = dist_to_segment(fx, fy, tip_x, tip_y, end_x, end_y)
            if body_start_t <= t <= 1.0 and d < body_width / 2 + 0.75:
                a = max(0.0, min(1.0, (body_width / 2 + 0.75 - d) / 1.5))
                color = blend(color, (255, 255, 255), a)

            # --- pen tip cone (dark slate) ---
            # triangle from tip point spreading towards the body
            dx, dy = end_x - tip_x, end_y - tip_y
            ln = math.hypot(dx, dy)
            ux, uy = dx / ln, dy / ln          # unit along pen axis
            nx, ny = -uy, ux                   # unit perpendicular
            cone_len = ln * body_start_t
            base_cx, base_cy = tip_x + ux * cone_len, tip_y + uy * cone_len
            half_w = body_width * 0.5
            b1x, b1y = base_cx + nx * half_w, base_cy + ny * half_w
            b2x, b2y = base_cx - nx * half_w, base_cy - ny * half_w
            if point_in_triangle(fx, fy, tip_x, tip_y, b1x, b1y, b2x, b2y):
                color = blend(color, (30, 41, 59), 1.0)  # slate-800

            i = (y * w + x) * 4
            px[i] = color[0]
            px[i + 1] = color[1]
            px[i + 2] = color[2]
            px[i + 3] = int(round(255 * alpha))

    return px


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in SIZES:
        pixels = render_icon(size)
        path = os.path.join(OUT_DIR, "icon%d.png" % size)
        write_png(path, size, size, pixels)
        print("wrote", path)


if __name__ == "__main__":
    main()
