/**
 * Themagic geometry: sizes, hashing and trigonometry that come out the same on
 * every computer.
 *
 * Automatic layout is never saved until someone moves something, so two
 * teammates must compute exactly the same picture from the same project. That
 * rules out measuring text (fonts differ between Mac and Windows) and passage
 * counts (they differ per person with independent coding or "Show coding
 * from"), so sizes are estimated from names and membership only, and angles
 * use our own sine (plain IEEE arithmetic, identical everywhere).
 */

export const CHIP_H = 30;
const CHIP_MIN_W = 74, CHIP_MAX_W = 248;

const chars = (s) => [...String(s ?? '')].length;

/** A code chip's width: from its name alone (the chip is drawn exactly this wide). */
export function chipWidth(name) {
  return Math.round(Math.max(CHIP_MIN_W, Math.min(CHIP_MAX_W, 54 + 7.2 * Math.min(chars(name), 26))));
}

const DEPTH_SCALE = [1, 0.8, 0.68];
/** A theme bubble's radius: from its name, how many codes it holds directly, and how deep it is. */
export function bubbleRadius(name, codeCount, depth = 0) {
  const base = 50 + 0.9 * Math.min(chars(name), 48) + 6 * Math.sqrt(Math.max(0, codeCount));
  const r = Math.max(58, Math.min(124, base));
  return Math.round(r * DEPTH_SCALE[Math.min(depth, DEPTH_SCALE.length - 1)]);
}

export const TAU = 6.283185307179586;
const HALF_PI = 1.5707963267948966;
const PI = 3.141592653589793;

/** sin(x) to about 1e-12, from +, −, × only (Math.sin may differ between engines). */
export function dsin(x) {
  x -= TAU * Math.floor(x / TAU); // [0, 2π)
  if (x > PI) x -= TAU; // (−π, π]
  if (x > HALF_PI) x = PI - x;
  else if (x < -HALF_PI) x = -PI - x;
  const x2 = x * x;
  return x * (1 - x2 / 6 * (1 - x2 / 20 * (1 - x2 / 42 * (1 - x2 / 72 * (1 - x2 / 110 * (1 - x2 / 156 * (1 - x2 / 210 * (1 - x2 / 272))))))));
}
export const dcos = (x) => dsin(x + HALF_PI);

/** FNV-1a of a list of ids: names the set of themes a code's position is measured from. */
export function hashIds(ids) {
  let h = 0x811c9dc5;
  const s = ids.join(',');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** The frame a code's stored position is relative to: its live themes. */
export const codeFrame = (themeIds) => (themeIds.length ? `c:${hashIds([...themeIds].sort())}` : '');
/** The frame a subtheme's stored position is relative to: its parent. */
export const themeFrame = (parentId) => (parentId ? `t:${parentId}` : '');

// ── Shapes ──
export const rectOf = (p, w, h) => ({ x0: p.x - w / 2, y0: p.y - h / 2, x1: p.x + w / 2, y1: p.y + h / 2 });

/** Overlap of two axis-aligned boxes centred at a and b: the push (on b) that separates them, or null. */
export function rectPush(a, aw, ah, b, bw, bh, gap = 0) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const ox = (aw + bw) / 2 + gap - Math.abs(dx);
  const oy = (ah + bh) / 2 + gap - Math.abs(dy);
  if (ox <= 0 || oy <= 0) return null;
  if (ox < oy) return { x: (dx === 0 ? 1 : Math.sign(dx)) * ox, y: 0 };
  return { x: 0, y: (dy === 0 ? 1 : Math.sign(dy)) * oy };
}

/** Overlap of a circle (centre c, radius r) and a box centred at b: the push (on the box), or null. */
export function circleRectPush(c, r, b, bw, bh, gap = 0) {
  const hx = bw / 2, hy = bh / 2;
  // Closest point of the box to the circle's centre.
  const qx = Math.max(b.x - hx, Math.min(c.x, b.x + hx));
  const qy = Math.max(b.y - hy, Math.min(c.y, b.y + hy));
  let dx = qx - c.x, dy = qy - c.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  const need = r + gap;
  if (d >= need) return null;
  if (d < 1e-9) {
    // The centre is inside the box: push the box straight out along the shorter way.
    const ex = b.x - c.x, ey = b.y - c.y;
    if (Math.abs(ex) >= Math.abs(ey)) return { x: (ex === 0 ? 1 : Math.sign(ex)) * (need + hx - Math.abs(ex)), y: 0 };
    return { x: 0, y: (ey === 0 ? 1 : Math.sign(ey)) * (need + hy - Math.abs(ey)) };
  }
  const k = (need - d) / d;
  return { x: dx * k, y: dy * k };
}

/** Overlap of two circles: the push (on b), or null. Coincident centres push b along +x. */
export function circlePush(a, ra, b, rb, gap = 0) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  const need = ra + rb + gap;
  if (d >= need) return null;
  if (d < 1e-9) return { x: need, y: 0 };
  const k = (need - d) / d;
  return { x: dx * k, y: dy * k };
}

export const dist = (a, b) => Math.sqrt((a.x - b.x) ** 2 + (a.y - b.y) ** 2);

/** Where a line from a box's centre towards `toward` leaves the box. */
export function rectEdgeToward(b, w, h, toward) {
  const dx = toward.x - b.x, dy = toward.y - b.y;
  if (dx === 0 && dy === 0) return { x: b.x, y: b.y };
  const sx = dx === 0 ? Infinity : (w / 2) / Math.abs(dx);
  const sy = dy === 0 ? Infinity : (h / 2) / Math.abs(dy);
  const s = Math.min(sx, sy, 1);
  return { x: b.x + dx * s, y: b.y + dy * s };
}

/** Spatial hash of boxes for quick overlap queries. */
export function createGrid(cell = 96) {
  const cells = new Map();
  const items = new Map(); // id → { p, w, h }
  const keyOf = (i, j) => `${i},${j}`;
  const range = (p, w, h) => [Math.floor((p.x - w / 2) / cell), Math.floor((p.x + w / 2) / cell), Math.floor((p.y - h / 2) / cell), Math.floor((p.y + h / 2) / cell)];
  return {
    add(id, p, w, h) {
      items.set(id, { p, w, h });
      const [i0, i1, j0, j1] = range(p, w, h);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const k = keyOf(i, j);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(id);
      }
    },
    /** Ids of boxes overlapping a box (with a gap), in insertion order, no repeats. */
    hits(p, w, h, gap = 0) {
      const out = [];
      const seen = new Set();
      const [i0, i1, j0, j1] = range(p, w + 2 * gap, h + 2 * gap);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        for (const id of cells.get(keyOf(i, j)) || []) {
          if (seen.has(id)) continue;
          seen.add(id);
          const o = items.get(id);
          if (rectPush(o.p, o.w, o.h, p, w, h, gap)) out.push(id);
        }
      }
      return out;
    },
  };
}

/** Whether point p is inside the polygon pts (even-odd rule; a bounding-box check first). */
export function pointInPolygon(p, pts) {
  if (pts.length < 3) return false;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const q of pts) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
  if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) return false;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
