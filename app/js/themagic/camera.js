/**
 * The map's camera: where the world is on screen, and how panning and zooming
 * move it. Pure maths; the world is drawn with `translate(x, y) scale(k)`.
 */

export const MIN_ZOOM = 0.2, MAX_ZOOM = 2.5;

export const camera = (x = 0, y = 0, k = 1) => ({ x, y, k });

/** A point on screen (relative to the map's top-left) → world coordinates. */
export const toWorld = (cam, sx, sy) => ({ x: (sx - cam.x) / cam.k, y: (sy - cam.y) / cam.k });
/** A world point → screen (relative to the map's top-left). */
export const toScreen = (cam, wx, wy) => ({ x: wx * cam.k + cam.x, y: wy * cam.k + cam.y });

const clampZoom = (k) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));

/** Zoom by `factor`, keeping the world point under (sx, sy) where it is. */
export function zoomAt(cam, factor, sx, sy) {
  const k = clampZoom(cam.k * factor);
  const f = k / cam.k;
  return { x: sx - (sx - cam.x) * f, y: sy - (sy - cam.y) * f, k };
}

export const panBy = (cam, dx, dy) => ({ x: cam.x + dx, y: cam.y + dy, k: cam.k });

/** The camera that fits world bounds {x0,y0,x1,y1} into a w×h view with padding (never zooming past 1.2). */
export function fit(bounds, w, h, pad = 60, maxK = 1.2) {
  if (!bounds || !(bounds.x1 > bounds.x0) || !(bounds.y1 > bounds.y0) || w <= 0 || h <= 0) return { x: w / 2, y: h / 2, k: 1 };
  const bw = bounds.x1 - bounds.x0, bh = bounds.y1 - bounds.y0;
  const k = clampZoom(Math.min((w - 2 * pad) / bw, (h - 2 * pad) / bh, maxK));
  return { x: w / 2 - (bounds.x0 + bw / 2) * k, y: h / 2 - (bounds.y0 + bh / 2) * k, k };
}

/** The camera that puts world point p at the middle of a w×h view, keeping the zoom. */
export const centreOn = (cam, p, w, h) => ({ x: w / 2 - p.x * cam.k, y: h / 2 - p.y * cam.k, k: cam.k });

/** Between two cameras (for smooth flights): t in [0, 1], zoom eased geometrically. */
export function lerpCamera(a, b, t) {
  const k = a.k * Math.pow(b.k / a.k, t);
  // Keep the world point at the screen centre moving in a straight line.
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, k };
}

/** Wheel input → a camera change: pinch / Ctrl+wheel zooms, otherwise pans. */
export function wheel(cam, e, sx, sy) {
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  const dx = e.deltaX * unit, dy = e.deltaY * unit;
  if (e.ctrlKey || e.metaKey) return zoomAt(cam, Math.exp(-dy * 0.0025), sx, sy);
  if (e.shiftKey && !dx) return panBy(cam, -dy, 0);
  return panBy(cam, -dx, -dy);
}
